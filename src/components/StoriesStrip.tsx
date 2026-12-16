import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Loader2, Plus, Trash2, X } from 'lucide-react';
import Avatar from '@/components/Avatar';
import { useAuth } from '@/context/AuthContext';
import { getStoredLanguage, translate } from '@/lib/i18n';
import { supabase } from '@/lib/supabase';

interface StoryProfile {
  id: string;
  username: string | null;
  full_name: string | null;
  avatar_url: string | null;
  avatar_type: 'uploaded' | 'generated' | 'emoji' | null;
  avatar_emoji: string | null;
}

interface StoryRow {
  id: string;
  user_id: string;
  media_path: string;
  media_type: 'image' | 'video';
  caption: string | null;
  created_at: string;
  expires_at: string;
}

interface Story extends StoryRow {
  profile: StoryProfile | null;
}

interface StoryGroup {
  userId: string;
  profile: StoryProfile | null;
  stories: Story[];
}

const MAX_STORY_BYTES = 20 * 1024 * 1024;
const STORY_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
};

function isMissingStoriesSchema(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const databaseError = error as { code?: string; message?: string; details?: string };
  return databaseError.code === '42P01'
    || databaseError.code === 'PGRST205'
    || /relation ["`]?(public\.)?stories["`]? does not exist/i.test(
      `${databaseError.message ?? ''} ${databaseError.details ?? ''}`,
    );
}

function getStoryErrorDetails(error: unknown) {
  if (typeof error !== 'object' || error === null) {
    return { message: String(error), error };
  }
  const details = error as Record<string, unknown>;
  return {
    message: typeof details.message === 'string' ? details.message : String(error),
    status: details.status ?? details.statusCode ?? null,
    code: details.code ?? null,
    details: details.details ?? null,
    hint: details.hint ?? null,
    error,
  };
}

export default function StoriesStrip() {
  const { user, profile: ownProfile } = useAuth();
  const navigate = useNavigate();
  const currentUserId = user?.id;
  const t = (key: Parameters<typeof translate>[1]) => translate(getStoredLanguage(), key);
  const [stories, setStories] = useState<Story[]>([]);
  const [viewedStoryIds, setViewedStoryIds] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(true);
  const [storiesUnavailable, setStoriesUnavailable] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [storyError, setStoryError] = useState('');
  const [mediaError, setMediaError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [selectedGroupIndex, setSelectedGroupIndex] = useState<number | null>(null);
  const [selectedStoryIndex, setSelectedStoryIndex] = useState(0);
  const [signedUrl, setSignedUrl] = useState<string | null>(null);
  const [mediaLoading, setMediaLoading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const viewedStoryIdsRef = useRef<Set<string>>(new Set());

  const groups = useMemo(() => {
    const grouped = new Map<string, StoryGroup>();
    for (const story of stories) {
      const existing = grouped.get(story.user_id);
      if (existing) existing.stories.push(story);
      else grouped.set(story.user_id, { userId: story.user_id, profile: story.profile, stories: [story] });
    }
    return [...grouped.values()]
      .map((group) => ({ ...group, stories: group.stories.slice().sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)) }))
      .sort((a, b) => Date.parse(b.stories[b.stories.length - 1]?.created_at ?? '') - Date.parse(a.stories[a.stories.length - 1]?.created_at ?? ''));
  }, [stories]);

  const ownGroupIndex = groups.findIndex((group) => group.userId === user?.id);
  const followedGroups = groups.filter((group) => group.userId !== user?.id);
  const activeGroup = selectedGroupIndex === null ? null : groups[selectedGroupIndex] ?? null;
  const activeStory = activeGroup?.stories[selectedStoryIndex] ?? null;
  const activeStoryId = activeStory?.id;
  const activeStoryMediaPath = activeStory?.media_path;
  const activeStoryUserId = activeStory?.user_id;
  const activeStoryExpiresAt = activeStory?.expires_at;

  useEffect(() => {
    if (!currentUserId) {
      setStories([]);
      setStoriesUnavailable(false);
      setViewedStoryIds(new Set());
      viewedStoryIdsRef.current = new Set();
      setSelectedGroupIndex(null);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setStoriesUnavailable(false);
    setStoryError('');

    const loadStories = async () => {
      const { data: follows, error: followsError } = await supabase
        .from('follows')
        .select('following_id')
        .eq('follower_id', currentUserId);
      if (followsError) throw followsError;
      const storyAuthorIds = [...new Set([
        currentUserId,
        ...(follows ?? []).map((follow) => follow.following_id),
      ])];

      const { data, error } = await supabase
        .from('stories')
        .select('id, user_id, media_path, media_type, caption, created_at, expires_at')
        .in('user_id', storyAuthorIds)
        .gt('expires_at', new Date().toISOString())
        .order('created_at', { ascending: false })
        .limit(100);
      if (error) throw error;
      if (!active) return;

      const rows = (data ?? []) as StoryRow[];
      const profileIds = [...new Set(rows.map((row) => row.user_id))];
      const profilesById = new Map<string, StoryProfile>();
      if (profileIds.length > 0) {
        const { data: profiles, error: profilesError } = await supabase
          .from('profiles')
          .select('id, username, full_name, avatar_url, avatar_type, avatar_emoji')
          .in('id', profileIds);
        if (profilesError) throw profilesError;
        for (const profile of (profiles ?? []) as StoryProfile[]) {
          profilesById.set(profile.id, profile);
        }
      }

      const nextStories = rows.map((row): Story => ({
        ...row,
        profile: profilesById.get(row.user_id) ?? null,
      }));
      setStories(nextStories);

      if (nextStories.length) {
        const { data: viewRows, error: viewsError } = await supabase
          .from('story_views')
          .select('story_id')
          .eq('viewer_id', currentUserId)
          .in('story_id', nextStories.map((story) => story.id));
        if (viewsError) console.error('Story view state could not be loaded:', viewsError);
        if (!viewsError && active) {
          const viewedIds = new Set((viewRows ?? []).map((view) => String(view.story_id)));
          viewedStoryIdsRef.current = viewedIds;
          setViewedStoryIds(viewedIds);
        }
      } else {
        viewedStoryIdsRef.current = new Set();
        setViewedStoryIds(new Set());
      }
    };

    void loadStories()
      .catch((error: unknown) => {
        console.error('Stories could not be loaded:', error);
          if (!active) return;
          if (isMissingStoriesSchema(error)) {
            setStories([]);
            setStoriesUnavailable(true);
            return;
          }
          setStoryError(t('storiesLoadError'));
      })
      .finally(() => { if (active) setLoading(false); });

    return () => { active = false; };
  }, [currentUserId, refreshKey]);

  useEffect(() => {
    if (!activeStoryId || !activeStoryMediaPath || !activeStoryUserId || !activeStoryExpiresAt || !currentUserId) {
      setSignedUrl(null);
      setMediaLoading(false);
      return;
    }
    let active = true;
    setMediaLoading(true);
    setMediaError('');
    setSignedUrl(null);

    const openStory = async () => {
      const remainingSeconds = Math.floor((Date.parse(activeStoryExpiresAt) - Date.now()) / 1000);
      if (remainingSeconds <= 0) {
        if (active) {
          setSelectedGroupIndex(null);
          setRefreshKey((current) => current + 1);
        }
        return;
      }
      const { data, error } = await supabase.storage.from('stories').createSignedUrl(
        activeStoryMediaPath,
        Math.min(600, remainingSeconds),
      );
      if (error) throw error;
      if (active) setSignedUrl(data.signedUrl);

      if (activeStoryUserId !== currentUserId && !viewedStoryIdsRef.current.has(activeStoryId)) {
        const { error: viewError } = await supabase.from('story_views').insert({ story_id: activeStoryId, viewer_id: currentUserId });
        if (viewError && viewError.code !== '23505') {
          console.error('Story view could not be recorded:', viewError);
        } else if (active) {
          const viewedIds = new Set(viewedStoryIdsRef.current).add(activeStoryId);
          viewedStoryIdsRef.current = viewedIds;
          setViewedStoryIds(viewedIds);
        }
      }
    };

    void openStory()
      .catch((error: unknown) => {
        console.error('Story media could not be opened:', error);
        if (active) setMediaError(t('storiesLoadError'));
      })
      .finally(() => { if (active) setMediaLoading(false); });

    return () => { active = false; };
  }, [activeStoryId, activeStoryMediaPath, activeStoryUserId, activeStoryExpiresAt, currentUserId]);

  useEffect(() => {
    if (!stories.length) return;
    const nextExpiry = Math.min(...stories.map((story) => Date.parse(story.expires_at)));
    if (!Number.isFinite(nextExpiry)) return;
    const timeout = window.setTimeout(() => {
      setSelectedGroupIndex(null);
      setStories((current) => current.filter((story) => Date.parse(story.expires_at) > Date.now()));
      setRefreshKey((current) => current + 1);
    }, Math.max(0, nextExpiry - Date.now() + 100));
    return () => window.clearTimeout(timeout);
  }, [stories]);

  const showAdjacentStory = useCallback((direction: -1 | 1) => {
    if (selectedGroupIndex === null || !activeGroup) return;
    const nextIndex = selectedStoryIndex + direction;
    if (nextIndex >= 0 && nextIndex < activeGroup.stories.length) {
      setSelectedStoryIndex(nextIndex);
      return;
    }
    const nextGroupIndex = selectedGroupIndex + direction;
    if (nextGroupIndex >= 0 && nextGroupIndex < groups.length) {
      setSelectedGroupIndex(nextGroupIndex);
      setSelectedStoryIndex(direction === 1 ? 0 : groups[nextGroupIndex].stories.length - 1);
    } else {
      setSelectedGroupIndex(null);
    }
  }, [activeGroup, groups, selectedGroupIndex, selectedStoryIndex]);

  useEffect(() => {
    if (selectedGroupIndex === null) return;
    const handleKeys = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelectedGroupIndex(null);
      if (event.key === 'ArrowRight') showAdjacentStory(-1);
      if (event.key === 'ArrowLeft') showAdjacentStory(1);
    };
    window.addEventListener('keydown', handleKeys);
    return () => window.removeEventListener('keydown', handleKeys);
  }, [selectedGroupIndex, showAdjacentStory]);

  async function publishStory(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !user) return;
    const extension = STORY_EXTENSIONS[file.type];
    if (!extension) {
      setStoryError(t('storyUploadInvalidType'));
      return;
    }
    if (file.size <= 0 || file.size > MAX_STORY_BYTES) {
      setStoryError(t('storyUploadTooLarge'));
      return;
    }

    setUploading(true);
    setStoryError('');
    const filePath = `${user.id}/${user.id}/${Date.now()}-${crypto.randomUUID()}.${extension}`;
    const bucket = 'stories';
    try {
      console.log('[Stories] Uploading media to Storage', {
        bucket,
        filePath,
        contentType: file.type,
        sizeBytes: file.size,
      });
      const { data: uploadedFile, error: uploadError } = await supabase.storage.from(bucket).upload(filePath, file, {
        cacheControl: '3600',
        contentType: file.type,
        upsert: false,
      });
      console.log('[Stories] Storage upload response', {
        bucket,
        filePath,
        uploadedFile,
        error: uploadError,
      });
      if (uploadError) throw uploadError;

      const storyRecord = {
        user_id: user.id,
        media_path: filePath,
        media_type: file.type.startsWith('video/') ? 'video' : 'image',
        expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      };
      console.log('[Stories] Inserting story row', storyRecord);
      const { error: insertError } = await supabase.from('stories').insert(storyRecord);
      console.log('[Stories] Story insert response', { error: insertError });
      if (insertError) {
        const { error: cleanupError } = await supabase.storage.from(bucket).remove([filePath]);
        if (cleanupError) console.error('Orphan story media cleanup failed:', cleanupError);
        throw insertError;
      }
      setRefreshKey((current) => current + 1);
    } catch (error) {
      console.error('[Stories] Story upload failed with details', getStoryErrorDetails(error));
      setStoryError(t('storyUploadError'));
    } finally {
      setUploading(false);
    }
  }

  function openGroup(index: number) {
    setSelectedStoryIndex(0);
    setSelectedGroupIndex(index);
  }

  async function deleteStory(story: Story) {
    if (!user || story.user_id !== user.id) return;
    const { error } = await supabase.rpc('soft_delete_my_story', { p_story_id: story.id });
    if (error) {
      console.error('Story could not be moved to recovery trash:', error);
      setStoryError('تعذر حذف القصة. حاول مرة أخرى.');
      return;
    }
    setSelectedGroupIndex(null);
    setStories((current) => current.filter((entry) => entry.id !== story.id));
    setRefreshKey((current) => current + 1);
  }

  const storyDialog = activeGroup && activeStory ? createPortal(
    <div role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedGroupIndex(null); }} className="fixed inset-0 z-[120] grid place-items-center bg-black/95 p-2 sm:p-5">
      <section role="dialog" aria-modal="true" aria-label={`${activeGroup.profile?.username ?? t('yourStory')}, ${t('storiesTitle')}`} className="relative flex h-[min(92dvh,860px)] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#08080b] shadow-2xl">
        <div className="absolute inset-x-3 top-3 z-10 flex gap-1" aria-hidden="true">
          {activeGroup.stories.map((story, index) => <span key={story.id} className="h-0.5 flex-1 overflow-hidden rounded-full bg-white/25"><span className={`block h-full bg-white ${index < selectedStoryIndex ? 'w-full' : index === selectedStoryIndex ? 'w-1/2' : 'w-0'}`} /></span>)}
        </div>
        <header className="absolute inset-x-0 top-5 z-10 flex items-center gap-2.5 px-4 py-2 text-white [text-shadow:0_1px_8px_rgba(0,0,0,.8)]">
          <Avatar src={activeGroup.profile?.avatar_url} name={activeGroup.profile?.full_name ?? activeGroup.profile?.username ?? t('yourStory')} type={activeGroup.profile?.avatar_type} emoji={activeGroup.profile?.avatar_emoji} size={34} />
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">{activeGroup.userId === user?.id ? t('yourStory') : activeGroup.profile?.full_name || activeGroup.profile?.username || 'Deep-Signal'}</span>
          <time className="text-[10px] text-white/65">{new Intl.DateTimeFormat(getStoredLanguage(), { hour: '2-digit', minute: '2-digit' }).format(new Date(activeStory.created_at))}</time>
          {activeGroup.userId === user?.id && <button type="button" onClick={() => void deleteStory(activeStory)} aria-label="نقل القصة إلى سلة الاسترجاع" className="grid h-9 w-9 place-items-center rounded-full bg-black/35 text-white/75 hover:text-[var(--error)]"><Trash2 className="h-4 w-4" /></button>}
          <button type="button" onClick={() => setSelectedGroupIndex(null)} aria-label={t('storyClose')} className="grid h-9 w-9 place-items-center rounded-full bg-black/35 text-white hover:bg-black/60"><X className="h-5 w-5" /></button>
        </header>

        <div className="relative grid min-h-0 flex-1 place-items-center bg-black">
          {mediaLoading ? <Loader2 className="h-7 w-7 animate-spin text-white/60" /> : mediaError ? (
            <p role="alert" className="px-6 text-center text-sm text-white/75">{mediaError}</p>
          ) : signedUrl && activeStory.media_type === 'video' ? (
            <video key={activeStory.id} src={signedUrl} controls playsInline autoPlay className="max-h-full w-full object-contain" />
          ) : signedUrl ? (
            <img key={activeStory.id} src={signedUrl} alt={activeStory.caption || t('storyNoCaption')} className="max-h-full w-full object-contain" />
          ) : null}
          {activeStory.caption && <p className="absolute inset-x-4 bottom-4 rounded-xl bg-black/60 px-3 py-2 text-center text-sm text-white">{activeStory.caption}</p>}
          {groups.length > 1 && <button type="button" onClick={() => showAdjacentStory(-1)} aria-label={t('storyPrevious')} className="absolute inset-y-16 left-0 grid w-12 place-items-center text-white/75 hover:text-white"><ChevronLeft className="h-7 w-7" /></button>}
          {groups.length > 1 && <button type="button" onClick={() => showAdjacentStory(1)} aria-label={t('storyNext')} className="absolute inset-y-16 right-0 grid w-12 place-items-center text-white/75 hover:text-white"><ChevronRight className="h-7 w-7" /></button>}
        </div>
        <div className="border-t border-white/[0.07] px-4 py-2 text-center text-[10px] text-white/40">{t('storyAudienceExpiry')}</div>
      </section>
    </div>,
    document.body,
  ) : null;

  return (
    <>
      <section aria-label={t('storiesTitle')} className="relative mb-2">
        {loading && <Loader2 aria-label={t('loading')} className="absolute right-1 top-1 z-10 h-4 w-4 animate-spin text-gold-400" />}

        {storiesUnavailable ? (
          <p role="status" className="rounded-xl border border-white/[0.08] bg-white/[0.025] px-3 py-4 text-center text-xs text-white/55">{t('storiesUnavailable')}</p>
        ) : (
          <>
            <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm" className="hidden" onChange={(event) => void publishStory(event)} />
            <div className="flex min-h-[82px] snap-x gap-3 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {user && (
                <div className="relative flex w-[76px] shrink-0 snap-start flex-col items-center gap-2 p-1 text-center">
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => ownGroupIndex >= 0 ? openGroup(ownGroupIndex) : fileInputRef.current?.click()}
                    aria-label={t('yourStory')}
                    className="grid h-[64px] w-[64px] place-items-center rounded-full bg-gradient-to-br from-gold-300 via-gold-500 to-gold-700 p-[2px] shadow-[0_0_14px_rgba(245,158,11,.2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-400 disabled:opacity-60"
                  >
                    <span className="grid h-full w-full place-items-center overflow-hidden rounded-full bg-zinc-950 p-[3px]">
                      <Avatar
                        src={ownProfile?.avatar_url}
                        name={ownProfile?.full_name ?? ownProfile?.username ?? t('yourStory')}
                        type={ownProfile?.avatar_type}
                        emoji={ownProfile?.avatar_emoji}
                        size={56}
                      />
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => fileInputRef.current?.click()}
                    aria-label="إضافة قصة"
                    className="absolute right-0 top-[42px] grid h-6 w-6 place-items-center rounded-full border-2 border-zinc-950 bg-gold-500 text-zinc-950 shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-300 disabled:opacity-60"
                  >
                    {uploading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                  </button>
                  <span className="w-full truncate text-[10px] font-medium text-white/90">{t('yourStory')}</span>
                </div>
              )}
              {groups.map((group, index) => {
                if (group.userId === user?.id) return null;
                const name = group.profile?.full_name?.trim() || group.profile?.username?.trim() || 'Deep-Signal';
                const unseen = group.stories.some((story) => !viewedStoryIds.has(story.id));
                return (
                  <button key={group.userId} type="button" onClick={() => openGroup(index)} className="flex w-[76px] shrink-0 snap-start flex-col items-center gap-2 rounded-xl p-1 text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-400">
                    <span className={`grid h-[64px] w-[64px] place-items-center rounded-full p-[2px] ${unseen ? 'bg-gradient-to-br from-gold-300 via-gold-500 to-gold-700 shadow-[0_0_14px_rgba(245,158,11,.2)]' : 'bg-white/20'}`}>
                      <span className="grid h-full w-full place-items-center rounded-full bg-[var(--surface)] p-[3px]">
                        <Avatar src={group.profile?.avatar_url} name={name} type={group.profile?.avatar_type} emoji={group.profile?.avatar_emoji} size={56} />
                      </span>
                    </span>
                    <span className="w-full truncate text-[10px] font-medium text-white/90">{name}</span>
                  </button>
                );
              })}
              {!loading && followedGroups.length === 0 && (
                <button
                  type="button"
                  onClick={() => navigate('/discover')}
                  className="flex min-h-[64px] min-w-[190px] flex-1 items-center justify-center px-3 text-center text-xs font-medium text-gold-300/80 transition hover:text-gold-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-400"
                >
                  {t('storiesEmpty')}
                </button>
              )}
            </div>
            {storyError && <p role="alert" className="mt-3 rounded-xl border border-[var(--error)]/20 bg-[var(--error)]/[0.06] px-3 py-2 text-xs text-[var(--error)]">{storyError}</p>}
          </>
        )}
      </section>
      {storyDialog}
    </>
  );
}

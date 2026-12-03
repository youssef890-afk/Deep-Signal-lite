import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { CircleDot, Loader2, Plus, Trash2, Upload } from 'lucide-react';
import Avatar from '@/components/Avatar';
import { useAuth } from '@/context/AuthContext';
import { supabase } from '@/lib/supabase';

interface StoryContact {
  user_id: string;
  username: string;
  full_name: string | null;
  avatar_url: string | null;
}

interface StoryRow {
  id: string;
  owner_id: string;
  media_path: string;
  media_type: 'image' | 'video';
  caption: string | null;
  created_at: string;
  expires_at: string;
}

interface StoryView extends StoryRow {
  owner: StoryContact | null;
  signed_url: string;
}

interface AudienceRow {
  story_id: string;
  viewer_id: string;
  allowed: boolean;
}

const MAX_STORY_BYTES = 20 * 1024 * 1024;
const allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm']);

export default function MessengerStatusPage() {
  const { user } = useAuth();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [contacts, setContacts] = useState<StoryContact[]>([]);
  const [stories, setStories] = useState<StoryView[]>([]);
  const [audiences, setAudiences] = useState<Map<string, Map<string, boolean>>>(() => new Map());
  const [selectedViewers, setSelectedViewers] = useState<Set<string>>(() => new Set());
  const [caption, setCaption] = useState('');
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');

  const activeStories = useMemo(
    () => stories.filter((story) => story.owner_id === user?.id || Date.parse(story.expires_at) > Date.now()),
    [stories, user?.id],
  );

  const loadStatus = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError('');
    const [contactsResult, storiesResult] = await Promise.all([
      supabase.rpc('list_messenger_story_contacts'),
      supabase.from('messenger_stories')
        .select('id, owner_id, media_path, media_type, caption, created_at, expires_at')
        .gt('expires_at', new Date().toISOString())
        .order('created_at', { ascending: false }),
    ]);
    if (contactsResult.error || storiesResult.error) {
      console.error('Messenger status could not be loaded:', contactsResult.error ?? storiesResult.error);
      setError('تعذر تحميل Messenger Stories. تحقق من تحديث قاعدة البيانات والاتصال.');
      setLoading(false);
      return;
    }

    const nextContacts = (contactsResult.data ?? []) as StoryContact[];
    const storyRows = (storiesResult.data ?? []) as StoryRow[];
    setContacts(nextContacts);
    const ownerIds = [...new Set(storyRows.map((story) => story.owner_id))];
    const [profilesResult, audienceResult] = await Promise.all([
      ownerIds.length
        ? supabase.from('profiles').select('id, username, full_name, avatar_url').in('id', ownerIds)
        : Promise.resolve({ data: [], error: null }),
      storyRows.some((story) => story.owner_id === user.id)
        ? supabase.from('messenger_story_audience').select('story_id, viewer_id, allowed')
          .in('story_id', storyRows.filter((story) => story.owner_id === user.id).map((story) => story.id))
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (profilesResult.error || audienceResult.error) {
      console.error('Messenger story profiles or audiences could not be loaded:', profilesResult.error ?? audienceResult.error);
      setError('تعذر تحميل ملفات أصحاب القصص أو إعدادات الجمهور.');
      setLoading(false);
      return;
    }

    const profiles = new Map((profilesResult.data ?? []).map((profile) => [profile.id, {
      user_id: profile.id,
      username: profile.username,
      full_name: profile.full_name,
      avatar_url: profile.avatar_url,
    } satisfies StoryContact]));
    const paths = storyRows.map((story) => story.media_path);
    let signedUrls = new Map<string, string>();
    if (paths.length) {
      const signedResults = await Promise.all(storyRows.map(async (story) => {
        const remainingSeconds = Math.floor((Date.parse(story.expires_at) - Date.now()) / 1000);
        const { data, error: signedError } = await supabase.storage
          .from('messenger-stories')
          .createSignedUrl(story.media_path, Math.max(1, Math.min(60, remainingSeconds)));
        return { story, data, error: signedError };
      }));
      const failedSignature = signedResults.find((result) => result.error);
      if (failedSignature) {
        console.error('Authorized Messenger story media could not be signed:', failedSignature.error);
        setError('تعذر فتح وسائط إحدى القصص. تحقق من صلاحيات التخزين.');
        setLoading(false);
        return;
      }
      signedUrls = new Map(signedResults.flatMap(({ story, data }) =>
        data?.signedUrl ? [[story.media_path, data.signedUrl] as const] : []
      ));
    }
    setStories(storyRows.flatMap((story) => {
      const signedUrl = signedUrls.get(story.media_path);
      if (!signedUrl) return [];
      return [{
        ...story,
        owner: profiles.get(story.owner_id) ?? null,
        signed_url: signedUrl,
      }];
    }));

    const nextAudiences = new Map<string, Map<string, boolean>>();
    for (const audience of (audienceResult.data ?? []) as AudienceRow[]) {
      const storyAudience = nextAudiences.get(audience.story_id) ?? new Map<string, boolean>();
      storyAudience.set(audience.viewer_id, audience.allowed);
      nextAudiences.set(audience.story_id, storyAudience);
    }
    setAudiences(nextAudiences);
    setLoading(false);
  }, [user]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const publishStory = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!user || !file) return;
    if (!allowedTypes.has(file.type) || file.size > MAX_STORY_BYTES) {
      setError('اختر صورة أو فيديو مدعوماً لا يتجاوز حجمه 20 ميغابايت.');
      return;
    }
    setUploading(true);
    setError('');
    const storyId = crypto.randomUUID();
    const extension = file.type === 'image/jpeg' ? 'jpg'
      : file.type === 'image/png' ? 'png'
        : file.type === 'image/webp' ? 'webp'
          : file.type === 'video/mp4' ? 'mp4' : 'webm';
    const path = `${user.id}/${storyId}/media.${extension}`;
    const { error: uploadError } = await supabase.storage.from('messenger-stories').upload(path, file, {
      contentType: file.type,
      cacheControl: '900',
      upsert: false,
    });
    if (uploadError) {
      console.error('Messenger story media upload failed:', uploadError);
      setError('تعذر رفع القصة. تحقق من الاتصال وصلاحيات التخزين.');
      setUploading(false);
      return;
    }
    const { error: createError } = await supabase.rpc('create_messenger_story', {
      p_story_id: storyId,
      p_media_path: path,
      p_media_type: file.type.startsWith('video/') ? 'video' : 'image',
      p_caption: caption.trim() || null,
      p_allowed_viewer_ids: [...selectedViewers],
    });
    if (createError) {
      console.error('Messenger story record could not be created:', createError);
      const { error: cleanupError } = await supabase.storage.from('messenger-stories').remove([path]);
      if (cleanupError) console.error('Orphaned Messenger story media could not be removed:', cleanupError);
      setError('تعذر نشر القصة. تأكد أن الجمهور المختار من أشخاص سبق أن تحدثت معهم.');
      setUploading(false);
      return;
    }
    setCaption('');
    setSelectedViewers(new Set());
    await loadStatus();
    setUploading(false);
  };

  const changeAudience = async (storyId: string, viewerId: string, allowed: boolean) => {
    const { error: audienceError } = await supabase.rpc('set_messenger_story_audience', {
      p_story_id: storyId,
      p_viewer_id: viewerId,
      p_allowed: allowed,
    });
    if (audienceError) {
      console.error('Messenger story audience could not be changed:', audienceError);
      setError('تعذر حفظ اختيار الجمهور. ربما انتهت القصة أو لم يعد المستخدم مؤهلاً.');
      return;
    }
    setAudiences((previous) => {
      const next = new Map(previous);
      const storyAudience = new Map(next.get(storyId) ?? []);
      storyAudience.set(viewerId, allowed);
      next.set(storyId, storyAudience);
      return next;
    });
  };

  const deleteStory = async (story: StoryView) => {
    if (!user || story.owner_id !== user.id) return;
    const { error: deleteError } = await supabase.from('messenger_stories').delete().eq('id', story.id);
    if (deleteError) {
      console.error('Messenger story could not be deleted:', deleteError);
      setError('تعذر حذف القصة.');
      return;
    }
    const { error: mediaError } = await supabase.storage.from('messenger-stories').remove([story.media_path]);
    if (mediaError) console.error('Deleted Messenger story media cleanup failed:', mediaError);
    setStories((previous) => previous.filter((item) => item.id !== story.id));
    setAudiences((previous) => {
      const next = new Map(previous);
      next.delete(story.id);
      return next;
    });
  };

  return (
    <main className="mx-auto max-w-5xl px-3 py-5 text-[var(--text)] sm:px-6 sm:py-8">
      <header className="mb-6 flex items-center gap-3">
        <span className="grid h-11 w-11 place-items-center rounded-2xl bg-[var(--accent)]/10 text-[var(--accent)]"><CircleDot className="h-5 w-5" /></span>
        <div>
          <h1 className="text-xl font-bold">Messenger Stories</h1>
          <p className="mt-1 text-xs text-white/45">مستقلة عن القصص العامة، وتنتهي بعد 24 ساعة</p>
        </div>
      </header>

      <section className="mb-6 rounded-3xl border border-white/[0.08] bg-white/[0.025] p-4 sm:p-5">
        <div className="mb-4 flex items-center gap-2 text-sm font-semibold text-white/85"><Plus className="h-4 w-4 text-[var(--accent)]" /> نشر قصة</div>
        <p className="mb-3 text-xs leading-5 text-white/45">يمكنك اختيار أشخاص سبق أن كانت بينكم محادثة. المتابعة المتبادلة غير مطلوبة، ولا يستطيع غير المختارين مشاهدة القصة أو ملفها.</p>
        <label className="mb-3 block text-xs text-white/65">
          تعليق اختياري
          <input value={caption} onChange={(event) => setCaption(event.target.value)} maxLength={500} className="mt-2 h-10 w-full rounded-xl border border-white/10 bg-black/20 px-3 text-sm text-white outline-none focus:border-[var(--accent)]/40" />
        </label>
        <fieldset className="mb-4 max-h-48 space-y-1 overflow-y-auto rounded-xl border border-white/[0.07] p-2">
          <legend className="px-2 text-[10px] text-white/55">اختيار الجمهور — {contacts.length} أشخاص مؤهلين</legend>
          {contacts.length === 0 ? <p className="p-3 text-xs text-white/40">لا توجد محادثات سابقة بعد.</p> : contacts.map((contact) => (
            <label key={contact.user_id} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-white/[0.04]">
              <input type="checkbox" checked={selectedViewers.has(contact.user_id)} onChange={(event) => {
                setSelectedViewers((previous) => {
                  const next = new Set(previous);
                  if (event.target.checked) next.add(contact.user_id);
                  else next.delete(contact.user_id);
                  return next;
                });
              }} />
              <Avatar src={contact.avatar_url} name={contact.full_name || contact.username} size={26} />
              <span className="text-xs text-white/75">{contact.full_name || contact.username}</span>
              <span className="ms-auto text-[10px] text-white/35">@{contact.username}</span>
            </label>
          ))}
        </fieldset>
        <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm" className="hidden" onChange={(event) => void publishStory(event)} />
        <button type="button" onClick={() => fileInputRef.current?.click()} disabled={uploading} className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-xs font-bold text-[var(--accent-foreground)] disabled:opacity-50">
          {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} اختر وانشر
        </button>
      </section>

      {error && <p role="alert" className="mb-4 rounded-xl border border-[var(--error)]/20 bg-[var(--error)]/[0.05] p-3 text-xs text-[var(--error)]">{error}</p>}

      {loading ? <div className="grid min-h-40 place-items-center"><Loader2 className="h-5 w-5 animate-spin text-[var(--accent)]" /></div> : activeStories.length === 0 ? (
        <section className="rounded-3xl border border-white/[0.08] bg-white/[0.025] px-5 py-12 text-center">
          <CircleDot className="mx-auto h-8 w-8 text-white/20" />
          <p className="mt-3 text-sm font-semibold text-white/70">لا توجد Messenger Stories نشطة</p>
          <p className="mt-1 text-xs text-white/40">قصص هذه المساحة خاصة بجمهورها المختار ولا تختلط بقصص Feed.</p>
        </section>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {activeStories.map((story) => {
            const ownStory = story.owner_id === user?.id;
            const audience = audiences.get(story.id) ?? new Map<string, boolean>();
            return (
              <article key={story.id} className="overflow-hidden rounded-3xl border border-white/[0.08] bg-white/[0.025]">
                <header className="flex items-center gap-3 p-3">
                  <Avatar src={story.owner?.avatar_url} name={story.owner?.full_name || story.owner?.username || 'مستخدم'} size={34} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold">{story.owner?.full_name || story.owner?.username || 'مستخدم'}</p>
                    <p className="text-[9px] text-white/40">تنتهي {new Date(story.expires_at).toLocaleString()}</p>
                  </div>
                  {ownStory && <button type="button" onClick={() => void deleteStory(story)} aria-label="حذف القصة" className="grid h-8 w-8 place-items-center rounded-lg text-white/45 hover:bg-white/[0.05] hover:text-[var(--error)]"><Trash2 className="h-4 w-4" /></button>}
                </header>
                {story.media_type === 'video'
                  ? <video src={story.signed_url} controls playsInline preload="metadata" className="max-h-[480px] w-full bg-black object-contain" />
                  : <img src={story.signed_url} alt={story.caption || 'Messenger Story'} className="max-h-[480px] w-full bg-black object-contain" />}
                {story.caption && <p className="px-4 py-3 text-xs leading-5 text-white/75">{story.caption}</p>}
                {ownStory && (
                  <details className="border-t border-white/[0.08] p-3">
                    <summary className="cursor-pointer text-xs font-semibold text-[var(--accent)]">تعديل الجمهور</summary>
                    <div className="mt-3 max-h-48 space-y-1 overflow-y-auto">
                      {contacts.map((contact) => (
                        <label key={contact.user_id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-white/[0.04]">
                          <input type="checkbox" checked={audience.get(contact.user_id) ?? false} onChange={(event) => void changeAudience(story.id, contact.user_id, event.target.checked)} />
                          <span className="min-w-0 flex-1 truncate text-[11px] text-white/70">{contact.full_name || contact.username} <span className="text-white/35">@{contact.username}</span></span>
                        </label>
                      ))}
                    </div>
                  </details>
                )}
              </article>
            );
          })}
        </div>
      )}
    </main>
  );
}

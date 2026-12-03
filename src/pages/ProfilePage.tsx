import { useState, useEffect, useCallback } from 'react';
import { useLocation, useParams, useNavigate } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import SafetyActions from '@/components/SafetyActions';
import Handle from '@/components/Handle';
import { supabase } from '@/lib/supabase';
import { generateAiImage } from '@/lib/aiAssistant';
import { appFeatures } from '@/lib/appFeatures';
import { formatDisplayId } from '@/utils/format';
import { getStoredLanguage, translate, type TranslationKey } from '@/lib/i18n';

import {
  UserPlus,
  UserCheck,
  MessageSquare,
  Camera,
  Loader2,
  Edit3,
  X,
  Check,
  Grid,
  Settings,
  Music2,
  WandSparkles,
} from 'lucide-react';

interface ProfileData {
  id: string;
  username: string;
  full_name: string | null;
  avatar_url: string | null;
  cover_url?: string | null;
  bio: string | null;
  created_at?: string;
  display_id?: number | string | null;
}

const isUuid = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

interface PostData {
  id: string;
  image_url: string | null;
  video_url: string | null;
  media_urls: string[] | null;
  post_type: 'text' | 'image' | 'video' | 'reel' | 'audio' | null;
  caption: string | null;
  created_at: string;
}

interface ProfileBadge {
  id: string;
  label: string;
  className: string;
}

function createFallbackCover(): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = 1600;
  canvas.height = 600;
  const context = canvas.getContext('2d');
  if (!context) return Promise.reject(new Error('Canvas rendering is unavailable'));

  const gradient = context.createLinearGradient(0, 0, canvas.width, canvas.height);
  gradient.addColorStop(0, '#09051f');
  gradient.addColorStop(0.55, '#17113e');
  gradient.addColorStop(1, '#09090b');
  context.fillStyle = gradient;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = 'rgba(168, 85, 247, 0.22)';
  context.beginPath();
  context.ellipse(1180, 170, 390, 240, -0.3, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = 'rgba(59, 130, 246, 0.12)';
  context.fillRect(0, 420, 1600, 180);

  context.fillStyle = '#251653';
  for (let x = 40; x < 1600; x += 180) {
    const height = 110 + ((x * 37) % 260);
    context.fillRect(x, 600 - height, 110, height);
  }
  context.fillStyle = 'rgba(196, 181, 253, 0.16)';
  for (let x = 55; x < 1600; x += 180) {
    for (let y = 460; y < 590; y += 35) {
      context.fillRect(x, y, 8, 14);
    }
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Cover image could not be rendered'));
    }, 'image/png');
  });
}

export default function ProfilePage() {
  const { userId } = useParams<{ userId: string }>();
  const { session } = useAuth();
  const user = session?.user ?? null;
  const navigate = useNavigate();
  const location = useLocation();

  const routeIdentifier = userId?.trim().replace(/^@/, '') || user?.id;

  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [userPosts, setUserPosts] = useState<PostData[]>([]);
  const [profileBadges, setProfileBadges] = useState<ProfileBadge[]>([]);
  const [profileError, setProfileError] = useState<TranslationKey | null>(null);

  const [loading, setLoading] = useState(true);
  const targetUserId = profile?.id ?? (routeIdentifier && isUuid(routeIdentifier) ? routeIdentifier : undefined);
  const isOwnProfile = Boolean(user && (!userId || user.id === targetUserId));

  const [followersCount, setFollowersCount] = useState(0);
  const [followingCount, setFollowingCount] = useState(0);

  const [isFollowing, setIsFollowing] = useState(false);
  const [followLoading, setFollowLoading] = useState(false);

  const [isEditing, setIsEditing] = useState(false);

  const [fullName, setFullName] = useState('');
  const [bio, setBio] = useState('');

  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);
  const [generatingImage, setGeneratingImage] = useState<'cover' | null>(null);
  const t = (key: TranslationKey) => translate(getStoredLanguage(), key);

  // ============================================
  // تحميل معلومات البروفايل
  // ============================================

  const loadProfileData = useCallback(async () => {
    if (!routeIdentifier) {
      setProfileError('profileSignInRequired');
      setLoading(false);
      return;
    }

    setLoading(true);
    setProfileError(null);
    setProfile(null);
    setUserPosts([]);
    setProfileBadges([]);
    setFollowersCount(0);
    setFollowingCount(0);
    setIsFollowing(false);

    let profileLoaded = false;
    try {
      // Accept both /profile/<uuid> and /profile/<username> links.
      const profileQuery = supabase
        .from('profiles')
        .select('id, username, full_name, avatar_url, bio, display_id, created_at, cover_url');
      const { data: prof, error: profErr } = isUuid(routeIdentifier)
        ? await profileQuery.eq('id', routeIdentifier).maybeSingle()
        : await profileQuery.eq('username', routeIdentifier).maybeSingle();

      if (profErr) {
        throw profErr;
      }
      if (!prof) {
        setProfileError('profileNotFound');
        return;
      }

      const profileData: ProfileData = prof;
      const profileId = profileData.id;

      setProfile(profileData);
      setFullName(profileData.full_name || '');
      setBio(profileData.bio || '');
      profileLoaded = true;

      // جلب منشورات المستخدم
      const { data: posts, error: postsError } = await supabase
        .from('posts')
        .select('id, image_url, video_url, media_urls, post_type, caption, created_at')
        .eq('user_id', profileId)
        .order('created_at', { ascending: false });

      if (postsError) {
        throw postsError;
      }

      const loadedPosts = (posts ?? []) as PostData[];
      setUserPosts(loadedPosts);

      const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const recentPosts = loadedPosts.filter((post) => Date.parse(post.created_at) >= Date.parse(weekAgo)).length;
      const nextBadges: ProfileBadge[] = [];
      if (loadedPosts.length >= 5) nextBadges.push({ id: 'creator', label: 'صانع محتوى', className: 'border-[var(--accent)]/20 bg-[var(--accent)]/10 text-[var(--accent)]' });
      if (recentPosts >= 3) nextBadges.push({ id: 'active', label: 'نشيط هذا الأسبوع', className: 'border-emerald-300/20 bg-emerald-300/10 text-emerald-200' });
      setProfileBadges(nextBadges);

      // عدد المتابعين
      const {
        count: followersCountResult,
        error: followersError,
      } = await supabase
        .from('follows')
        .select('*', {
          count: 'exact',
          head: true,
        })
        .eq('following_id', profileId);

      if (followersError) {
        throw followersError;
      }

      setFollowersCount(followersCountResult || 0);

      // عدد الذين يتابعهم المستخدم
      const {
        count: followingCountResult,
        error: followingError,
      } = await supabase
        .from('follows')
        .select('*', {
          count: 'exact',
          head: true,
        })
        .eq('follower_id', profileId);

      if (followingError) {
        throw followingError;
      }

      setFollowingCount(followingCountResult || 0);

      // واش المستخدم الحالي متابع هاد الشخص؟
      if (user && user.id !== profileId) {
        const {
          data: followingData,
          error: followingCheckError,
        } = await supabase
          .from('follows')
          .select('id')
          .eq('follower_id', user.id)
          .eq('following_id', profileId)
          .maybeSingle();

        if (followingCheckError) {
          throw followingCheckError;
        }

        setIsFollowing(Boolean(followingData));
      } else {
        setIsFollowing(false);
      }
    } catch (error) {
      if (profileLoaded) {
        // Related tables can fail independently; keep the profile itself visible.
        console.error('Profile loaded, but related profile data failed:', error);
        setProfileError('profileLoadError');
      } else {
        console.error('Error loading profile:', error);
        setProfileError('profileLoadError');
      }
    } finally {
      setLoading(false);
    }
  }, [routeIdentifier, user]);

  useEffect(() => {
    if (!user?.id || !targetUserId || isOwnProfile) return;

    void supabase.from('profile_views').insert({
      profile_id: targetUserId,
      viewer_id: user.id,
    }).then(({ error }) => {
      if (error) console.error('Profile view could not be recorded:', error);
    });
  }, [isOwnProfile, targetUserId, user?.id]);

  useEffect(() => {
    void loadProfileData();
  }, [loadProfileData]);

  // ============================================
  // تسجيل الخروج
  // ============================================

  // ============================================
  // Follow / Unfollow
  // ============================================

  async function handleToggleFollow() {
    if (
      !user ||
      !targetUserId ||
      isOwnProfile ||
      followLoading
    ) {
      return;
    }

    setFollowLoading(true);

    try {
      if (isFollowing) {
        const { error } = await supabase
          .from('follows')
          .delete()
          .eq('follower_id', user.id)
          .eq('following_id', targetUserId);

        if (error) {
          throw error;
        }

        setIsFollowing(false);

        setFollowersCount((previousCount) =>
          Math.max(0, previousCount - 1)
        );
      } else {
        const { error } = await supabase
          .from('follows')
          .insert({
            follower_id: user.id,
            following_id: targetUserId,
          });

        if (error) {
          throw error;
        }

        setIsFollowing(true);

        setFollowersCount(
          (previousCount) => previousCount + 1
        );
      }
    } catch (error) {
      console.error('Error toggling follow:', error);
    } finally {
      setFollowLoading(false);
    }
  }

  // ============================================
  // تغيير صورة البروفايل
  // ============================================

  async function handleAvatarUpload(
    event: React.ChangeEvent<HTMLInputElement>
  ) {
    const file = event.target.files?.[0];

    if (!file || !user) {
      return;
    }

    setUploadingAvatar(true);

    try {
      const fileExtension =
        file.name.split('.').pop() || 'jpg';

      const fileName =
        `${user.id}/${user.id}_avatar.${fileExtension}`;

      const { error: uploadError } =
        await supabase.storage
          .from('avatars')
          .upload(fileName, file, {
            cacheControl: '3600',
            upsert: true,
          });

      if (uploadError) {
        throw uploadError;
      }

      const { data: publicUrlData } =
        supabase.storage
          .from('avatars')
          .getPublicUrl(fileName);

      const avatarUrl =
        publicUrlData.publicUrl;

      const { error: updateError } =
        await supabase
          .from('profiles')
          .update({
            avatar_url: avatarUrl,
            avatar_type: 'uploaded',
            avatar_emoji: null,
          })
          .eq('id', user.id);

      if (updateError) {
        throw updateError;
      }

      setProfile((previousProfile) =>
        previousProfile
          ? {
              ...previousProfile,
              avatar_url: avatarUrl,
            }
          : null
      );
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'حدث خطأ غير معروف';

      alert(
        'خطأ في تحميل الصورة: ' + message
      );
    } finally {
      setUploadingAvatar(false);
    }
  }

  async function handleGenerateProfileImage() {
    if (!user || !isOwnProfile || generatingImage) return;
    setGeneratingImage('cover');

    try {
      const prompt = 'Create a premium 16:9 cyberpunk night city profile cover, deep black and indigo, purple neon skyline, subtle blue reflections, no text or logos.';
      let imageBlob: Blob;
      try {
        const base64 = await generateAiImage(prompt);
        if (!base64) throw new Error('Image service returned an empty image');
        const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
        imageBlob = new Blob([bytes], { type: 'image/png' });
      } catch (error) {
        console.error('AI cover generation is unavailable; using a local branded design:', error);
        imageBlob = await createFallbackCover();
      }

      const filePath = `${user.id}/generated-cover-${Date.now()}.png`;
      const { error: uploadError } = await supabase.storage
        .from('avatars')
        .upload(filePath, imageBlob, {
          cacheControl: '3600',
          contentType: 'image/png',
          upsert: false,
        });
      if (uploadError) throw uploadError;

      const { data } = supabase.storage.from('avatars').getPublicUrl(filePath);
      const url = data.publicUrl;
      const { error: updateError } = await supabase.from('profiles').update({ cover_url: url }).eq('id', user.id);
      if (updateError) throw updateError;

      setProfile((current) => current ? { ...current, cover_url: url } : current);
    } catch (error) {
      console.error('Profile cover image could not be saved:', error);
      alert('تعذر حفظ الغلاف. جرّب رفع صورة من جهازك.');
    } finally {
      setGeneratingImage(null);
    }
  }

  async function handleCoverUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !user || !isOwnProfile || uploadingCover) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) {
      alert('اختار صورة JPG أو PNG أو WebP وحجمها أقل من 5 ميغابايت.');
      return;
    }

    setUploadingCover(true);
    try {
      const extension = file.name.split('.').pop()?.toLowerCase() || 'jpg';
      const filePath = `${user.id}/cover-${Date.now()}.${extension}`;
      const { error: uploadError } = await supabase.storage.from('avatars').upload(filePath, file, {
        cacheControl: '3600',
        contentType: file.type,
        upsert: false,
      });
      if (uploadError) throw uploadError;

      const { data } = supabase.storage.from('avatars').getPublicUrl(filePath);
      const { error: updateError } = await supabase.from('profiles').update({ cover_url: data.publicUrl }).eq('id', user.id);
      if (updateError) throw updateError;
      setProfile((current) => current ? { ...current, cover_url: data.publicUrl } : current);
    } catch (error) {
      console.error('Profile cover upload failed:', error);
      alert('تعذر رفع الغلاف. تحقق من اتصالك وحاول مرة أخرى.');
    } finally {
      setUploadingCover(false);
    }
  }

  // ============================================
  // تعديل البروفايل
  // ============================================

  async function handleUpdateProfile() {
    if (!user) {
      return;
    }

    try {
      const newFullName =
        fullName.trim();

      const newBio =
        bio.trim();

      const { error } =
        await supabase
          .from('profiles')
          .update({
            full_name:
              newFullName || null,

            bio:
              newBio || null,
          })
          .eq('id', user.id);

      if (error) {
        throw error;
      }

      setProfile((previousProfile) =>
        previousProfile
          ? {
              ...previousProfile,

              full_name:
                newFullName || null,

              bio:
                newBio || null,
            }
          : null
      );

      setFullName(newFullName);
      setBio(newBio);

      setIsEditing(false);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'حدث خطأ غير معروف';

      alert(
        'خطأ أثناء التحديث: ' + message
      );
    }
  }

  // ============================================
  // Loading
  // ============================================

  if (loading) {
    return (
      <div className="mx-auto min-h-[60vh] w-full max-w-5xl space-y-5 px-[var(--page-gutter)] py-5" dir={getStoredLanguage() === 'ar' ? 'rtl' : 'ltr'} role="status" aria-label={t('profileLoading')} aria-live="polite">
        <div className="skeleton h-32 rounded-2xl" />
        <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
          <div className="flex items-center gap-4">
            <div className="skeleton h-20 w-20 shrink-0 rounded-full" />
            <div className="flex-1 space-y-3">
              <div className="skeleton h-4 w-2/5 rounded" />
              <div className="skeleton h-3 w-1/3 rounded" />
            </div>
          </div>
          <div className="mt-6 space-y-3">
            <div className="skeleton h-3 w-full rounded" />
            <div className="skeleton h-3 w-4/5 rounded" />
          </div>
          <div className="mt-6 grid grid-cols-3 gap-3">
            <div className="skeleton h-16 rounded-xl" />
            <div className="skeleton h-16 rounded-xl" />
            <div className="skeleton h-16 rounded-xl" />
          </div>
        </div>
      </div>
    );
  }

  // ============================================
  // Profile غير موجود
  // ============================================

  if (!profile) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-4 text-center text-stone-200" dir={getStoredLanguage() === 'ar' ? 'rtl' : 'ltr'}>
        <div className="max-w-md rounded-2xl border border-stone-100/10 bg-stone-100/[0.04] p-6 shadow-2xl shadow-black/20">
          <p className="text-sm leading-7 text-stone-200/75">{t(profileError ?? 'profileNotFound')}</p>
          {profileError && profileError !== 'profileSignInRequired' && (
            <button type="button" onClick={() => void loadProfileData()} className="mt-4 rounded-full border border-stone-100/15 bg-stone-100/[0.08] px-5 py-2.5 text-xs font-semibold text-stone-50 transition hover:bg-stone-100/[0.14] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-stone-100/50">
              {t('retry')}
            </button>
          )}
        </div>
      </div>
    );
  }

  // ============================================
  // الصفحة
  // ============================================

  return (
    <div
      className="
        w-full
        max-w-5xl
        mx-auto
        px-[var(--page-gutter)]
        py-5
        pb-6
        text-white
        space-y-5
      "
    >
      {profileError && (
        <div role="alert" className="rounded-xl border border-[var(--error)]/20 bg-[var(--error)]/[0.06] p-4 text-sm text-[var(--error)]">
          <p>{t(profileError)}</p>
          <button type="button" onClick={() => void loadProfileData()} className="mt-3 rounded-lg border border-[var(--error)]/20 px-3 py-2 text-xs font-semibold transition hover:bg-[var(--error)]/10">
            {t('retry')}
          </button>
        </div>
      )}

      {/* ======================================
          Header
      ====================================== */}

      <div
        className="
          flex
          items-center
          justify-between
          mb-2
        "
      >
        <h1 className="text-lg font-bold">
          الملف الشخصي
        </h1>

        {isOwnProfile ? (
          <button
            onClick={() => navigate('/settings')}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-white/5 border border-white/10 text-white hover:bg-white/10 transition-colors"
          >
            <Settings className="w-4 h-4" />

            <span className="text-xs font-bold">
              الإعدادات
            </span>
          </button>
        ) : (
          <SafetyActions
            targetUserId={profile?.id ?? targetUserId ?? ''}
            onBlocked={() => {
              if (user) {
                try {
                  localStorage.removeItem(`ds-feed-v1:${user.id}`);
                } catch (error) {
                  console.warn('Could not clear cached feed data:', error);
                }
              }
              window.location.replace('/feed');
            }}
          />
        )}
      </div>

      {/* ======================================
          Profile Card
      ====================================== */}

      <div
        className="rounded-[var(--radius-card)] border border-purple-500/20 bg-white/[0.04] p-3 shadow-[0_18px_48px_rgba(0,0,0,.32)] backdrop-blur-md sm:p-5"
      >

        <div
          className="relative mb-5 flex h-36 items-end overflow-hidden rounded-2xl border border-purple-500/25 bg-[linear-gradient(135deg,#09051f_0%,#1e164e_55%,#09090b_100%)] bg-cover bg-center p-2.5 shadow-[inset_0_-70px_90px_rgba(76,29,149,.22)] sm:h-48 sm:p-3 lg:h-56"
          style={profile.cover_url ? { backgroundImage: `linear-gradient(0deg, rgba(0,0,0,.7), transparent), url(${profile.cover_url})` } : undefined}
        >
          {!profile.cover_url && (
            <>
              <span aria-hidden="true" className="absolute inset-0 bg-[radial-gradient(circle_at_75%_20%,rgba(168,85,247,.28),transparent_28%),linear-gradient(145deg,transparent_35%,rgba(59,130,246,.12)_36%,transparent_37%)]" />
              <span aria-hidden="true" className="absolute bottom-0 left-0 right-0 h-16 bg-[linear-gradient(90deg,transparent,rgba(139,92,246,.18),transparent)] blur-sm" />
            </>
          )}
          <span className="relative text-[10px] font-medium text-white/65">غلاف الملف الشخصي</span>
          {isOwnProfile && (
            <div className="mr-auto flex flex-wrap items-center justify-end gap-1.5 sm:gap-2">
              {appFeatures.creatorTools && (
                <button
                  type="button"
                  onClick={() => void handleGenerateProfileImage()}
                  disabled={generatingImage !== null || uploadingCover}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-black/45 px-2.5 py-1.5 text-[10px] font-medium text-white transition hover:bg-black/65 disabled:opacity-50"
                >
                  {generatingImage === 'cover' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <WandSparkles className="h-3.5 w-3.5" />}
                  توليد غلاف
                </button>
              )}
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-black/45 px-2.5 py-1.5 text-[10px] font-medium text-white transition hover:bg-black/65">
                {uploadingCover ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Camera className="h-3.5 w-3.5" />}
                رفع صورة
                <input type="file" accept="image/*" onChange={(event) => void handleCoverUpload(event)} className="sr-only" />
              </label>
            </div>
          )}
        </div>

        {/* معلومات المستخدم */}

        <div className="flex min-w-0 items-start gap-3 sm:items-center sm:gap-4">

          {/* Avatar */}

          <div className="relative">

            <div
              className="
                h-[76px]
                w-[76px]
                rounded-full
                bg-[linear-gradient(135deg,#a855f7,#6366f1)]
                p-[3px]
                flex
                items-center
                justify-center
                font-bold
                text-2xl
                overflow-hidden
                shadow-[0_0_34px_rgba(139,92,246,.38)]
              "
            >
              <span className="h-full w-full overflow-hidden rounded-full border-2 border-[#09090b] bg-[#15121f]">
                {profile.avatar_url ? (
                  <img
                    src={profile.avatar_url}
                    alt="Avatar"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="grid h-full w-full place-items-center text-white">
                    {profile.username.charAt(0).toUpperCase()}
                  </span>
                )}
              </span>
            </div>

            {/* تغيير الصورة */}

            {isOwnProfile && (
              <label
                className="
                  absolute
                  bottom-0
                  right-0
                  bg-[var(--accent)]
                  hover:brightness-110
                  p-1.5
                  rounded-full
                  cursor-pointer
                  shadow-lg
                "
              >
                {uploadingAvatar ? (
                  <Loader2
                    className="
                      w-3.5
                      h-3.5
                      animate-spin
                      text-white
                    "
                  />
                ) : (
                  <Camera
                    className="
                      w-3.5
                      h-3.5
                      text-white
                    "
                  />
                )}

                <input
                  type="file"
                  accept="image/*"
                  onChange={handleAvatarUpload}
                  className="hidden"
                />
              </label>
            )}
            {isOwnProfile && (
              <button
                type="button"
                onClick={() => navigate('/avatar')}
                disabled={uploadingAvatar}
                title="توليد صورة بروفايل بالذكاء الاصطناعي"
                aria-label="توليد صورة بروفايل بالذكاء الاصطناعي"
                className="absolute bottom-0 left-0 grid h-7 w-7 place-items-center rounded-full border border-white/20 bg-[var(--accent)] text-[var(--accent-foreground)] shadow-lg disabled:opacity-50"
              >
                <WandSparkles className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* الاسم */}

          <div className="min-w-0 flex-1">

            <div className="flex min-w-0 items-center gap-2">

              <h1
                className="
                  text-base
                  font-bold
                  text-white
                  min-w-0 flex-1 truncate
                "
              >
                {profile.full_name ||
                  profile.username}
              </h1>

              <span
                className="
                  bg-[var(--accent)]/10
                  text-[var(--accent)]
                  text-[10px]
                  px-2
                  py-0.5
                  min-w-0 max-w-[42%] truncate rounded-full
                  font-mono
                "
              >
                {(typeof profile.display_id === 'string' && profile.display_id.trim()
                  ? profile.display_id.trim()
                  : formatDisplayId(typeof profile.display_id === 'number' ? profile.display_id : null)) || <Handle username={profile.username} />}
              </span>

            </div>

            <p
              className="
                text-xs
                text-neutral-400
              "
            >
              <Handle username={profile.username} />
            </p>

            {profile.bio && (
              <p
                className="
                  text-xs
                  text-neutral-300
                  mt-2
                  break-words leading-relaxed
                "
              >
                {profile.bio}
              </p>
            )}

            {profileBadges.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {profileBadges.map((badge) => (
                  <span key={badge.id} className={`rounded-full border px-2 py-1 text-[9px] font-semibold ${badge.className}`}>
                    {badge.label}
                  </span>
                ))}
              </div>
            )}

          </div>
        </div>

        {/* ==================================
            Stats
        ================================== */}

        <div
          className="
            grid
            grid-cols-3
            gap-2
            mt-5
            pt-4
            border-t
            border-purple-500/15
            text-center
          "
        >

          <div>
            <span
              className="
                block
                text-sm
                font-bold
                text-white
              "
            >
              {userPosts.length}
            </span>

            <span
              className="
                text-[10px]
                text-neutral-400
              "
            >
              منشورات
            </span>
          </div>

          <div>
            <span
              className="
                block
                text-sm
                font-bold
                text-white
              "
            >
              {followersCount}
            </span>

            <span
              className="
                text-[10px]
                text-neutral-400
              "
            >
              متابعون
            </span>
          </div>

          <div>
            <span
              className="
                block
                text-sm
                font-bold
                text-white
              "
            >
              {followingCount}
            </span>

            <span
              className="
                text-[10px]
                text-neutral-400
              "
            >
              متابَعون
            </span>
          </div>

        </div>

        {/* ==================================
            Buttons
        ================================== */}

        <div
          className="mt-4 flex flex-wrap gap-2"
        >

          {isOwnProfile ? (
            <button
              onClick={() =>
                setIsEditing(
                  (previous) => !previous
                )
              }
              className="
                min-h-11 flex-1
                bg-neutral-800
                hover:bg-neutral-700
                py-2.5
                rounded-xl
                text-xs
                font-semibold
                flex
                items-center
                justify-center
                gap-2
                border
                border-white/10
              "
            >
              <Edit3
                className="
                  w-4
                  h-4
                  text-[var(--accent)]
                "
              />

              تعديل الملف الشخصي
            </button>
          ) : (
            <>
              <button
                onClick={() =>
                  void handleToggleFollow()
                }
                disabled={followLoading}
                className={`
                  min-h-11 flex-1
                  py-2.5
                  rounded-xl
                  text-xs
                  font-semibold
                  flex
                  items-center
                  justify-center
                  gap-2
                  transition-all

                  ${
                    isFollowing
                      ? `
                        bg-neutral-800
                        text-neutral-300
                        border
                        border-white/10
                      `
                      : `
                        bg-[var(--accent)]
                        hover:brightness-110
                        text-white
                      `
                  }
                `}
              >

                {followLoading ? (
                  <Loader2
                    className="
                      w-4
                      h-4
                      animate-spin
                    "
                  />
                ) : isFollowing ? (
                  <>
                    <UserCheck
                      className="
                        w-4
                        h-4
                        text-[var(--accent)]
                      "
                    />

                    مُتابع
                  </>
                ) : (
                  <>
                    <UserPlus
                      className="w-4 h-4"
                    />

                    متابعة
                  </>
                )}

              </button>

              <button
                onClick={() =>
                  navigate(
                    `/chat/${targetUserId}`,
                    { state: { messengerReturnTo: `${location.pathname}${location.search}` } }
                  )
                }
                className="
                  min-h-11
                  bg-neutral-800
                  hover:bg-neutral-700
                  flex-1 px-3 sm:flex-none sm:px-4
                  py-2.5
                  rounded-xl
                  text-xs
                  font-semibold
                  flex
                  items-center
                  justify-center
                  gap-1.5
                  border
                  border-white/10
                "
              >
                <MessageSquare
                  className="
                    w-4
                    h-4
                    text-[var(--accent)]
                  "
                />

                رسالة
              </button>
            </>
          )}

        </div>
      </div>

      {/* ======================================
          Edit Profile
      ====================================== */}

      {isEditing && isOwnProfile && (
        <div
          className="
            bg-neutral-900
            border
            border-white/10
            rounded-2xl
            p-4
            space-y-4
          "
        >

          <div
            className="
              flex
              justify-between
              items-center
              pb-2
              border-b
              border-white/10
            "
          >
            <span
              className="
                text-xs
                font-bold
                text-white
              "
            >
              تعديل المعلومات
            </span>

            <button
              onClick={() =>
                setIsEditing(false)
              }
              className="
                text-neutral-400
                hover:text-white
              "
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* الاسم */}

          <div className="space-y-2">

            <label
              className="
                text-[10px]
                text-neutral-400
                block
              "
            >
              الاسم الكامل
            </label>

            <input
              type="text"
              value={fullName}
              onChange={(event) =>
                setFullName(
                  event.target.value
                )
              }
              className="
                w-full
                bg-neutral-950
                border
                border-white/10
                rounded-xl
                px-3
                py-2.5
                text-xs
                text-white
                focus:outline-none
                focus:border-[var(--accent)]
              "
            />

          </div>

          {/* Bio */}

          <div className="space-y-2">

            <label
              className="
                text-[10px]
                text-neutral-400
                block
              "
            >
              السيرة الذاتية
            </label>

            <textarea
              value={bio}
              onChange={(event) =>
                setBio(
                  event.target.value
                )
              }
              className="
                w-full
                bg-neutral-950
                border
                border-white/10
                rounded-xl
                px-3
                py-2.5
                text-xs
                text-white
                focus:outline-none
                focus:border-[var(--accent)]
                resize-none
                h-24
              "
            />

          </div>

          {/* Save */}

          <button
            onClick={() =>
              void handleUpdateProfile()
            }
            className="
              w-full
              bg-[var(--accent)]
              hover:brightness-110
              py-2.5
              rounded-xl
              text-xs
              font-bold
              flex
              items-center
              justify-center
              gap-2
              text-white
            "
          >
            <Check className="w-4 h-4" />

            حفظ التغييرات
          </button>

        </div>
      )}

      {/* ======================================
          Posts
      ====================================== */}

      <div
        className="
          bg-neutral-900
          border
          border-white/10
          rounded-2xl
          overflow-hidden
        "
      >

        <div
          className="
            flex
            items-center
            gap-2
            px-4
            py-3
            border-b
            border-white/10
          "
        >
          <Grid
            className="
              w-4
              h-4
              text-[var(--accent)]
            "
          />

          <span
            className="
              text-xs
              font-bold
              text-white
            "
          >
            المنشورات
          </span>
        </div>

        {userPosts.length === 0 ? (
          <div
            className="
              py-16
              text-center
              text-neutral-500
            "
          >
            <Grid
              className="
                w-8
                h-8
                mx-auto
                mb-3
                opacity-40
              "
            />

            <p className="text-xs">
              لا توجد منشورات بعد
            </p>
          </div>
        ) : (
          <div
            className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 lg:grid-cols-4"
          >
            {userPosts.map((post) => (
              <div
                key={post.id}
                className="relative aspect-square overflow-hidden rounded-xl border border-white/[0.06] bg-neutral-950"
              >
                {post.media_urls?.[0] && post.post_type === 'audio' ? (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-gradient-to-br from-emerald-950 to-neutral-950 p-3">
                    <Music2 className="h-8 w-8 text-[var(--accent)]" />
                    <audio src={post.media_urls[0]} controls className="w-full" />
                  </div>
                ) : post.video_url ? (
                  <video
                    src={post.video_url}
                    controls
                    playsInline
                    preload="metadata"
                    className="h-full w-full object-cover"
                  />
                ) : (post.media_urls?.[0] || post.image_url) ? (
                  <img
                    src={post.media_urls?.[0] || post.image_url || undefined}
                    alt={
                      post.caption ||
                      'Post'
                    }
                    className="
                      w-full
                      h-full
                      object-cover
                    "
                    loading="lazy"
                  />
                ) : (
                  <div
                    className="
                      w-full
                      h-full
                      flex
                      items-center
                      justify-center
                      p-4
                      text-center
                      text-neutral-400
                      text-xs
                    "
                  >
                    {post.caption ||
                      'منشور'}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

      </div>

    </div>
  );
}

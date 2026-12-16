import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Compass, Loader2, RefreshCw, Users } from 'lucide-react';
import Avatar from '@/components/Avatar';
import Handle from '@/components/Handle';
import { supabase } from '@/lib/supabase';
import { getStoredLanguage } from '@/lib/i18n';

interface FollowProfile {
  id: string;
  username: string;
  full_name: string | null;
  avatar_url: string | null;
  avatar_type: 'uploaded' | 'generated' | 'emoji' | null;
  avatar_emoji: string | null;
}

interface FollowOwner {
  id: string;
  username: string;
  full_name: string | null;
}

interface ProfileFollowListPageProps {
  type: 'followers' | 'following';
}

const isUuid = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export default function ProfileFollowListPage({ type }: ProfileFollowListPageProps) {
  const { userId = '' } = useParams<{ userId: string }>();
  const navigate = useNavigate();
  const language = getStoredLanguage();
  const isArabic = language === 'ar';
  const [owner, setOwner] = useState<FollowOwner | null>(null);
  const [people, setPeople] = useState<FollowProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retryKey, setRetryKey] = useState(0);

  const loadList = useCallback(async (): Promise<{ owner: FollowOwner; people: FollowProfile[] }> => {
    if (!userId) throw new Error('Profile route is missing its user identifier.');

    const profileQuery = supabase.from('profiles').select('id, username, full_name');
    const { data: profile, error: profileError } = isUuid(userId)
      ? await profileQuery.eq('id', userId).maybeSingle()
      : await profileQuery.eq('username', userId.replace(/^@/, '')).maybeSingle();
    if (profileError) throw profileError;
    if (!profile) throw new Error('Profile was not found.');
    let profileIds: string[];
    if (type === 'followers') {
      const { data, error: followsError } = await supabase
        .from('follows')
        .select('follower_id')
        .eq('following_id', profile.id);
      if (followsError) throw followsError;
      profileIds = (data ?? []).map((follow) => follow.follower_id);
    } else {
      const { data, error: followsError } = await supabase
        .from('follows')
        .select('following_id')
        .eq('follower_id', profile.id);
      if (followsError) throw followsError;
      profileIds = (data ?? []).map((follow) => follow.following_id);
    }

    if (profileIds.length === 0) {
      return { owner: profile, people: [] };
    }

    const { data, error: peopleError } = await supabase
      .from('profiles')
      .select('id, username, full_name, avatar_url, avatar_type, avatar_emoji')
      .in('id', profileIds);
    if (peopleError) throw peopleError;

    const profilesById = new Map((data ?? []).map((person) => [person.id, person]));
    const people = profileIds.flatMap((id) => {
      const person = profilesById.get(id);
      return person ? [person] : [];
    });
    return { owner: profile, people };
  }, [type, userId]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setOwner(null);
    setPeople([]);

    void loadList()
      .then(({ owner: loadedOwner, people: loadedPeople }) => {
        if (!active) return;
        setOwner(loadedOwner);
        setPeople(loadedPeople);
      })
      .catch((cause: unknown) => {
        console.error(`Profile ${type} list could not be loaded:`, cause);
        if (active) setError(isArabic ? 'تعذر تحميل القائمة. تحقق من الاتصال ثم أعد المحاولة.' : 'The list could not be loaded. Check your connection and try again.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => { active = false; };
  }, [isArabic, loadList, retryKey, type]);

  const title = type === 'followers'
    ? (isArabic ? 'المتابعون' : language === 'fr' ? 'Abonnés' : 'Followers')
    : (isArabic ? 'المتابَعون' : language === 'fr' ? 'Abonnements' : 'Following');
  const emptyMessage = type === 'followers'
    ? (isArabic ? 'ما كاين حتى متابع دابا.' : language === 'fr' ? 'Aucun abonné pour le moment.' : 'No followers yet.')
    : (isArabic ? 'ما كتتابع حتى واحد دابا.' : language === 'fr' ? 'Aucun abonnement pour le moment.' : 'Not following anyone yet.');

  return (
    <main dir={isArabic ? 'rtl' : 'ltr'} className="mx-auto min-h-[calc(100dvh_-_var(--desktop-header-height))] w-full max-w-2xl px-[var(--page-gutter)] pb-8 pt-[calc(env(safe-area-inset-top)+1.5rem)] text-white">
      <header className="mb-5 flex items-center gap-3">
        <button
          type="button"
          onClick={() => owner ? navigate(`/profile/${owner.id}`) : navigate('/feed')}
          aria-label={isArabic ? 'العودة إلى الملف الشخصي' : 'Back to profile'}
          className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-white/10 bg-white/[0.03] text-white/75 transition hover:border-gold-500/30 hover:text-gold-300"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-bold">{title}</h1>
          {owner && <p className="truncate text-xs text-white/45">{owner.full_name || `@${owner.username}`}</p>}
        </div>
        <span className="rounded-full border border-gold-500/20 bg-gold-500/[0.06] px-3 py-1 text-xs font-semibold text-gold-300">{people.length}</span>
      </header>

      <section aria-label={title} className="overflow-hidden rounded-2xl border border-gold-500/15 bg-black/30">
        {loading ? (
          <div className="flex min-h-52 items-center justify-center" role="status" aria-label={isArabic ? 'جارٍ التحميل' : 'Loading'}>
            <Loader2 className="h-6 w-6 animate-spin text-gold-400" />
          </div>
        ) : error ? (
          <div className="flex min-h-52 flex-col items-center justify-center px-6 text-center">
            <p role="alert" className="text-sm text-white/65">{error}</p>
            <button type="button" onClick={() => setRetryKey((key) => key + 1)} className="mt-4 inline-flex items-center gap-2 rounded-xl border border-gold-500/25 px-4 py-2 text-xs font-semibold text-gold-300 hover:bg-gold-500/10">
              <RefreshCw className="h-3.5 w-3.5" /> {isArabic ? 'إعادة المحاولة' : language === 'fr' ? 'Réessayer' : 'Retry'}
            </button>
          </div>
        ) : people.length === 0 ? (
          <div className="flex min-h-52 flex-col items-center justify-center px-6 text-center">
            <Users className="mb-3 h-8 w-8 text-gold-400/60" aria-hidden="true" />
            <p className="text-sm text-white/60">{emptyMessage}</p>
            <button type="button" onClick={() => navigate('/discover')} className="mt-4 inline-flex items-center gap-2 rounded-xl border border-gold-500/25 px-4 py-2 text-xs font-semibold text-gold-300 transition hover:bg-gold-500/10">
              <Compass className="h-4 w-4" /> {isArabic ? 'تعرّف على الأصدقاء' : language === 'fr' ? 'Découvrir des amis' : 'Discover friends'}
            </button>
          </div>
        ) : (
          <ul className="divide-y divide-white/[0.06]">
            {people.map((person) => (
              <li key={person.id}>
                <button
                  type="button"
                  onClick={() => navigate(`/profile/${person.id}`)}
                  className="flex min-h-[68px] w-full items-center gap-3 px-4 py-3 text-start transition hover:bg-white/[0.04]"
                >
                  <Avatar src={person.avatar_url} name={person.full_name ?? person.username} type={person.avatar_type} emoji={person.avatar_emoji} size={42} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-white">{person.full_name || person.username}</span>
                    <span className="block truncate text-xs text-white/45"><Handle username={person.username} /></span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

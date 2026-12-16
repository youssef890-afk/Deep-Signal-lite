import { motion } from 'framer-motion';
import { useLocation, useNavigate } from 'react-router-dom';
import { Home, Search, Sparkles, UserRound, Video, Volume2 } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import Avatar from '@/components/Avatar';
import { mobileNavigationRoutes } from '@/lib/messengerNavigation';
import { appFeatures } from '@/lib/appFeatures';

export default function MobileNav() {
  const { profile } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const isHome = location.pathname === mobileNavigationRoutes.home;
  const isReels = location.pathname === mobileNavigationRoutes.reels;
  const isRooms = location.pathname === mobileNavigationRoutes.rooms || location.pathname.startsWith(`${mobileNavigationRoutes.rooms}/`);
  const isSearch = location.pathname === mobileNavigationRoutes.search;
  const isAi = location.pathname === mobileNavigationRoutes.ai || location.pathname.startsWith(`${mobileNavigationRoutes.ai}/`);
  const isProfile = location.pathname === '/profile' || location.pathname.startsWith('/profile/');
  const activeClass = (active: boolean) => `relative flex min-w-0 flex-1 flex-col items-center justify-center gap-1 px-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-gold-400 ${active ? 'text-gold-400' : 'text-white/85 hover:text-white'}`;

  return (
    <nav
      aria-label="التنقل الرئيسي"
      className="fixed inset-x-0 bottom-0 z-40 h-[calc(var(--mobile-nav-height)+env(safe-area-inset-bottom))] border-t border-white/10 bg-black/70 pb-[env(safe-area-inset-bottom)] shadow-[0_-12px_40px_rgba(0,0,0,.4)] backdrop-blur-xl lg:hidden"
      dir="ltr"
    >
      <div className="mx-auto grid h-[var(--mobile-nav-height)] max-w-2xl grid-cols-6 items-stretch px-1 sm:px-3">
        <motion.button type="button" onClick={() => navigate(mobileNavigationRoutes.home)} whileTap={{ scale: 0.94 }} aria-label="الرئيسية" aria-current={isHome ? 'page' : undefined} className={activeClass(isHome)}>
          <Home className="h-5 w-5" aria-hidden="true" />
          <span dir="auto" className="max-w-full truncate text-[10px] font-medium max-[380px]:sr-only">الرئيسية</span>
          {isHome && <span className="absolute inset-x-[32%] top-0 h-0.5 rounded-full bg-current" />}
        </motion.button>

        <motion.button type="button" onClick={() => navigate(profile?.id ? `/profile/${profile.id}` : '/profile')} whileTap={{ scale: 0.94 }} aria-label="الملف الشخصي" aria-current={isProfile ? 'page' : undefined} className={activeClass(isProfile)}>
          {profile ? <Avatar src={profile.avatar_url} name={profile.full_name ?? profile.username} type={profile.avatar_type} emoji={profile.avatar_emoji} size={24} /> : <UserRound className="h-5 w-5" aria-hidden="true" />}
          <span dir="auto" className="max-w-full truncate text-[10px] font-medium max-[380px]:sr-only">ملفي</span>
          {isProfile && <span className="absolute inset-x-[32%] top-0 h-0.5 rounded-full bg-current" />}
        </motion.button>

        <motion.button type="button" onClick={() => navigate(mobileNavigationRoutes.reels)} whileTap={{ scale: 0.94 }} aria-label="ريلز" aria-current={isReels ? 'page' : undefined} className={activeClass(isReels)}>
          <Video className="h-5 w-5" aria-hidden="true" />
          <span dir="auto" className="max-w-full truncate text-[10px] font-medium max-[380px]:sr-only">ريلز</span>
          {isReels && <span className="absolute inset-x-[32%] top-0 h-0.5 rounded-full bg-current" />}
        </motion.button>

          {appFeatures.jokalAI && (
            <motion.button
              type="button"
              onClick={() => navigate(mobileNavigationRoutes.ai)}
              whileTap={{ scale: 0.94 }}
              aria-label="Jokal AI"
              aria-current={isAi ? 'page' : undefined}
              className={`${activeClass(isAi)} gap-0.5`}
            >
              <span className={`grid h-10 w-10 place-items-center rounded-2xl border transition-colors ${isAi ? 'border-gold-300/50 bg-gradient-to-br from-gold-300/25 to-gold-600/15 text-gold-200 shadow-[0_0_20px_rgba(245,158,11,.2)]' : 'border-gold-400/20 bg-gold-400/[0.08] text-gold-300'}`}>
                <Sparkles className="h-5 w-5" aria-hidden="true" />
              </span>
              <span dir="auto" className="max-w-full truncate text-[10px] font-semibold max-[380px]:sr-only">Jokal AI</span>
              {isAi && <span className="absolute inset-x-[32%] top-0 h-0.5 rounded-full bg-current" />}
            </motion.button>
          )}

        <motion.button type="button" onClick={() => navigate(mobileNavigationRoutes.rooms)} whileTap={{ scale: 0.94 }} aria-label="الغرف" aria-current={isRooms ? 'page' : undefined} className={activeClass(isRooms)}>
          <Volume2 className="h-5 w-5" aria-hidden="true" />
          <span dir="auto" className="max-w-full truncate text-[10px] font-medium max-[380px]:sr-only">الغرف</span>
          {isRooms && <span className="absolute inset-x-[32%] top-0 h-0.5 rounded-full bg-current" />}
        </motion.button>

        <motion.button type="button" onClick={() => navigate(mobileNavigationRoutes.search)} whileTap={{ scale: 0.94 }} aria-label="البحث" aria-current={isSearch ? 'page' : undefined} className={activeClass(isSearch)}>
          <Search className="h-5 w-5" aria-hidden="true" />
          <span dir="auto" className="max-w-full truncate text-[10px] font-medium max-[380px]:sr-only">بحث</span>
          {isSearch && <span className="absolute inset-x-[32%] top-0 h-0.5 rounded-full bg-current" />}
        </motion.button>
      </div>
    </nav>
  );
}

import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { MessagesProvider } from '@/context/MessagesContext';
import { ThemeProvider } from '@/context/ThemeContext';
import MobileNav from '@/components/MobileNav';
import CommunityGuidelinesGate from '@/components/CommunityGuidelinesGate';
import AgeVerificationGate from '@/components/AgeVerificationGate';
import AccountDeletionGate from '@/components/AccountDeletionGate';
import Navbar from '@/components/Navbar';
import Sidebar from '@/components/Sidebar';
import PageBackground from '@/components/PageBackground';
import QuickNavigationMenu from '@/components/QuickNavigationMenu';
import MessengerNavigation from '@/components/MessengerNavigation';
import { useSupabaseConnection } from '@/hooks/useSupabaseConnection';
import { OnlinePresenceProvider } from '@/hooks/useOnlinePresence';
import AuthEntryPage from '@/pages/AuthEntryPage';
import AuthRecoveryPage from '@/pages/AuthRecoveryPage';
import AuthCallbackPage from '@/pages/AuthCallbackPage';
import LegalPage from '@/pages/LegalPage';
import Youssef555Page from '@/pages/Youssef555Page';
import { Loader2, RefreshCw, WifiOff } from 'lucide-react';
import { DSLogo } from '@/components/icons/BrandIcons';
import { directionForLanguage, getStoredLanguage, LANGUAGE_CHANGE_EVENT, type Language } from '@/lib/i18n';
import { appFeatures } from '@/lib/appFeatures';
import { isFeatureRouteEnabled } from '@/lib/featureFlags';
import { getProtectedNavigationElements } from '@/lib/messengerNavigation';
import { getNativeBackAction } from '@/lib/nativeBackNavigation';
import { isPushNotificationsEnabled, shouldStartPushNotificationBootstrap } from '@/lib/pushNotificationConfig';
import { startPushNotificationBootstrap } from '@/lib/pushNotificationBootstrap';

const pushNotificationsEnabled = isPushNotificationsEnabled(import.meta.env.VITE_ENABLE_PUSH_NOTIFICATIONS);

function dismissTopmostModal() {
  const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]');
  const topmostDialog = dialogs[dialogs.length - 1];
  if (!topmostDialog) return false;

  const closeButton = topmostDialog.querySelector<HTMLButtonElement>(
    'button[type="button"][aria-label*="إغلاق" i], button[type="button"][aria-label*="اغلاق" i], button[type="button"][aria-label*="إلغاء" i], button[type="button"][aria-label*="الغاء" i], button[type="button"][aria-label*="close" i], button[type="button"][aria-label*="cancel" i], button[type="button"][aria-label*="dismiss" i], button[type="button"][aria-label*="رجوع" i], button[type="button"][aria-label*="back" i]',
  );
  if (closeButton) {
    closeButton.click();
    return true;
  }

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  return true;
}

/*
 * Route-level code splitting.
 *
 * Previously every page was imported eagerly, so a visitor downloaded and parsed
 * the feed, the composer, the profile, the chat, the games and the rooms before
 * seeing anything. The auth screens stay eager because they are the first paint
 * for an anonymous visitor; everything behind the login is loaded on demand.
 */
const FeedPage = lazy(() => import('@/pages/FeedPage'));
const ChatPage = lazy(() => import('@/pages/ChatPage'));
const ProfilePage = lazy(() => import('@/pages/ProfilePage'));
const ProfileFollowListPage = lazy(() => import('@/pages/ProfileFollowListPage'));
const SearchPage = lazy(() => import('@/pages/SearchPage'));
const DiscoverPage = lazy(() => import('@/pages/DiscoverPage'));
const RoomsPage = lazy(() => import('@/pages/RoomsPage'));
const ReelsPage = lazy(() => import('@/pages/ReelsPage'));
const RoomDetailPage = lazy(() => import('@/pages/RoomDetailPage'));
const GamesPage = lazy(() => import('@/pages/GamesPage'));
const VoiceCardClashPage = lazy(() => import('@/pages/VoiceCardClashPage'));
const JokalPage = lazy(() => import('@/pages/JokalPage'));
const SettingsPage = lazy(() => import('@/pages/SettingsPage'));
const MessengerCallsPage = lazy(() => import('@/pages/MessengerCallsPage'));
const MessengerGroupsPage = lazy(() => import('@/pages/MessengerGroupsPage'));
const MessengerStatusPage = lazy(() => import('@/pages/MessengerStatusPage'));
const MessengerAssistantPage = lazy(() => import('@/pages/MessengerAssistantPage'));
const TrashPage = lazy(() => import('@/pages/TrashPage'));

function RouteFallback() {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-6" role="status" aria-label="جارٍ التحميل" aria-busy="true">
      <div className="skeleton h-40 rounded-3xl" />
      <div className="skeleton h-5 w-2/5 rounded-full" />
      <div className="skeleton h-24 rounded-2xl" />
      <div className="skeleton h-24 rounded-2xl" />
    </div>
  );
}

function ProtectedLayout({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const location = useLocation();
  const navigationElements = getProtectedNavigationElements(location.pathname);
  const inMessenger = navigationElements.includes('messenger-nav');
  const { status: connectionStatus, retry: retryConnection } = useSupabaseConnection();
  const [direction, setDirection] = useState<'rtl' | 'ltr'>(() =>
    localStorage.getItem('ds-language')
      ? directionForLanguage(getStoredLanguage())
      : localStorage.getItem('ds-direction') === 'ltr' ? 'ltr' : 'rtl'
  );

  useEffect(() => {
    localStorage.setItem('ds-direction', direction);
  }, [direction]);

  useEffect(() => {
    const onLanguageChange = (event: Event) => {
      const detail = (event as CustomEvent<{ language: Language; direction: 'rtl' | 'ltr' }>).detail;
      setDirection(detail.direction);
    };
    window.addEventListener(LANGUAGE_CHANGE_EVENT, onLanguageChange);
    return () => window.removeEventListener(LANGUAGE_CHANGE_EVENT, onLanguageChange);
  }, []);

  return (
    <OnlinePresenceProvider userId={user?.id ?? null} loadRecentProfiles={location.pathname === '/feed'}>
      <div className="relative min-h-[100dvh] bg-[var(--bg-base)] text-white" dir={direction} lang={direction === 'rtl' ? 'ar' : 'en'}>
        <PageBackground />
        <div dir="ltr" className={`mx-auto min-h-[100dvh] ${inMessenger ? 'max-w-[1600px]' : 'max-w-[1600px] lg:grid lg:grid-cols-[72px_minmax(0,1fr)]'}`}>
          {!inMessenger && <div className="hidden lg:block" dir="rtl"><Sidebar /></div>}
          <div dir={direction} className="relative z-10 min-h-[100dvh] min-w-0">
            {inMessenger
              ? <MessengerNavigation />
              : <Navbar direction={direction} onToggleDirection={() => setDirection((current) => current === 'rtl' ? 'ltr' : 'rtl')} />}
            {!inMessenger && connectionStatus !== 'connected' && (
              <div className="mx-auto max-w-[1500px] px-3 pt-3 sm:px-6">
                <div
                  role={connectionStatus === 'checking' ? 'status' : 'alert'}
                  aria-live="polite"
                  className="flex items-center justify-between gap-3 rounded-2xl border border-white/10 bg-slate-900/80 px-4 py-3 text-sm text-white shadow-lg backdrop-blur-xl"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {connectionStatus === 'checking'
                      ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--accent)]" />
                      : <WifiOff className="h-4 w-4 shrink-0 text-amber-300" />}
                    <span>
                      {connectionStatus === 'checking'
                        ? 'جارٍ التحقق من الاتصال...'
                        : connectionStatus === 'offline'
                          ? 'لا يوجد اتصال بالإنترنت. تحقق من الشبكة ثم أعد المحاولة.'
                          : 'تعذر الاتصال بخدمات Deep Signal. تحقق من الاتصال وإعدادات Supabase ثم أعد المحاولة.'}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => void retryConnection()}
                    disabled={connectionStatus === 'checking'}
                    className="inline-flex shrink-0 items-center gap-2 rounded-xl border border-white/10 px-3 py-2 text-xs font-semibold text-white transition hover:bg-white/10 disabled:cursor-wait disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${connectionStatus === 'checking' ? 'animate-spin' : ''}`} />
                    إعادة المحاولة
                  </button>
                </div>
              </div>
            )}
            <main className={inMessenger
              ? 'min-h-[100dvh] pt-[env(safe-area-inset-top)] pb-[calc(var(--mobile-nav-height)_+_env(safe-area-inset-bottom))]'
              : 'min-h-[calc(100dvh_-_var(--desktop-header-height))] pb-[calc(var(--mobile-nav-height)_+_env(safe-area-inset-bottom))] lg:pb-8'}>
              <div key={location.pathname}>
                <Suspense fallback={<RouteFallback />}>{children}</Suspense>
              </div>
            </main>
          </div>
        </div>
        {navigationElements.includes('mobile-nav') && <div className="lg:hidden"><MobileNav /></div>}
        {!inMessenger && <QuickNavigationMenu />}
      </div>
    </OnlinePresenceProvider>
  );
}

function AuthGate() {
  const { user, session, loading, profile, profileLoading, profileLoadError, refreshProfile, signOut } = useAuth();
  const location = useLocation();

  if (location.pathname === '/terms') {
    return <LegalPage kind="terms" />;
  }

  if (location.pathname === '/privacy') {
    return <LegalPage kind="privacy" />;
  }

  if (location.pathname === '/youssef555') {
    return <Youssef555Page />;
  }

  if (loading) {
    return (
      <div className="relative flex min-h-[100dvh] flex-col items-center justify-center bg-[var(--bg)]">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
          <div className="absolute top-[-20%] left-[-10%] w-[400px] h-[400px] rounded-full bg-[var(--accent)]/25 blur-[120px]" />
          <div className="absolute bottom-[-20%] right-[-10%] w-[400px] h-[400px] rounded-full bg-[var(--accent)]/20 blur-[120px]" />
        </div>
        <div className="relative z-10 flex flex-col items-center">
          <div className="relative mb-5">
            <div className="absolute inset-0 gradient-primary rounded-3xl blur-2xl opacity-60" />
            <div className="relative w-16 h-16 rounded-3xl gradient-primary flex items-center justify-center">
              <DSLogo size={56} />
            </div>
          </div>
          <Loader2 className="w-6 h-6 animate-spin text-[var(--accent)]" />
        </div>
      </div>
    );
  }

  // Recovery mode: force reset password page
  if (sessionStorage.getItem('password_recovery') === '1') {
    return (
      <Routes>
        <Route path="/reset-password" element={<AuthRecoveryPage />} />
        <Route path="*" element={<Navigate to="/reset-password" replace />} />
      </Routes>
    );
  }

  if (!session) {
    return (
      <Routes>
        <Route path="/auth/callback" element={<AuthCallbackPage />} />
        <Route path="/login" element={<AuthEntryPage />} />
        <Route path="/signup" element={<AuthEntryPage initialScreen="signupAccount" />} />
        <Route path="/forgot-password" element={<AuthEntryPage initialScreen="forgotEmail" />} />
        <Route path="/reset-password" element={<AuthRecoveryPage />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  if (profileLoading) {
    return (
      <div className="grid min-h-[100dvh] place-items-center bg-[var(--bg)]">
        <Loader2 className="h-6 w-6 animate-spin text-[var(--accent)]" />
      </div>
    );
  }

  if (profileLoadError || !profile) {
    return (
      <main dir="rtl" className="grid min-h-[100dvh] place-items-center bg-[var(--bg)] px-4 text-[var(--text)]">
        <section className="max-w-md rounded-3xl border border-purple-500/20 bg-white/[0.04] p-6 text-center backdrop-blur-md">
          <h1 className="text-xl font-bold">تعذر تحميل ملفك الشخصي</h1>
          <p className="mt-3 text-sm leading-6 text-[var(--text)]/65">تعذر على التطبيق قراءة ملفك الشخصي. قد تكون المشكلة مؤقتة، أو في صلاحيات القراءة (RLS) أو اتصال التطبيق بمشروع Supabase مختلف؛ ظهور الصف في لوحة التحكم لا يثبت أن التطبيق يستطيع قراءته.</p>
          <div className="mt-5 flex justify-center gap-2">
            <button type="button" onClick={() => void refreshProfile()} className="rounded-xl bg-[var(--accent)] px-5 py-3 font-semibold text-[var(--accent-foreground)]">إعادة المحاولة</button>
            <button type="button" onClick={() => void signOut()} className="rounded-xl border border-white/10 bg-white/[0.04] px-5 py-3 font-semibold">تسجيل الخروج</button>
          </div>
        </section>
      </main>
    );
  }

  if (location.pathname === '/onboarding') return <Navigate to="/feed" replace />;

  if (!isFeatureRouteEnabled(location.pathname, appFeatures)) {
    return <Navigate to="/feed" replace />;
  }

  return (
    <AgeVerificationGate>
    <AccountDeletionGate>
    <CommunityGuidelinesGate key={user?.id ?? 'anonymous'}>
    <MessagesProvider>
      <Routes>
        <Route path="/auth/callback" element={<AuthCallbackPage />} />
        <Route path="/feed" element={<ProtectedLayout><FeedPage /></ProtectedLayout>} />
        <Route path="/search" element={<ProtectedLayout><SearchPage /></ProtectedLayout>} />
        <Route path="/discover" element={<ProtectedLayout><DiscoverPage /></ProtectedLayout>} />
        <Route path="/rooms" element={<ProtectedLayout><RoomsPage /></ProtectedLayout>} />
        <Route path="/rooms/:roomId" element={<ProtectedLayout><RoomDetailPage /></ProtectedLayout>} />
        <Route path="/reels" element={<ProtectedLayout><ReelsPage /></ProtectedLayout>} />
        {appFeatures.games && <Route path="/games" element={<ProtectedLayout><GamesPage /></ProtectedLayout>} />}
        {appFeatures.games && <Route path="/games/voice-card-clash" element={<ProtectedLayout><VoiceCardClashPage /></ProtectedLayout>} />}
        {appFeatures.jokalAI && <Route path="/jokal" element={<ProtectedLayout><JokalPage /></ProtectedLayout>} />}
        <Route path="/chat" element={<ProtectedLayout><ChatPage /></ProtectedLayout>} />
        <Route path="/chat/:userId" element={<ProtectedLayout><ChatPage /></ProtectedLayout>} />
        <Route path="/messenger" element={<Navigate to="/chat" replace />} />
        <Route path="/messenger/calls" element={<ProtectedLayout><MessengerCallsPage /></ProtectedLayout>} />
        <Route path="/messenger/groups" element={<ProtectedLayout><MessengerGroupsPage /></ProtectedLayout>} />
        <Route path="/messenger/groups/:groupId" element={<ProtectedLayout><MessengerGroupsPage /></ProtectedLayout>} />
        <Route path="/messenger/status" element={<ProtectedLayout><MessengerStatusPage /></ProtectedLayout>} />
        <Route path="/messenger/assistant" element={<ProtectedLayout><MessengerAssistantPage /></ProtectedLayout>} />
        <Route path="/profile/:userId/followers" element={<ProtectedLayout><ProfileFollowListPage type="followers" /></ProtectedLayout>} />
        <Route path="/profile/:userId/following" element={<ProtectedLayout><ProfileFollowListPage type="following" /></ProtectedLayout>} />
        <Route path="/profile" element={<ProtectedLayout><ProfilePage /></ProtectedLayout>} />
        <Route path="/profile/:userId" element={<ProtectedLayout><ProfilePage /></ProtectedLayout>} />
        <Route path="/settings" element={<ProtectedLayout><SettingsPage /></ProtectedLayout>} />
        <Route path="/trash" element={<ProtectedLayout><TrashPage /></ProtectedLayout>} />
        <Route path="*" element={<Navigate to="/feed" replace />} />
      </Routes>
    </MessagesProvider>
    </CommunityGuidelinesGate>
    </AccountDeletionGate>
    </AgeVerificationGate>
  );
}

function PushNotificationBootstrap() {
  const { user } = useAuth();
  const userId = user?.id;

  useEffect(() => {
    const isNativePlatform = Capacitor.isNativePlatform();
    if (!shouldStartPushNotificationBootstrap(import.meta.env.VITE_ENABLE_PUSH_NOTIFICATIONS, userId, isNativePlatform)) return;

    void startPushNotificationBootstrap(import.meta.env.VITE_ENABLE_PUSH_NOTIFICATIONS, userId, isNativePlatform)
      .catch((error: unknown) => {
        console.error('Push notification registration failed:', error);
      });
  }, [userId]);

  return null;
}

function NativeBackButtonHandler() {
  const location = useLocation();
  const navigate = useNavigate();
  const currentPath = useRef(location.pathname);
  currentPath.current = location.pathname;

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let active = true;
    let listener: { remove: () => Promise<void> } | null = null;

    void CapacitorApp.addListener('backButton', () => {
      const hasModal = document.querySelector('[role="dialog"][aria-modal="true"]') !== null;
      const historyIndex = Number(window.history.state?.idx ?? 0);
      const action = getNativeBackAction(currentPath.current, hasModal, historyIndex);

      if (action === 'dismiss-modal') {
        dismissTopmostModal();
      } else if (action === 'navigate-back') {
        navigate(-1);
      } else if (action === 'navigate-feed') {
        navigate('/feed', { replace: true });
      } else {
        void CapacitorApp.exitApp();
      }
    }).then((registeredListener) => {
      if (active) listener = registeredListener;
      else void registeredListener.remove();
    }).catch((error: unknown) => {
      console.error('Android back-button navigation could not be registered:', error);
    });

    return () => {
      active = false;
      if (listener) void listener.remove();
    };
  }, [navigate]);

  return null;
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        {pushNotificationsEnabled && <PushNotificationBootstrap />}
        <BrowserRouter>
          <NativeBackButtonHandler />
          <AuthGate />
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
}

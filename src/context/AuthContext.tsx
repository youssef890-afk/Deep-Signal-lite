import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Session, User } from "@supabase/supabase-js";
import { setAuthPersistence, supabase } from "../lib/supabase";
import { buildRecoveryUsername } from "../lib/profileRecovery";

interface Profile {
  id: string;
  username: string;
  full_name?: string | null;
  created_at: string;
  cover_url?: string | null;
  bio: string | null;
  avatar_url?: string | null;
  avatar_config?: Record<string, string> | null;
  avatar_type?: 'uploaded' | 'generated' | 'emoji' | null;
  avatar_emoji?: string | null;
  pending_avatar_url?: string | null;
  avatar_generations_used?: number;
  last_avatar_generated_at?: string | null;
  onboarding_completed?: boolean;
  display_id?: number | string | null;
}

interface AuthContextType {
  user: User | null;
  session: Session | null;
  profile: Profile | null;
  loading: boolean;
  profileLoading: boolean;
  profileLoadError: boolean;
  signIn: (email: string, password: string, rememberMe?: boolean) => Promise<{
    error: Error | null;
  }>;
  signUp: (
    email: string,
    password: string,
    username: string,
    extraMetadata?: { phone?: string; birth_date?: string; full_name?: string; avatar_url?: string }
  ) => Promise<{
    error: Error | null;
    user: User | null;
  }>;
  verifyRecoveryOtp: (email: string, token: string) => Promise<{ error: Error | null }>;
  sendRecoveryOtp: (email: string) => Promise<{ error: Error | null }>;
  resendRecoveryOtp: (email: string) => Promise<{ error: Error | null }>;
  verifyEmailOtp: (
    email: string,
    token: string
  ) => Promise<{
    error: Error | null;
    user: User | null;
  }>;
  resendVerificationCode: (
    email: string
  ) => Promise<{
    error: Error | null;
  }>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileLoadError, setProfileLoadError] = useState(false);
  const profileLoadsRef = useRef(new Map<string, Promise<void>>());

  const ensureProfileExists = async (userData: User) => {
    const { data: existing, error: lookupError } = await supabase
      .from('profiles')
      .select('id')
      .eq('id', userData.id)
      .maybeSingle();

    if (lookupError) throw new Error('تعذر التحقق من الملف الشخصي. تحقق من الاتصال وحاول مرة أخرى.');
    if (existing) return;

    const meta = userData.user_metadata || {};
    const username = buildRecoveryUsername(meta.username, userData.id);
    const { error: insertError } = await supabase.from('profiles').insert({
      id: userData.id,
      username,
      full_name: typeof meta.full_name === 'string' ? meta.full_name : '',
      avatar_url: typeof meta.avatar_url === 'string' ? meta.avatar_url : null,
    });

    if (!insertError) return;

    // The signup trigger or another tab may have created the same row meanwhile.
    const { data: recovered, error: recoveryLookupError } = await supabase
      .from('profiles')
      .select('id')
      .eq('id', userData.id)
      .maybeSingle();
    if (recovered && !recoveryLookupError) return;

    throw new Error('تعذر استعادة الملف الشخصي. أعد المحاولة بعد التحقق من الاتصال.');
  };

  const loadProfile = async (userId: string) => {
    // ⚠️ Skip if in recovery mode
    if (sessionStorage.getItem('password_recovery') === '1') {
      console.log('SKIP LOAD PROFILE - recovery mode');
      return;
    }

    const inFlightLoad = profileLoadsRef.current.get(userId);
    if (inFlightLoad) return inFlightLoad;

    const loadTask = (async () => {
      setProfileLoading(true);
      setProfileLoadError(false);
      try {
        const { data: publicProfile, error } = await supabase
          .from("profiles")
          .select("id, username, full_name, avatar_url, bio, created_at")
          .eq("id", userId)
          .maybeSingle();

        if (error) {
          console.error("Profile loading error:", error);
          setProfile(null);
          setProfileLoadError(true);
          return;
        }

        if (!publicProfile) {
          console.error("Profile loading error: no row was returned for the signed-in user");
          setProfile(null);
          setProfileLoadError(true);
          return;
        }

        const [publicExtrasResult, privateProfileResult] = await Promise.all([
          supabase
            .from("profiles")
            .select("cover_url, display_id, avatar_type, avatar_emoji, avatar_config")
            .eq("id", userId)
            .maybeSingle(),
          supabase.rpc('get_my_profile_private'),
        ]);

        let publicExtras: Partial<Profile> = {};
        if (publicExtrasResult.error) {
          console.warn('Optional public profile fields are unavailable:', publicExtrasResult.error.code);
        } else if (publicExtrasResult.data) {
          publicExtras = publicExtrasResult.data;
        }

        let privateProfile = Array.isArray(privateProfileResult.data)
          ? privateProfileResult.data[0]
          : privateProfileResult.data;
        const missingPrivateProfileRpc = Boolean(
          privateProfileResult.error
          && ['PGRST202', '42883'].includes(privateProfileResult.error.code)
          && /get_my_profile_private/i.test(
            `${privateProfileResult.error.message} ${privateProfileResult.error.details ?? ''}`,
          ),
        );

        if (missingPrivateProfileRpc) {
          // This path is only for the pre-migration schema. If column grants have
          // already been narrowed, RLS/SQL privileges reject the legacy read.
          const legacyPrivateResult = await supabase
            .from('profiles')
            .select('pending_avatar_url, avatar_generations_used, last_avatar_generated_at, onboarding_completed')
            .eq('id', userId)
            .maybeSingle();
          if (legacyPrivateResult.error) {
            console.warn('Private profile RPC is missing and legacy private columns are not readable.');
          } else {
            privateProfile = legacyPrivateResult.data;
          }
        } else if (privateProfileResult.error) {
          console.warn('Private profile fields are unavailable:', privateProfileResult.error.code);
        }

        setProfile({ ...publicProfile, ...publicExtras, ...(privateProfile ?? {}) });
      } catch (error) {
        console.error("Profile loading error:", error);
        setProfile(null);
        setProfileLoadError(true);
      } finally {
        setProfileLoading(false);
      }
    })();

    profileLoadsRef.current.set(userId, loadTask);
    try {
      await loadTask;
    } finally {
      if (profileLoadsRef.current.get(userId) === loadTask) {
        profileLoadsRef.current.delete(userId);
      }
    }
  };

  useEffect(() => {
    let mounted = true;
    let profileSyncTimeout: number | undefined;

    const initializeAuth = async () => {
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();

        if (!mounted) return;

        setSession(session);
        setUser(session?.user ?? null);

        if (session?.user) {
          setProfileLoading(true);
          try {
            await ensureProfileExists(session.user);
          } catch {
            console.error('Profile recovery could not complete.');
          }
          await loadProfile(session.user.id);
        }
      } catch (error) {
        console.error("Auth initialization error:", error);
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    };

    initializeAuth();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (!mounted) return;

      if (event === 'PASSWORD_RECOVERY') {
        sessionStorage.setItem('password_recovery', '1');
      }

      setSession(session);
      setUser(session?.user ?? null);

      if (session?.user) {
        setProfileLoading(true);
        window.clearTimeout(profileSyncTimeout);
        profileSyncTimeout = window.setTimeout(() => {
          if (!mounted) return;
          if (sessionStorage.getItem('password_recovery') === '1') {
            setProfileLoading(false);
            return;
          }
          void ensureProfileExists(session.user)
            .catch(() => console.error('Profile recovery could not complete.'))
            .then(() => loadProfile(session.user.id));
        }, 0);
      } else {
        window.clearTimeout(profileSyncTimeout);
        setProfile(null);
        setProfileLoading(false);
        setProfileLoadError(false);
      }
    });

    return () => {
      mounted = false;
      window.clearTimeout(profileSyncTimeout);
      subscription.unsubscribe();
    };
  }, []);

  const signIn = async (email: string, password: string, rememberMe = true) => {
    try {
      const cleanEmail = email.trim().toLowerCase();
      setAuthPersistence(rememberMe);

      const { error } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });

      if (error) {
        return {
          error: new Error(error.message),
        };
      }

      return { error: null };
    } catch (error) {
      return {
        error:
          error instanceof Error
            ? error
            : new Error("حدث خطأ أثناء تسجيل الدخول"),
      };
    }
  };

  const signUp = async (
    email: string,
    password: string,
    username: string,
    extraMetadata?: { phone?: string; birth_date?: string; full_name?: string; avatar_url?: string }
  ) => {
    try {
      setAuthPersistence(true);
      const cleanEmail = email.trim().toLowerCase();
      const cleanUsername = username.trim().toLowerCase();

      if (!cleanEmail) {
        return {
          error: new Error("دخل البريد الإلكتروني"),
          user: null,
        };
      }

      if (password.length < 8) {
        return {
          error: new Error("كلمة السر خاصها تكون 8 أحرف على الأقل"),
          user: null,
        };
      }

      if (!/^[a-z0-9_]{3,30}$/.test(cleanUsername)) {
        return {
          error: new Error(
            "Username خاصو يكون بين 3 و30 حرف، غير الحروف والأرقام و _"
          ),
          user: null,
        };
      }

      const { data, error } = await supabase.auth.signUp({
        email: cleanEmail,
        password,
        options: {
          emailRedirectTo: `${window.location.origin}/auth/callback?flow=signup`,
          data: {
            username: cleanUsername,
            full_name: extraMetadata?.full_name ?? '',
            avatar_url: extraMetadata?.avatar_url,
            ...extraMetadata,
          },
        },
      });

      if (error) {
        const message = error.message.toLowerCase();

        if (message.includes("rate limit")) {
          return {
            error: new Error(
              "تم تجاوز عدد المحاولات. تسنى شوية وحاول مرة أخرى."
            ),
            user: null,
          };
        }

        if (
          message.includes("already registered") ||
          message.includes("already been registered")
        ) {
          return {
            error: new Error("هاد الإيميل مسجل من قبل"),
            user: null,
          };
        }

        return {
          error: new Error(error.message),
          user: null,
        };
      }

      return {
        error: null,
        user: data.user ?? null,
      };
    } catch (error) {
      return {
        error:
          error instanceof Error
            ? error
            : new Error("وقع خطأ أثناء إنشاء الحساب"),
        user: null,
      };
    }
  };

  const verifyEmailOtp = async (email: string, token: string) => {
    try {
      const cleanEmail = email.trim().toLowerCase();
      const cleanToken = token.trim();

      if (!/^\d{6}$/.test(cleanToken)) {
        return {
          error: new Error("رمز التحقق خاصو يكون 6 أرقام"),
          user: null,
        };
      }

      const { data, error } = await supabase.auth.verifyOtp({
        email: cleanEmail,
        token: cleanToken,
        type: "signup",
      });

      if (error) {
        return {
          error: new Error(error.message),
          user: null,
        };
      }

      if (!data.user) {
        return {
          error: new Error("ما قدرناش نتحققو من الحساب"),
          user: null,
        };
      }

      if (data.session) {
        setSession(data.session);
        setUser(data.user);
        await loadProfile(data.user.id);
      }

      return {
        error: null,
        user: data.user,
      };
    } catch (error) {
      return {
        error:
          error instanceof Error
            ? error
            : new Error("رمز التحقق غير صالح أو منتهي الصلاحية"),
        user: null,
      };
    }
  };

  const verifyRecoveryOtp = async (email: string, token: string) => {
    sessionStorage.setItem('password_recovery', '1');
    try {
      const cleanEmail = email.trim().toLowerCase();
      const cleanToken = token.trim();

      if (cleanToken.length !== 6) {
        sessionStorage.removeItem('password_recovery');
        return { error: new Error('رمز التحقق خاصو يكون 6 أرقام') };
      }

      const result = await supabase.auth.verifyOtp({
        email: cleanEmail,
        token: cleanToken,
        type: 'recovery',
      });

      if (result.error) {
        sessionStorage.removeItem('password_recovery');
        return { error: new Error(result.error.message) };
      }

      if (!result.data.session) {
        sessionStorage.removeItem('password_recovery');
        return { error: new Error('ما قدرناش نفتح Session') };
      }

      setSession(result.data.session);
      setUser(result.data.user);
      return { error: null };
    } catch (error) {
      sessionStorage.removeItem('password_recovery');
      const msg = error instanceof Error ? error.message : 'خطأ غير متوقع';
      return { error: new Error(msg) };
    }
  };

  const sendRecoveryOtp = async (email: string) => {
    try {
      const cleanEmail = email.trim().toLowerCase();
      if (!cleanEmail) return { error: new Error('دخل البريد الإلكتروني') };

      const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
        redirectTo: `${window.location.origin}/reset-password`,
      });

      return { error: error ? new Error(error.message) : null };
    } catch (error) {
      return {
        error: error instanceof Error ? error : new Error('ما قدرناش نعاودو نصيفطو رمز التحقق'),
      };
    }
  };

  const resendRecoveryOtp = sendRecoveryOtp;

  const resendVerificationCode = async (email: string) => {
    try {
      const cleanEmail = email.trim().toLowerCase();

      if (!cleanEmail) {
        return {
          error: new Error("دخل البريد الإلكتروني"),
        };
      }

      const { error } = await supabase.auth.resend({
        type: "signup",
        email: cleanEmail,
        options: { emailRedirectTo: `${window.location.origin}/auth/callback?flow=signup` },
      });

      if (error) {
        return {
          error: new Error(error.message),
        };
      }

      return {
        error: null,
      };
    } catch (error) {
      return {
        error:
          error instanceof Error
            ? error
            : new Error("ما قدرناش نعاودو نصيفطو رمز التحقق"),
      };
    }
  };

  const signOut = async () => {
    try {
      await supabase.auth.signOut();
      setUser(null);
      setSession(null);
      setProfile(null);
      setProfileLoading(false);
      setProfileLoadError(false);
    } catch (error) {
      console.error("Sign out error:", error);
    }
  };

  const refreshProfile = async () => {
    if (!user?.id) return;
    try {
      await ensureProfileExists(user);
    } catch {
      console.error('Profile recovery could not complete.');
    }
    await loadProfile(user.id);
  };

  const value: AuthContextType = {
    user,
    session,
    profile,
    loading,
    profileLoading,
    profileLoadError,
    signIn,
    signUp,
    verifyRecoveryOtp,
    sendRecoveryOtp,
    resendRecoveryOtp,
    verifyEmailOtp,
    resendVerificationCode,
    signOut,
    refreshProfile,
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error("useAuth must be used inside AuthProvider");
  }

  return context;
}

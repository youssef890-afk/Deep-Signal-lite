import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useAuth } from '@/context/AuthContext';
import { getMaximumBirthDate, getSignupAgeIssue } from '@/lib/ageEligibility';
import { supabase } from '@/lib/supabase';

type AgeStatus = {
  verified?: boolean;
  age_band?: 'minor' | 'adult' | null;
  blocked?: boolean;
};

function isAgeStatus(value: unknown): value is AgeStatus {
  return typeof value === 'object' && value !== null;
}

export default function AgeVerificationGate({ children }: { children: ReactNode }) {
  const { user, signOut } = useAuth();
  const [birthDate, setBirthDate] = useState('');
  const [verified, setVerified] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const maximumBirthDate = getMaximumBirthDate();

  const loadStatus = useCallback(async () => {
    if (!user) {
      setVerified(false);
      setBlocked(false);
      setLoading(false);
      return;
    }
    setVerified(false);
    setBlocked(false);
    setLoading(true);
    setError('');
    const { data, error: statusError } = await supabase.rpc('get_my_age_status');
    if (statusError) {
      console.error('Age verification status could not be loaded:', statusError);
      setError('تعذر التحقق من إعدادات العمر. أعد المحاولة لاحقاً.');
      setLoading(false);
      return;
    }
    if (!isAgeStatus(data)) {
      setError('تعذر قراءة حالة التحقق من العمر.');
      setLoading(false);
      return;
    }
    setVerified(
      data.verified === true
      && data.blocked !== true
      && (data.age_band === 'minor' || data.age_band === 'adult'),
    );
    setBlocked(data.blocked === true);
    setLoading(false);
  }, [user]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const verifyAge = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const ageIssue = getSignupAgeIssue(birthDate);
    if (ageIssue) {
      setError(ageIssue === 'underage'
        ? 'عذراً، يجب أن يكون عمرك 13 عاماً على الأقل لاستخدام المنصة'
        : 'أدخل تاريخ ميلاد صحيحاً.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const { data, error: verifyError } = await supabase.rpc('verify_my_age', {
        p_birth_date: birthDate,
      });
      if (verifyError) throw verifyError;
      if (!isAgeStatus(data)) {
        throw new Error('Age verification could not be completed.');
      }
      if (
        data.blocked === true
        || data.verified !== true
        || (data.age_band !== 'minor' && data.age_band !== 'adult')
      ) {
        setBlocked(true);
        setError('عذراً، يجب أن يكون عمرك 13 عاماً على الأقل لاستخدام المنصة');
        return;
      }
      setVerified(true);
      setBlocked(false);
    } catch (verificationError) {
      console.error('Age verification failed:', verificationError);
      const errorCode = typeof verificationError === 'object' && verificationError !== null
        && 'code' in verificationError
        ? verificationError.code
        : null;
      setError(errorCode === 'PGRST202'
        ? 'تحديث التحقق من العمر غير مطبق على قاعدة البيانات. تواصل مع المسؤول لتطبيق تحديث Supabase.'
        : 'تعذر التحقق من العمر حالياً. تحقق من اتصالك وحاول مرة أخرى.');
    } finally {
      setSaving(false);
    }
  };

  if (!user || verified) return children;
  if (loading) {
    return <div className="grid min-h-[100dvh] place-items-center bg-[var(--bg)] text-[var(--text)]" role="status">جارٍ التحقق من العمر...</div>;
  }

  return (
    <main dir="rtl" className="grid min-h-[100dvh] place-items-center bg-[var(--bg)] px-4 text-[var(--text)]">
      <section className="w-full max-w-md rounded-3xl border border-white/10 bg-[var(--surface)] p-6 text-center">
        <h1 className="text-xl font-bold">{blocked ? 'تعذر إكمال التسجيل' : 'تأكيد العمر'}</h1>
        <p className="mt-3 text-sm leading-6 text-[var(--text)]/65">
          أدخل تاريخ ميلادك للمتابعة. لا نعرض تاريخ الميلاد في ملفك الشخصي.
        </p>
        <form onSubmit={(event) => void verifyAge(event)} className="mt-5 space-y-3">
          <label htmlFor="age-verification-birth-date" className="block text-start text-sm font-medium text-[var(--text)]/80">تاريخ الميلاد</label>
          <input id="age-verification-birth-date" type="date" required max={maximumBirthDate} value={birthDate} onChange={(event) => setBirthDate(event.target.value)} className="w-full rounded-xl border border-white/10 bg-black/20 px-4 py-3.5 text-base" />
          {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
          <button type="submit" disabled={saving} className="w-full rounded-xl bg-[var(--accent)] px-4 py-3 font-semibold text-[var(--accent-foreground)] disabled:opacity-50">{saving ? 'جارٍ التحقق...' : 'متابعة'}</button>
        </form>
        <div className="mt-4 flex justify-center gap-2">
          <button type="button" onClick={() => void loadStatus()} disabled={loading} className="rounded-xl border border-white/10 px-4 py-2 text-sm disabled:opacity-50">إعادة المحاولة</button>
          <button type="button" onClick={() => void signOut()} className="rounded-xl border border-white/10 px-4 py-2 text-sm">تسجيل الخروج</button>
        </div>
      </section>
    </main>
  );
}

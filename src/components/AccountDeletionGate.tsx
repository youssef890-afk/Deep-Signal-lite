import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useAuth } from '@/context/AuthContext';
import { supabase } from '@/lib/supabase';

type DeletionStatus = {
  requested_at?: string | null;
  delete_at?: string | null;
  can_cancel?: boolean;
};

function isDeletionStatus(value: unknown): value is DeletionStatus {
  return typeof value === 'object' && value !== null;
}

export default function AccountDeletionGate({ children }: { children: ReactNode }) {
  const { user, signOut } = useAuth();
  const [status, setStatus] = useState<DeletionStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const loadStatus = useCallback(async () => {
    if (!user) {
      setStatus(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    const { data, error: statusError } = await supabase.rpc('get_account_deletion_status');
    if (statusError) {
      console.error('Account deletion status could not be loaded:', statusError);
      setError('تعذر التحقق من حالة الحساب. أعد المحاولة.');
      setLoading(false);
      return;
    }
    if (!isDeletionStatus(data)) {
      setStatus(null);
    } else {
      setStatus(data.requested_at ? data : null);
    }
    setLoading(false);
  }, [user]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const cancelDeletion = async () => {
    setBusy(true);
    setError('');
    const { error: cancelError } = await supabase.rpc('cancel_account_deletion');
    if (cancelError) {
      console.error('Account deletion request could not be cancelled:', cancelError);
      setError('تعذر إلغاء طلب الحذف. حاول مرة أخرى.');
    } else {
      setStatus(null);
    }
    setBusy(false);
  };

  if (loading) return <div className="grid min-h-[100dvh] place-items-center bg-[var(--bg)] text-[var(--text)]" role="status">جارٍ التحقق من حالة الحساب...</div>;
  if (!error && !status) return children;

  return (
    <main dir="rtl" className="grid min-h-[100dvh] place-items-center bg-[var(--bg)] px-4 text-[var(--text)]">
      <section className="w-full max-w-md rounded-3xl border border-amber-400/20 bg-[var(--surface)] p-6 text-center">
        <h1 className="text-xl font-bold">{error ? 'تعذر التحقق من حالة الحساب' : 'طلب حذف الحساب قيد الانتظار'}</h1>
        <p className="mt-3 text-sm leading-6 text-[var(--text)]/65">
          {error
            ? 'لم نتمكن من قراءة حالة طلب الحذف. أعد المحاولة قبل المتابعة.'
            : status?.can_cancel === false
              ? 'يمكنك إلغاء الطلب من اليوم الثاني وحتى اليوم الثالث عشر. سيُحذف الحساب بعد انتهاء مدة 14 يوماً.'
              : status?.delete_at
            ? `سيتم حذف الحساب بعد ${new Date(status.delete_at).toLocaleDateString()}. يمكنك إلغاء الطلب خلال فترة الاسترجاع.`
            : 'يمكنك إلغاء طلب حذف الحساب خلال فترة الاسترجاع.'}
        </p>
        {error && <p role="alert" className="mt-3 text-sm text-rose-300">{error}</p>}
        <div className="mt-5 flex justify-center gap-2">
          {!error && status?.can_cancel !== false && <button type="button" onClick={() => void cancelDeletion()} disabled={busy} className="rounded-xl bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--accent-foreground)] disabled:opacity-50">{busy ? 'جارٍ الإلغاء...' : 'إلغاء طلب الحذف'}</button>}
          <button type="button" onClick={() => void loadStatus()} disabled={loading} className="rounded-xl border border-white/10 px-4 py-2 text-sm">إعادة المحاولة</button>
          <button type="button" onClick={() => void signOut()} className="rounded-xl border border-white/10 px-4 py-2 text-sm">تسجيل الخروج</button>
        </div>
      </section>
    </main>
  );
}

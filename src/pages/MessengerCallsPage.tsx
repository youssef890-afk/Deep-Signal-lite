import { useCallback, useEffect, useState } from 'react';
import { Clock3, Loader2, MessageCircle, Phone, PhoneCall, Video } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { supabase } from '@/lib/supabase';

interface CallRow {
  id: string;
  peer_id: string;
  peer_username: string;
  peer_full_name: string | null;
  peer_avatar_url: string | null;
  direction: 'incoming' | 'outgoing';
  call_type: 'audio' | 'video';
  status: 'ringing' | 'answered' | 'declined' | 'missed' | 'cancelled' | 'ended' | 'failed';
  created_at: string;
  answered_at: string | null;
  ended_at: string | null;
}

const statusLabels: Record<CallRow['status'], string> = {
  ringing: 'جارٍ الاتصال',
  answered: 'تم الرد',
  declined: 'مرفوضة',
  missed: 'لم يُرد عليها',
  cancelled: 'ملغاة',
  ended: 'انتهت',
  failed: 'تعذّر الاتصال',
};

export default function MessengerCallsPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const routeState = location.state as { messengerReturnTo?: unknown } | null;
  const messengerReturnTo = typeof routeState?.messengerReturnTo === 'string'
    && routeState.messengerReturnTo.startsWith('/')
    && !routeState.messengerReturnTo.startsWith('//')
    && !routeState.messengerReturnTo.startsWith('/chat')
    && !routeState.messengerReturnTo.startsWith('/messenger')
    ? routeState.messengerReturnTo
    : '/feed';
  const [calls, setCalls] = useState<CallRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadCalls = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError('');
    const { data, error: loadError } = await supabase.rpc('list_my_messenger_calls', { p_limit: 100 });
    if (loadError) {
      console.error('Messenger call history could not be loaded:', loadError);
      setError('تعذر تحميل سجل المكالمات. تحقق من تحديث قاعدة البيانات والاتصال.');
      setLoading(false);
      return;
    }
    setCalls((data ?? []) as CallRow[]);
    setLoading(false);
  }, [user]);

  useEffect(() => {
    void loadCalls();
  }, [loadCalls]);

  return (
    <main className="mx-auto max-w-4xl px-3 py-5 text-[var(--text)] sm:px-6 sm:py-8">
      <header className="mb-6 flex items-center gap-3">
        <span className="grid h-11 w-11 place-items-center rounded-2xl bg-[var(--accent)]/10 text-[var(--accent)]"><PhoneCall className="h-5 w-5" /></span>
        <div>
          <h1 className="text-xl font-bold">المكالمات</h1>
          <p className="mt-1 text-xs text-white/45">سجل المكالمات الصوتية والمرئية</p>
        </div>
        <button type="button" onClick={() => navigate('/search', { state: { messengerReturnTo } })} className="ms-auto rounded-xl border border-white/10 px-3 py-2 text-xs font-semibold text-white/70 transition hover:bg-white/[0.05]">
          بدء محادثة
        </button>
      </header>

      {error && <p role="alert" className="rounded-2xl border border-[var(--error)]/20 bg-[var(--error)]/[0.05] p-4 text-sm text-[var(--error)]">{error}</p>}
      {loading ? (
        <div className="grid min-h-48 place-items-center"><Loader2 className="h-5 w-5 animate-spin text-[var(--accent)]" /></div>
      ) : !error && calls.length === 0 ? (
        <section className="rounded-3xl border border-white/[0.08] bg-white/[0.025] px-5 py-14 text-center">
          <Clock3 className="mx-auto h-8 w-8 text-white/25" />
          <h2 className="mt-4 font-semibold text-white/80">لا توجد مكالمات بعد</h2>
          <p className="mt-2 text-xs text-white/45">ستظهر هنا المكالمات الفعلية التي تجريها أو تستقبلها.</p>
        </section>
      ) : (
        <div className="space-y-2">
          {calls.map((call) => {
            const name = call.peer_full_name || call.peer_username;
            const Icon = call.call_type === 'video' ? Video : Phone;
            const incomingMissed = call.direction === 'incoming' && call.status === 'missed';
            return (
              <article key={call.id} className="flex items-center gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3 sm:p-4">
                <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-full ${incomingMissed ? 'bg-[var(--error)]/10 text-[var(--error)]' : 'bg-[var(--accent)]/10 text-[var(--accent)]'}`}><Icon className="h-4 w-4" /></span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-white/85">{name}</p>
                  <p className="mt-1 text-[11px] text-white/45">
                    {call.direction === 'incoming' ? 'واردة' : 'صادرة'} · {statusLabels[call.status]}
                  </p>
                </div>
                <time className="hidden shrink-0 text-[10px] text-white/35 sm:block" dateTime={call.created_at}>
                  {new Date(call.created_at).toLocaleString()}
                </time>
                <button
                  type="button"
                  onClick={() => navigate(`/chat/${call.peer_id}`, { state: { messengerReturnTo } })}
                  aria-label={`فتح محادثة ${name}`}
                  className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-[var(--accent)] transition hover:bg-[var(--accent)]/10"
                >
                  <MessageCircle className="h-4 w-4" aria-hidden="true" />
                </button>
              </article>
            );
          })}
        </div>
      )}
    </main>
  );
}

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Loader2, Send, Sparkles, Trash2 } from 'lucide-react';
import { sendMessengerAssistantMessage, type MessengerAssistantMessage } from '@/lib/jokal/client';

interface AssistantEntry extends MessengerAssistantMessage {
  id: string;
  failed?: boolean;
}

const suggestions = [
  'كيفاش نضيف شخص للمفضلة؟',
  'كيف نبدأ مكالمة صوتية أو فيديو؟',
  'كيف نختار شكون يشوف Messenger Story ديالي؟',
];

export default function MessengerAssistantPage() {
  const [entries, setEntries] = useState<AssistantEntry[]>([]);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [entries, loading]);

  const send = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    const text = draft.trim();
    if (!text || loading) return;
    setDraft('');
    setError('');
    const requestId = crypto.randomUUID();
    setEntries((previous) => [...previous, { id: requestId, role: 'user', content: text }]);
    setLoading(true);
    try {
      const history = entries
        .filter((entry) => !entry.failed)
        .map(({ role, content }) => ({ role, content }))
        .slice(-9);
      const reply = await sendMessengerAssistantMessage(text, history);
      setEntries((previous) => [...previous, {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: reply,
      }]);
    } catch (requestError) {
      const code = requestError instanceof Error ? requestError.message : 'REQUEST_FAILED';
      console.error('Messenger assistant could not answer:', code);
      setEntries((previous) => previous.map((entry) => entry.id === requestId ? { ...entry, failed: true } : entry));
      setError(code === 'AUTH_REQUIRED'
        ? 'انتهت جلسة الدخول. أعد تسجيل الدخول ثم حاول مرة أخرى.'
        : code === 'DAILY_MESSENGER_LIMIT'
          ? 'وصلت إلى حد استخدام مساعد Messenger اليومي.'
          : code === 'API_ORIGIN_NOT_CONFIGURED'
            ? 'عنوان خادم API غير مضبوط لهذا الجهاز.'
            : 'تعذر الحصول على إجابة الآن. حاول مرة أخرى.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-[calc(100dvh_-_4rem)] max-w-4xl flex-col px-3 py-5 text-[var(--text)] sm:px-6 sm:py-8">
      <header className="mb-5 flex items-center gap-3">
        <span className="grid h-11 w-11 place-items-center rounded-2xl bg-[var(--accent)]/10 text-[var(--accent)]"><Sparkles className="h-5 w-5" /></span>
        <div>
          <h1 className="text-xl font-bold">Messenger AI Assistant</h1>
          <p className="mt-1 text-xs text-white/45">مساعد لشرح أدوات Messenger والخصوصية — لا ينفذ تغييرات على حسابك</p>
        </div>
        <button type="button" onClick={() => { setEntries([]); setError(''); }} disabled={loading || entries.length === 0} aria-label="مسح المحادثة" className="ms-auto grid h-9 w-9 place-items-center rounded-xl text-white/45 hover:bg-white/[0.05] hover:text-white disabled:opacity-30"><Trash2 className="h-4 w-4" /></button>
      </header>

      <section aria-label="محادثة مساعد Messenger" aria-live="polite" className="flex min-h-[45dvh] flex-1 flex-col gap-3 overflow-y-auto rounded-3xl border border-white/[0.08] bg-white/[0.02] p-3 sm:p-5">
        {entries.length === 0 ? (
          <div className="m-auto max-w-lg py-8 text-center">
            <Sparkles className="mx-auto h-8 w-8 text-[var(--accent)]/60" />
            <h2 className="mt-4 text-base font-semibold">كيف نقدر نعاونك فـ Messenger؟</h2>
            <p className="mt-2 text-xs leading-5 text-white/45">نشرح لك المحادثات، المكالمات، المجموعات، القصص وإعدادات الخصوصية. ما ترسلش كلمات السر أو رموز التحقق.</p>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              {suggestions.map((suggestion) => <button key={suggestion} type="button" onClick={() => setDraft(suggestion)} className="rounded-full border border-white/10 px-3 py-2 text-[10px] text-white/65 transition hover:border-[var(--accent)]/30 hover:text-white">{suggestion}</button>)}
            </div>
          </div>
        ) : entries.map((entry) => (
          <article key={entry.id} className={`max-w-[90%] rounded-2xl px-4 py-3 text-sm leading-6 ${entry.role === 'user' ? 'ms-auto bg-[var(--accent)]/15 text-white' : 'me-auto border border-white/[0.08] bg-white/[0.04] text-white/85'} ${entry.failed ? 'opacity-55' : ''}`}>
            <p className="whitespace-pre-wrap break-words">{entry.content}</p>
            {entry.failed && <p className="mt-1 text-[9px] text-[var(--error)]">لم تُرسل الرسالة إلى المساعد.</p>}
          </article>
        ))}
        {loading && <div role="status" className="me-auto flex items-center gap-2 rounded-2xl bg-white/[0.04] px-4 py-3 text-xs text-white/55"><Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" /> جارٍ إعداد الإجابة…</div>}
        <div ref={bottomRef} />
      </section>

      {error && <p role="alert" className="mt-3 rounded-xl border border-[var(--error)]/20 bg-[var(--error)]/[0.05] px-4 py-2.5 text-xs text-[var(--error)]">{error}</p>}
      <form onSubmit={(event) => void send(event)} className="mt-3 flex items-end gap-2 rounded-2xl border border-white/10 bg-white/[0.035] p-2">
        <textarea value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
        }} maxLength={4000} rows={1} placeholder="اكتب سؤالك حول Messenger..." className="max-h-32 min-h-11 flex-1 resize-y bg-transparent px-3 py-3 text-sm text-white outline-none placeholder:text-white/35" />
        <button type="submit" disabled={!draft.trim() || loading} aria-label="إرسال السؤال" className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[var(--accent)] text-[var(--accent-foreground)] disabled:opacity-40"><Send className="h-4 w-4" /></button>
      </form>
    </main>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { supabase } from '@/lib/supabase';

type TrashItem = {
  id: string;
  item_type: 'post' | 'story' | 'messenger_story';
  caption: string | null;
  deleted_at: string;
  expires_at: string;
};

function isTrashItem(value: unknown): value is TrashItem {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as Record<string, unknown>;
  return typeof item.id === 'string'
    && (item.item_type === 'post' || item.item_type === 'story' || item.item_type === 'messenger_story')
    && (typeof item.caption === 'string' || item.caption === null)
    && typeof item.deleted_at === 'string'
    && typeof item.expires_at === 'string';
}

export default function TrashPage() {
  const { user } = useAuth();
  const [items, setItems] = useState<TrashItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const loadTrash = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError('');
    const { data, error: queryError } = await supabase.rpc('get_my_trash');
    if (queryError) {
      console.error('Trash items could not be loaded:', queryError);
      setError('تعذر تحميل العناصر المحذوفة.');
      setLoading(false);
      return;
    }
    if (!Array.isArray(data) || !data.every(isTrashItem)) {
      setError('تعذر قراءة قائمة العناصر المحذوفة.');
      setLoading(false);
      return;
    }
    setItems(data);
    setLoading(false);
  }, [user]);

  useEffect(() => {
    void loadTrash();
  }, [loadTrash]);

  const restore = async (item: TrashItem) => {
    setBusyId(item.id);
    setError('');
    const { error: restoreError } = await supabase.rpc('restore_my_content', {
      p_item_type: item.item_type,
      p_item_id: item.id,
    });
    if (restoreError) {
      console.error('Trash item could not be restored:', restoreError);
      setError('تعذر استعادة العنصر. ربما انتهت مدة الاسترجاع.');
    } else {
      setItems((current) => current.filter((entry) => entry.id !== item.id));
    }
    setBusyId(null);
  };

  return (
    <main dir="rtl" className="mx-auto min-h-[60vh] max-w-3xl px-4 py-8 text-[var(--text)]">
      <header className="mb-6 flex items-end justify-between gap-3">
        <div><h1 className="text-2xl font-bold">سلة الاسترجاع</h1><p className="mt-2 text-sm text-[var(--text)]/60">يمكن استعادة المنشورات والقصص خلال 14 يوماً من حذفها.</p></div>
        <button type="button" onClick={() => void loadTrash()} className="rounded-xl border border-white/10 px-3 py-2 text-sm">تحديث</button>
      </header>
      {error && <p role="alert" className="mb-4 rounded-xl border border-rose-400/20 bg-rose-400/5 p-3 text-sm text-rose-300">{error}</p>}
      {loading ? <p role="status" className="py-8 text-center text-sm text-[var(--text)]/60">جارٍ التحميل...</p>
        : items.length === 0 ? <p className="rounded-2xl border border-white/10 p-8 text-center text-sm text-[var(--text)]/60">لا توجد عناصر في سلة الاسترجاع.</p>
          : <ul className="space-y-3">{items.map((item) => <li key={`${item.item_type}:${item.id}`} className="flex items-center justify-between gap-4 rounded-2xl border border-white/10 bg-[var(--surface)] p-4">
            <div className="min-w-0"><p className="font-semibold">{item.item_type === 'post' ? 'منشور' : item.item_type === 'story' ? 'قصة' : 'حالة Messenger'}{item.caption ? `: ${item.caption}` : ''}</p><p className="mt-1 text-xs text-[var(--text)]/50">تنتهي مهلة الاسترجاع في {new Date(item.expires_at).toLocaleDateString()}</p></div>
            <button type="button" onClick={() => void restore(item)} disabled={busyId === item.id} className="shrink-0 rounded-xl bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent-foreground)] disabled:opacity-50">{busyId === item.id ? 'جارٍ الاستعادة...' : 'استعادة'}</button>
          </li>)}</ul>}
    </main>
  );
}

import { createContext, useContext, useEffect, useState, useCallback, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import { getStoredLanguage, translate } from '@/lib/i18n';
import { readBooleanPreference } from '@/lib/localPreferences';
import { getSafeMessengerErrorCode, getSafeMessengerErrorDiagnostics } from '@/lib/messengerQuery';

interface MessagesContextValue {
  unreadCount: number;
  refreshUnread: () => Promise<void>;
}

const MessagesContext = createContext<MessagesContextValue>({
  unreadCount: 0,
  refreshUnread: async () => {},
});

export function MessagesProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [unreadCount, setUnreadCount] = useState(0);
  const [incomingMessage, setIncomingMessage] = useState<{ id: string; senderId: string } | null>(null);
  const [incomingCall, setIncomingCall] = useState<{ id: string; callerId: string; callType: 'audio' | 'video' } | null>(null);

  const refreshUnread = useCallback(async () => {
    if (!user) {
      setUnreadCount(0);
      setIncomingMessage(null);
      setIncomingCall(null);
      return;
    }
    try {
      const { data: count, error } = await supabase.rpc('count_my_unread_messages');
      if (error) {
        console.error('Unread message count could not be refreshed:', getSafeMessengerErrorDiagnostics(error));
        return;
      }
      setUnreadCount(Number(count) || 0);
    } catch (error) {
      console.error('Unread message count request failed:', getSafeMessengerErrorDiagnostics(error));
      return;
    }
  }, [user]);

  useEffect(() => {
    if (!user) {
      setUnreadCount(0);
      setIncomingMessage(null);
      setIncomingCall(null);
      return;
    }

    void refreshUnread();

    // Filter on the server so a client is not woken by every message written in
    // the system. The channel name is stable so a re-render does not resubscribe.
    const channel = supabase
      .channel(`unread:${user.id}`, { config: { private: true } })
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'messages',
          filter: `receiver_id=eq.${user.id}`,
        },
        (payload) => {
          void refreshUnread();
          if (payload.eventType === 'INSERT') {
            const message = payload.new as { id?: string; sender_id?: string };
            if (!message.id || !message.sender_id || message.sender_id === user.id) return;
            const notificationsEnabled = areMessageNotificationsEnabled();
            if (notificationsEnabled && window.location.pathname !== `/chat/${message.sender_id}`) {
              setIncomingMessage({ id: message.id, senderId: message.sender_id });
            }
            if (
              document.visibilityState === 'hidden'
              && typeof Notification !== 'undefined'
              && Notification.permission === 'granted'
              && notificationsEnabled
            ) {
              try {
                const notification = new Notification('Deep-Signal', {
                  body: translate(getStoredLanguage(), 'newMessageNotification'),
                  tag: `message-${message.sender_id}`,
                });
                notification.onclick = () => {
                  window.focus();
                  navigate(`/chat/${message.sender_id}`, { state: { messengerReturnTo: '/feed' } });
                  notification.close();
                };
              } catch (error) {
                console.error('System notification could not be displayed:', error);
              }
            }
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'messenger_calls',
          filter: `recipient_id=eq.${user.id}`,
        },
        (payload) => {
          const call = payload.new as {
            id?: string;
            caller_id?: string;
            call_type?: 'audio' | 'video';
            status?: string;
            offer_description?: unknown;
          };
          if (!call.id || !call.caller_id) return;
          if (call.status !== 'ringing') {
            setIncomingCall((previous) => previous?.id === call.id ? null : previous);
            return;
          }
          if (!call.offer_description || window.location.pathname === `/chat/${call.caller_id}`) return;
          setIncomingCall({
            id: call.id,
            callerId: call.caller_id,
            callType: call.call_type === 'audio' ? 'audio' : 'video',
          });
        }
      )
      .subscribe((status, error) => {
        if (status !== 'CHANNEL_ERROR' && status !== 'TIMED_OUT') return;
        console.warn('Messenger notification Realtime subscription is unavailable:', {
          status,
          code: getSafeMessengerErrorCode(error),
        });
      });

    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void refreshUnread();
    };
    document.addEventListener('visibilitychange', refreshWhenVisible);

    return () => {
      document.removeEventListener('visibilitychange', refreshWhenVisible);
      void supabase.removeChannel(channel);
    };
  }, [navigate, user, refreshUnread]);

  useEffect(() => {
    if (!incomingMessage) return;
    const timer = window.setTimeout(() => setIncomingMessage(null), 5000);
    return () => window.clearTimeout(timer);
  }, [incomingMessage]);

  useEffect(() => {
    if (!incomingCall) return;
    const timer = window.setTimeout(() => setIncomingCall(null), 45_000);
    return () => window.clearTimeout(timer);
  }, [incomingCall]);

  return (
    <MessagesContext.Provider value={{ unreadCount, refreshUnread }}>
      {children}
      {incomingMessage && (
        <button
          type="button"
          onClick={() => {
            navigate(`/chat/${incomingMessage.senderId}`, { state: { messengerReturnTo: '/feed' } });
            setIncomingMessage(null);
          }}
          className="fixed inset-x-3 bottom-[calc(82px+env(safe-area-inset-bottom))] z-[70] mx-auto flex max-w-sm items-center gap-3 rounded-xl border border-[var(--accent)]/25 bg-[var(--surface)] p-3 text-start text-sm text-[var(--text)] shadow-2xl lg:inset-x-auto lg:end-5 lg:bottom-5"
          aria-live="polite"
        >
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">●</span>
          <span className="min-w-0 flex-1">{translate(getStoredLanguage(), 'newMessageNotification')}</span>
        </button>
      )}
      {incomingCall && (
        <button
          type="button"
          onClick={() => {
            navigate(`/chat/${incomingCall.callerId}`, { state: { messengerReturnTo: '/feed' } });
            setIncomingCall(null);
          }}
          className="fixed inset-x-3 bottom-[calc(82px+env(safe-area-inset-bottom))] z-[71] mx-auto flex max-w-sm items-center gap-3 rounded-xl border border-emerald-400/30 bg-[var(--surface)] p-3 text-start text-sm text-[var(--text)] shadow-2xl lg:inset-x-auto lg:bottom-20 lg:end-5"
          aria-live="assertive"
        >
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-emerald-400/10 text-emerald-300">☎</span>
          <span className="min-w-0 flex-1">{incomingCall.callType === 'audio' ? 'مكالمة صوتية واردة' : 'مكالمة فيديو واردة'}</span>
          <span className="shrink-0 text-[10px] font-semibold text-emerald-300">فتح</span>
        </button>
      )}
    </MessagesContext.Provider>
  );
}

export function useMessages() {
  return useContext(MessagesContext);
}

function areMessageNotificationsEnabled(): boolean {
  return readBooleanPreference('messages');
}

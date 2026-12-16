import { CircleDot, Home, MessageCircle, Phone, Sparkles, Users } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { appFeatures } from '@/lib/appFeatures';
import { useMessages } from '@/context/MessagesContext';

const links = [
  { to: '/feed', label: 'الرئيسية', Icon: Home },
  { to: '/chat', label: 'الرسائل', Icon: MessageCircle },
  { to: '/messenger/calls', label: 'المكالمات', Icon: Phone },
  { to: '/messenger/groups', label: 'المجموعات', Icon: Users },
  { to: '/messenger/status', label: 'الحالة', Icon: CircleDot },
  ...(appFeatures.jokalAI ? [{ to: '/messenger/assistant', label: 'المساعد', Icon: Sparkles }] : []),
];

export default function MessengerNavigation() {
  const location = useLocation();
  const { unreadCount } = useMessages();
  const state = location.state as { messengerReturnTo?: unknown } | null;
  const returnTo = typeof state?.messengerReturnTo === 'string'
    && state.messengerReturnTo.startsWith('/')
    && !state.messengerReturnTo.startsWith('//')
    && !state.messengerReturnTo.startsWith('/chat')
    && !state.messengerReturnTo.startsWith('/messenger')
    ? state.messengerReturnTo
    : '/feed';

  return (
    <nav
      aria-label="Messenger"
      className="fixed inset-x-0 bottom-0 z-50 border-t border-[var(--border)] bg-[var(--surface)]/95 pb-[env(safe-area-inset-bottom)] text-[var(--text)] shadow-[0_-12px_40px_rgba(0,0,0,.4)] backdrop-blur-xl"
      dir="ltr"
    >
      <div className="mx-auto flex h-[var(--mobile-nav-height)] max-w-3xl items-stretch px-1 sm:px-3">
        {links.map(({ to, label, Icon }) => {
          const active = to === '/chat'
            ? location.pathname === '/chat' || location.pathname.startsWith('/chat/')
            : location.pathname === to || location.pathname.startsWith(`${to}/`);
          return (
            <Link
              key={to}
              to={to}
              state={to === '/feed' ? undefined : { messengerReturnTo: returnTo }}
              aria-current={active ? 'page' : undefined}
              aria-label={label}
              className={`relative flex min-w-0 flex-1 flex-col items-center justify-center gap-1 px-0.5 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)] ${
                active ? 'text-[var(--accent)]' : 'text-white/65 hover:text-white'
              }`}
            >
              <span className="relative">
                <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                {to === '/chat' && unreadCount > 0 && <span className="absolute -end-2 -top-2 grid min-h-4 min-w-4 place-items-center rounded-full bg-rose-500 px-1 text-[9px] font-bold text-white">{unreadCount > 99 ? '99+' : unreadCount}</span>}
              </span>
              <span className="hidden max-w-full truncate text-[9px] font-medium sm:inline">{label}</span>
              {active && <span className="absolute inset-x-[32%] top-0 h-0.5 rounded-full bg-current" />}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

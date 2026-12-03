import { ArrowLeft, CircleDot, Home, MessageCircle, Phone, Sparkles, Users } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';

const links = [
  { to: '/chat', label: 'Chats', Icon: MessageCircle },
  { to: '/messenger/calls', label: 'Calls', Icon: Phone },
  { to: '/messenger/groups', label: 'Groups', Icon: Users },
  { to: '/messenger/status', label: 'Status', Icon: CircleDot },
  { to: '/messenger/assistant', label: 'AI Assistant', Icon: Sparkles },
];

export default function MessengerNavigation() {
  const location = useLocation();
  const navigate = useNavigate();
  const state = location.state as { messengerReturnTo?: unknown } | null;
  const returnTo = typeof state?.messengerReturnTo === 'string'
    && state.messengerReturnTo.startsWith('/')
    && !state.messengerReturnTo.startsWith('//')
    && !state.messengerReturnTo.startsWith('/chat')
    && !state.messengerReturnTo.startsWith('/messenger')
    ? state.messengerReturnTo
    : '/feed';

  return (
    <header className="sticky top-0 z-40 border-b border-[var(--border)] bg-[var(--surface)]/95 text-[var(--text)] shadow-lg backdrop-blur-xl">
      <div className="mx-auto flex min-h-16 max-w-[1500px] items-center gap-3 px-3 sm:px-6">
        <button
          type="button"
          onClick={() => navigate(returnTo, { replace: false })}
          aria-label="العودة إلى Deep Signal"
          className="inline-flex h-10 shrink-0 items-center gap-2 rounded-xl border border-white/10 px-3 text-xs font-semibold text-white/75 transition hover:border-[var(--accent)]/40 hover:bg-white/[0.05] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <Home className="hidden h-4 w-4 sm:block" aria-hidden="true" />
          <span className="hidden sm:inline">Deep Signal</span>
        </button>

        <nav aria-label="Messenger" className="flex min-w-0 flex-1 items-center justify-end gap-1 overflow-x-auto sm:justify-center">
          {links.map(({ to, label, Icon }) => {
            const active = to === '/chat'
              ? location.pathname === '/chat' || location.pathname.startsWith('/chat/')
              : location.pathname === to || location.pathname.startsWith(`${to}/`);
            return (
              <Link
                key={to}
                to={to}
                state={{ messengerReturnTo: returnTo }}
                aria-current={active ? 'page' : undefined}
                className={`inline-flex min-h-10 shrink-0 items-center gap-2 rounded-xl px-2.5 text-[11px] font-semibold transition sm:px-3 sm:text-xs ${
                  active
                    ? 'bg-[var(--accent)]/15 text-[var(--accent)]'
                    : 'text-white/55 hover:bg-white/[0.05] hover:text-white'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span className="hidden md:inline">{label}</span>
              </Link>
            );
          })}
        </nav>
      </div>
    </header>
  );
}

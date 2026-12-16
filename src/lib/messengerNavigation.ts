export const mobileNavigationRoutes = {
  home: '/feed',
  reels: '/reels',
  rooms: '/rooms',
  search: '/search',
  ai: '/jokal',
} as const;

export type ProtectedNavigationElement = 'navbar' | 'mobile-nav' | 'messenger-nav';

export function getProtectedNavigationElements(pathname: string): readonly ProtectedNavigationElement[] {
  const isMessengerRoute = pathname === '/chat'
    || pathname.startsWith('/chat/')
    || pathname === '/messenger'
    || pathname.startsWith('/messenger/');

  return isMessengerRoute ? ['messenger-nav'] : ['navbar', 'mobile-nav'];
}

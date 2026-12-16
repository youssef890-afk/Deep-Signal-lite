export type NativeBackAction = 'dismiss-modal' | 'navigate-back' | 'navigate-feed' | 'exit';

export function getNativeBackAction(
  pathname: string,
  hasModal: boolean,
  historyIndex: number,
): NativeBackAction {
  if (hasModal) return 'dismiss-modal';
  if (Number.isFinite(historyIndex) && historyIndex > 0) return 'navigate-back';
  if (pathname !== '/feed' && pathname !== '/login') return 'navigate-feed';
  return 'exit';
}

/** Build a valid, user-scoped fallback username for profile recovery. */
export function buildRecoveryUsername(username: unknown, userId: string): string {
  const suffix = userId.replace(/-/g, '').slice(-8).toLowerCase();
  const normalized = typeof username === 'string'
    ? username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 21)
    : '';
  const base = normalized.length >= 3 ? normalized : 'user';

  return `${base}_${suffix}`;
}

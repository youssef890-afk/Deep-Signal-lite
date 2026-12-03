import { Capacitor } from '@capacitor/core';

const PUBLIC_API_ORIGIN = import.meta.env.VITE_PUBLIC_API_ORIGIN?.trim();

export function publicApiUrl(path: string) {
  if (!Capacitor.isNativePlatform()) return path;
  if (!PUBLIC_API_ORIGIN) throw new Error('API_ORIGIN_NOT_CONFIGURED');

  try {
    const origin = new URL(PUBLIC_API_ORIGIN);
    if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password) {
      throw new Error('Invalid public API origin.');
    }
    return new URL(path, origin).toString();
  } catch {
    throw new Error('API_ORIGIN_NOT_CONFIGURED');
  }
}

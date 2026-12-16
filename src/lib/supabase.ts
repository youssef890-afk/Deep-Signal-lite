import { createClient } from '@supabase/supabase-js';
import { readSupabaseConfig } from './supabaseConfig';

/**
 * Supabase client.
 *
 * Only the publishable/anon key belongs here. The service-role key must never
 * be used in the browser: it bypasses Row Level Security.
 */
const config = readSupabaseConfig();
const AUTH_PERSISTENCE_KEY = 'ds-auth-persistence';
const SUPABASE_QUERY_TIMEOUT_MS = 15_000;
const SUPABASE_STORAGE_UPLOAD_TIMEOUT_MS = 120_000;

const fetchWithQueryTimeout: typeof fetch = (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const isStorageUpload = url.includes('/storage/v1/object/')
    && (method === 'POST' || method === 'PUT');
  const isTimedSupabaseRequest = url.includes('/rest/v1/')
    || url.includes('/auth/v1/')
    || isStorageUpload;
  if (!isTimedSupabaseRequest) {
    return fetch(input, init);
  }

  const controller = new AbortController();
  const requestSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const abortRequest = () => controller.abort();
  if (requestSignal?.aborted) abortRequest();
  else requestSignal?.addEventListener('abort', abortRequest, { once: true });

  const timeoutId = window.setTimeout(
    abortRequest,
    isStorageUpload ? SUPABASE_STORAGE_UPLOAD_TIMEOUT_MS : SUPABASE_QUERY_TIMEOUT_MS,
  );
  return fetch(input, { ...init, signal: controller.signal }).finally(() => {
    window.clearTimeout(timeoutId);
    requestSignal?.removeEventListener('abort', abortRequest);
  });
};

function persistenceMode() {
  return window.sessionStorage.getItem(AUTH_PERSISTENCE_KEY) ?? 'local';
}

const authStorage = {
  getItem(key: string) {
    const sessionValue = window.sessionStorage.getItem(key);
    const localValue = window.localStorage.getItem(key);
    return persistenceMode() === 'session'
      ? sessionValue ?? localValue
      : localValue ?? sessionValue;
  },
  setItem(key: string, value: string) {
    if (persistenceMode() === 'session') {
      window.sessionStorage.setItem(key, value);
      window.localStorage.removeItem(key);
      return;
    }
    window.localStorage.setItem(key, value);
    window.sessionStorage.removeItem(key);
  },
  removeItem(key: string) {
    window.localStorage.removeItem(key);
    window.sessionStorage.removeItem(key);
  },
};

export function setAuthPersistence(rememberMe: boolean) {
  window.sessionStorage.setItem(AUTH_PERSISTENCE_KEY, rememberMe ? 'local' : 'session');
}

if (!config.ready) {
  throw new Error(`Missing environment variables: ${config.missing.join(', ')}`);
}

export const supabase = createClient(config.url, config.anonKey, {
  global: { fetch: fetchWithQueryTimeout },
  auth: {
    persistSession: true,
    storage: authStorage,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
  realtime: {
    params: { eventsPerSecond: 10 },
  },
});

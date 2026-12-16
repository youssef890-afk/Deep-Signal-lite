import { useEffect, useState } from 'react';
import { readSupabaseConfig } from './supabaseConfig';
import { supabase } from './supabase';

const PRIVATE_MEDIA_BUCKETS = new Set(['avatars', 'posts', 'stories']);
const SIGNED_URL_TTL_SECONDS = 60 * 60;
const SIGNED_URL_REUSE_MS = 50 * 60 * 1000;
const signedUrlCache = new Map<string, { url: string; expiresAt: number }>();
const config = readSupabaseConfig();
const supabaseOrigin = config.ready ? new URL(config.url).origin : null;

interface StorageObject {
  bucket: string;
  path: string;
}

export interface SignedMediaUrlState {
  url: string | null;
  loading: boolean;
  error: boolean;
}

function parsePrivateStorageUrl(source: string): StorageObject | null {
  if (!supabaseOrigin) return null;
  let url: URL;
  try {
    url = new URL(source);
  } catch {
    return null;
  }
  if (url.origin !== supabaseOrigin) return null;

  const segments = url.pathname.split('/').filter(Boolean);
  const objectIndex = segments.findIndex((segment, index) => (
    segment === 'object' && ['public', 'sign', 'authenticated'].includes(segments[index + 1])
  ));
  if (objectIndex < 0) return null;
  const bucket = segments[objectIndex + 2];
  if (!bucket || !PRIVATE_MEDIA_BUCKETS.has(bucket)) return null;
  try {
    const path = segments.slice(objectIndex + 3).map((part) => decodeURIComponent(part)).join('/');
    return path ? { bucket, path } : null;
  } catch {
    return null;
  }
}

async function resolveStorageMediaUrl(source: string): Promise<string> {
  const object = parsePrivateStorageUrl(source);
  if (!object) return source;
  const cached = signedUrlCache.get(source);
  if (cached && cached.expiresAt > Date.now()) return cached.url;

  const { data, error } = await supabase.storage.from(object.bucket).createSignedUrl(object.path, SIGNED_URL_TTL_SECONDS);
  if (error) throw error;
  signedUrlCache.set(source, { url: data.signedUrl, expiresAt: Date.now() + SIGNED_URL_REUSE_MS });
  return data.signedUrl;
}

export function useSignedMediaUrl(source?: string | null): SignedMediaUrlState {
  const [state, setState] = useState<SignedMediaUrlState & { source: string | null }>({
    source: source ?? null,
    url: null,
    loading: Boolean(source),
    error: false,
  });
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (!source || !parsePrivateStorageUrl(source)) return undefined;
    const timer = window.setTimeout(() => setRefreshKey((key) => key + 1), SIGNED_URL_REUSE_MS);
    return () => window.clearTimeout(timer);
  }, [refreshKey, source]);

  useEffect(() => {
    let active = true;
    if (!source) {
      setState({ source: null, url: null, loading: false, error: false });
      return () => { active = false; };
    }

    setState({ source, url: null, loading: true, error: false });
    void resolveStorageMediaUrl(source)
      .then((url) => {
        if (active) setState({ source, url, loading: false, error: false });
      })
      .catch((error: unknown) => {
        console.error('Private media URL could not be resolved:', error);
        if (active) setState({ source, url: null, loading: false, error: true });
      });
    return () => { active = false; };
  }, [refreshKey, source]);

  return state.source === (source ?? null)
    ? state
    : { url: null, loading: Boolean(source), error: false };
}

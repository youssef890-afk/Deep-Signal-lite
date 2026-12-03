import { createHmac } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { applyApiCors } from './_lib/cors.js';

const STUN_SERVER = Object.freeze({ urls: 'stun:stun.l.google.com:19302' });

function sendError(res, status, code, error) {
  return res.status(status).json({ error, code });
}

function configuredTurnUrls(value) {
  if (!value) return [];
  const urls = value.split(',').map((item) => item.trim()).filter(Boolean);
  if (!urls.length || urls.length > 8) return [];
  if (urls.some((value) => {
    try {
      const match = value.match(/^(turns?):(?:\/\/)?([^/?#]+)(\?[^#]*)?$/i);
      if (!match || match[2].includes('@')) return true;
      const host = new URL(`https://${match[2]}`);
      if (!host.hostname || host.username || host.password || host.pathname !== '/') return true;
      const params = new URLSearchParams(match[3] || '');
      return [...params.entries()].some(([key, parameter]) => (
        key !== 'transport' || !['udp', 'tcp'].includes(parameter.toLowerCase())
      ));
    } catch {
      return true;
    }
  })) return [];
  return urls;
}

export default async function handler(req, res) {
  const originAllowed = applyApiCors(req, res);
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') {
    return originAllowed
      ? res.status(204).end()
      : sendError(res, 403, 'ORIGIN_NOT_ALLOWED', 'Request origin is not allowed.');
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only POST is supported.');
  }

  const authorization = req.headers.authorization;
  const tokenMatch = typeof authorization === 'string'
    ? authorization.match(/^Bearer\s+(.+)$/i)
    : null;
  if (!tokenMatch) return sendError(res, 401, 'AUTH_REQUIRED', 'Sign in is required to make a call.');

  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) {
    console.error('TURN credential endpoint is missing Supabase server configuration.');
    return sendError(res, 503, 'SUPABASE_NOT_CONFIGURED', 'Call services are not configured.');
  }

  const turnUrls = configuredTurnUrls(process.env.TURN_URIS);
  const sharedSecret = process.env.TURN_SHARED_SECRET;
  if (!turnUrls.length || !sharedSecret) {
    console.warn('TURN relay is not configured; calls will rely on STUN.');
    return sendError(res, 503, 'TURN_NOT_CONFIGURED', 'A TURN relay is not configured.');
  }

  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: {
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${tokenMatch[1].trim()}`,
      },
    },
  });

  try {
    const { data, error } = await supabase.auth.getUser(tokenMatch[1].trim());
    if (error || !data.user) return sendError(res, 401, 'AUTH_REQUIRED', 'Sign in again to make a call.');

    const { data: quotaAllowed, error: quotaError } = await supabase.rpc('consume_messenger_turn_credential_quota');
    if (quotaError) {
      console.error('TURN credential rate limit could not be checked.');
      return sendError(res, 503, 'CALL_CREDENTIALS_UNAVAILABLE', 'Call credentials are temporarily unavailable.');
    }
    if (quotaAllowed !== true) {
      res.setHeader('Retry-After', '60');
      return sendError(res, 429, 'CALL_CREDENTIAL_RATE_LIMIT', 'Too many call credential requests. Try again shortly.');
    }

    const configuredTtl = Number.parseInt(process.env.TURN_TTL_SECONDS || '300', 10);
    const ttlSeconds = Number.isFinite(configuredTtl)
      ? Math.min(600, Math.max(60, configuredTtl))
      : 300;
    const username = `${Math.floor(Date.now() / 1000) + ttlSeconds}:${data.user.id}`;
    const credential = createHmac('sha1', sharedSecret).update(username).digest('base64');

    return res.status(200).json({
      iceServers: [
        STUN_SERVER,
        { urls: turnUrls, username, credential },
      ],
      expiresIn: ttlSeconds,
    });
  } catch (error) {
    console.error('TURN credential authentication failed:', error instanceof Error ? error.message : 'Unknown error');
    return sendError(res, 503, 'CALL_CREDENTIALS_UNAVAILABLE', 'Call credentials are temporarily unavailable.');
  }
}

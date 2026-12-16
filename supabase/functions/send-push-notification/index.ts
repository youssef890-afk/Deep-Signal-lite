import { createClient } from 'npm:@supabase/supabase-js@2';

const MAX_TITLE_LENGTH = 100;
const MAX_BODY_LENGTH = 160;
const MAX_REQUEST_LENGTH = 8_192;
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const FCM_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const encoder = new TextEncoder();

type MessageRecord = {
  id: string;
  sender_id: string;
  receiver_id: string;
  content: string;
  message_type: string;
};

type FcmTokenResponse = {
  access_token: string;
  expires_in: number;
};

type FcmSendResult = {
  ok: boolean;
  invalidToken: boolean;
};

let cachedAccessToken: { value: string; expiresAt: number } | undefined;

function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('origin') ?? '';
  const allowedOrigins = (Deno.env.get('ALLOWED_ORIGINS') ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
  if (allowedOrigins.includes(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

function jsonResponse(
  body: unknown,
  headers: Record<string, string>,
  status = 200,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function cleanText(value: string): string {
  return [...value]
    .map((character) => {
      const code = character.charCodeAt(0);
      return code <= 0x1f || code === 0x7f ? ' ' : character;
    })
    .join('')
    .trim();
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function pemToBytes(pem: string): Uint8Array {
  const base64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\\n/g, '\n')
    .replace(/\s/g, '');
  const binary = atob(base64);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function createFirebaseAccessToken(
  clientEmail: string,
  privateKey: string,
): Promise<string> {
  if (cachedAccessToken && cachedAccessToken.expiresAt > Date.now() + 60_000) {
    return cachedAccessToken.value;
  }

  const now = Math.floor(Date.now() / 1_000);
  const jwtHeader = toBase64Url(encoder.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const jwtClaims = toBase64Url(encoder.encode(JSON.stringify({
    iss: clientEmail,
    scope: FCM_SCOPE,
    aud: FCM_TOKEN_URL,
    iat: now,
    exp: now + 3_600,
  })));
  const unsignedJwt = `${jwtHeader}.${jwtClaims}`;
  const signingKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToBytes(privateKey),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signingKey, encoder.encode(unsignedJwt)),
  );
  const assertion = `${unsignedJwt}.${toBase64Url(signature)}`;
  const response = await fetch(FCM_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  if (!response.ok) {
    console.error('Firebase OAuth token request failed', { status: response.status });
    throw new Error('Firebase authentication failed');
  }

  const tokenData = await response.json() as FcmTokenResponse;
  if (!tokenData.access_token || !Number.isFinite(tokenData.expires_in)) {
    throw new Error('Firebase returned an invalid OAuth token response');
  }

  cachedAccessToken = {
    value: tokenData.access_token,
    expiresAt: Date.now() + tokenData.expires_in * 1_000,
  };
  return tokenData.access_token;
}

function isInvalidRegistrationToken(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return false;
  const error = payload.error;
  if (!error || typeof error !== 'object') return false;
  if ('status' in error && error.status === 'UNREGISTERED') return true;
  if (!('details' in error) || !Array.isArray(error.details)) return false;
  return error.details.some((detail) => (
    detail
    && typeof detail === 'object'
    && 'errorCode' in detail
    && detail.errorCode === 'UNREGISTERED'
  ));
}

async function sendFcmMessage(
  projectId: string,
  accessToken: string,
  token: string,
  title: string,
  body: string,
  messageId: string,
): Promise<FcmSendResult> {
  const response = await fetch(
    `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: {
          token,
          notification: { title, body },
          data: { type: 'direct_message', message_id: messageId },
          android: { priority: 'high' },
        },
      }),
    },
  );

  if (response.ok) return { ok: true, invalidToken: false };
  const errorPayload: unknown = await response.json().catch(() => null);
  console.error('Firebase Cloud Messaging request failed', {
    status: response.status,
    invalidToken: isInvalidRegistrationToken(errorPayload),
  });
  return {
    ok: false,
    invalidToken: isInvalidRegistrationToken(errorPayload),
  };
}

Deno.serve(async (request) => {
  const headers = corsHeaders(request);
  const origin = request.headers.get('origin');
  if (origin !== null && !headers['Access-Control-Allow-Origin']) {
    return jsonResponse({ error: 'Origin not allowed' }, headers, 403);
  }
  if (request.method === 'OPTIONS') return new Response('ok', { headers });
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, headers, 405);
  }

  const authorization = request.headers.get('Authorization');
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const firebaseProjectId = Deno.env.get('FIREBASE_PROJECT_ID');
  const firebaseClientEmail = Deno.env.get('FIREBASE_CLIENT_EMAIL');
  const firebasePrivateKey = Deno.env.get('FIREBASE_PRIVATE_KEY');
  if (
    !authorization
    || !supabaseUrl
    || !anonKey
    || !serviceRoleKey
    || !firebaseProjectId
    || !firebaseClientEmail
    || !firebasePrivateKey
  ) {
    return jsonResponse({ error: 'Push notification service is not configured' }, headers, 503);
  }
  if (!/^[a-z0-9][a-z0-9-]{4,}[a-z0-9]$/.test(firebaseProjectId)) {
    return jsonResponse({ error: 'Firebase project configuration is invalid' }, headers, 503);
  }

  let requestBody: unknown;
  try {
    const rawBody = await request.text();
    if (rawBody.length > MAX_REQUEST_LENGTH) {
      return jsonResponse({ error: 'Request body is too large' }, headers, 413);
    }
    requestBody = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ error: 'Invalid request body' }, headers, 400);
  }
  if (!requestBody || typeof requestBody !== 'object') {
    return jsonResponse({ error: 'Invalid request body' }, headers, 400);
  }

  const { user_id: userId, title: rawTitle, body: rawNotificationBody, message_id: messageId } =
    requestBody as Record<string, unknown>;
  if (
    !isUuid(userId)
    || !isUuid(messageId)
    || typeof rawTitle !== 'string'
    || typeof rawNotificationBody !== 'string'
  ) {
    return jsonResponse({ error: 'Invalid notification fields' }, headers, 400);
  }
  const title = cleanText(rawTitle);
  const body = cleanText(rawNotificationBody);
  if (
    !title
    || title.length > MAX_TITLE_LENGTH
    || !body
    || body.length > MAX_BODY_LENGTH
  ) {
    return jsonResponse({ error: 'Invalid notification title or body' }, headers, 400);
  }

  const bearerToken = authorization.replace(/^Bearer\s+/i, '');
  const isServiceRoleRequest = bearerToken === serviceRoleKey;
  let senderId: string | undefined;
  if (!isServiceRoleRequest) {
    const authClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: authData, error: authError } = await authClient.auth.getUser();
    if (authError || !authData.user) {
      return jsonResponse({ error: 'Authentication required' }, headers, 401);
    }
    senderId = authData.user.id;
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: message, error: messageError } = await admin
    .from('messages')
    .select('id, sender_id, receiver_id, content, message_type')
    .eq('id', messageId)
    .maybeSingle();
  if (messageError) {
    console.error('Could not verify push notification message', { code: messageError.code });
    return jsonResponse({ error: 'Unable to verify message' }, headers, 500);
  }
  if (!message) return jsonResponse({ error: 'Message not found' }, headers, 404);

  const verifiedMessage = message as MessageRecord;
  if (verifiedMessage.receiver_id !== userId) {
    return jsonResponse({ error: 'Notification recipient does not match the message' }, headers, 403);
  }
  if (senderId && verifiedMessage.sender_id !== senderId) {
    return jsonResponse({ error: 'Only the message sender may notify its recipient' }, headers, 403);
  }

  const expectedBody = verifiedMessage.message_type === 'audio'
    ? 'Voice message'
    : [...cleanText(verifiedMessage.content)].slice(0, MAX_BODY_LENGTH).join('');
  if (body !== expectedBody) {
    return jsonResponse({ error: 'Notification body does not match the message' }, headers, 400);
  }

  const { data: devices, error: deviceError } = await admin
    .from('user_devices')
    .select('fcm_token')
    .eq('user_id', userId);
  if (deviceError) {
    console.error('Could not load push devices', { code: deviceError.code });
    return jsonResponse({ error: 'Unable to load recipient devices' }, headers, 500);
  }
  const tokens = [...new Set((devices ?? [])
    .map((device) => device.fcm_token)
    .filter((token): token is string => typeof token === 'string' && token.length > 0))];
  if (!tokens.length) return jsonResponse({ sent: 0 }, headers);

  let accessToken: string;
  try {
    accessToken = await createFirebaseAccessToken(firebaseClientEmail, firebasePrivateKey);
  } catch {
    console.error('Firebase authentication could not be completed');
    return jsonResponse({ error: 'Firebase authentication failed' }, headers, 502);
  }

  const results = await Promise.all(tokens.map(async (token) => ({
    token,
    result: await sendFcmMessage(
      firebaseProjectId,
      accessToken,
      token,
      title,
      body,
      verifiedMessage.id,
    ),
  })));
  const invalidTokens = results.filter(({ result }) => result.invalidToken).map(({ token }) => token);
  if (invalidTokens.length) {
    const { error: deleteError } = await admin
      .from('user_devices')
      .delete()
      .eq('user_id', userId)
      .in('fcm_token', invalidTokens);
    if (deleteError) {
      console.error('Could not remove invalid push tokens', { code: deleteError.code });
    }
  }

  const sent = results.filter(({ result }) => result.ok).length;
  if (sent === 0 && results.length > 0) {
    return jsonResponse({ error: 'Firebase did not accept the notification' }, headers, 502);
  }
  return jsonResponse({ sent, failed: results.length - sent }, headers);
});

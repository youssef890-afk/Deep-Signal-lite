import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import chatHandler, { callProvider } from '../api/chat.js';
import { isLiteDeployment } from '../api/_lib/app-flavor.js';
import { applyApiCors } from '../api/_lib/cors.js';
import aiChatHandler from '../api/ai/chat.js';
import speechHandler from '../api/ai/speech.js';
import turnCredentialsHandler from '../api/turn-credentials.js';

function responseRecorder() {
  return {
    headers: new Map(),
    statusCode: 200,
    setHeader(name, value) {
      this.headers.set(name, value);
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    writeHead(code, headers = {}) {
      this.statusCode = code;
      for (const [name, value] of Object.entries(headers)) this.headers.set(name, value);
      return this;
    },
    end(body) {
      if (body !== undefined) this.body = body;
      this.ended = true;
      return this;
    },
  };
}

test('Max-only API deployment gate blocks Lite without blocking Max', () => {
  assert.equal(isLiteDeployment('lite'), true);
  assert.equal(isLiteDeployment('max'), false);
  assert.equal(isLiteDeployment(undefined), true);
});

test('Capacitor origin receives only the required API CORS headers', () => {
  const headers = new Map();
  const response = { setHeader: (name, value) => headers.set(name, value) };
  const allowed = applyApiCors(
    { headers: { origin: 'capacitor://localhost' } },
    response,
  );
  assert.equal(allowed, true);
  assert.equal(headers.get('Access-Control-Allow-Origin'), 'capacitor://localhost');
  assert.equal(headers.get('Access-Control-Allow-Headers'), 'Authorization, Content-Type');

  const blockedHeaders = new Map();
  const blocked = applyApiCors(
    { headers: { origin: 'https://untrusted.example' } },
    { setHeader: (name, value) => blockedHeaders.set(name, value) },
  );
  assert.equal(blocked, false);
  assert.equal(blockedHeaders.has('Access-Control-Allow-Origin'), false);
});

test('AI, speech, and call credential APIs accept Capacitor preflight requests', async () => {
  for (const handler of [aiChatHandler, speechHandler, turnCredentialsHandler]) {
    const response = responseRecorder();
    await handler({ method: 'OPTIONS', headers: { origin: 'capacitor://localhost' } }, response);
    assert.equal(response.statusCode, 204);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'capacitor://localhost');
    assert.equal(response.ended, true);
  }
});

test('Jokal chat and speech endpoints are available in Lite and report missing providers', async () => {
  const previousFlavor = process.env.VITE_APP_FLAVOR;
  const previousServerFlavor = process.env.DEEP_SIGNAL_APP_FLAVOR;
  const previousGeminiKey = process.env.GEMINI_API_KEY;
  const previousSupabaseUrl = process.env.SUPABASE_URL;
  const previousSupabaseAnonKey = process.env.SUPABASE_ANON_KEY;
  process.env.VITE_APP_FLAVOR = 'lite';
  process.env.DEEP_SIGNAL_APP_FLAVOR = 'lite';
  process.env.GEMINI_API_KEY = '';

  try {
    const chatResponse = responseRecorder();
    await chatHandler({ method: 'POST', headers: {}, body: {} }, chatResponse);
    assert.equal(chatResponse.statusCode, 500);
    assert.equal(chatResponse.body.code, 'SERVICE_NOT_CONFIGURED');

    const speechResponse = responseRecorder();
    await speechHandler(
      { method: 'POST', headers: {}, body: { text: 'Hello.', voice: 'female' } },
      speechResponse,
    );
    assert.equal(speechResponse.statusCode, 503);
    assert.equal(speechResponse.body.code, 'PROVIDER_NOT_CONFIGURED');
  } finally {
    if (previousFlavor === undefined) delete process.env.VITE_APP_FLAVOR;
    else process.env.VITE_APP_FLAVOR = previousFlavor;
    if (previousServerFlavor === undefined) delete process.env.DEEP_SIGNAL_APP_FLAVOR;
    else process.env.DEEP_SIGNAL_APP_FLAVOR = previousServerFlavor;
    if (previousGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousGeminiKey;
    if (previousSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = previousSupabaseUrl;
    if (previousSupabaseAnonKey === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = previousSupabaseAnonKey;
  }
});

test('Messenger assistant uses authenticated Jokal quota and a Messenger-specific system prompt', async () => {
  const previousKey = process.env.GEMINI_API_KEY;
  const previousSupabaseUrl = process.env.SUPABASE_URL;
  const previousSupabaseAnonKey = process.env.SUPABASE_ANON_KEY;
  const originalFetch = globalThis.fetch;
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  process.env.SUPABASE_URL = 'https://test-project.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'test-anon-key';
  let quotaMode;
  let modelRequest;

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/auth/v1/user')) {
      return new Response(JSON.stringify({ id: 'test-user', aud: 'authenticated', role: 'authenticated' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/rest/v1/rpc/consume_jokal_ai_quota')) {
      quotaMode = JSON.parse(init.body).p_mode;
      return new Response('true', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.includes(':generateContent')) {
      modelRequest = JSON.parse(init.body);
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'يمكنك تثبيت المحادثة ضمن المفضلة من قائمة Chats.' }] } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    throw new Error('Unexpected mocked network request.');
  };

  try {
    const response = responseRecorder();
    await chatHandler({
      method: 'POST',
      headers: { authorization: 'Bearer test-user-token' },
      body: { message: 'كيفاش نزيد محادثة للمفضلة؟', history: [], mode: 'messenger' },
    }, response);

    assert.equal(response.statusCode, 200);
    assert.equal(response.body.reply, 'يمكنك تثبيت المحادثة ضمن المفضلة من قائمة Chats.');
    assert.equal(quotaMode, 'messenger');
    assert.match(modelRequest.systemInstruction.parts[0].text, /Messenger assistant/);
    assert.match(modelRequest.systemInstruction.parts[0].text, /never claim to send messages/i);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
    if (previousSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = previousSupabaseUrl;
    if (previousSupabaseAnonKey === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = previousSupabaseAnonKey;
  }
});

test('TURN credentials are authenticated, short-lived, and derived per-user on the server', async () => {
  const previousSupabaseUrl = process.env.SUPABASE_URL;
  const previousSupabaseAnonKey = process.env.SUPABASE_ANON_KEY;
  const previousTurnUris = process.env.TURN_URIS;
  const previousTurnSecret = process.env.TURN_SHARED_SECRET;
  const previousTurnTtl = process.env.TURN_TTL_SECONDS;
  const originalFetch = globalThis.fetch;
  process.env.SUPABASE_URL = 'https://test-project.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'test-anon-key';
  process.env.TURN_URIS = 'turn:relay.example:3478?transport=udp,turns:relay.example:5349?transport=tcp';
  process.env.TURN_SHARED_SECRET = 'test-turn-shared-secret';
  process.env.TURN_TTL_SECONDS = '300';

  globalThis.fetch = async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes('/auth/v1/user')) {
      return new Response(JSON.stringify({ id: 'test-user', aud: 'authenticated', role: 'authenticated' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/rpc/consume_messenger_turn_credential_quota')) {
      return new Response('true', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error('Unexpected mocked network request.');
  };

  try {
    const response = responseRecorder();
    await turnCredentialsHandler({
      method: 'POST',
      headers: { authorization: 'Bearer test-user-token' },
      body: {},
    }, response);

    assert.equal(response.statusCode, 200, JSON.stringify(response.body));
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(response.body.iceServers[0], { urls: 'stun:stun.l.google.com:19302' });
    const relay = response.body.iceServers[1];
    assert.deepEqual(relay.urls, [
      'turn:relay.example:3478?transport=udp',
      'turns:relay.example:5349?transport=tcp',
    ]);
    assert.match(relay.username, /:test-user$/);
    const expectedCredential = createHmac('sha1', 'test-turn-shared-secret')
      .update(relay.username)
      .digest('base64');
    assert.equal(relay.credential, expectedCredential);
    assert.equal(JSON.stringify(response.body).includes('test-turn-shared-secret'), false);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [name, previous] of [
      ['SUPABASE_URL', previousSupabaseUrl],
      ['SUPABASE_ANON_KEY', previousSupabaseAnonKey],
      ['TURN_URIS', previousTurnUris],
      ['TURN_SHARED_SECRET', previousTurnSecret],
      ['TURN_TTL_SECONDS', previousTurnTtl],
    ]) {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    }
  }
});

test('speech endpoint returns Gemini WAV audio for an authenticated request', async () => {
  const previousKey = process.env.GEMINI_API_KEY;
  const previousSupabaseUrl = process.env.SUPABASE_URL;
  const previousSupabaseAnonKey = process.env.SUPABASE_ANON_KEY;
  const originalFetch = globalThis.fetch;
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  process.env.SUPABASE_URL = 'https://test-project.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'test-anon-key';

  const wav = Buffer.alloc(46);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(38, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(24000, 24);
  wav.writeUInt32LE(48000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(2, 40);
  const audioBase64 = wav.toString('base64');
  let ttsRequest;

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/auth/v1/user')) {
      return new Response(JSON.stringify({ id: 'test-user', aud: 'authenticated', role: 'authenticated' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/rest/v1/rpc/consume_jokal_ai_quota')) {
      return new Response('true', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === 'https://generativelanguage.googleapis.com/v1beta/interactions') {
      ttsRequest = JSON.parse(init.body);
      return new Response(JSON.stringify({
        steps: [{ type: 'model_output', content: [{ type: 'audio', data: audioBase64 }] }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    throw new Error('Unexpected mocked network request.');
  };

  try {
    const response = responseRecorder();
    await speechHandler({
      method: 'POST',
      headers: { authorization: 'Bearer test-user-token' },
      body: { text: 'مرحبا بك', voice: 'female' },
    }, response);

    assert.equal(response.statusCode, 200);
    assert.equal(response.headers.get('Content-Type'), 'audio/wav');
    assert.deepEqual(response.body, wav);
    assert.equal(ttsRequest.model, 'gemini-3.8-flash-tts');
    assert.equal(ttsRequest.input[0].content[0].text, 'مرحبا بك');
    assert.deepEqual(ttsRequest.generation_config.speech_config, [{ voice: 'Kore' }]);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
    if (previousSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = previousSupabaseUrl;
    if (previousSupabaseAnonKey === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = previousSupabaseAnonKey;
  }
});

test('provider timeout remains active while the response body is being read', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options) => new Response(new ReadableStream({
    start(controller) {
      options.signal.addEventListener('abort', () => {
        controller.error(new DOMException('The operation was aborted.', 'AbortError'));
      }, { once: true });
    },
  }));

  try {
    await assert.rejects(
      callProvider('test-model', {}, 'test-key', 10),
      { name: 'AbortError' },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('provider response body is parsed before the request timeout is cleared', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ text: 'Ready.' }] } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });

  try {
    const result = await callProvider('test-model', {}, 'test-key', 100);
    assert.equal(result.response.status, 200);
    assert.equal(result.body.candidates[0].content.parts[0].text, 'Ready.');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

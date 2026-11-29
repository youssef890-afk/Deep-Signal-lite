import assert from 'node:assert/strict';
import test from 'node:test';
import chatHandler, { callProvider } from '../api/chat.js';
import { isLiteDeployment } from '../api/_lib/app-flavor.js';
import { applyApiCors } from '../api/_lib/cors.js';
import aiChatHandler from '../api/ai/chat.js';
import speechHandler from '../api/ai/speech.js';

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
    end() {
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

test('AI chat and speech API handlers accept Capacitor preflight requests', async () => {
  for (const handler of [aiChatHandler, speechHandler]) {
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
  const previousOpenAiKey = process.env.OPENAI_API_KEY;
  process.env.VITE_APP_FLAVOR = 'lite';
  process.env.DEEP_SIGNAL_APP_FLAVOR = 'lite';
  process.env.GEMINI_API_KEY = '';
  process.env.OPENAI_API_KEY = '';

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
    if (previousOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousOpenAiKey;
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

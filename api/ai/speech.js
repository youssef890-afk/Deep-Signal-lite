import { authorizeAiRequest } from '../_lib/ai-auth.js';
import { applyApiCors } from '../_lib/cors.js';

const MAX_TEXT_LENGTH = 4000;
const SPEECH_TIMEOUT_MS = 60000;
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const TTS_MODEL = process.env.GEMINI_TTS_MODEL || 'gemini-3.8-flash-tts';
const VOICES = Object.freeze({
  female: 'Kore',
  male: 'Puck',
});

function sendError(res, status, code, error) {
  return res.status(status).json({ error, code });
}

function getAudioBytes(data) {
  const outputs = Array.isArray(data?.steps)
    ? data.steps
      .filter((step) => step?.type === 'model_output' && Array.isArray(step.content))
      .flatMap((step) => step.content)
    : [];
  const audio = outputs.find((item) => item?.type === 'audio' && typeof item.data === 'string')?.data;
  if (!audio || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(audio)) {
    return null;
  }

  const bytes = Buffer.from(audio, 'base64');
  if (bytes.length < 44 || bytes.length > MAX_AUDIO_BYTES
    || bytes.toString('base64') !== audio
    || bytes.toString('ascii', 0, 4) !== 'RIFF'
    || bytes.toString('ascii', 8, 12) !== 'WAVE') {
    return null;
  }
  return bytes;
}

export default async function handler(req, res) {
  const originAllowed = applyApiCors(req, res);
  if (req.method === 'OPTIONS') {
    return originAllowed ? res.status(204).end() : sendError(res, 403, 'ORIGIN_NOT_ALLOWED', 'Request origin is not allowed.');
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only POST is supported.');
  }

  const { text, voice } = req.body ?? {};
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT_LENGTH) {
    return sendError(res, 400, 'INVALID_REQUEST', 'text must be a non-empty string of at most 4000 characters.');
  }
  if (typeof voice !== 'string' || !Object.hasOwn(VOICES, voice)) {
    return sendError(res, 400, 'INVALID_VOICE', 'Choose voice "female" or "male".');
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.error('Gemini speech provider is not configured.');
    return sendError(res, 503, 'PROVIDER_NOT_CONFIGURED', 'The speech service is not configured.');
  }

  const authorization = await authorizeAiRequest(req, 'speech');
  if (authorization.error) {
    return sendError(
      res,
      authorization.error.status,
      authorization.error.code,
      authorization.error.message
        || (authorization.error.code === 'DAILY_LIMIT_REACHED'
          ? 'Daily speech limit reached.'
          : 'Sign in is required or the speech service is temporarily unavailable.'),
    );
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SPEECH_TIMEOUT_MS);
  try {
    const upstream = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: {
        'x-goog-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: TTS_MODEL,
        input: [{
          type: 'user_input',
          content: [{
            type: 'text',
            text: text.trim(),
            annotations: [{
              type: 'speech_metadata',
              style: 'Speak naturally and clearly, with a warm conversational tone. Match the language of the text.',
            }],
          }],
        }],
        response_format: { type: 'audio' },
        generation_config: {
          speech_config: [{ voice: VOICES[voice] }],
        },
      }),
      signal: controller.signal,
    });

    let responseData;
    try {
      responseData = await upstream.json();
    } catch {
      responseData = null;
    }

    if (!upstream.ok) {
      console.error('Gemini speech request failed:', { status: upstream.status });
      return sendError(res, 502, 'SPEECH_REQUEST_FAILED', 'The speech service could not complete the request.');
    }

    const audio = getAudioBytes(responseData);
    if (!audio) {
      console.error('Gemini speech response did not contain valid WAV audio.');
      return sendError(res, 502, 'SPEECH_INVALID_RESPONSE', 'The speech service returned invalid audio.');
    }

    res.writeHead(200, {
      'Content-Type': 'audio/wav',
      'Content-Length': audio.length,
      'Content-Disposition': 'inline; filename="deep-signal-response.wav"',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(audio);
  } catch (error) {
    console.error('Gemini speech request failed:', error instanceof Error ? error.message : 'Unknown speech error');
    sendError(res, 502, 'SPEECH_UNAVAILABLE', 'The speech service is temporarily unavailable.');
  } finally {
    clearTimeout(timeout);
  }
}

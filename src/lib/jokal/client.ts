import {
  JOKAL_LIMITS,
  type JokalChatResponse,
} from '@/lib/jokal/types';
import { supabase } from '@/lib/supabase';
import { publicApiUrl } from '@/lib/publicApiUrl';

export interface JokalImagePayload {
  mimeType: string;
  data: string;
}

export interface SendIdeaInput {
  message: string;
  conversationId?: string | null;
  history?: { role: 'user' | 'assistant'; content: string }[];
  image?: JokalImagePayload;
  mode?: 'signal' | 'image';
}

export interface JokalSendResult extends JokalChatResponse {
  errorCode?: string;
  image?: JokalImagePayload;
}

export interface MessengerAssistantMessage {
  role: 'user' | 'assistant';
  content: string;
}

export async function sendMessengerAssistantMessage(
  message: string,
  history: MessengerAssistantMessage[] = [],
): Promise<string> {
  const trimmed = message.trim();
  if (!trimmed || trimmed.length > JOKAL_LIMITS.maxIdeaChars) {
    throw new Error('INVALID_REQUEST');
  }
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  const accessToken = sessionData.session?.access_token;
  if (sessionError || !accessToken) throw new Error('AUTH_REQUIRED');

  const response = await fetch(publicApiUrl('/api/chat'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      message: trimmed,
      history: history.slice(-9),
      mode: 'messenger',
    }),
  });

  let data: { response?: unknown; reply?: unknown; error?: unknown; code?: unknown } = {};
  try {
    data = await response.json() as typeof data;
  } catch {
    console.error('Messenger assistant API returned an unreadable response:', { status: response.status });
  }
  if (!response.ok) {
    const code = typeof data.code === 'string' ? data.code : 'REQUEST_FAILED';
    console.error('Messenger assistant request failed:', { status: response.status, code });
    throw new Error(code);
  }
  const reply = typeof data.response === 'string' ? data.response : data.reply;
  if (typeof reply !== 'string' || !reply.trim()) {
    throw new Error('EMPTY_RESPONSE');
  }
  return reply.trim();
}

const EMPTY_RESULT = {
  messageId: null,
  stage: 'conversation',
  status: 'draft',
  approval: 'not_required',
  reply: '',
  clarifyingQuestions: [],
  proposal: null,
  usage: null,
} satisfies Omit<JokalChatResponse, 'conversationId' | 'error'>;

function failedResult(
  conversationId: string | null,
  error: string,
  errorCode = 'REQUEST_FAILED',
): JokalSendResult {
  return {
    ...EMPTY_RESULT,
    conversationId,
    error,
    errorCode,
  };
}

function parseImage(value: unknown): JokalImagePayload | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const image = value as { mimeType?: unknown; data?: unknown };
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(String(image.mimeType))
    || typeof image.data !== 'string'
    || image.data.length === 0
    || image.data.length > 4 * 1024 * 1024
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(image.data)) {
    return undefined;
  }
  return { mimeType: image.mimeType as string, data: image.data };
}

export async function sendJokalMessage({
  message,
  conversationId = null,
  history = [],
  image,
  mode = 'signal',
}: SendIdeaInput): Promise<JokalSendResult> {
  const trimmed = message.trim();
  if (!trimmed) {
    return failedResult(conversationId, 'اكتب رسالتك قبل الإرسال.', 'INVALID_REQUEST');
  }

  if (trimmed.length > JOKAL_LIMITS.maxIdeaChars) {
    return failedResult(
      conversationId,
      `الرسالة طويلة بزاف. الحد الأقصى ${JOKAL_LIMITS.maxIdeaChars} حرف.`,
      'INVALID_REQUEST',
    );
  }

  try {
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    const accessToken = sessionData.session?.access_token;
    if (sessionError || !accessToken) {
      return failedResult(conversationId, 'سجّل الدخول لاستخدام المساعد.', 'AUTH_REQUIRED');
    }

    const response = await fetch(publicApiUrl('/api/chat'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        message: trimmed,
        history: history.slice(-9).map(({ role, content }) => ({ role, content })),
        ...(image ? { image } : {}),
        mode,
      }),
    });

    let data: {
      response?: unknown;
      reply?: unknown;
      image?: unknown;
      error?: unknown;
      code?: unknown;
    } = {};
    try {
      data = await response.json() as typeof data;
    } catch {
      console.error('AI chat API returned an unreadable response:', { status: response.status });
    }

    const assistantReply = typeof data.response === 'string' ? data.response : data.reply;
    const generatedImage = parseImage(data.image);
    if (!response.ok) {
      console.error('AI chat API request failed:', {
        status: response.status,
        code: typeof data.code === 'string' ? data.code : 'UNKNOWN',
      });
      return failedResult(
        conversationId,
        typeof data.error === 'string' ? data.error : 'تعذّر الاتصال بالمساعد الآن. حاول مرة أخرى.',
        typeof data.code === 'string' ? data.code : 'REQUEST_FAILED',
      );
    }
    if ((typeof assistantReply !== 'string' || !assistantReply.trim()) && !generatedImage) {
      console.error('AI chat API returned no usable content:', { status: response.status });
      return failedResult(conversationId, 'لم يصل رد صالح من المساعد. حاول مرة أخرى.');
    }
    if (mode === 'image' && !generatedImage) {
      console.error('AI image API response did not contain a valid image:', { status: response.status });
      return failedResult(conversationId, 'لم تصل صورة صالحة من المساعد. حاول مرة أخرى.', 'IMAGE_GENERATION_FAILED');
    }

    return {
      ...EMPTY_RESULT,
      conversationId,
      reply: typeof assistantReply === 'string' ? assistantReply.trim() : '',
      ...(generatedImage ? { image: generatedImage } : {}),
    };
  } catch (error) {
    console.error('AI chat API request failed:', error instanceof Error ? error.message : 'Unknown request error');
    const errorCode = error instanceof Error && error.message === 'API_ORIGIN_NOT_CONFIGURED'
      ? 'API_ORIGIN_NOT_CONFIGURED'
      : 'REQUEST_FAILED';
    return failedResult(conversationId, 'تعذّر الاتصال بالمساعد الآن. حاول مرة أخرى.', errorCode);
  }
}

export async function generateJokalSpeech(text: string, voice: 'female' | 'male' = 'female'): Promise<Blob> {
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  const accessToken = sessionData.session?.access_token;
  if (sessionError || !accessToken) {
    throw new Error('Sign in is required to generate speech.');
  }

  const response = await fetch(publicApiUrl('/api/ai/speech'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ text, voice }),
  });

  if (!response.ok) {
    let code = 'SPEECH_REQUEST_FAILED';
    try {
      const body = await response.json() as { code?: unknown };
      if (typeof body.code === 'string') code = body.code;
    } catch {
      // The response may be an upstream error page rather than JSON.
    }
    throw new Error(`Speech request failed (${code}).`);
  }

  const contentType = response.headers.get('content-type')?.split(';', 1)[0].trim();
  if (contentType !== 'audio/wav') {
    throw new Error('Speech service returned an unsupported audio type.');
  }

  const audio = await response.blob();
  if (!audio.size) throw new Error('Speech service returned an empty audio file.');
  return audio;
}

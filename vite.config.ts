import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ViteDevServer } from 'vite';
import { loadEnv } from 'vite';

const LOCAL_API_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_CHAT_MODEL',
  'DEEPSEEK_API_KEY',
  'DEEPSEEK_CHAT_MODEL',
  'DEEP_SIGNAL_APP_FLAVOR',
  'GEMINI_API_KEY',
  'GEMINI_TTS_MODEL',
  'JOKAL_CORS_ORIGINS',
  'OPENAI_API_KEY',
  'OPENAI_CHAT_MODEL',
  'SUPABASE_ANON_KEY',
  'SUPABASE_URL',
  'TURN_URIS',
  'TURN_SHARED_SECRET',
  'TURN_TTL_SECONDS',
  'VITE_APP_FLAVOR',
  'VITE_SUPABASE_ANON_KEY',
  'VITE_SUPABASE_URL',
];
const MAX_LOCAL_API_BODY_BYTES = 8 * 1024 * 1024;
const LOCAL_API_ROUTES = {
  '/api/chat': () => import('./api/chat.js'),
  '/api/ai/chat': () => import('./api/ai/chat.js'),
  '/api/ai/speech': () => import('./api/ai/speech.js'),
  '/api/turn-credentials': () => import('./api/turn-credentials.js'),
};

class RequestBodyTooLargeError extends Error {}

type VercelCompatibleResponse = ServerResponse & {
  status(statusCode: number): VercelCompatibleResponse;
  json(value: unknown): VercelCompatibleResponse;
};

async function readJsonBody(req: IncomingMessage) {
  if (req.method !== 'POST' || !req.headers['content-type']?.toString().includes('application/json')) {
    return undefined;
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += bytes.length;
    if (totalBytes > MAX_LOCAL_API_BODY_BYTES) throw new RequestBodyTooLargeError();
    chunks.push(bytes);
  }

  if (!totalBytes) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

function localApiPlugin(env: Record<string, string>) {
  return {
    name: 'deep-signal-local-api',
    configureServer(server: ViteDevServer) {
      for (const key of LOCAL_API_ENV_KEYS) {
        if (process.env[key] === undefined && env[key] !== undefined) process.env[key] = env[key];
      }

      server.middlewares.use((req, res, next) => {
        const pathname = new URL(req.url || '/', 'http://localhost').pathname;
        if (!pathname.startsWith('/api/')) return next();

        if (!Object.hasOwn(LOCAL_API_ROUTES, pathname)) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: 'API route not found.', code: 'NOT_FOUND' }));
          return;
        }

        void (async () => {
          let body: unknown;
          try {
            body = await readJsonBody(req);
          } catch (error) {
            if (error instanceof RequestBodyTooLargeError) {
              res.statusCode = 413;
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.end(JSON.stringify({ error: 'Request body is too large.', code: 'PAYLOAD_TOO_LARGE' }));
              return;
            }
            if (error instanceof SyntaxError) {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.end(JSON.stringify({ error: 'Request body must be valid JSON.', code: 'INVALID_JSON' }));
              return;
            }
            throw error;
          }

          const apiRequest = Object.assign(req, { body });
          const apiResponse = res as VercelCompatibleResponse;
          apiResponse.status = (statusCode) => {
            res.statusCode = statusCode;
            return apiResponse;
          };
          apiResponse.json = (value) => {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify(value));
            return apiResponse;
          };

          const route = LOCAL_API_ROUTES[pathname as keyof typeof LOCAL_API_ROUTES];
          const { default: handler } = await route();
          await handler(apiRequest, apiResponse);
        })().catch(next);
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), ['DEEP_SIGNAL_', 'VITE_']);
  const serverEnv = loadEnv(mode, process.cwd(), '');
  const domain = env.DEEP_SIGNAL_VERCEL_DOMAIN?.trim()
    || env.VITE_PUBLIC_API_ORIGIN?.trim();
  const target = domain
    ? domain.startsWith('http://') || domain.startsWith('https://') ? domain : `https://${domain}`
    : undefined;

  return {
    plugins: [react(), ...(target ? [] : [localApiPlugin(serverEnv)])],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    optimizeDeps: {
      exclude: ['lucide-react'],
    },
    server: target ? {
      proxy: {
        '/api': {
          target,
          changeOrigin: true,
        },
      },
    } : undefined,
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            const moduleId = id.replaceAll('\\', '/');
            if (/\/node_modules\/(?:react|react-dom|react-router-dom)\//.test(moduleId)) return 'react';
            if (moduleId.includes('/node_modules/@supabase/supabase-js/')) return 'supabase';
            if (moduleId.includes('/node_modules/framer-motion/')) return 'motion';
          },
        },
      },
    },
  };
});

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';
import { loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), ['DEEP_SIGNAL_', 'VITE_']);
  const domain = env.DEEP_SIGNAL_VERCEL_DOMAIN?.trim()
    || env.VITE_PUBLIC_API_ORIGIN?.trim();
  const target = domain
    ? domain.startsWith('http://') || domain.startsWith('https://') ? domain : `https://${domain}`
    : undefined;

  return {
    plugins: [react()],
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

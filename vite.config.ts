import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { accountOrigin } from './scripts/account-env.mjs';

const BASE = '/HugoChineseAPP/';

// Identifies this build, so offline warm-up runs once per app version.
const APP_VERSION = process.env.GITHUB_SHA?.slice(0, 8) ?? String(Date.now());

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const origin = accountOrigin(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_PUBLISHABLE_KEY);
  return {
  base: BASE,
  // __HZ_ACCOUNTS__: whether this build has an account backend. Without one, account/client.ts never imports supabase-js,
  // so the build has no supabase chunk and the service worker precaches none (plan 2026-12-05-accounts D13).
  define: { __APP_VERSION__: JSON.stringify(APP_VERSION), __HZ_ACCOUNTS__: JSON.stringify(!!origin) },
  plugins: [
    react(),
    {
      // Adds the Supabase origin to the CSP. Runs before Vite's own %ENV% replacement, which would leave it as is.
      name: 'hz-account-csp',
      transformIndexHtml: { order: 'pre', handler: (html: string) => html.replaceAll('%HZ_ACCOUNT_ORIGIN%', origin) },
    },
    VitePWA({
      // The app registers the worker itself (src/lib/pwa.ts) to show "New version" and reload when idle.
      // skipWaiting + clientsClaim stay on: a prompt-style waiting worker would never activate for copies
      // that still run the old code, which cannot send SKIP_WAITING.
      registerType: 'autoUpdate',
      injectRegister: false,
      manifest: {
        name: 'Hugo 中文',
        short_name: 'Hugo 中文',
        description: 'HSK 3.0 vocabulary lists (2025 syllabus) with statuses, cards and an offline dictionary',
        lang: 'en',
        start_url: BASE,
        scope: BASE,
        display: 'standalone',
        background_color: '#F2F2F7',
        theme_color: '#F2F2F7',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,png,svg,json,webmanifest}'],
        globIgnores: ['hw/**', 'dict/**', 'hanzi/*.woff2'], // hanzi/hanzi.css (unicode-range text) is precached so the link in index.html works offline; the font chunks load on demand
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        navigateFallbackDenylist: [/\/hw\//, /\/dict\//, /\/hanzi\//],
        clientsClaim: true,
        skipWaiting: true,
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.origin === self.location.origin && url.pathname.includes('/hw/'),
            handler: 'CacheFirst',
            options: { cacheName: 'strokes', expiration: { maxEntries: 12000 } },
          },
          {
            urlPattern: ({ url }) => url.origin === self.location.origin && url.pathname.includes('/dict/'),
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'dictionary' },
          },
          {
            urlPattern: ({ url }) => url.origin === self.location.origin && url.pathname.includes('/hanzi/'),
            handler: 'CacheFirst',
            options: { cacheName: 'hanzi-font', expiration: { maxEntries: 120 } },
          },
        ],
      },
    }),
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return undefined;
          if (origin && id.includes('@supabase/')) return 'supabase';
          if (id.includes('hanzi-writer')) return 'hanzi-writer';
          if (id.includes('ts-fsrs')) return 'fsrs';
          if (id.includes('pinyin-pro')) return 'pinyin-pro';
          if (id.includes('dexie')) return 'dexie';
          if (id.includes('qrcode')) return 'qrcode';
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react';
          return undefined;
        },
      },
    },
  },
  test: { environment: 'node', testTimeout: 30000 },
  };
});

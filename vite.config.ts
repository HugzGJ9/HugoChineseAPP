import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

const BASE = '/HugoChineseAPP/';

// Identifies this build, so offline warm-up runs once per app version.
const APP_VERSION = process.env.GITHUB_SHA?.slice(0, 8) ?? String(Date.now());

export default defineConfig({
  base: BASE,
  define: { __APP_VERSION__: JSON.stringify(APP_VERSION) },
  plugins: [
    react(),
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
        globIgnores: ['hw/**', 'dict/**', 'kai/*.woff2'], // kai/kai.css (223 KB, mostly unicode-range text) is precached so the link in index.html works offline; the 315 font chunks load on demand
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        navigateFallbackDenylist: [/\/hw\//, /\/dict\//, /\/kai\//],
        clientsClaim: true,
        skipWaiting: true,
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.includes('/hw/'),
            handler: 'CacheFirst',
            options: { cacheName: 'strokes', expiration: { maxEntries: 12000 } },
          },
          {
            urlPattern: ({ url }) => url.pathname.includes('/dict/'),
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'dictionary' },
          },
          {
            urlPattern: ({ url }) => url.pathname.includes('/kai/'),
            handler: 'CacheFirst',
            options: { cacheName: 'fonts', expiration: { maxEntries: 400 } },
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
});

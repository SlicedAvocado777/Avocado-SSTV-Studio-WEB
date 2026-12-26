import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

const keyPath = resolve(__dirname, '.certs/key.pem');
const certPath = resolve(__dirname, '.certs/cert.pem');
const httpsConfig =
  existsSync(keyPath) && existsSync(certPath)
    ? { key: readFileSync(keyPath), cert: readFileSync(certPath) }
    : undefined;

const rawBase = process.env.VITE_BASE_PATH?.trim() || '/';
const base = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;

export default defineConfig({
  base,
  server: {
    https: httpsConfig,
  },
  preview: {
    https: httpsConfig,
  },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      includeAssets: [
        'favicon.png',
        'favicon-32.png',
        'icons/icon-192.png',
        'icons/icon-512.png',
        'icons/icon-maskable-512.png',
        'icons/apple-touch-icon-180.png',
      ],
      workbox: {
        // Ensure HTML, JS (including Web Worker & AudioWorklet bundles), CSS, icons, offline pixel fonts, their licenses & manifest are precached
        globPatterns: ['**/*.{js,css,html,ico,png,svg,webmanifest,woff2,txt}'],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
      },
      manifest: {
        name: 'Avocado SSTV Studio',
        short_name: 'Avocado SSTV',
        description:
          'Offline-capable browser app for sending and receiving pictures as sound: SSTV, WEFAX and the experimental AVOXA format',
        display: 'standalone',
        orientation: 'any',
        start_url: base,
        scope: base,
        theme_color: '#FAF9F6',
        background_color: '#FAF9F6',
        icons: [
          {
            src: 'icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
    }),
  ],
  build: {
    // Prevent Vite from inlining AudioWorklet or Worker JS into data: URLs (iOS Safari rejects data: Worklets)
    assetsInlineLimit: 0,
    target: 'es2022',
  },
  worker: {
    format: 'es',
  },
});

/// <reference types="vitest/config" />
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const { version } = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
) as { version: string };
const APP_RELEASE = `v${version}`;

export default defineConfig({
  // Relative base so the built app works from any folder or static host.
  base: './',
  resolve: {
    alias: {
      // The Worker tests import the plain-JS Worker in Node; shim the runtime base class.
      'cloudflare:workers': fileURLToPath(
        new URL('./tests/cloudflare-workers-shim.ts', import.meta.url),
      ),
    },
  },
  plugins: [
    {
      name: 'emit-version-manifest',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'version.json',
          source: JSON.stringify({ release: APP_RELEASE }),
        });
      },
    },
    VitePWA({
      registerType: 'prompt',
      // Registration is done from src/app-update.ts.
      injectRegister: null,
      includeAssets: ['favicon.svg'],
      manifest: {
        name: "Vik's Store Report",
        short_name: "Vik's Store Report",
        description:
          'Log daily shop summaries, refunds and weekly notes, then export a password-protected PDF report.',
        theme_color: '#1e1a19',
        background_color: '#f4f0ec',
        display: 'standalone',
        start_url: './',
        scope: './',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: 'icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,webmanifest,woff2}'],
        // Tutorial chunks are lazy-loaded only when trial mode is entered.
        globIgnores: ['connect.html', 'oauth-callback.html', 'assets/tutorial-*.js'],
        navigateFallbackDenylist: [
          /\/connect\.html(?:\?|$)/,
          /\/oauth-callback\.html(?:\?|$)/,
          /\/\.well-known\//,
        ],
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        skipWaiting: false,
        clientsClaim: true,
      },
    }),
  ],
  build: {
    // pdf-lib is lazy-loaded only when a report is generated, so it lives in its own chunk.
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      input: {
        main: 'index.html',
        connect: 'connect.html',
      },
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});

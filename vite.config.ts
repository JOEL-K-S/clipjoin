import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version?: string;
};
const commit = (process.env.VERCEL_GIT_COMMIT_SHA ?? '').slice(0, 7);
const buildId = `${new Date().toISOString().slice(0, 10)}${commit ? `-${commit}` : ''}`;

export default defineConfig({
  define: {
    __CLIPJOIN_VERSION__: JSON.stringify(pkg.version ?? 'unknown'),
    __CLIPJOIN_BUILD__: JSON.stringify(buildId),
  },
  worker: {
    format: 'es',
  },
  build: {
    rollupOptions: {
      output: {
        // Name the lazy MP3 encoder chunk so the PWA precache can skip it
        // (it runtime-caches on first MP3 export instead of bloating the
        // offline precache for everyone).
        chunkFileNames: (info) =>
          info.facadeModuleId?.includes('mp3-encoder')
            ? 'assets/mp3-encoder-[hash].js'
            : 'assets/[name]-[hash].js',
      },
    },
  },
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      // Registration happens adaptively in the inline <head> boot script in
      // index.html (see src/offline.ts): immediately on fast connections so
      // precaching starts while the main bundle downloads, deferred to idle
      // time on slow connections/devices so it never competes with the
      // user's work. Fully silent — no offline-ready notification. The
      // plugin's injected script waited for window `load` unconditionally,
      // which left a gap where disconnect + refresh showed the browser's
      // "no internet" page even on fast connections.
      injectRegister: false,
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'ClipJoin — Merge Videos Online Free, No Watermark, No Upload',
        short_name: 'ClipJoin',
        description: 'Merge and trim videos into one MP4 free — no watermark, no sign-up, no upload. Extract audio, add intro/outro, works offline after first load.',
        theme_color: '#f5f5f7',
        background_color: '#f5f5f7',
        display: 'standalone',
        icons: [
          {
            src: 'icon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any maskable'
          }
        ]
      },
      workbox: {
        // Explicit because injectRegister:false makes the plugin stop
        // implying these from registerType:'autoUpdate'. Without them a
        // new worker would wait for all tabs to close instead of taking
        // over silently, and the first install wouldn't claim the page.
        skipWaiting: true,
        clientsClaim: true,
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        globIgnores: ['**/*mp3-encoder-*.js'],
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        // Refreshing at / or any app path serves the precached shell offline.
        // Only the telemetry endpoint is excluded (and it is POST-only, so
        // the runtime routes below never cache it either).
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            // Optional FFmpeg fallback: cached on first use only, never precached.
            urlPattern: /ffmpeg-core.*\.(wasm|js)$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'ffmpeg-core',
              expiration: { maxEntries: 4 },
              cacheableResponse: { statuses: [0, 200] }
            }
          },
          {
            // Caption engine wasm (~27 MB): same first-use-only deal.
            urlPattern: /ort-wasm.*\.wasm$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'caption-runtime',
              expiration: { maxEntries: 2 },
              cacheableResponse: { statuses: [0, 200] }
            }
          },
          {
            // Backup for anything the precache missed (e.g. a future lazy
            // chunk): once an asset has loaded online, an offline refresh
            // can still fetch it. Precached URLs are matched first, HTML is
            // deliberately excluded (the navigation fallback owns it), and
            // /api/ is never matched. Hashed asset names make staleness safe.
            urlPattern: /\.(?:js|css|svg|png|woff2|webmanifest)$/,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'clipjoin-assets',
              expiration: { maxEntries: 64 },
              cacheableResponse: { statuses: [0, 200] }
            }
          }
        ]
      }
    })
  ]
});

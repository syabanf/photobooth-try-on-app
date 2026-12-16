import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';
// @ts-expect-error: a plain Node module shared with scripts/serve.mjs, with no type declarations.
import { handleCameraProxy } from './scripts/camera-proxy.mjs';
// @ts-expect-error: the same.
import { qrisHandler } from './scripts/qris-mutations.mjs';
// @ts-expect-error: the same.
import { handleRtspBridge } from './scripts/rtsp-bridge.mjs';
// @ts-expect-error: the same.
import { faceGenerateHandler } from './scripts/face-generate.mjs';
// @ts-expect-error: the same.
import { localAddress, photoGallery } from './scripts/photo-gallery.mjs';

// Server-only secrets (OPENAI_API_KEY) for the dev server's /api/ai. Vite never sends them to the page.
try {
  process.loadEnvFile();
} catch {}

// DEV_HTTPS=1 serves the dev server over HTTPS with the certificate in .dev-certs/, so another PC
// on the network may use its camera (browsers allow cameras only on https or localhost).
// Make the certificate with the openssl line in README.
const https = process.env.DEV_HTTPS ? { key: readFileSync('.dev-certs/key.pem'), cert: readFileSync('.dev-certs/cert.pem') } : undefined;

const dataDir = process.env.PHOTO_DATA_DIR || '.photo-delivery';
const handleQris = qrisHandler(`${dataDir}/qris.json`);
const handleFaceGenerate = faceGenerateHandler(dataDir);

export default defineConfig(({ isSsrBuild }) => ({
  // The dev server answers /api/camera/... and /api/qris/... the same way `pnpm serve` does, so
  // DSLR setup and static QRIS payments work in both.
  plugins: [
    {
      name: 'booth-api',
      configureServer(server) {
        // The same /api as `pnpm serve`, loaded through Vite so server/ edits apply on reload.
        // Phones open customer photos at this address, so it must be one they can reach on the network.
        const origin = process.env.PHOTO_PUBLIC_ORIGIN || `${https ? 'https' : 'http'}://${localAddress()}:${server.config.server.port ?? 5173}`;
        const handleGallery = photoGallery({ data: dataDir, publicOrigin: origin.replace(/\/$/, '') });
        const api = process.env.DATABASE_URL ? server.ssrLoadModule('/server/entry.ts').then((entry) => entry.startApi(process.env.DATABASE_URL, dataDir)) : null;
        server.middlewares.use((req, res, next) => {
          if (handleCameraProxy(req, res) || handleRtspBridge(req, res) || handleFaceGenerate(req, res) || handleQris(req, res)) return;
          void handleGallery(req, res).then((handled: boolean) => {
            if (handled) return;
            if (!api) return next();
            return api.then((ready) => ready.handle(req, res, new URL(req.url ?? '/', 'http://localhost'))).then((done) => !done && next());
          }).catch(next);
        });
      },
    },
  ],
  server: { https },
  optimizeDeps: { exclude: ['@mediapipe/tasks-vision'] },
  build: { copyPublicDir: !isSsrBuild },
  // The server bundle carries its dependencies (pg), so the image needs no node_modules.
  ssr: isSsrBuild ? { noExternal: true, external: ['pg-native'] } : undefined,
  test: { include: ['src/**/*.test.ts', 'server/**/*.test.ts'], environment: 'node' },
}));

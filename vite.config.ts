import { defineConfig } from 'vitest/config';
// @ts-expect-error: a plain Node module shared with scripts/serve.mjs, with no type declarations.
import { handleCameraProxy } from './scripts/camera-proxy.mjs';
// @ts-expect-error: the same.
import { qrisHandler } from './scripts/qris-mutations.mjs';

const dataDir = process.env.PHOTO_DATA_DIR || '.photo-delivery';
const handleQris = qrisHandler(`${dataDir}/qris.json`);

export default defineConfig(({ isSsrBuild }) => ({
  // The dev server answers /api/camera/... and /api/qris/... the same way `pnpm serve` does, so
  // DSLR setup and static QRIS payments work in both.
  plugins: [
    {
      name: 'booth-api',
      configureServer(server) {
        // The same /api as `pnpm serve`, loaded through Vite so server/ edits apply on reload.
        const api = process.env.DATABASE_URL ? server.ssrLoadModule('/server/entry.ts').then((entry) => entry.startApi(process.env.DATABASE_URL, dataDir)) : null;
        server.middlewares.use((req, res, next) => {
          if (handleCameraProxy(req, res) || handleQris(req, res)) return;
          if (!api) return next();
          void api.then((ready) => ready.handle(req, res, new URL(req.url ?? '/', 'http://localhost'))).then((handled) => !handled && next(), next);
        });
      },
    },
  ],
  optimizeDeps: { exclude: ['@mediapipe/tasks-vision'] },
  // LiveKit (512 kB) is the largest chunk and loads only when someone starts Decart AI mode, so
  // the warning stays quiet for it and still fires if an eagerly loaded chunk grows past it.
  build: { chunkSizeWarningLimit: 520, copyPublicDir: !isSsrBuild },
  // The server bundle carries its dependencies (pg), so the image needs no node_modules.
  ssr: isSsrBuild ? { noExternal: true, external: ['pg-native'] } : undefined,
  test: { include: ['src/**/*.test.ts', 'server/**/*.test.ts'], environment: 'node' },
}));

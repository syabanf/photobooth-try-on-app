// Serves the built app and photo files from one booth computer. Uploads are accepted only from
// its own browser; phones on the same network may read a gallery through its random token.
// With DATABASE_URL it also answers /api from Dusun Bambu's Postgres (server/, built into
// dist-server/entry.js): sign-in, the business records, roles and live changes.
import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { readFile, readdir, rm } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import { handleCameraProxy } from './camera-proxy.mjs';
import { handleRtspBridge, resetUsbCamera } from './rtsp-bridge.mjs';
import { faceGenerateHandler } from './face-generate.mjs';
import { qrisHandler } from './qris-mutations.mjs';
import { localAddress, photoGallery } from './photo-gallery.mjs';

// Server-only secrets such as OPENAI_API_KEY; Docker passes them as environment variables instead.
try {
  process.loadEnvFile();
} catch {}

const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || '0.0.0.0';
const dist = resolve('dist');
const data = resolve(process.env.PHOTO_DATA_DIR || '.photo-delivery');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.webm': 'video/webm', '.mp4': 'video/mp4', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.task': 'application/octet-stream', '.tflite': 'application/octet-stream' };
/** The booth makes every gallery token from a UUID: 32 hex characters, 128 random bits. */
const tokenPattern = /^[a-f0-9]{32}$/;

const publicOrigin = (process.env.PHOTO_PUBLIC_ORIGIN || `http://${localAddress()}:${port}`).replace(/\/$/, '');
const handleQris = qrisHandler(join(data, 'qris.json'), publicOrigin);
const handleFaceGenerate = faceGenerateHandler(data);
const api = process.env.DATABASE_URL
  ? await (await import(pathToFileURL(resolve('dist-server/entry.js')).href)).startApi(process.env.DATABASE_URL, data)
  : null;
if (!api) console.warn('No DATABASE_URL: sign-in and sales need the database. Start Postgres and set DATABASE_URL.');
/** Sent with every response: no sniffing, no framing by other sites, and photo links stay out of Referer headers. */
const SECURITY = {
  // Scripts only from this server, so injected markup cannot run code. IP cameras and the DSLR live
  // on other hosts, so pictures, media and connections may go out over the network.
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: http: https:",
    "media-src 'self' data: blob: http: https:",
    "connect-src 'self' http: https: ws: wss:",
    "worker-src 'self' blob:",
    "font-src 'self' data:",
    // Midtrans Snap's payment page draws the QRIS on the booth when MIDTRANS_QRIS=snap.
    "frame-src 'self' https://app.midtrans.com https://app.sandbox.midtrans.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; '),
  'Cross-Origin-Opener-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=()',
};
const handleGallery = photoGallery({ data, publicOrigin, headers: SECURITY });
const send = (res, status, body, type = 'application/json') => {
  res.writeHead(status, { ...SECURITY, 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};

async function serve(req, res) {
  if (handleCameraProxy(req, res) || handleRtspBridge(req, res) || handleFaceGenerate(req, res) || handleQris(req, res)) return;
  const url = new URL(req.url || '/', 'http://localhost');
  if (api && (await api.handle(req, res, url))) return;
  if (await handleGallery(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed.' });
  const requested = resolve(dist, `.${decodeURIComponent(url.pathname)}`);
  const file = requested.startsWith(dist + sep) && existsSync(requested) && statSync(requested).isFile() ? requested : join(dist, 'index.html');
  if (!existsSync(file)) return send(res, 404, { error: 'Build the app first with pnpm build.' });
  await sendStatic(req, res, file);
}

const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg', '.wasm', '.webmanifest']);
const compressed = new Map();
const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

/** Brotli and gzip copies of a file, made once per file version and kept in memory. */
function packed(file) {
  const { mtimeMs } = statSync(file);
  const cached = compressed.get(file);
  if (cached && cached.mtimeMs === mtimeMs) return cached.work;
  const work = readFile(file).then(async (raw) => ({
    br: await brotli(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }),
    gzip: await gzipAsync(raw, { level: 9 }),
  }));
  compressed.set(file, { mtimeMs, work });
  return work;
}

/**
 * Hashed bundles under /assets never change, so browsers keep them a year. Everything else keeps
 * its name across builds (index.html, the wasm runtime, models, icons) and revalidates on each
 * load: an unchanged file costs a 304, and a new MediaPipe runtime never meets an old bundle.
 */
function cacheFor(file) {
  return file.startsWith(join(dist, 'assets') + sep) ? 'public, max-age=31536000, immutable' : 'no-cache';
}

async function sendStatic(req, res, file) {
  const { size, mtimeMs } = statSync(file);
  const etag = `"${size.toString(16)}-${Math.round(mtimeMs).toString(16)}"`;
  const headers = { ...SECURITY, 'Content-Type': mime[extname(file)] || 'application/octet-stream', 'Cache-Control': cacheFor(file), ETag: etag, Vary: 'Accept-Encoding' };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  const accepts = String(req.headers['accept-encoding'] || '');
  const encoding = COMPRESSIBLE.has(extname(file)) ? (/\bbr\b/.test(accepts) ? 'br' : /\bgzip\b/.test(accepts) ? 'gzip' : null) : null;
  if (!encoding) {
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).pipe(res);
    return;
  }
  const body = (await packed(file))[encoding];
  res.writeHead(200, { ...headers, 'Content-Encoding': encoding, 'Content-Length': body.length });
  res.end(req.method === 'HEAD' ? undefined : body);
}

const answer = (req, res) => void serve(req, res).catch((error) => send(res, 500, { error: error.message }));
// The booth computer's own port in Docker (see booth-only.mjs).
if (process.env.BOOTH_ONLY_PORT) http.createServer(answer).listen(Number(process.env.BOOTH_ONLY_PORT), host);
http.createServer(answer).listen(port, host, () => {
  console.log(`Booth: http://127.0.0.1:${port}`);
  console.log(`Customer photo links: ${publicOrigin}`);
  // A DSLR left stuck by the last run gives live view no frames until its USB link is reset. On a Mac
  // the camera hangs off the host, and deploy/mac-usb.mjs resets it there instead.
  if (!process.env.USB_CAMERA_URL) void resetUsbCamera().then((code) => console.log(`USB camera: gphoto2 --reset at start, exit ${code}`));
  // Compress the big files now, so the first booth to load the camera does not wait for it.
  for (const name of ['vision_wasm_internal.wasm', 'vision_wasm_internal.js']) {
    const file = join(dist, 'wasm', name);
    if (existsSync(file)) void packed(file);
  }
});

async function purgeExpired() {
  if (!existsSync(data)) return;
  for (const token of await readdir(data)) {
    if (!tokenPattern.test(token)) continue;
    try {
      const manifest = JSON.parse(await readFile(join(data, token, 'manifest.json'), 'utf8'));
      if (manifest.expiresAt && manifest.expiresAt <= Date.now()) await rm(join(data, token), { recursive: true, force: true });
    } catch { /* An upload still in progress has no manifest yet. */ }
  }
}
void purgeExpired();
setInterval(() => void purgeExpired(), 6 * 3_600_000);

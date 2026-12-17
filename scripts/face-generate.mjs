// Connects the booth to the dusbam-face-generate server (github.com/zakie0161/dusbam-face-generate).
// That server keeps the faces its cameras caught around the venue; Photobooth AI shows them on the
// booth, the guest taps theirs, and its GPU worker draws those people into a Dusun Bambu background
// with FLUX.2-klein and swaps the real faces back in. Staff set that server's FastAPI address (port
// 8000) on Data wajah CCTV, or FACEGEN_URL in .env (scripts/ai-config.mjs). It has no sign-in, so keep
// it on the booth's own network or behind a proxy that checks the token, sent as a Bearer header.
//
// Only the booth computer may call these, and it generates one photo at a time, since one GPU does the work:
//   GET  /api/facegen/status              { enabled }
//   GET  /api/facegen/faces[?date=Y-M-D]  the faces caught that day, or in the last 24 hours, newest first
//   GET  /api/facegen/faces/<path>        one face crop
//   GET  /api/facegen/backgrounds         the scenes the server offers
//   GET  /api/facegen/backgrounds/<file>  one scene
//   POST /api/facegen/generate            { faces: [path], background, format? } or { image: data URL, ... } -> PNG
//   GET  /api/ai/status, POST /api/ai/edit   Edit AI (src/ai-edit.ts): the booth photo through the server's
//                                          selfie endpoint, in the mode the guest picked, into the venue
//                                          photo of the place picked (uploaded once as a background)
import { createHash } from 'node:crypto';
import { readAiConfig, savedStream } from './ai-config.mjs';
import { fromBoothNetwork } from './booth-only.mjs';

const MAX_BODY = 15 * 1024 * 1024;
/** The server waits up to 300 s for its GPU worker; this leaves room for the download. */
const GENERATE_TIMEOUT_MS = 330_000;
const STEP_TIMEOUT_MS = 60_000;
/** Enough faces for a busy afternoon; older ones are a scroll the guest would not make. */
const MAX_FACES = 120;
/** How far back Photobooth AI shows faces when no day is asked for. */
const RECENT_S = 24 * 3600;
/** Edit AI's routes; the rest of /api/ai/ belongs to the business server. */
const AI_EDIT = ['/api/ai/status', '/api/ai/edit'];
const FORMATS = ['4r_landscape', '4r_portrait', '4r_auto'];
/** Edit AI's modes and the selfie_mode each one asks the server for. */
const SELFIE_MODES = { background: 'pindah_tempat', both: 'tempat_retouch', retouch: 'retouch' };
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;
/** A face crop's path below the server's output folder, such as 2026-12-15/face_0001.jpg. */
const FACE_PATH = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}(\/[A-Za-z0-9][A-Za-z0-9._-]{0,120}){0,3}$/;
const safeName = (name) => FILE_NAME.test(name) && !name.includes('..');
const safeFace = (path) => typeof path === 'string' && FACE_PATH.test(path) && !path.includes('..');

export class FaceGenerateError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** A client for the face-generate server. `fetcher` is swapped in tests. */
export function faceServer(baseUrl, token = '', fetcher = fetch) {
  const base = baseUrl.replace(/\/+$/, '');
  const auth = token ? { Authorization: `Bearer ${token}` } : {};

  async function call(path, init = {}, timeout = STEP_TIMEOUT_MS) {
    let response;
    try {
      response = await fetcher(base + path, { ...init, headers: { ...auth, ...init.headers }, signal: AbortSignal.timeout(timeout) });
    } catch {
      throw new FaceGenerateError(504, 'Server face generate tidak menjawab. Cek jaringan ke server GPU.');
    }
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      const detail = typeof body?.detail === 'string' ? body.detail : `HTTP ${response.status}`;
      throw new FaceGenerateError(502, `Face generate menolak: ${detail.slice(0, 300)}`);
    }
    return response;
  }
  const json = async (path, init, timeout) => (await call(path, init, timeout)).json();
  const uploaded = new Set();

  return {
    /**
     * One day's faces, or with no date those saved in the last 24 hours. The day folders follow the
     * face server's own clock, which may not match the booth's, so recent goes by the file's time.
     */
    async faces(date) {
      const { faces = [] } = await json(`/api/faces${date ? `?date=${date}` : ''}`);
      const since = Date.now() / 1000 - RECENT_S;
      return faces
        .filter((face) => safeFace(face.filename) && (date || face.mtime >= since))
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, MAX_FACES)
        .map((face) => ({ id: face.filename, url: `/api/facegen/faces/${face.filename}` }));
    },
    face: (path) => call(`/api/faces/${path}`),

    /** How many faces the server keeps for each day, newest day first. */
    async faceDays() {
      const { faces = [] } = await json('/api/faces');
      const days = new Map();
      for (const face of faces) days.set(face.date, (days.get(face.date) ?? 0) + 1);
      return [...days].map(([date, count]) => ({ date, count })).sort((a, b) => b.date.localeCompare(a.date));
    },
    /** Deletes one day's faces, or every face with no date. Returns how many went. */
    async clearFaces(date) {
      const { deleted = 0 } = await json(`/api/faces${date ? `?date=${date}` : ''}`, { method: 'DELETE' });
      return deleted;
    },

    /** Whether the server answers, and on which hardware. */
    health: () => json('/api/health'),
    /** The CCTV stream the server reads faces from: running, source, fps, frames, error. */
    streamStatus: () => json('/api/status'),
    /** Starts reading faces from an RTSP camera; the server keeps the best shot of each person. */
    streamStart: (source, preset = 'accurate') =>
      json('/api/stream/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source, preset }) }),
    streamStop: () => json('/api/stream/stop', { method: 'POST' }),

    async backgrounds() {
      const { backgrounds = [] } = await json('/api/backgrounds');
      return backgrounds
        .filter((scene) => safeName(scene.filename))
        .map((scene) => ({ id: scene.filename, category: scene.category, url: `/api/facegen/backgrounds/${encodeURIComponent(scene.filename)}` }));
    },
    background: (name) => call(`/api/backgrounds/${encodeURIComponent(name)}`),

    /**
     * Names a venue photo as a background on the server, uploading it the first time. The name comes
     * from the photo's bytes, so the same place is stored once however often guests pick it.
     */
    async scene(image, type) {
      const name = `booth-${createHash('sha256').update(image).digest('hex').slice(0, 16)}.${type === 'image/png' ? 'png' : 'jpg'}`;
      if (uploaded.has(name)) return name;
      const { backgrounds = [] } = await json('/api/backgrounds');
      if (!backgrounds.some((scene) => scene.filename === name)) {
        const upload = new FormData();
        upload.append('file', new Blob([image], { type }), name);
        await json('/api/backgrounds/upload', { method: 'POST', body: upload });
      }
      uploaded.add(name);
      return name;
    },

    /**
     * Generates the people into `background` and returns the PNG. The faces are crops already on the
     * server, or come from `image`, a booth photo the server crops first. CCTV crops get full or
     * half-body people with the faces locked in; `selfie` ({ mode, notes }) goes to the server's selfie
     * endpoint, which draws a chest-up travel selfie and keeps glasses, neck and the photo's light.
     */
    async generate({ faces, image, type, background, format = '4r_landscape', selfie }) {
      if (image) {
        const upload = new FormData();
        upload.append('file', new Blob([image], { type }), `booth.${type === 'image/png' ? 'png' : 'jpg'}`);
        faces = ((await json('/api/image', { method: 'POST', body: upload }))?.faces ?? []).map((face) => face.filename);
      }
      faces = (faces ?? []).slice(0, 6);
      if (!faces.length) throw new FaceGenerateError(422, 'Tidak ada wajah yang terlihat di foto. Ulangi foto dengan wajah menghadap kamera.');

      const body = JSON.stringify(selfie ? { background, faces, selfie_mode: selfie.mode, notes: selfie.notes, output_format: format } : { background, faces, output_format: format });
      const result = await json(selfie ? '/api/generate/selfie' : '/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }, GENERATE_TIMEOUT_MS);
      const png = Buffer.from(await (await call(`/api/generated/${result.filename}`)).arrayBuffer());
      // The booth keeps its own copy; the guest's picture does not stay on the GPU server.
      void call(`/api/generated/${result.filename}`, { method: 'DELETE' }).catch(() => {});
      return { png, faces: faces.length, elapsedMs: result.elapsed_ms };
    },
  };
}

let current = { key: '', server: null };

/**
 * The server the saved address names, or null. One client per address, so a background uploaded
 * once stays known; a new address from the dashboard takes effect on the next call.
 */
export function configuredServer(dataDir, env = process.env, fetcher = fetch) {
  const { url, token } = readAiConfig(dataDir, env);
  const key = `${url}\n${token}`;
  if (current.key !== key) current = { key, server: url ? faceServer(url, token, fetcher) : null };
  return current.server;
}

/**
 * Starts the saved CCTV stream again whenever the face server reports it stopped, for instance after
 * that server restarts, so faces keep coming without staff pressing Sambungkan again. Checks every
 * `every` ms; returns the timer's stop.
 */
export function keepStreamRunning(dataDir, every = 60_000, env = process.env, fetcher = fetch) {
  const check = async () => {
    const stream = savedStream(dataDir);
    const server = stream && configuredServer(dataDir, env, fetcher);
    if (!server) return;
    try {
      if ((await server.streamStatus()).running) return;
      await server.streamStart(stream.source, stream.preset);
      console.info('CCTV stream started again');
    } catch (error) {
      console.warn('CCTV stream restart failed', error?.message);
    }
  };
  const timer = setInterval(check, every);
  timer.unref?.();
  void check();
  return () => clearInterval(timer);
}

/** Splits `data:image/jpeg;base64,...` into bytes and type, or null. */
export function decodeImage(value) {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(value || ''));
  return match ? { type: match[1], image: Buffer.from(match[2], 'base64') } : null;
}

const reply = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

/** Passes an image from the face-generate server on to the booth. */
async function relay(res, response, cache) {
  res.writeHead(200, { 'Content-Type': response.headers.get('content-type') || 'image/jpeg', 'Cache-Control': cache });
  res.end(Buffer.from(await response.arrayBuffer()));
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** Handles /api/facegen/...; returns false to let the server go on. */
export function faceGenerateHandler(dataDir, env = process.env, fetcher = fetch) {
  let busy = false;

  /** Runs one generate at a time, since one GPU does the work, and sends back the PNG. */
  async function generate(res, server, options) {
    if (busy) return reply(res, 429, { error: 'AI sedang memproses foto lain. Coba lagi sebentar.' });
    busy = true;
    try {
      const result = await server.generate(options);
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Faces': String(result.faces), 'X-Elapsed-Ms': String(result.elapsedMs ?? '') });
      res.end(result.png);
    } finally {
      busy = false;
    }
  }

  /** Edit AI: the guests' faces from the booth photo, drawn into the venue photo of the place picked. */
  async function aiEdit(req, res, path, server) {
    if (path === 'status') return reply(res, 200, { enabled: Boolean(server) });
    if (path !== 'edit') return reply(res, 404, { error: 'Tidak ada.' });
    if (!server) return reply(res, 503, { error: 'Edit AI belum aktif: isi alamat server AI di Data wajah CCTV.' });
    if (req.method !== 'POST') return reply(res, 405, { error: 'Method not allowed.' });
    let input;
    try {
      input = await readJson(req);
    } catch {
      return reply(res, 400, { error: 'Foto terlalu besar atau rusak.' });
    }
    const photo = decodeImage(input.image);
    if (!photo) return reply(res, 400, { error: 'Kirim foto sebagai data URL JPEG, PNG atau WebP.' });
    const mode = SELFIE_MODES[input.mode];
    const refused = () => reply(res, 422, { error: 'AI lokal hanya bisa memindahkan foto ke tempat yang punya foto latar. Pilih salah satu tempat Dusun Bambu.' });
    // A template redraw ('preset') has no selfie mode on the local server.
    if (!mode) return refused();
    const format = Number(input.width) >= Number(input.height) ? '4r_landscape' : '4r_portrait';
    const selfie = { mode, notes: typeof input.note === 'string' ? input.note.slice(0, 500) : '' };
    // A retouch keeps the photo's own place, so it needs no background.
    if (mode === 'retouch') return generate(res, server, { ...photo, background: '', format, selfie });
    // A background already on the face-generate server (the Photobooth AI list) goes by its name, so
    // Edit AI does not upload a re-cut copy of it that would then show twice in that list.
    if (typeof input.backgroundName === 'string' && safeName(input.backgroundName)) {
      return generate(res, server, { ...photo, background: input.backgroundName, format, selfie });
    }
    const place = decodeImage(input.reference);
    if (!place) return refused();
    return generate(res, server, { ...photo, background: await server.scene(place.image, place.type), format, selfie });
  }

  async function answer(req, res, url) {
    const server = configuredServer(dataDir, env, fetcher);
    if (AI_EDIT.includes(url.pathname)) return aiEdit(req, res, url.pathname.slice('/api/ai/'.length), server);
    const path = url.pathname.slice('/api/facegen/'.length);
    if (path === 'status') return reply(res, 200, { enabled: Boolean(server) });
    if (!server) return reply(res, 503, { error: 'Photobooth AI belum aktif: isi alamat server AI di Data wajah CCTV.' });

    if (path === 'faces') {
      const date = url.searchParams.get('date') ?? '';
      if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return reply(res, 400, { error: 'Tanggal tidak dikenal.' });
      return reply(res, 200, { faces: await server.faces(date) });
    }
    if (path.startsWith('faces/')) {
      const face = decodeURIComponent(path.slice('faces/'.length));
      if (!safeFace(face)) return reply(res, 400, { error: 'Wajah tidak dikenal.' });
      return relay(res, await server.face(face), 'private, max-age=600');
    }
    if (path === 'backgrounds') return reply(res, 200, { backgrounds: await server.backgrounds() });
    if (path.startsWith('backgrounds/')) {
      const name = decodeURIComponent(path.slice('backgrounds/'.length));
      if (!safeName(name)) return reply(res, 400, { error: 'Nama latar tidak dikenal.' });
      return relay(res, await server.background(name), 'private, max-age=3600');
    }

    if (path !== 'generate') return reply(res, 404, { error: 'Tidak ada.' });
    if (req.method !== 'POST') return reply(res, 405, { error: 'Method not allowed.' });

    let input;
    try {
      input = await readJson(req);
    } catch {
      return reply(res, 400, { error: 'Foto terlalu besar atau rusak.' });
    }
    const photo = input.image === undefined ? null : decodeImage(input.image);
    const faces = Array.isArray(input.faces) ? input.faces : null;
    if (input.image !== undefined && !photo) return reply(res, 400, { error: 'Kirim foto sebagai data URL JPEG, PNG atau WebP.' });
    if (!photo && (!faces?.length || faces.length > 6 || !faces.every(safeFace))) return reply(res, 400, { error: 'Pilih 1 sampai 6 wajah.' });
    const background = String(input.background || '');
    if (!safeName(background)) return reply(res, 400, { error: 'Pilih latar dari daftar.' });
    const format = FORMATS.includes(input.format) ? input.format : '4r_landscape';

    return generate(res, server, { ...(photo ?? { faces }), background, format });
  }

  return (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/facegen/') && !AI_EDIT.includes(url.pathname)) return false;
    if (!fromBoothNetwork(req)) return reply(res, 403, { error: 'AI hanya dari komputer booth.' }), true;
    answer(req, res, url).catch((error) => {
      if (res.headersSent) return res.end();
      if (error instanceof FaceGenerateError) return reply(res, error.status, { error: error.message });
      console.warn('face generate failed', error?.message);
      reply(res, 500, { error: 'Photobooth AI gagal. Coba lagi.' });
    });
    return true;
  };
}

// Where this device's picture comes from: a USB or built-in camera picked by name, an IP
// camera by URL, or a DSLR's live view over the network. Every source ends up as a MediaStream, so
// try-on and recording treat an IP camera exactly like a webcam.
//
// Browsers cannot open RTSP or a USB DSLR, so an rtsp:// camera and the gphoto2://usb link play
// through the booth server's bridge (scripts/rtsp-bridge.mjs), which serves them as MJPEG.

import type { DslrLink } from './ops/model';
import { dslrClient } from './dslr/protocol';

export type CameraSource =
  | { kind: 'auto' }
  | { kind: 'device'; deviceId: string; label: string }
  | { kind: 'ip'; url: string; format: 'mjpeg' | 'video' }
  | { kind: 'dslr'; link: DslrLink; model: string };

const KEY = 'vto:camera-source';

export function readSource(): CameraSource {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as CameraSource | null;
    return saved && ['auto', 'device', 'ip', 'dslr'].includes(saved.kind) ? saved : { kind: 'auto' };
  } catch {
    return { kind: 'auto' };
  }
}

export function writeSource(source: CameraSource): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(source));
  } catch {
    // Kept for this visit only.
  }
}

const MIRROR_KEY = 'vto:camera-mirror';

/** Whether this device shows the camera flipped like a mirror. On unless staff turned it off. */
export function readMirror(): boolean {
  try {
    return localStorage.getItem(MIRROR_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function writeMirror(on: boolean): void {
  try {
    localStorage.setItem(MIRROR_KEY, on ? 'on' : 'off');
  } catch {
    // Kept for this visit only.
  }
  document.documentElement.classList.toggle('camera-unmirrored', !on);
}

/** A DSLR on this computer's USB port, read by gphoto2 on the booth server. */
export const USB_DSLR = 'gphoto2://usb';
/** The photobooth camera, and the first one a device without a saved choice tries. */
export const PHOTOBOOTH_CAMERA: CameraSource = { kind: 'ip', url: USB_DSLR, format: 'mjpeg' };
const isUsb = (url: string) => url.toLowerCase().startsWith(USB_DSLR);

/**
 * The cameras to open, in order: the USB DSLR through gphoto2, then this device's own camera. Only
 * a chosen IP or network camera stands alone.
 */
export function cameraOrder(source: CameraSource): CameraSource[] {
  if (source.kind === 'ip' && isUsb(source.url)) return [PHOTOBOOTH_CAMERA, { kind: 'auto' }];
  if (source.kind === 'auto' || source.kind === 'device') return [PHOTOBOOTH_CAMERA, source];
  return [source];
}
/** Served by the booth server's bridge rather than by the camera itself. */
const isRtsp = (url: string) => /^rtsps?:/i.test(url) || isUsb(url);

/** The address the browser loads: RTSP and USB cameras go through the booth server's bridge. */
export function playableUrl(url: string): string {
  if (isUsb(url)) return '/api/usb-camera';
  return isRtsp(url) ? `/api/rtsp?url=${encodeURIComponent(url)}` : url;
}

/** HLS, MP4 and WebM links play in a video element; RTSP and everything else is read as MJPEG. */
export function guessFormat(url: string): 'mjpeg' | 'video' {
  if (isRtsp(url)) return 'mjpeg';
  const path = url.split(/[?#]/)[0].toLowerCase();
  return /\.(m3u8|mp4|webm|mov)$/.test(path) ? 'video' : 'mjpeg';
}

export function describeSource(source: CameraSource): string {
  if (source.kind === 'device') return source.label || 'Kamera';
  if (source.kind === 'ip' && isUsb(source.url)) return 'DSLR USB (gphoto2)';
  if (source.kind === 'ip') return `Kamera IP · ${new URL(source.url).host}`;
  if (source.kind === 'dslr') return `${source.model || 'DSLR'} · ${source.link.host}`;
  return 'Kamera bawaan';
}

export function checkIpUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new Error('Tempel link lengkap, diawali rtsp://, http:// atau https://.');
  }
  if (isUsb(parsed.toString())) return USB_DSLR;
  if (!['rtsp:', 'rtsps:', 'http:', 'https:'].includes(parsed.protocol)) throw new Error(`Pakai link rtsp://, http://, https://, atau ${USB_DSLR} untuk DSLR USB.`);
  return parsed.toString();
}

export async function listCameras(): Promise<MediaDeviceInfo[]> {
  const devices = (await navigator.mediaDevices?.enumerateDevices?.().catch(() => [])) ?? [];
  return devices.filter((device) => device.kind === 'videoinput');
}

export interface OpenedSource {
  stream: MediaStream;
  /** Stops the frame pump and drops the elements an IP source needed. */
  close(): void;
}

const FPS = 25;

/**
 * Pumps an IP camera into a canvas and streams the canvas. The camera, or the bridge in front of
 * it, must send CORS headers: without them the browser hides the pixels and nothing can capture.
 */
async function openIp(camera: string, format: 'mjpeg' | 'video'): Promise<OpenedSource> {
  if (isRtsp(camera)) return openBridge(camera);
  const url = playableUrl(camera);
  const host = new URL(camera).host;
  const media = format === 'video' ? document.createElement('video') : document.createElement('img');
  media.crossOrigin = 'anonymous';
  if (media instanceof HTMLVideoElement) {
    Object.assign(media, { muted: true, playsInline: true, loop: true, autoplay: true });
  }
  // Off screen but rendered, so the browser keeps decoding frames.
  media.style.cssText = 'position:fixed;left:-10000px;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
  document.body.append(media);

  await new Promise<void>((resolve, reject) => {
    // The USB bridge may reset a stuck camera and try again before its first frame.
    const seconds = isUsb(camera) ? 25 : 10;
    const timer = setTimeout(() => reject(new Error(`Tidak ada gambar dari ${host} setelah ${seconds} detik.`)), seconds * 1000);
    const ok = () => {
      clearTimeout(timer);
      resolve();
    };
    const fail = async () => {
      clearTimeout(timer);
      reject(new Error(isRtsp(camera) ? await bridgeError(url, host) : `${host} gagal dimuat. Periksa link-nya, dan pastikan kamera mengirim header CORS.`));
    };
    if (media instanceof HTMLVideoElement) {
      media.addEventListener('loadeddata', ok, { once: true });
      media.addEventListener('error', fail, { once: true });
      media.src = url;
      void media.play().catch(() => {});
    } else {
      media.addEventListener('load', ok, { once: true });
      media.addEventListener('error', fail, { once: true });
      media.src = url;
    }
  }).catch((error) => {
    media.remove();
    throw error;
  });

  const width = media instanceof HTMLVideoElement ? media.videoWidth : media.naturalWidth;
  const height = media instanceof HTMLVideoElement ? media.videoHeight : media.naturalHeight;
  const canvas = document.createElement('canvas');
  canvas.width = width || 1280;
  canvas.height = height || 720;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(media, 0, 0, canvas.width, canvas.height);
  try {
    ctx.getImageData(0, 0, 1, 1);
  } catch {
    media.remove();
    throw new Error(`${host} tidak mengizinkan halaman ini membaca gambarnya. Nyalakan CORS di kamera atau bridge (go2rtc: api origin "*").`);
  }

  // A timer, not requestAnimationFrame: the pump must keep going while the tab is in the background.
  const pump = setInterval(() => ctx.drawImage(media, 0, 0, canvas.width, canvas.height), 1000 / FPS);
  const stream = canvas.captureStream(FPS);
  return {
    stream,
    close() {
      clearInterval(pump);
      stream.getTracks().forEach((track) => track.stop());
      if (media instanceof HTMLVideoElement) media.pause();
      media.removeAttribute('src');
      media.remove();
    },
  };
}

const SOI = [0xff, 0xd8];
const EOI = [0xff, 0xd9];

function indexOf(bytes: Uint8Array, pair: number[], from: number): number {
  for (let i = from; i < bytes.length - 1; i++) if (bytes[i] === pair[0] && bytes[i + 1] === pair[1]) return i;
  return -1;
}

/**
 * Cuts the JPEGs out of a multipart MJPEG stream. Returns the whole frames found and the bytes
 * that belong to a frame still arriving. The bridge's JPEGs come from ffmpeg and carry no
 * thumbnails, so each one ends at its first FF D9.
 */
export function splitJpegs(bytes: Uint8Array): { frames: Uint8Array[]; rest: Uint8Array } {
  const frames: Uint8Array[] = [];
  let at = 0;
  for (;;) {
    const start = indexOf(bytes, SOI, at);
    if (start === -1) return { frames, rest: new Uint8Array(0) };
    const end = indexOf(bytes, EOI, start + 2);
    if (end === -1) return { frames, rest: bytes.slice(start) };
    frames.push(bytes.slice(start, end + 2));
    at = end + 2;
  }
}

/** No new picture for this long means the stream stalled, so it is opened again. */
const STALL_MS = 5_000;

/**
 * Reads the booth server's camera bridge (USB DSLR or RTSP) with fetch and draws each JPEG on a
 * canvas. An <img> showing the stream froze on its last picture when Firefox stopped updating the
 * hidden element or the stream ended, and nothing noticed; here a stall reopens the stream.
 */
async function openBridge(camera: string): Promise<OpenedSource> {
  const url = playableUrl(camera);
  const host = new URL(camera).host || 'DSLR USB';
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  let closed = false;
  let abort = new AbortController();
  let lastFrame = 0;
  let drawing = false;

  const draw = async (jpeg: Uint8Array) => {
    // Decoding falls behind on a slow machine: skip frames rather than queue them.
    if (drawing) return;
    drawing = true;
    try {
      const bitmap = await createImageBitmap(new Blob([jpeg as BlobPart], { type: 'image/jpeg' }));
      if (!closed) {
        if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
        }
        ctx.drawImage(bitmap, 0, 0);
      }
      bitmap.close();
    } catch {
      // A damaged JPEG: the next one replaces it.
    } finally {
      drawing = false;
    }
  };

  /** Reads one connection until it ends or is aborted; calls onFirst after its first picture. */
  const read = async (signal: AbortSignal, onFirst: () => void) => {
    const response = await fetch(url, { signal, cache: 'no-store' });
    if (!response.ok || !response.body) throw new Error(await bridgeError(url, host));
    const reader = response.body.getReader();
    let pending: Uint8Array = new Uint8Array(0);
    let first = true;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      const joined = new Uint8Array(pending.length + value.length);
      joined.set(pending);
      joined.set(value, pending.length);
      const { frames, rest } = splitJpegs(joined);
      pending = rest;
      const newest = frames.at(-1);
      if (!newest) continue;
      lastFrame = Date.now();
      await draw(newest);
      if (first) {
        first = false;
        onFirst();
      }
    }
  };

  // One connection at a time: when it ends or stalls the next one opens, and the canvas keeps its
  // last picture meanwhile. Before the first picture any failure is shown instead.
  let gotFirst = false;
  const timeout = () => new Error(`Tidak ada gambar dari ${host} setelah 10 detik.`);
  const firstPicture = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (gotFirst) return;
      closed = true;
      abort.abort();
      reject(timeout());
    }, 10_000);
    void (async () => {
      while (!closed) {
        abort = new AbortController();
        lastFrame = Date.now();
        let failure: unknown = null;
        await read(abort.signal, () => {
          if (gotFirst) return;
          gotFirst = true;
          clearTimeout(timer);
          resolve();
        }).catch((error: unknown) => (failure = error));
        if (!gotFirst) {
          clearTimeout(timer);
          closed = true;
          const aborted = failure instanceof Error && failure.name === 'AbortError';
          reject(failure instanceof Error && !aborted ? failure : failure ? timeout() : new Error(`${host} terputus. Coba lagi.`));
          return;
        }
        if (!closed) await new Promise((wait) => setTimeout(wait, 1000));
      }
    })();
  });
  const watchdog = setInterval(() => {
    if (gotFirst && !closed && Date.now() - lastFrame > STALL_MS) {
      console.warn(`Camera: no picture from ${host} for ${STALL_MS / 1000}s, reconnecting.`);
      lastFrame = Date.now();
      abort.abort();
    }
  }, 1000);
  try {
    await firstPicture;
  } catch (error) {
    clearInterval(watchdog);
    throw error;
  }

  const stream = canvas.captureStream(FPS);
  return {
    stream,
    close() {
      closed = true;
      clearInterval(watchdog);
      abort.abort();
      stream.getTracks().forEach((track) => track.stop());
    },
  };
}

/** Why the RTSP bridge refused: an <img> error carries no status, so ask the bridge once more. */
async function bridgeError(url: string, host: string): Promise<string> {
  const response = await fetch(url).catch(() => null);
  if (response?.ok) {
    void response.body?.cancel();
    return `${host} terputus. Coba lagi.`;
  }
  // The USB bridge names the cause (no camera, held by another app), so show its words.
  if (url === '/api/usb-camera' && response?.status === 502) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    return body?.error ?? 'DSLR USB tidak mengirim gambar.';
  }
  if (response?.status === 403)
    return `Kamera RTSP ${host} hanya bisa dibuka dari komputer booth, atau dari PC sejaringan kalau server booth dijalankan dengan BOOTH_LAN=1.`;
  if (response?.status === 502 || response?.status === 504)
    return `${host} tidak mengirim gambar. Periksa link, user, sandi, dan pastikan server booth satu jaringan dengan kamera.`;
  const body = (await response?.json().catch(() => null)) as { error?: string } | null;
  return body?.error ?? `Server booth tidak menjawab untuk ${host}.`;
}

/**
 * Pulls a DSLR's live view one JPEG at a time into a canvas and streams the canvas. The camera
 * sets the pace up to 25 frames a second (CCAPI gives about 15 to 25 on Wi-Fi); a dropped frame is skipped.
 */
async function openDslr(link: DslrLink): Promise<OpenedSource> {
  const client = dslrClient(link);
  await client.startLiveView();
  const first = await createImageBitmap(await client.liveViewFrame());
  const canvas = document.createElement('canvas');
  canvas.width = first.width;
  canvas.height = first.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(first, 0, 0);
  first.close();
  let running = true;
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  void (async () => {
    while (running) {
      const started = performance.now();
      try {
        const frame = await createImageBitmap(await client.liveViewFrame());
        if (running) ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
        frame.close();
        // Never ask faster than the stream plays, so a quick camera is not flooded with requests.
        await sleep(Math.max(0, 1000 / FPS - (performance.now() - started)));
      } catch {
        // The camera is busy (shooting, focusing) or the network dropped a frame: try again shortly.
        await sleep(250);
      }
    }
  })();
  const stream = canvas.captureStream(FPS);
  return {
    stream,
    close() {
      running = false;
      stream.getTracks().forEach((track) => track.stop());
    },
  };
}

const PREFERRED = { width: { ideal: 1280 }, height: { ideal: 720 } };

export async function openSource(source: CameraSource): Promise<OpenedSource> {
  if (source.kind === 'ip') return openIp(source.url, source.format);
  if (source.kind === 'dslr') return openDslr(source.link);
  if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('Camera API unavailable', 'SecurityError');
  const video: MediaTrackConstraints =
    source.kind === 'device' ? { ...PREFERRED, deviceId: { exact: source.deviceId } } : { ...PREFERRED, facingMode: 'user' };
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
  } catch (error) {
    // A camera unplugged since it was picked, or one that cannot do 720p: fall back to any camera.
    if (!(error instanceof DOMException) || !['NotFoundError', 'OverconstrainedError'].includes(error.name)) throw error;
    stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
  }
  if (source.kind === 'auto') stream = await preferFujifilm(stream);
  return { stream, close: () => stream.getTracks().forEach((track) => track.stop()) };
}

/** The booth's Fujifilm, as a USB webcam or through the FUJIFILM X Webcam app. */
const FUJIFILM = /fujifilm|x webcam/i;

/** How long a Fujifilm gets to start before the booth goes back to the default camera. */
const FUJIFILM_WAIT_MS = 6000;

/**
 * Left on the default camera, the booth takes a Fujifilm when one is plugged in. Device names
 * show only after camera access is granted, so this looks once the first stream is open. A
 * Fujifilm that will not start (switched off, or held by another app) leaves the default camera on.
 */
async function preferFujifilm(stream: MediaStream): Promise<MediaStream> {
  const current = stream.getVideoTracks()[0]?.label ?? '';
  if (FUJIFILM.test(current)) return stream;
  const fuji = (await navigator.mediaDevices.enumerateDevices()).find((device) => device.kind === 'videoinput' && FUJIFILM.test(device.label));
  if (!fuji) return stream;
  stream.getTracks().forEach((track) => track.stop());
  const opening = navigator.mediaDevices.getUserMedia({ video: { ...PREFERRED, deviceId: { exact: fuji.deviceId } }, audio: false });
  let timer = 0;
  try {
    return await Promise.race([
      opening,
      new Promise<never>((_, reject) => (timer = window.setTimeout(() => reject(new Error('Fujifilm did not start')), FUJIFILM_WAIT_MS))),
    ]);
  } catch (error) {
    console.warn('Fujifilm unavailable, using the default camera', error);
    // A late start still holds the Fujifilm, so release it when it arrives.
    void opening.then((late) => late.getTracks().forEach((track) => track.stop())).catch(() => {});
    return navigator.mediaDevices.getUserMedia({ video: PREFERRED, audio: false });
  } finally {
    clearTimeout(timer);
  }
}

// Serves cameras a browser cannot open as MJPEG, which an <img> shows and the camera source turns
// into a stream:
// - /api/rtsp?url=rtsp://... for an RTSP camera (most CCTV and IP cameras), read by ffmpeg over TCP.
// - /api/usb-camera for a DSLR on the booth computer's USB port (Canon EOS 200D II and the other
//   bodies libgphoto2 knows), read by `gphoto2 --capture-movie` as live view, about 960×640.
//
// Like the camera proxy it is no open relay: only the booth computer (or, with BOOTH_LAN=1, a PC on
// its network) may use it, only cameras on private addresses, and only a few streams at once. Shared by `pnpm serve` and the Vite dev server.
import { spawn, spawnSync } from 'node:child_process';
import { get } from 'node:http';
import { fromBoothNetwork, privateIPv4 } from './booth-only.mjs';

const MAX_STREAMS = 4;
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const GPHOTO2 = process.env.GPHOTO2_PATH || 'gphoto2';
const MJPEG_OUT = ['-an', '-vf', 'scale=1280:-2', '-r', '15', '-q:v', '5', '-f', 'mpjpeg', '-boundary_tag', 'frame', 'pipe:1'];
let open = 0;

const refuse = (res, status, error) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ error }));
};

/**
 * Sends ffmpeg's multipart JPEG to the page. `noPicture()` gives the 502 message when ffmpeg ends
 * before its first frame. `source.stop()` runs when the stream ends, for the program feeding ffmpeg.
 */
function relay(req, res, ffmpeg, noPicture, source = null) {
  open += 1;
  let started = false;
  const stop = () => {
    source?.stop();
    if (ffmpeg.exitCode === null) ffmpeg.kill('SIGKILL');
  };
  ffmpeg.once('close', () => {
    open -= 1;
    stop();
    if (!started) refuse(res, 502, noPicture());
    else res.end();
  });
  // A missing ffmpeg: 'close' still follows and answers the request.
  ffmpeg.once('error', (error) => console.warn('Camera bridge: ffmpeg could not start', error.message));
  ffmpeg.stdout.on('data', (chunk) => {
    if (!started) {
      started = true;
      res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=frame', 'Cache-Control': 'no-store' });
    }
    res.write(chunk);
  });
  // The page closing the stream, or moving to another camera, stops it.
  req.once('close', stop);
  res.once('close', stop);
}

function rtsp(req, res, url) {
  let camera;
  try {
    camera = new URL(url.searchParams.get('url') || '');
  } catch {
    return refuse(res, 400, 'Use /api/rtsp?url=rtsp://<ip>:<port>/<path>.');
  }
  if (camera.protocol !== 'rtsp:' && camera.protocol !== 'rtsps:') return refuse(res, 400, 'Only rtsp:// links.');
  if (!privateIPv4(camera.hostname)) return refuse(res, 403, 'Cameras must be on the local network, by IP address.');
  if (open >= MAX_STREAMS) return refuse(res, 429, `At most ${MAX_STREAMS} RTSP cameras at once.`);
  const ffmpeg = spawn(FFMPEG, [
    '-loglevel', 'error',
    '-rtsp_transport', 'tcp',
    // Give up on a camera that does not answer within 5 seconds (the value is in microseconds).
    '-timeout', '5000000',
    '-i', camera.toString(),
    ...MJPEG_OUT,
  ]);
  relay(req, res, ffmpeg, () => 'The camera sent no picture. Check the RTSP link, user and password.');
}

/** The gphoto2 run holding the camera, so a new page can wait until it lets go. */
let usbRun = null;
const RETRIES = 3;

/**
 * Asks gphoto2 to end live view and waits until it exits. SIGINT lets it switch live view off;
 * a killed gphoto2 leaves the camera busy and the next run gets 0 frames.
 */
function release(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const force = setTimeout(() => child.kill('SIGKILL'), 3000);
    child.once('close', () => {
      clearTimeout(force);
      resolve();
    });
    child.kill('SIGINT');
  });
}

export async function usb(req, res) {
  // Each live view is logged (journalctl --user -u photobooth), so a camera that hangs shows who
  // opened it, how long it ran and what gphoto2 last said.
  const who = req.headers['x-real-ip'] || req.socket.remoteAddress;
  const opened = Date.now();
  console.log(`USB camera: live view requested by ${who}${usbRun ? ', taking it over from the open one' : ''}`);
  // The camera serves one reader: the newest page takes it over once the old run has let go.
  await release(usbRun);
  if (req.destroyed) return;
  // macOS opens a camera in its own PTPCamera helper as soon as it is plugged in, which keeps
  // gphoto2 from claiming it. The helper starts again on its own when Photos or Image Capture needs it.
  if (process.platform === 'darwin') spawnSync('pkill', ['-x', 'PTPCamera']);
  const ffmpeg = spawn(FFMPEG, ['-loglevel', 'error', '-f', 'mjpeg', '-i', 'pipe:0', ...MJPEG_OUT]);
  // ffmpeg quitting first must not crash the server on a write to its closed input.
  ffmpeg.stdin.on('error', () => {});
  let reason = '';
  let stopped = false;
  let gphoto2 = null;
  // A camera that has just woken up often answers its first live view with 0 frames, so try again.
  const run = (attempt) => {
    let frames = false;
    const child = spawn(GPHOTO2, ['--quiet', '--stdout', '--capture-movie']);
    gphoto2 = usbRun = child;
    child.once('error', (error) => (reason = error.message));
    child.stderr.on('data', (chunk) => (reason = (reason + chunk).slice(-400)));
    child.stdout.on('data', (chunk) => {
      frames = true;
      ffmpeg.stdin.write(chunk);
    });
    child.once('close', (code, signal) => {
      if (usbRun === child) usbRun = null;
      const said = reason.trim().split('\n').pop() || '-';
      console.log(`USB camera: gphoto2 run ${attempt} for ${who} ended after ${Math.round((Date.now() - opened) / 1000)}s, exit ${code ?? signal}, frames ${frames ? 'yes' : 'none'}, last words: ${said}`);
      if (!stopped && !frames && attempt < RETRIES) setTimeout(() => !stopped && run(attempt + 1), 1000);
      else ffmpeg.stdin.end();
    });
  };
  run(1);
  relay(req, res, ffmpeg, () => usbError(reason), {
    stop() {
      stopped = true;
      void release(gphoto2);
    },
  });
}

/** Turns gphoto2's last words into what staff should check (shown to staff, so in Indonesian). */
function usbError(reason) {
  if (/no camera found|autodetect|unknown model/i.test(reason)) return 'Tidak ada kamera di USB. Sambungkan dengan kabel data, nyalakan, putar dial ke mode movie.';
  if (/claim|busy|in use/i.test(reason)) return 'Kamera sedang dipakai aplikasi lain. Tutup EOS Utility, EOS Webcam Utility, Zoom, dan Image Capture, lalu coba lagi.';
  if (!reason.trim()) return 'DSLR USB tidak mengirim gambar. Pastikan gphoto2 terpasang di komputer booth (brew install gphoto2).';
  return `DSLR USB tidak mengirim gambar: ${reason.trim().split('\n').pop()}`;
}

/**
 * Docker on a Mac cannot see USB, so deploy/mac-usb.mjs runs gphoto2 on the Mac itself and the
 * booth passes its live view through (USB_CAMERA_URL).
 */
function usbFromHost(res, target) {
  const upstream = get(target, (answer) => {
    res.writeHead(answer.statusCode ?? 502, answer.headers);
    answer.pipe(res);
  });
  upstream.once('error', () => {
    if (!res.headersSent) refuse(res, 502, 'Penghubung DSLR di Mac tidak menjawab. Jalankan node deploy/mac-usb.mjs di Mac.');
    else res.end();
  });
  res.once('close', () => upstream.destroy());
}

/** Handles the request when it is for a camera bridge; returns false to let the server go on. */
export function handleRtspBridge(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  if (url.pathname !== '/api/rtsp' && url.pathname !== '/api/usb-camera') return false;
  if (req.method !== 'GET') return refuse(res, 405, 'Method not allowed.'), true;
  if (!fromBoothNetwork(req)) return refuse(res, 403, 'Only the booth computer may reach its cameras.'), true;
  if (url.pathname === '/api/rtsp') rtsp(req, res, url);
  else if (process.env.USB_CAMERA_URL) usbFromHost(res, process.env.USB_CAMERA_URL);
  else void usb(req, res);
  return true;
}

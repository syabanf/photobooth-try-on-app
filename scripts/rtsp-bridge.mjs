// Serves cameras a browser cannot open as MJPEG, which an <img> shows and the camera source turns
// into a stream:
// - /api/rtsp?url=rtsp://... for an RTSP camera (most CCTV and IP cameras), read by ffmpeg over TCP.
// - /api/usb-camera for a DSLR on the booth computer's USB port (Canon EOS 200D II and the other
//   bodies libgphoto2 knows), read by `gphoto2 --capture-movie` as live view, about 960×640.
//
// Like the camera proxy it is no open relay: only the booth computer (or, with BOOTH_LAN=1, a PC on
// its network) may use it, only cameras on private addresses, and only a few streams at once. Shared by `pnpm serve` and the Vite dev server.
import { execFile, spawn, spawnSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { get } from 'node:http';
import { fromBoothNetwork, privateIPv4 } from './booth-only.mjs';

const MAX_STREAMS = 4;
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const GPHOTO2 = process.env.GPHOTO2_PATH || 'gphoto2';
const MJPEG_OUT = ['-an', '-vf', 'scale=1280:-2', '-r', '15', '-q:v', '5', '-f', 'mpjpeg', '-boundary_tag', 'frame', 'pipe:1'];
let open = 0;
// Start and end of a JPEG, to cut the USB live view into frames.
const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);

const refuse = (res, status, error) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ error }));
};

/**
 * Sends ffmpeg's multipart JPEG to the page. `noPicture()` gives the 502 message when ffmpeg ends
 * before its first frame.
 */
function relay(req, res, ffmpeg, noPicture) {
  open += 1;
  let started = false;
  const stop = () => {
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

/** Pages watching the USB DSLR, and the one gphoto2 run that feeds them all: the camera serves one reader. */
const viewers = new Set();
let usbLive = null;
const RETRIES = 3;
/** When the live view now running started, and how the last gphoto2 run ended, for the Dashboard. */
let liveSince = 0;
let lastRun = null;
/** The camera's own report (battery, lens, card), read while no live view runs, kept a minute. */
let details = null;
let reading = null;
const DETAILS_MS = 60_000;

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

/** Sends one JPEG to a page as the next part of its multipart stream. */
function sendFrame(viewer, frame) {
  if (!viewer.started) {
    viewer.started = true;
    viewer.res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=frame', 'Cache-Control': 'no-store' });
  }
  viewer.res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`);
  viewer.res.write(frame);
  viewer.res.write('\r\n');
}

/**
 * Live view for every page that opens /api/usb-camera: the kiosk, the admin Kamera page and a
 * tablet see the same frames. The camera is read once, and the run stops when the last page closes.
 */
export async function usb(req, res) {
  // Each live view is logged (journalctl --user -u photobooth), so a camera that hangs shows who
  // opened it, how long it ran and what gphoto2 last said.
  const who = req.headers['x-real-ip'] || req.socket.remoteAddress;
  console.log(`USB camera: live view requested by ${who}${viewers.size ? `, shared with ${viewers.size} open` : ''}`);
  // A run that is letting the camera go must finish first, or the new one gets 0 frames.
  if (usbLive?.stopping) await usbLive.done;
  // A status read holds the camera for a moment; live view waits for it.
  await reading;
  if (res.destroyed) return;
  const viewer = { res, started: false };
  viewers.add(viewer);
  res.once('close', () => {
    viewers.delete(viewer);
    if (!viewers.size) usbLive?.stop();
  });
  if (!usbLive) {
    liveSince = Date.now();
    usbLive = startUsbLive();
  }
  else if (usbLive.frame) sendFrame(viewer, usbLive.frame);
}

/**
 * macOS opens a camera in its own PTPCamera helper as soon as it is plugged in or reset, which keeps
 * gphoto2 from claiming it. The helper starts again on its own when Photos or Image Capture needs it.
 */
function freeCamera() {
  if (process.platform === 'darwin') spawnSync('pkill', ['-x', 'PTPCamera']);
}

/**
 * Resets the USB link of the camera gphoto2 finds, so a camera left stuck by the last run answers
 * again without anyone switching it off and on. Resolves with gphoto2's exit code, -1 when it cannot run.
 */
export function resetUsbCamera() {
  freeCamera();
  return new Promise((resolve) => {
    const reset = spawn(GPHOTO2, ['--reset']);
    reset.once('error', () => resolve(-1));
    reset.once('close', (code) => resolve(code ?? -1));
  });
}

/** Runs gphoto2 into ffmpeg, cuts ffmpeg's JPEGs apart and hands each one to every page. */
function startUsbLive() {
  const opened = Date.now();
  const ffmpeg = spawn(FFMPEG, ['-loglevel', 'error', '-f', 'mjpeg', '-i', 'pipe:0', '-an', '-vf', 'scale=1280:-2', '-r', '15', '-q:v', '5', '-f', 'mjpeg', 'pipe:1']);
  // ffmpeg quitting first must not crash the server on a write to its closed input.
  ffmpeg.stdin.on('error', () => {});
  ffmpeg.once('error', (error) => console.warn('Camera bridge: ffmpeg could not start', error.message));
  let reason = '';
  let gphoto2 = null;
  let finished;
  const live = {
    frame: null,
    stopping: false,
    done: new Promise((resolve) => (finished = resolve)),
    stop() {
      live.stopping = true;
      // Between retries no gphoto2 runs, so end ffmpeg's input here too.
      void release(gphoto2).then(() => ffmpeg.stdin.end());
    },
  };

  // ffmpeg's own JPEGs carry no thumbnails, so each one ends at the first FF D9.
  let pending = Buffer.alloc(0);
  ffmpeg.stdout.on('data', (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    for (let end = pending.indexOf(EOI); end !== -1; end = pending.indexOf(EOI)) {
      const frame = pending.subarray(pending.indexOf(SOI), end + 2);
      pending = pending.subarray(end + 2);
      live.frame = frame;
      for (const viewer of viewers) sendFrame(viewer, frame);
    }
  });
  ffmpeg.once('close', () => {
    for (const viewer of viewers) {
      if (viewer.started) viewer.res.end();
      else refuse(viewer.res, 502, usbError(reason));
    }
    viewers.clear();
    if (usbLive === live) usbLive = null;
    finished();
  });

  // A camera that has just woken up often answers its first live view with 0 frames, so try again.
  const run = (attempt) => {
    let frames = false;
    // Continuous AF keeps faces sharp while guests move; Canon live view finds faces with its
    // Face+Tracking AF method (afmethod LiveFace). The camera takes the setting only while live view is
    // on, and a body without it refuses the whole command, so a retry runs without it.
    const focus = attempt === 1 ? ['--set-config', 'viewfinder=1', '--set-config', 'continuousaf=1'] : [];
    const child = spawn(GPHOTO2, ['--quiet', ...focus, '--stdout', '--capture-movie']);
    gphoto2 = child;
    child.once('error', (error) => (reason = error.message));
    child.stderr.on('data', (chunk) => (reason = (reason + chunk).slice(-400)));
    child.stdout.on('data', (chunk) => {
      frames = true;
      ffmpeg.stdin.write(chunk);
    });
    child.once('close', (code, signal) => {
      const said = reason.trim().split('\n').pop() || '-';
      console.log(`USB camera: gphoto2 run ${attempt} ended after ${Math.round((Date.now() - opened) / 1000)}s, exit ${code ?? signal}, frames ${frames ? 'yes' : 'none'}, last words: ${said}`);
      lastRun = { at: Date.now(), seconds: Math.round((Date.now() - opened) / 1000), frames, stopped: live.stopping, error: frames || live.stopping ? '' : usbError(reason) };
      if (!live.stopping && !frames && attempt < RETRIES) afterReset(() => run(attempt + 1));
      else ffmpeg.stdin.end();
    });
  };
  // A Canon left in a bad state by an earlier run answers live view with 0 frames until its USB link
  // is reset. `gphoto2 --reset` does that without anyone switching the camera off and on, so every
  // live view and every retry starts with one.
  const afterReset = (next) =>
    void resetUsbCamera().then(() => setTimeout(() => {
      if (live.stopping) return ffmpeg.stdin.end();
      freeCamera();
      next();
    }, 1000));
  afterReset(() => run(1));
  return live;
}

/** Turns gphoto2's last words into what staff should check (shown to staff, so in Indonesian). */
function usbError(reason) {
  if (/no camera found|autodetect|unknown model/i.test(reason)) return 'Tidak ada kamera di USB. Sambungkan dengan kabel data, nyalakan, putar dial ke mode movie.';
  if (/claim|busy|in use/i.test(reason)) return 'Kamera sedang dipakai aplikasi lain. Tutup EOS Utility, EOS Webcam Utility, Zoom, dan Image Capture. Di Linux: systemctl --user mask --now gvfs-gphoto2-volume-monitor. Lalu coba lagi.';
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

/**
 * The still-image cameras on the booth computer's USB ports (Linux sysfs): a device with a PTP
 * interface (class 06). Null where sysfs is missing, such as a Mac.
 */
export async function usbCameras(root = '/sys/bus/usb/devices') {
  let names;
  try {
    names = await readdir(root);
  } catch {
    return null;
  }
  const read = (name, file) => readFile(`${root}/${name}/${file}`, 'utf8').then((text) => text.trim(), () => '');
  const cameras = [];
  for (const name of names) {
    if (name.includes(':')) continue;
    const vendor = await read(name, 'idVendor');
    if (!vendor) continue;
    const interfaces = names.filter((other) => other.startsWith(`${name}:`));
    const classes = await Promise.all(interfaces.map((other) => read(other, 'bInterfaceClass')));
    if (!classes.includes('06')) continue;
    const label = [await read(name, 'manufacturer'), await read(name, 'product')].filter(Boolean).join(' ');
    cameras.push({ id: `${vendor}:${await read(name, 'idProduct')}`, name: label || 'Kamera USB' });
  }
  return cameras;
}

/** Reads `gphoto2 --get-config` blocks and `--storage-info` into the camera's report. */
export function parseCameraReport(text) {
  const values = {};
  let label = '';
  for (const line of text.split('\n')) {
    if (line.startsWith('Label: ')) label = line.slice(7).trim();
    else if (line.startsWith('Current: ') && label) values[label] = line.slice(9).trim();
  }
  const kb = (key) => {
    const match = new RegExp(`^${key}=(\\d+) KB`, 'm').exec(text);
    return match ? Number(match[1]) * 1024 : null;
  };
  const battery = /^(\d+)%$/.exec(values['Battery Level'] ?? '');
  const shots = Number(values['Available Shots']);
  return {
    model: values['Camera Model'] || null,
    battery: battery ? Number(battery[1]) : values['Battery Level'] || null,
    lens: values['Lens Name'] || null,
    serial: values['Serial Number'] || null,
    shotsLeft: Number.isFinite(shots) && values['Available Shots'] ? shots : null,
    card: kb('totalcapacity') === null ? null : { total: kb('totalcapacity'), free: kb('free') },
  };
}

/** Asks the camera for its report. Only while no live view runs: the camera serves one reader. */
function readDetails() {
  reading = new Promise((resolve) => {
    execFile(GPHOTO2, ['--get-config', 'cameramodel', '--get-config', 'batterylevel', '--get-config', 'lensname', '--get-config', 'availableshots', '--get-config', 'eosserialnumber', '--storage-info'], { timeout: 8000 }, (error, stdout) => {
      const report = parseCameraReport(String(stdout ?? ''));
      details = report.model || report.battery !== null ? { ...report, at: Date.now() } : details;
      resolve();
    });
  }).finally(() => (reading = null));
  return reading;
}

/**
 * What the Dashboard shows for the USB DSLR: whether it is on USB, whether live view runs and for
 * how many screens, how the last run ended, and the camera's own report while it is free to ask.
 */
export async function usbCameraStatus() {
  const cameras = await usbCameras();
  const live = Boolean(usbLive && !usbLive.stopping);
  const stale = !details || Date.now() - details.at > DETAILS_MS;
  if (cameras?.length && !usbLive && !reading && stale) await readDetails();
  else if (reading) await reading;
  return {
    usb: cameras,
    live: { running: live, viewers: viewers.size, since: live ? liveSince : null },
    lastRun,
    details: cameras?.length === 0 ? null : details,
  };
}

/** Handles the request when it is for a camera bridge; returns false to let the server go on. */
export function handleRtspBridge(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  if (url.pathname !== '/api/rtsp' && url.pathname !== '/api/usb-camera' && url.pathname !== '/api/usb-camera/status') return false;
  if (req.method !== 'GET') return refuse(res, 405, 'Method not allowed.'), true;
  if (!fromBoothNetwork(req)) return refuse(res, 403, 'Only the booth computer may reach its cameras.'), true;
  if (url.pathname === '/api/usb-camera/status') {
    void usbCameraStatus().then((status) => {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(status));
    }, (error) => refuse(res, 500, error.message));
    return true;
  }
  if (url.pathname === '/api/rtsp') rtsp(req, res, url);
  else if (process.env.USB_CAMERA_URL) usbFromHost(res, process.env.USB_CAMERA_URL);
  else void usb(req, res);
  return true;
}

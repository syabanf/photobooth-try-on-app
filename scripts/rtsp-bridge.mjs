// Serves an RTSP camera (most CCTV and IP cameras) as MJPEG at /api/rtsp?url=rtsp://..., since a
// browser cannot open RTSP. ffmpeg on the booth computer reads the camera over TCP and sends the
// frames on as multipart JPEG, which an <img> shows and the camera source turns into a stream.
//
// Like the camera proxy it is no open relay: only the booth computer may use it, only cameras on
// private addresses, and only a few streams at once. Shared by `pnpm serve` and the Vite dev server.
import { spawn } from 'node:child_process';
import { fromBoothComputer } from './booth-only.mjs';

const MAX_STREAMS = 4;
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
let open = 0;

function privateHost(host) {
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts;
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

const refuse = (res, status, error) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ error }));
};

/** Handles the request when it is for the RTSP bridge; returns false to let the server go on. */
export function handleRtspBridge(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  if (url.pathname !== '/api/rtsp') return false;
  if (req.method !== 'GET') return refuse(res, 405, 'Method not allowed.'), true;
  if (!fromBoothComputer(req)) return refuse(res, 403, 'Only the booth computer may reach its cameras.'), true;
  let camera;
  try {
    camera = new URL(url.searchParams.get('url') || '');
  } catch {
    return refuse(res, 400, 'Use /api/rtsp?url=rtsp://<ip>:<port>/<path>.'), true;
  }
  if (camera.protocol !== 'rtsp:' && camera.protocol !== 'rtsps:') return refuse(res, 400, 'Only rtsp:// links.'), true;
  if (!privateHost(camera.hostname)) return refuse(res, 403, 'Cameras must be on the local network, by IP address.'), true;
  if (open >= MAX_STREAMS) return refuse(res, 429, `At most ${MAX_STREAMS} RTSP cameras at once.`), true;

  const ffmpeg = spawn(FFMPEG, [
    '-loglevel', 'error',
    '-rtsp_transport', 'tcp',
    // Give up on a camera that does not answer within 5 seconds (the value is in microseconds).
    '-timeout', '5000000',
    '-i', camera.toString(),
    '-an',
    '-vf', 'scale=1280:-2',
    '-r', '15',
    '-q:v', '5',
    '-f', 'mpjpeg',
    '-boundary_tag', 'frame',
    'pipe:1',
  ]);
  open += 1;
  let started = false;
  const stop = () => {
    if (ffmpeg.exitCode === null) ffmpeg.kill('SIGKILL');
  };
  ffmpeg.once('close', () => {
    open -= 1;
    if (!started) refuse(res, 502, 'The camera sent no picture. Check the RTSP link, user and password.');
    else res.end();
  });
  ffmpeg.once('error', (error) => {
    // No ffmpeg on this computer: 'close' still follows and answers the request.
    console.warn('RTSP bridge: ffmpeg could not start', error.message);
  });
  ffmpeg.stdout.on('data', (chunk) => {
    if (!started) {
      started = true;
      res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=frame', 'Cache-Control': 'no-store' });
    }
    res.write(chunk);
  });
  // The page closing the stream, or moving to another camera, stops ffmpeg.
  req.once('close', stop);
  res.once('close', stop);
  return true;
}

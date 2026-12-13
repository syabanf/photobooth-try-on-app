// Tells the booth computer's own requests from everyone else's.
//
// Uploads, the camera proxy and QRIS management answer only the booth computer. Behind nginx every
// request reaches Node from 127.0.0.1, so nginx must pass the caller's address in X-Real-IP
// (deploy/nginx.conf does) and Node must listen on HOST=127.0.0.1, where nothing can skip nginx.
//
// A web page open in the booth computer's browser also sends from 127.0.0.1. Two checks keep other
// sites out: the Host header must name this computer, which stops a hostile domain that resolves
// to 127.0.0.1 (DNS rebinding), and the browser must say the request came from this app's own pages.
//
// In Docker every request reaches Node from the gateway's address, so the server opens a second
// port, BOOTH_ONLY_PORT, which docker-compose.yml publishes on the host's 127.0.0.1 alone. A request
// on that port counts as the booth computer's. The Host and page checks still apply.
const boothDoor = (req) => Boolean(process.env.BOOTH_ONLY_PORT) && req.socket.localPort === Number(process.env.BOOTH_ONLY_PORT);
const loopback = (address = '') => address === '::1' || address === '127.0.0.1' || address.startsWith('::ffff:127.');
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/** The host the browser asked for. HTTP/2 (the HTTPS dev server) sends it as :authority, not Host. */
const hostOf = (req) => req.headers.host || req.headers[':authority'] || '';

/**
 * False when a browser sent the request from another site's page. Apps without a browser, such as
 * the phone that forwards payment notifications, send neither header and pass.
 */
export function sameSite(req) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === hostOf(req);
  } catch {
    return false;
  }
}

/** The caller's address: this computer for the booth's own port, nginx's X-Real-IP when the request came through it, the socket otherwise. */
export function clientAddress(req) {
  if (boothDoor(req)) return '127.0.0.1';
  const socket = req.socket.remoteAddress || '';
  const forwarded = req.headers['x-real-ip'];
  return loopback(socket) && forwarded !== undefined ? String(forwarded) : socket;
}

/** True for an IPv4 address on a private network (10/8, 172.16/12, 192.168/16, 169.254/16), or loopback. */
export function privateIPv4(address = '') {
  const parts = address.replace(/^::ffff:/, '').split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts;
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

export function fromBoothComputer(req) {
  return (boothDoor(req) || loopback(req.socket.remoteAddress)) && loopback(clientAddress(req)) && LOCAL_HOST.test(hostOf(req)) && sameSite(req);
}

/**
 * The booth computer, or with BOOTH_LAN=1 any PC on the booth's local network. Edit AI and the RTSP
 * bridge use it, so a second booth PC can use them through this server. The page must be opened by
 * IP address, which keeps out a hostile domain pointed at a private address (DNS rebinding).
 */
export function fromBoothNetwork(req) {
  if (fromBoothComputer(req)) return true;
  if (!process.env.BOOTH_LAN) return false;
  return privateIPv4(clientAddress(req)) && privateIPv4(hostOf(req).replace(/:\d+$/, '')) && sameSite(req);
}

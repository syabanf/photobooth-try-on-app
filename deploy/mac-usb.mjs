// Runs on the Mac, outside Docker, which cannot see the Mac's USB ports. It listens on 127.0.0.1:6310:
//   /usb             the USB devices the Mac sees (ioreg), so the booth can tell an unplugged printer
//                    from a ready one; the Mac's CUPS keeps an unplugged printer "idle"
//   /api/usb-camera  live view of a DSLR on the Mac's USB, read by gphoto2 (brew install gphoto2)
//   node deploy/mac-usb.mjs
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { resetUsbCamera, usb as usbCamera } from '../scripts/rtsp-bridge.mjs';

createServer((req, res) => {
  if (req.url === '/api/usb-camera') return void usbCamera(req, res);
  if (req.url !== '/usb') return res.writeHead(404).end();
  execFile('ioreg', ['-p', 'IOUSB', '-l', '-w0'], { maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
    res.writeHead(error ? 500 : 200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(error ? '' : stdout);
  });
}).listen(6310, '127.0.0.1', () => console.log('USB list at http://127.0.0.1:6310/usb, DSLR live view at /api/usb-camera'));

// A DSLR left stuck by the last run gives live view no frames until its USB link is reset.
void resetUsbCamera().then((code) => console.log(`USB camera: gphoto2 --reset at start, exit ${code}`));

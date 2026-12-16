// Runs on the Mac, outside Docker: answers http://127.0.0.1:6310/usb with the USB devices the Mac
// sees (ioreg), so the booth container can tell an unplugged printer from a ready one. Docker on a
// Mac cannot see USB, and the Mac's CUPS keeps an unplugged printer "idle".
//   node deploy/mac-usb.mjs
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';

createServer((req, res) => {
  if (req.url !== '/usb') return res.writeHead(404).end();
  execFile('ioreg', ['-p', 'IOUSB', '-l', '-w0'], { maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
    res.writeHead(error ? 500 : 200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(error ? '' : stdout);
  });
}).listen(6310, '127.0.0.1', () => console.log('USB list at http://127.0.0.1:6310/usb'));

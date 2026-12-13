// Makes the Mac's CUPS answer at localhost:631 inside the booth container. It has to be that name:
// CUPS refuses requests for any other host, and hands out printer addresses on localhost.
import net from 'node:net';

net.createServer((client) => {
  const cups = net.connect(631, 'host.docker.internal');
  client.pipe(cups).pipe(client);
  client.on('error', () => cups.destroy());
  cups.on('error', () => client.destroy());
}).listen(631, '127.0.0.1');

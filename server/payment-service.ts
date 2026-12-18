// The payment service on the cloud (photobooth-vt.reddie.id): the only machine that holds the
// Midtrans keys. Booth servers create QRIS, ask what was paid, look up and refund transactions here
// with a bearer token; Midtrans posts its notifications here from the internet. Cameras, printers,
// the database and AI stay on each booth computer.
//
//   PAYMENT_SERVICE_TOKENS   one long random token per booth, comma-separated (required)
//   MIDTRANS_SERVER_KEY      from the Server Keys list in the Midtrans dashboard
//   MIDTRANS_SIGNATURE_KEY   the Signature Secret Key (Mid-server-…)
//   PORT                     default 8080; put HTTPS in front (the host's proxy or nginx)
//   PAYMENT_DATA_DIR         where midtrans.json may hold the keys instead of the environment
//
// Run one instance: QRs waiting for payment are remembered in memory.

import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createMidtrans, type PaymentGateway } from './midtrans';

const MAX_BODY = 64 * 1024;

const digest = (value: string) => createHash('sha256').update(value).digest();

/** True when the request carries one of the booth tokens. Compared as hashes, in constant time. */
export function tokenAllowed(header: string | undefined, tokens: readonly string[]): boolean {
  const sent = /^Bearer (\S+)$/.exec(header ?? '')?.[1];
  if (!sent) return false;
  const hash = digest(sent);
  return tokens.some((token) => timingSafeEqual(hash, digest(token)));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('Terlalu besar.'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  } catch {
    throw Object.assign(new Error('Isi permintaan bukan JSON yang sah.'), { status: 400 });
  }
}

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

/** The service's routes over a gateway, so tests can drive it with a fake Midtrans. */
export function paymentHandler(gateway: PaymentGateway, tokens: readonly string[]) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const method = req.method ?? 'GET';
    // Midtrans retries any answer but 2xx, which is what a failed Get Status wants.
    const midtrans = async <T>(run: () => Promise<T>) => {
      try {
        return await run();
      } catch (error) {
        throw Object.assign(new Error((error as Error).message), { status: 502 });
      }
    };
    try {
      if (path === '/healthz') return send(res, 200, { ok: true });
      if (path === '/midtrans/notifications' && method === 'POST') {
        const result = await midtrans(async () => gateway.notify(await readJson(req)));
        return result.trusted ? send(res, 200, { ok: true }) : send(res, 403, { error: 'Tanda tangan notifikasi tidak cocok.' });
      }
      if (!path.startsWith('/v1/')) return send(res, 404, { error: 'Tidak ada.' });
      if (!tokenAllowed(req.headers.authorization, tokens)) return send(res, 401, { error: 'Token booth tidak dikenal.' });

      if (path === '/v1/view' && method === 'GET') return send(res, 200, await gateway.view());
      if (path === '/v1/test' && method === 'POST') return send(res, 200, await midtrans(() => gateway.test()));
      if (path === '/v1/charges' && method === 'POST') {
        const { reference, amount, expiresInMs } = await readJson(req);
        return send(res, 200, await midtrans(() => gateway.charge(String(reference), Number(amount), Number(expiresInMs))));
      }
      const charge = /^\/v1\/charges\/([A-Za-z0-9_-]{1,40})$/.exec(path);
      if (charge && method === 'DELETE') {
        return send(res, 200, { paid: await midtrans(() => gateway.release(charge[1])) });
      }
      if (path === '/v1/paid' && method === 'GET') {
        const refs = (url.searchParams.get('refs') ?? '').split(',').filter(Boolean);
        return send(res, 200, { paid: await midtrans(() => gateway.paid(refs)) });
      }
      const lookup = /^\/v1\/transactions\/([A-Za-z0-9_-]{1,40})$/.exec(path);
      if (lookup && method === 'GET') return send(res, 200, await midtrans(() => gateway.transaction(lookup[1])));
      if (path === '/v1/refunds' && method === 'POST') {
        const { reference, amount, reason } = await readJson(req);
        return send(res, 200, await midtrans(() => gateway.refund(String(reference), Number(amount), String(reason ?? 'Refund photobooth'))));
      }
      return send(res, 404, { error: 'Tidak ada.' });
    } catch (error) {
      const status = (error as { status?: number }).status ?? 500;
      if (status === 500) console.error('Payment service failed', error);
      send(res, status, { error: status === 500 ? 'Service pembayaran gagal.' : (error as Error).message });
    }
  };
}

export function startPaymentService(): void {
  const tokens = (process.env.PAYMENT_SERVICE_TOKENS ?? '').split(',').map((token) => token.trim()).filter(Boolean);
  if (!tokens.length || tokens.some((token) => token.length < 32)) throw new Error('Set PAYMENT_SERVICE_TOKENS: one random token of 32+ characters per booth, comma-separated.');
  const gateway = createMidtrans(process.env.PAYMENT_DATA_DIR || '.payment-data');
  const port = Number(process.env.PORT || 8080);
  createServer(paymentHandler(gateway, tokens)).listen(port, () => {
    const { hasKey, mode } = gateway.view();
    console.log(`Payment service on :${port}, ${tokens.length} booth token(s), Midtrans ${hasKey ? mode : 'without a server key'}`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.loadEnvFile();
  } catch {
    // No .env: the host passes the variables.
  }
  startPaymentService();
}

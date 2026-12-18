import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { MidtransView, PaymentGateway } from './midtrans';
import { createRemoteGateway } from './payment-remote';
import { paymentHandler, tokenAllowed } from './payment-service';

const TOKEN = 'booth-token-0123456789abcdef0123456789';

function fakeGateway() {
  const calls: string[] = [];
  const view: MidtransView = { hasKey: true, keyHint: '…abcd', mode: 'production', hasSignatureKey: true, sameKeys: false, remote: null, notifications: [], updatedAt: null, updatedBy: null };
  const gateway: PaymentGateway = {
    view: () => view,
    save: async () => view,
    test: async () => ({ ok: true, message: 'Midtrans menerima key ini (produksi).' }),
    charge: async (reference, amount) => {
      calls.push(`charge ${reference} ${amount}`);
      return { qrString: `QR-${reference}`, testUrl: null };
    },
    paid: async (references) => references.filter((reference) => reference === 'lunas'),
    notify: async (body) => ({ trusted: body.signature_key === 'ok', status: 'settlement' }),
    transaction: async (reference) => ({ orderId: `vto-${reference}`, status: 'settlement', amount: 35000, paymentType: 'qris', issuer: null, time: null, settledAt: null }),
    refund: async (_reference, amount) => ({ status: 'refund', refunded: amount }),
    release: async (reference) => {
      calls.push(`release ${reference}`);
      return reference === 'lunas';
    },
  };
  return { gateway, calls };
}

const servers: Server[] = [];
afterEach(() => servers.splice(0).forEach((server) => server.close()));

async function serve(gateway: PaymentGateway): Promise<string> {
  const server = createServer(paymentHandler(gateway, [TOKEN]));
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('payment service', () => {
  it('accepts only a known bearer token', () => {
    expect(tokenAllowed(`Bearer ${TOKEN}`, [TOKEN])).toBe(true);
    expect(tokenAllowed('Bearer wrong', [TOKEN])).toBe(false);
    expect(tokenAllowed(undefined, [TOKEN])).toBe(false);
    expect(tokenAllowed(TOKEN, [TOKEN])).toBe(false);
  });

  it('serves the booth through the remote gateway', async () => {
    const { gateway, calls } = fakeGateway();
    const remote = createRemoteGateway(await serve(gateway), TOKEN);
    expect(await remote.charge('abc', 35000, 300_000)).toEqual({ qrString: 'QR-abc', testUrl: null });
    expect(await remote.paid(['abc', 'lunas'])).toEqual(['lunas']);
    expect((await remote.transaction('abc')).orderId).toBe('vto-abc');
    expect(await remote.refund('abc', 10000, 'salah cetak')).toEqual({ status: 'refund', refunded: 10000 });
    expect((await remote.view()).remote).toMatch(/^127\.0\.0\.1:\d+$/);
    expect([await remote.release('abc'), await remote.release('lunas')]).toEqual([false, true]);
    expect(calls).toEqual(['charge abc 35000', 'release abc', 'release lunas']);
  });

  it('refuses a booth with the wrong token and never lets the booth change keys', async () => {
    const { gateway } = fakeGateway();
    const base = await serve(gateway);
    await expect(createRemoteGateway(base, 'wrong-token').charge('abc', 1000, 60_000)).rejects.toThrow('Token booth tidak dikenal.');
    await expect(createRemoteGateway(base, TOKEN).save({ serverKey: 'x' }, 'Rizky')).rejects.toThrow('dikelola di service pembayaran');
  });

  it('takes Midtrans notifications without a token and refuses a bad signature', async () => {
    const { gateway } = fakeGateway();
    const base = await serve(gateway);
    const post = (signature: string) => fetch(`${base}/midtrans/notifications`, { method: 'POST', body: JSON.stringify({ order_id: 'vto-abc', signature_key: signature }) });
    expect((await post('ok')).status).toBe(200);
    expect((await post('forged')).status).toBe(403);
  });

  it('tells staff when the cloud cannot be reached', async () => {
    const remote = createRemoteGateway('http://127.0.0.1:9', TOKEN);
    await expect(remote.charge('abc', 1000, 60_000)).rejects.toThrow('tidak menjawab');
    expect(await remote.view()).toMatchObject({ hasKey: false, remote: '127.0.0.1:9' });
  });
});

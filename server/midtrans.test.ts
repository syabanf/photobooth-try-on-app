import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMidtrans, modeOf, refusal, signatureOf, validServerKey } from './midtrans';

// vite.config.ts loads the booth's .env, which may switch this computer to production or Snap.
const ENV = ['MIDTRANS_ENV', 'MIDTRANS_QRIS'] as const;
const before = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));
beforeEach(() => ENV.forEach((name) => delete process.env[name]));
afterEach(() => ENV.forEach((name) => (before[name] === undefined ? delete process.env[name] : (process.env[name] = before[name]))));

const SANDBOX_KEY = 'SB-Mid-server-abcdefghijklmnop';
// vite.config loads .env, whose key would stand in for a removed one.
delete process.env.MIDTRANS_SERVER_KEY;
delete process.env.MIDTRANS_SIGNATURE_KEY;

/** A fake Midtrans: answers by path and records what was asked. */
function fakeMidtrans(answers: Record<string, { status?: number; body: unknown }>) {
  const asked: { url: string; method: string; auth: string; body: unknown }[] = [];
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname;
    asked.push({ url, method: init.method ?? 'GET', auth: new Headers(init.headers).get('Authorization') ?? '', body: init.body ? JSON.parse(String(init.body)) : null });
    const answer = answers[path] ?? { status: 404, body: { status_code: '404' } };
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
  }) as typeof fetch;
  return { fetcher, asked };
}

async function withKey(answers: Record<string, { status?: number; body: unknown }>) {
  const dir = mkdtempSync(join(tmpdir(), 'midtrans-'));
  const fake = fakeMidtrans(answers);
  const midtrans = createMidtrans(dir, fake.fetcher);
  await midtrans.save({ serverKey: SANDBOX_KEY }, 'Rizky');
  return { midtrans, dir, ...fake };
}

describe('server key', () => {
  it('tells sandbox from production by its prefix', () => {
    expect(validServerKey(SANDBOX_KEY)).toBe(true);
    expect(validServerKey('Mid-server-abcdefghijklmnop')).toBe(true);
    expect(validServerKey('Mid-client-abcdefghijklmnop')).toBe(false);
    expect(validServerKey('SB-Mid-client-abcdefghijklmnop')).toBe(false);
    // A key from the newer dashboard's Server Keys list has no Mid-server- prefix.
    expect(validServerKey('G033527014xKq7Pz2LmN9vB4')).toBe(true);
    expect(validServerKey('short')).toBe(false);
    expect(modeOf(SANDBOX_KEY, '')).toBe('sandbox');
    expect(modeOf('Mid-server-abcdefghijklmnop', '')).toBe('production');
    expect(modeOf('Mid-server-abcdefghijklmnop', 'sandbox')).toBe('sandbox');
    expect(modeOf(SANDBOX_KEY, 'production')).toBe('production');
  });

  it('flags a signature key saved as the server key', async () => {
    const { midtrans } = await withKey({});
    expect(midtrans.view().sameKeys).toBe(false);
    await midtrans.save({ signatureKey: SANDBOX_KEY }, 'Rizky');
    expect(midtrans.view().sameKeys).toBe(true);
  });

  it('keeps the key in a private file and shows only its last four characters', async () => {
    const { midtrans, dir } = await withKey({});
    expect(midtrans.view()).toMatchObject({ hasKey: true, keyHint: '…mnop', mode: 'sandbox', updatedBy: 'Rizky' });
    expect(JSON.stringify(midtrans.view())).not.toContain(SANDBOX_KEY);
    expect(statSync(join(dir, 'midtrans.json')).mode & 0o777).toBe(0o600);
    await midtrans.save({ serverKey: null }, 'Rizky');
    expect(midtrans.view().hasKey).toBe(false);
  });
});

describe('QRIS through Midtrans', () => {
  it('charges the sandbox with the key as basic auth and returns the QR', async () => {
    const { midtrans, asked } = await withKey({
      '/v2/charge': { body: { status_code: '201', qr_string: '000201QR', actions: [{ name: 'generate-qr-code', url: 'https://api.sandbox.midtrans.com/v2/qris/x/qr-code' }] } },
    });
    const charge = await midtrans.charge('pay1', 35000, 15 * 60_000);
    expect(charge).toEqual({ qrString: '000201QR', testUrl: 'https://api.sandbox.midtrans.com/v2/qris/x/qr-code' });
    expect(asked[0].url).toBe('https://api.sandbox.midtrans.com/v2/charge');
    expect(asked[0].auth).toBe(`Basic ${Buffer.from(`${SANDBOX_KEY}:`).toString('base64')}`);
    expect(asked[0].body).toMatchObject({ payment_type: 'qris', transaction_details: { order_id: 'vto-pay1', gross_amount: 35000 }, custom_expiry: { expiry_duration: 15, unit: 'minute' } });
  });

  it('makes a Snap page with only other_qris when MIDTRANS_QRIS=snap', async () => {
    process.env.MIDTRANS_QRIS = 'snap';
    try {
      const { midtrans, asked } = await withKey({
        '/snap/v1/transactions': { body: { token: 't1', redirect_url: 'https://app.sandbox.midtrans.com/snap/v4/redirection/t1' } },
      });
      const charge = await midtrans.charge('pay1', 45000, 10 * 60_000);
      expect(charge).toEqual({ qrString: '', checkoutUrl: 'https://app.sandbox.midtrans.com/snap/v4/redirection/t1', testUrl: null });
      expect(asked[0].url).toBe('https://app.sandbox.midtrans.com/snap/v1/transactions');
      expect(asked[0].body).toMatchObject({ transaction_details: { order_id: 'vto-pay1', gross_amount: 45000 }, enabled_payments: ['other_qris'], expiry: { duration: 10, unit: 'minute' } });
    } finally {
      delete process.env.MIDTRANS_QRIS;
    }
  });

  it('refuses odd amounts and references before calling Midtrans', async () => {
    const { midtrans, asked } = await withKey({});
    await expect(midtrans.charge('pay1', 0, 60_000)).rejects.toThrow('Nominal');
    await expect(midtrans.charge('../x', 1000, 60_000)).rejects.toThrow('Referensi');
    expect(asked).toHaveLength(0);
  });

  it('reports a settled QR once and stops asking about it', async () => {
    const { midtrans, asked } = await withKey({
      '/v2/charge': { body: { qr_string: 'QR' } },
      '/v2/vto-pay1/status': { body: { transaction_status: 'settlement' } },
    });
    await midtrans.charge('pay1', 1000, 60_000);
    expect(await midtrans.paid(['pay1'])).toEqual(['pay1']);
    expect(await midtrans.paid(['pay1'])).toEqual([]);
    expect(asked.filter((entry) => entry.url.includes('/status'))).toHaveLength(1);
  });

  it('still finds a QR paid after the booth server restarted', async () => {
    // A fresh server knows no charges, as after a restart while a guest was paying.
    const { midtrans, asked } = await withKey({
      '/v2/vto-pay1/status': { body: { transaction_status: 'pending' } },
      '/v2/vto-pay2/status': { body: { transaction_status: 'settlement' } },
    });
    expect(await midtrans.paid(['pay1', 'pay2', '../x'])).toEqual(['pay2']);
    expect(asked.map((entry) => entry.url)).toEqual(['https://api.sandbox.midtrans.com/v2/vto-pay1/status', 'https://api.sandbox.midtrans.com/v2/vto-pay2/status']);
    expect(await midtrans.paid(['pay2'])).toEqual([]);
  });

  it('reports a QR once when two polls ask about it at the same time', async () => {
    const { midtrans } = await withKey({ '/v2/charge': { body: { qr_string: 'QR' } }, '/v2/vto-pay1/status': { body: { transaction_status: 'settlement' } } });
    await midtrans.charge('pay1', 1000, 60_000);
    const [first, second] = await Promise.all([midtrans.paid(['pay1']), midtrans.paid(['pay1'])]);
    expect([...first, ...second]).toEqual(['pay1']);
  });

  it('does not report a polled payment again when its notification arrives late', async () => {
    const { midtrans } = await withKey({ '/v2/charge': { body: { qr_string: 'QR' } }, '/v2/vto-pay1/status': { body: { transaction_status: 'settlement' } } });
    await midtrans.charge('pay1', 35000, 60_000);
    expect(await midtrans.paid(['pay1'])).toEqual(['pay1']);
    await midtrans.notify(notification('vto-pay1', 'settlement'));
    expect(await midtrans.paid(['pay1'])).toEqual([]);
  });

  it('does not report a QR twice when its notification lands while a poll waits on Get Status', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let polls = 0;
    const midtrans = createMidtrans(mkdtempSync(join(tmpdir(), 'midtrans-')), (async (url: string) => {
      if (String(url).endsWith('/charge')) return new Response('{"qr_string":"QR"}');
      polls += 1;
      if (polls === 1) await gate;
      return new Response('{"transaction_status":"settlement"}');
    }) as typeof fetch);
    await midtrans.save({ serverKey: SANDBOX_KEY }, 'Rizky');
    await midtrans.charge('pay1', 35000, 60_000);
    const waiting = midtrans.paid(['pay1']);
    await midtrans.notify(notification('vto-pay1', 'settlement'));
    release();
    expect(await waiting).toEqual(['pay1']);
    expect(await midtrans.paid(['pay1'])).toEqual([]);
  });

  it('cancels an unpaid QR, also a Snap page whose QR was never opened', async () => {
    const { midtrans, asked } = await withKey({ '/v2/vto-pay1/cancel': { body: { status_code: '200', transaction_status: 'cancel' } } });
    expect([await midtrans.release('pay1'), await midtrans.release('pay2')]).toEqual([false, false]);
    expect(asked.map((entry) => `${entry.method} ${entry.url.split('/v2/')[1]}`)).toEqual(['POST vto-pay1/cancel', 'POST vto-pay2/cancel']);
  });

  it('says a QR was paid when Midtrans refuses to cancel it', async () => {
    const { midtrans } = await withKey({ '/v2/vto-pay1/cancel': { body: { status_code: '412' } }, '/v2/vto-pay1/status': { body: { status_code: '200', transaction_status: 'settlement' } } });
    expect(await midtrans.release('pay1')).toBe(true);
    expect(await midtrans.paid(['pay1'])).toEqual([]);
  });

  it('does not call a QR closed while Midtrans is down', async () => {
    const { midtrans } = await withKey({ '/v2/vto-pay1/cancel': { status: 503, body: {} }, '/v2/vto-pay1/status': { status: 503, body: {} } });
    await expect(midtrans.release('pay1')).rejects.toThrow('Midtrans sedang gangguan');
  });

  it('keeps the QR waiting when Get Status fails', async () => {
    let fail = true;
    const midtrans = createMidtrans(mkdtempSync(join(tmpdir(), 'midtrans-')), (async (url: string) => {
      if (String(url).endsWith('/charge')) return new Response('{"qr_string":"QR"}');
      if (fail) throw new Error('offline');
      return new Response('{"transaction_status":"settlement"}');
    }) as typeof fetch);
    await midtrans.save({ serverKey: SANDBOX_KEY }, 'Rizky');
    await midtrans.charge('pay1', 1000, 60_000);
    await expect(midtrans.paid(['pay1'])).rejects.toThrow();
    fail = false;
    expect(await midtrans.paid(['pay1'])).toEqual(['pay1']);
  });

  it('keeps asking while the QR is pending', async () => {
    const { midtrans } = await withKey({ '/v2/charge': { body: { qr_string: 'QR' } }, '/v2/vto-pay1/status': { body: { transaction_status: 'pending' } } });
    await midtrans.charge('pay1', 1000, 60_000);
    expect(await midtrans.paid(['pay1'])).toEqual([]);
    expect(await midtrans.paid(['pay1'])).toEqual([]);
  });

  it('reads a 404 for a made-up order as an accepted key, and 401 as a refused one', async () => {
    expect((await (await withKey({})).midtrans.test()).ok).toBe(true);
    const inBody = createMidtrans(mkdtempSync(join(tmpdir(), 'midtrans-')), (async () => new Response('{"status_code":"404"}', { status: 200 })) as typeof fetch);
    await inBody.save({ serverKey: SANDBOX_KEY }, 'Rizky');
    expect((await inBody.test()).ok).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), 'midtrans-'));
    const midtrans = createMidtrans(dir, (async () => new Response('{}', { status: 401 })) as typeof fetch);
    await midtrans.save({ serverKey: SANDBOX_KEY }, 'Rizky');
    expect(await midtrans.test()).toMatchObject({ ok: false });
  });
});

/** A notification body signed the way Midtrans signs it. */
function notification(orderId: string, status: string, key = SANDBOX_KEY) {
  const statusCode = status === 'settlement' ? '200' : '201';
  return { order_id: orderId, status_code: statusCode, gross_amount: '35000.00', transaction_status: status, signature_key: signatureOf(orderId, statusCode, '35000.00', key) };
}

describe('HTTP notifications', () => {
  it('ignores a body with the wrong signature and never asks Midtrans about it', async () => {
    const { midtrans, asked } = await withKey({});
    const forged = { ...notification('vto-pay1', 'settlement'), signature_key: 'f'.repeat(128) };
    expect(await midtrans.notify(forged)).toMatchObject({ trusted: false });
    expect(asked).toHaveLength(0);
    expect(await midtrans.paid(['pay1'])).toEqual([]);
    expect(midtrans.view().notifications[0]).toMatchObject({ orderId: 'vto-pay1', trusted: false });
  });

  it('trusts Get Status over the body, so a stale settlement for a pending QR pays nothing', async () => {
    const { midtrans } = await withKey({ '/v2/charge': { body: { qr_string: 'QR' } }, '/v2/vto-pay1/status': { body: { transaction_status: 'pending' } } });
    await midtrans.charge('pay1', 35000, 60_000);
    expect(await midtrans.notify(notification('vto-pay1', 'settlement'))).toEqual({ trusted: true, status: 'pending' });
    expect(await midtrans.paid(['pay1'])).toEqual([]);
  });

  it('reports a confirmed payment once, even to a booth server that restarted and lost the charge', async () => {
    const { midtrans, asked } = await withKey({ '/v2/vto-pay1/status': { body: { transaction_status: 'settlement', fraud_status: 'accept' } } });
    await midtrans.notify(notification('vto-pay1', 'settlement'));
    await midtrans.notify(notification('vto-pay1', 'settlement'));
    expect(await midtrans.paid(['pay1'])).toEqual(['pay1']);
    expect(await midtrans.paid(['pay1'])).toEqual([]);
    expect(asked.filter((entry) => entry.url.includes('/status'))).toHaveLength(2);
  });

  it('checks signatures with the signature secret key once one is saved', async () => {
    const { midtrans } = await withKey({ '/v2/vto-pay1/status': { body: { transaction_status: 'settlement' } } });
    await midtrans.save({ signatureKey: 'signature-secret-0123456789' }, 'Rizky');
    expect(midtrans.view().hasSignatureKey).toBe(true);
    expect((await midtrans.notify(notification('vto-pay1', 'settlement'))).trusted).toBe(false);
    expect((await midtrans.notify(notification('vto-pay1', 'settlement', 'signature-secret-0123456789'))).trusted).toBe(true);
  });
});

describe('refunds', () => {
  it('sends a refund key tied to the amount, so a repeat cannot pay out twice', async () => {
    const { midtrans, asked } = await withKey({ '/v2/vto-pay1/refund': { body: { status_code: '200', transaction_status: 'partial_refund', refund_amount: '10000.00' } } });
    expect(await midtrans.refund('pay1', 10000, 'Foto gagal')).toEqual({ status: 'partial_refund', refunded: 10000 });
    expect(asked[0].body).toEqual({ refund_key: 'vto-pay1-r10000', amount: 10000, reason: 'Foto gagal' });
  });

  it('passes on what Midtrans says when it refuses', async () => {
    const { midtrans } = await withKey({ '/v2/vto-pay1/refund': { body: { status_code: '412', status_message: 'Merchant cannot modify the status of the transaction' } } });
    await expect(midtrans.refund('pay1', 10000, '')).rejects.toThrow('Merchant cannot modify');
  });
});

describe('refusal', () => {
  it('names a rejected key, whether the 401 comes as HTTP status or in the body', () => {
    expect(refusal(401, { error: 'Unauthorized' })).toMatch(/server key ditolak/);
    expect(refusal(200, { status_code: '401', status_message: 'Unknown Merchant server_key/id' })).toMatch(/server key ditolak/);
    expect(refusal(200, { status_code: '402', status_message: 'Payment channel is not activated.' })).toBe('Payment channel is not activated. (402)');
    expect(refusal(500, {})).toBe('Midtrans sedang gangguan (HTTP 500), coba lagi sebentar');
    expect(refusal(503, {})).toMatch(/sedang gangguan \(HTTP 503\)/);
    expect(refusal(400, {})).toBe('tanpa keterangan (HTTP 400)');
  });
});

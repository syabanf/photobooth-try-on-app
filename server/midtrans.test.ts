import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMidtrans, modeOf, validServerKey } from './midtrans';

const SANDBOX_KEY = 'SB-Mid-server-abcdefghijklmnop';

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
  await midtrans.save(SANDBOX_KEY, 'Rizky');
  return { midtrans, dir, ...fake };
}

describe('server key', () => {
  it('tells sandbox from production by its prefix', () => {
    expect(validServerKey(SANDBOX_KEY)).toBe(true);
    expect(validServerKey('Mid-server-abcdefghijklmnop')).toBe(true);
    expect(validServerKey('Mid-client-abcdefghijklmnop')).toBe(false);
    expect(modeOf(SANDBOX_KEY)).toBe('sandbox');
    expect(modeOf('Mid-server-abcdefghijklmnop')).toBe('production');
  });

  it('keeps the key in a private file and shows only its last four characters', async () => {
    const { midtrans, dir } = await withKey({});
    expect(midtrans.view()).toMatchObject({ hasKey: true, keyHint: '…mnop', mode: 'sandbox', updatedBy: 'Rizky' });
    expect(JSON.stringify(midtrans.view())).not.toContain(SANDBOX_KEY);
    expect(statSync(join(dir, 'midtrans.json')).mode & 0o777).toBe(0o600);
    await midtrans.save(null, 'Rizky');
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

  it('refuses odd amounts and references before calling Midtrans', async () => {
    const { midtrans, asked } = await withKey({});
    await expect(midtrans.charge('pay1', 0, 60_000)).rejects.toThrow('Nominal');
    await expect(midtrans.charge('../x', 1000, 60_000)).rejects.toThrow('Referensi');
    expect(asked).toHaveLength(0);
  });

  it('reports a settled QR once and never asks about a charge it did not make', async () => {
    const { midtrans, asked } = await withKey({
      '/v2/charge': { body: { qr_string: 'QR' } },
      '/v2/vto-pay1/status': { body: { transaction_status: 'settlement' } },
    });
    await midtrans.charge('pay1', 1000, 60_000);
    expect(await midtrans.paid(['pay1', 'stranger'])).toEqual(['pay1']);
    expect(await midtrans.paid(['pay1'])).toEqual([]);
    expect(asked.filter((entry) => entry.url.includes('/status'))).toHaveLength(1);
  });

  it('keeps asking while the QR is pending', async () => {
    const { midtrans } = await withKey({ '/v2/charge': { body: { qr_string: 'QR' } }, '/v2/vto-pay1/status': { body: { transaction_status: 'pending' } } });
    await midtrans.charge('pay1', 1000, 60_000);
    expect(await midtrans.paid(['pay1'])).toEqual([]);
    expect(await midtrans.paid(['pay1'])).toEqual([]);
  });

  it('reads a 404 for a made-up order as an accepted key, and 401 as a refused one', async () => {
    expect((await (await withKey({})).midtrans.test()).ok).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), 'midtrans-'));
    const midtrans = createMidtrans(dir, (async () => new Response('{}', { status: 401 })) as typeof fetch);
    await midtrans.save(SANDBOX_KEY, 'Rizky');
    expect(await midtrans.test()).toMatchObject({ ok: false });
  });
});

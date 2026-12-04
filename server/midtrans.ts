// Midtrans for the booth's QRIS. The server key lives in <data>/midtrans.json on the booth computer
// (mode 0600) and never reaches a page. A key that starts with "SB-" talks to the sandbox, so a
// trial account moves no money. The booth server creates each QR through the Core API and asks
// Midtrans whether it was paid: the booth network has no public address Midtrans could call back.
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const KEY = /^(SB-)?Mid-server-[A-Za-z0-9_-]{8,}$/;
const REFERENCE = /^[A-Za-z0-9_-]{1,40}$/;
const PAID = new Set(['settlement', 'capture']);
const OVER = new Set(['expire', 'cancel', 'deny', 'failure']);
/** A payment made in the QR's last seconds still counts. */
const GRACE_MS = 120_000;

export type MidtransMode = 'sandbox' | 'production';

export interface MidtransView {
  hasKey: boolean;
  keyHint: string;
  mode: MidtransMode | null;
  updatedAt: number | null;
  updatedBy: string | null;
}

interface Saved {
  serverKey?: string;
  updatedAt?: number;
  updatedBy?: string;
}

export function validServerKey(key: string): boolean {
  return KEY.test(key);
}

export function modeOf(key: string): MidtransMode | null {
  return key ? (key.startsWith('SB-') ? 'sandbox' : 'production') : null;
}

export function createMidtrans(dataDir: string, fetcher: typeof fetch = fetch) {
  const file = join(dataDir, 'midtrans.json');
  const saved = (): Saved => {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as Saved;
    } catch {
      return {};
    }
  };
  const serverKey = () => saved().serverKey || process.env.MIDTRANS_SERVER_KEY || '';
  /** The QRs this booth server made, by the booth's payment reference: the only ones it asks about. */
  const charges = new Map<string, { orderId: string; until: number }>();

  async function call(path: string, init: RequestInit = {}): Promise<{ status: number; body: Record<string, unknown> }> {
    const key = serverKey();
    if (!key) throw new Error('Server key Midtrans belum dipasang di Pembayaran, tab Gateway QRIS.');
    const base = modeOf(key) === 'production' ? 'https://api.midtrans.com' : 'https://api.sandbox.midtrans.com';
    const reply = await fetcher(base + path, {
      ...init,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}` },
      signal: AbortSignal.timeout(15_000),
    });
    return { status: reply.status, body: (await reply.json().catch(() => ({}))) as Record<string, unknown> };
  }

  return {
    view(): MidtransView {
      const file = saved();
      const key = serverKey();
      return { hasKey: Boolean(key), keyHint: key ? `…${key.slice(-4)}` : '', mode: modeOf(key), updatedAt: file.updatedAt ?? null, updatedBy: file.updatedBy ?? null };
    },

    /** Saves a new key, or removes the saved one with null. */
    async save(key: string | null, by: string): Promise<MidtransView> {
      const next: Saved = { ...saved(), updatedAt: Date.now(), updatedBy: by };
      if (key === null) delete next.serverKey;
      else next.serverKey = key;
      await mkdir(dataDir, { recursive: true });
      await writeFile(file, JSON.stringify(next, null, 2), { mode: 0o600 });
      return this.view();
    },

    /** Asks about an order that cannot exist: 404 means Midtrans took the key, 401 means it did not. */
    async test(): Promise<{ ok: boolean; message: string }> {
      const { status } = await call(`/v2/vto-test-${Date.now()}/status`);
      const mode = modeOf(serverKey()) === 'production' ? 'produksi' : 'sandbox';
      if (status === 404) return { ok: true, message: `Midtrans menerima key ini (${mode}).` };
      if (status === 401) return { ok: false, message: 'Midtrans menolak key ini. Salin ulang server key dari dashboard Midtrans.' };
      return { ok: false, message: `Midtrans menjawab ${status}. Coba lagi sebentar.` };
    },

    async charge(reference: string, amount: number, expiresInMs: number): Promise<{ qrString: string; testUrl: string | null }> {
      if (!REFERENCE.test(reference)) throw new Error('Referensi pembayaran tidak dikenal.');
      if (!Number.isSafeInteger(amount) || amount < 1 || amount > 10_000_000) throw new Error('Nominal QRIS harus Rp1 sampai Rp10.000.000.');
      const minutes = Math.min(120, Math.max(1, Math.round(expiresInMs / 60_000)));
      const orderId = `vto-${reference}`.slice(0, 50);
      const { body } = await call('/v2/charge', {
        method: 'POST',
        body: JSON.stringify({ payment_type: 'qris', transaction_details: { order_id: orderId, gross_amount: amount }, qris: { acquirer: 'gopay' }, custom_expiry: { expiry_duration: minutes, unit: 'minute' } }),
      });
      if (typeof body.qr_string !== 'string') throw new Error(`Midtrans tidak membuat QR: ${String(body.status_message ?? 'tanpa keterangan')}.`);
      charges.set(reference, { orderId, until: Date.now() + minutes * 60_000 + GRACE_MS });
      // Sandbox QRs are paid on simulator.sandbox.midtrans.com, which asks for the QR image's address.
      const image = (body.actions as { name?: string; url?: string }[] | undefined)?.find((action) => action.name === 'generate-qr-code')?.url;
      return { qrString: body.qr_string, testUrl: modeOf(serverKey()) === 'sandbox' ? (image ?? null) : null };
    },

    /** The references among these that Midtrans reports paid. Each one reports once. */
    async paid(references: string[]): Promise<string[]> {
      const now = Date.now();
      const paid: string[] = [];
      for (const reference of references.slice(0, 20)) {
        const charge = charges.get(reference);
        if (!charge) continue;
        if (charge.until < now) {
          charges.delete(reference);
          continue;
        }
        const { body } = await call(`/v2/${encodeURIComponent(charge.orderId)}/status`);
        const status = String(body.transaction_status ?? '');
        if (PAID.has(status)) paid.push(reference);
        if (PAID.has(status) || OVER.has(status)) charges.delete(reference);
      }
      return paid;
    },

    /** Cancels a QR nobody paid, so a late scan cannot pay it. */
    release(reference: string): void {
      const charge = charges.get(reference);
      if (!charge) return;
      charges.delete(reference);
      void call(`/v2/${encodeURIComponent(charge.orderId)}/cancel`, { method: 'POST' }).catch(() => {});
    },
  };
}

export type Midtrans = ReturnType<typeof createMidtrans>;

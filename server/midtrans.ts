// Midtrans for the booth's QRIS. The server key lives in <data>/midtrans.json on the booth computer
// (mode 0600) and never reaches a page. A key that starts with "SB-" talks to the sandbox, so a
// trial account moves no money. The booth server creates each QR through the Core API and learns
// it was paid two ways: it asks Midtrans every few seconds while a QR waits, and, when the booth has
// a public HTTPS address, Midtrans posts a notification to /api/midtrans/notifications.
//
// A notification only counts after two checks: its signature_key matches
// SHA512(order_id + status_code + gross_amount + Signature Secret Key), and Get Status confirms the
// state. Midtrans can repeat notifications or send them out of order, so Get Status decides.
// Docs: docs.midtrans.com/docs/https-notification-webhooks and /docs/access-keys.
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * A server key: the old Mid-server- form, or a key from the newer dashboard's Server Keys list, whose
 * form Midtrans does not publish. A client key is never one.
 */
const KEY = /^[A-Za-z0-9_.:-]{16,300}$/;
const CLIENT_KEY = /^(SB-)?Mid-client-/;
/** Said whenever Midtrans answers 401: on the newer dashboard, the Mid-server- key only signs notifications. */
const WHICH_KEY = 'Di dashboard Midtrans yang baru, Mid-server-… adalah Signature Secret Key dan hanya untuk notifikasi. Server key untuk API ada di daftar Server Keys (Settings, Access Keys)';
const REFERENCE = /^[A-Za-z0-9_-]{1,40}$/;
const SIGNATURE_KEY = /^[A-Za-z0-9_-]{16,200}$/;
const PAID = new Set(['settlement', 'capture']);
const OVER = new Set(['expire', 'cancel', 'deny', 'failure']);
/** The Snap channel for QRIS from any acquirer, on accounts where Core API QRIS is not active. */
const SNAP_QRIS = 'other_qris';
/** MIDTRANS_QRIS=snap makes each QR through Snap instead of the Core API. */
const snapChannel = () => process.env.MIDTRANS_QRIS === 'snap';
/** A payment made in the QR's last seconds still counts. */
const GRACE_MS = 120_000;
/** How long a QR made before a restart is still asked about: the longest QR (120 minutes) and the grace. */
const RECOVER_MS = 120 * 60_000 + GRACE_MS;
/** How long a payment Midtrans announced waits for the booth that made the QR to ask about it. */
const SETTLED_MS = 24 * 60 * 60_000;
const LOG_SIZE = 30;

/** Why Midtrans refused, in words staff can act on. A wrong key answers 401 with only {"error":"Unauthorized"}. */
export function refusal(httpStatus: number, body: Record<string, unknown>): string {
  // Core API often answers HTTP 200 and puts the real code in the body.
  const status = Number(body.status_code) || httpStatus;
  if (status === 401) return `server key ditolak (401). ${WHICH_KEY}`;
  // An outage answers 5xx in plain text, such as "no healthy upstream": nothing to fix at the booth.
  if (status >= 500) return `Midtrans sedang gangguan (HTTP ${status}), coba lagi sebentar`;
  const reason = body.status_message ?? body.error_messages ?? body.error;
  return reason ? `${Array.isArray(reason) ? reason.join(', ') : String(reason)} (${status})` : `tanpa keterangan (HTTP ${status})`;
}

export type MidtransMode = 'sandbox' | 'production';

export interface MidtransView {
  hasKey: boolean;
  keyHint: string;
  mode: MidtransMode | null;
  /** False while notifications are checked with the server key, as Midtrans does until the keys diverge. */
  hasSignatureKey: boolean;
  /** The server key and the signature key are the same value. */
  sameKeys: boolean;
  /** The cloud payment service that holds the keys, or null when this computer holds them. */
  remote: string | null;
  notifications: MidtransNotice[];
  updatedAt: number | null;
  updatedBy: string | null;
}

/** One notification as the Pembayaran page lists it. */
export interface MidtransNotice {
  at: number;
  orderId: string;
  status: string;
  amount: number;
  trusted: boolean;
}

export interface MidtransTransaction {
  orderId: string;
  status: string;
  amount: number;
  paymentType: string;
  issuer: string | null;
  time: string | null;
  settledAt: string | null;
}

interface Saved {
  serverKey?: string;
  signatureKey?: string;
  updatedAt?: number;
  updatedBy?: string;
}

export function validServerKey(key: string): boolean {
  return KEY.test(key) && !CLIENT_KEY.test(key);
}

/**
 * Sandbox or production. MIDTRANS_ENV decides when set, since keys from the newer dashboard carry
 * no "SB-" in either environment; otherwise an "SB-" key means the sandbox.
 */
export function modeOf(key: string, env = process.env.MIDTRANS_ENV): MidtransMode | null {
  if (!key) return null;
  if (env === 'sandbox' || env === 'production') return env;
  return key.startsWith('SB-') ? 'sandbox' : 'production';
}

export function validSignatureKey(key: string): boolean {
  return SIGNATURE_KEY.test(key);
}

/** The signature_key Midtrans puts on a notification. */
export function signatureOf(orderId: string, statusCode: string, grossAmount: string, key: string): string {
  return createHash('sha512').update(orderId + statusCode + grossAmount + key).digest('hex');
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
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
  const ownSignatureKey = () => saved().signatureKey || process.env.MIDTRANS_SIGNATURE_KEY || '';
  const orderOf = (reference: string) => `vto-${reference}`.slice(0, 50);
  const referenceOf = (orderId: string) => (orderId.startsWith('vto-') && REFERENCE.test(orderId.slice(4)) ? orderId.slice(4) : null);
  /** The QRs this booth server made, by the booth's payment reference: the only ones it asks about. */
  const charges = new Map<string, { orderId: string; until: number }>();
  /** Payments a notification announced, kept until the booth asks, even if it asked nothing before a restart. */
  const settled = new Map<string, number>();
  /** Payments already reported paid, so a late notification for one cannot report it again. */
  const reported = new Map<string, number>();
  const log: MidtransNotice[] = [];

  async function call(path: string, init: RequestInit = {}, api: 'core' | 'snap' = 'core'): Promise<{ status: number; body: Record<string, unknown> }> {
    const key = serverKey();
    if (!key) throw new Error('Server key Midtrans belum dipasang di Pembayaran, tab Gateway QRIS.');
    const production = modeOf(key) === 'production';
    const base = api === 'snap' ? (production ? 'https://app.midtrans.com' : 'https://app.sandbox.midtrans.com') : production ? 'https://api.midtrans.com' : 'https://api.sandbox.midtrans.com';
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
      return {
        hasKey: Boolean(key),
        keyHint: key ? `…${key.slice(-4)}` : '',
        mode: modeOf(key),
        hasSignatureKey: Boolean(ownSignatureKey()),
        // The signature key saved as the server key: the usual mix-up on the newer dashboard.
        sameKeys: Boolean(key) && key === ownSignatureKey(),
        remote: null,
        notifications: [...log],
        updatedAt: file.updatedAt ?? null,
        updatedBy: file.updatedBy ?? null,
      };
    },

    /** Saves a new key, or removes the saved one with null. Leaves out what the change does not name. */
    async save(change: { serverKey?: string | null; signatureKey?: string | null }, by: string): Promise<MidtransView> {
      const next: Saved = { ...saved(), updatedAt: Date.now(), updatedBy: by };
      for (const field of ['serverKey', 'signatureKey'] as const) {
        if (change[field] === null) delete next[field];
        else if (change[field] !== undefined) next[field] = change[field];
      }
      await mkdir(dataDir, { recursive: true });
      await writeFile(file, JSON.stringify(next, null, 2), { mode: 0o600 });
      return this.view();
    },

    /** Asks about an order that cannot exist: 404 means Midtrans took the key, 401 means it did not. */
    async test(): Promise<{ ok: boolean; message: string }> {
      // Midtrans answers HTTP 200 and puts the real code in the body.
      const reply = await call(`/v2/vto-test-${Date.now()}/status`);
      const status = Number(reply.body.status_code ?? reply.status);
      const mode = modeOf(serverKey()) === 'production' ? 'produksi' : 'sandbox';
      if (status === 404) return { ok: true, message: `Midtrans menerima key ini (${mode}).` };
      if (status === 401) return { ok: false, message: `Midtrans menolak key ini. ${WHICH_KEY}.` };
      return { ok: false, message: `Midtrans menjawab ${status}. Coba lagi sebentar.` };
    },

    async charge(reference: string, amount: number, expiresInMs: number): Promise<QrisAnswer> {
      if (!REFERENCE.test(reference)) throw new Error('Referensi pembayaran tidak dikenal.');
      if (!Number.isSafeInteger(amount) || amount < 1 || amount > 10_000_000) throw new Error('Nominal QRIS harus Rp1 sampai Rp10.000.000.');
      const minutes = Math.min(120, Math.max(1, Math.round(expiresInMs / 60_000)));
      const orderId = orderOf(reference);
      if (snapChannel()) {
        // Accounts with only "other_qris" active take QRIS through Snap: the booth shows Midtrans's own
        // payment page, which draws the QR. Get Status answers 404 until the guest opens it, then pending, then settlement.
        const { status, body } = await call('/snap/v1/transactions', {
          method: 'POST',
          body: JSON.stringify({ transaction_details: { order_id: orderId, gross_amount: amount }, enabled_payments: [SNAP_QRIS], expiry: { duration: minutes, unit: 'minute' } }),
        }, 'snap');
        if (typeof body.redirect_url !== 'string' || !body.redirect_url.startsWith('https://')) throw new Error(`Midtrans tidak membuat halaman QRIS: ${refusal(status, body)}.`);
        charges.set(reference, { orderId, until: Date.now() + minutes * 60_000 + GRACE_MS });
        return { qrString: '', checkoutUrl: body.redirect_url, testUrl: null };
      }
      const { status, body } = await call('/v2/charge', {
        method: 'POST',
        body: JSON.stringify({ payment_type: 'qris', transaction_details: { order_id: orderId, gross_amount: amount }, qris: { acquirer: 'gopay' }, custom_expiry: { expiry_duration: minutes, unit: 'minute' } }),
      });
      if (typeof body.qr_string !== 'string') throw new Error(`Midtrans tidak membuat QR: ${refusal(status, body)}.`);
      charges.set(reference, { orderId, until: Date.now() + minutes * 60_000 + GRACE_MS });
      // Sandbox QRs are paid on simulator.sandbox.midtrans.com, which asks for the QR image's address.
      const image = (body.actions as { name?: string; url?: string }[] | undefined)?.find((action) => action.name === 'generate-qr-code')?.url;
      return { qrString: body.qr_string, testUrl: modeOf(serverKey()) === 'sandbox' ? (image ?? null) : null };
    },

    /** The references among these that Midtrans reports paid. Each one reports once. */
    async paid(references: string[]): Promise<string[]> {
      const now = Date.now();
      const paid: string[] = [];
      for (const map of [settled, reported]) for (const [reference, until] of map) if (until < now) map.delete(reference);
      const report = (reference: string) => {
        // Another request may have reported it while this one waited on Get Status.
        if (reported.has(reference)) return;
        paid.push(reference);
        settled.delete(reference);
        reported.set(reference, now + SETTLED_MS);
      };
      for (const reference of references.slice(0, 20)) {
        if (settled.delete(reference)) {
          charges.delete(reference);
          report(reference);
          continue;
        }
        // A QR this server does not know was made before it restarted: the guest may have paid it
        // since, so ask Midtrans about it too rather than leave the booth waiting forever.
        const known = charges.get(reference);
        if (!known && (reported.has(reference) || !REFERENCE.test(reference))) continue;
        const charge = known ?? { orderId: orderOf(reference), until: now + RECOVER_MS };
        // Taken out while Get Status runs, so a second request for the same QR cannot report it too.
        charges.delete(reference);
        if (charge.until < now) continue;
        let status: string;
        try {
          status = String((await call(`/v2/${encodeURIComponent(charge.orderId)}/status`)).body.transaction_status ?? '');
        } catch (error) {
          charges.set(reference, charge);
          throw error;
        }
        if (PAID.has(status)) report(reference);
        else if (!OVER.has(status)) charges.set(reference, charge);
      }
      return paid;
    },

    /**
     * Handles one HTTP notification. A wrong signature answers false and changes nothing; a right one
     * asks Get Status, so a forged or stale body cannot mark anything paid.
     */
    async notify(body: Record<string, unknown>): Promise<{ trusted: boolean; status: string }> {
      const orderId = String(body.order_id ?? '');
      const sent = String(body.signature_key ?? '');
      const expected = signatureOf(orderId, String(body.status_code ?? ''), String(body.gross_amount ?? ''), ownSignatureKey() || serverKey());
      const trusted = Boolean(orderId && sent && serverKey()) && sameText(expected, sent.toLowerCase());
      const entry: MidtransNotice = { at: Date.now(), orderId: orderId.slice(0, 60), status: String(body.transaction_status ?? '').slice(0, 30), amount: Number(body.gross_amount) || 0, trusted };
      if (trusted) {
        const { body: record } = await call(`/v2/${encodeURIComponent(orderId)}/status`);
        entry.status = String(record.transaction_status ?? entry.status);
        const reference = referenceOf(orderId);
        const paidNow = PAID.has(entry.status) && record.fraud_status !== 'deny';
        if (reference && paidNow && !reported.has(reference)) settled.set(reference, Date.now() + SETTLED_MS);
        if (reference && (paidNow || OVER.has(entry.status))) charges.delete(reference);
      }
      log.unshift(entry);
      log.length = Math.min(log.length, LOG_SIZE);
      return { trusted, status: entry.status };
    },

    /** One transaction as Midtrans records it, for staff checking a payment. */
    async transaction(reference: string): Promise<MidtransTransaction> {
      if (!REFERENCE.test(reference)) throw new Error('Referensi pembayaran tidak dikenal.');
      const orderId = orderOf(reference);
      const { body } = await call(`/v2/${encodeURIComponent(orderId)}/status`);
      if (String(body.status_code) === '404') throw new Error('Midtrans tidak mengenal transaksi ini.');
      return {
        orderId,
        status: String(body.transaction_status ?? ''),
        amount: Number(body.gross_amount) || 0,
        paymentType: String(body.payment_type ?? ''),
        issuer: typeof body.issuer === 'string' ? body.issuer : null,
        time: typeof body.transaction_time === 'string' ? body.transaction_time : null,
        settledAt: typeof body.settlement_time === 'string' ? body.settlement_time : null,
      };
    },

    /**
     * Refunds a settled QRIS, all of it or part. The refund_key carries the amount, so sending the same
     * refund twice makes Midtrans refuse the second instead of paying out again.
     */
    async refund(reference: string, amount: number, reason: string): Promise<{ status: string; refunded: number }> {
      if (!REFERENCE.test(reference)) throw new Error('Referensi pembayaran tidak dikenal.');
      if (!Number.isSafeInteger(amount) || amount < 1) throw new Error('Nominal refund tidak valid.');
      const orderId = orderOf(reference);
      const { body } = await call(`/v2/${encodeURIComponent(orderId)}/refund`, {
        method: 'POST',
        body: JSON.stringify({ refund_key: `${orderId}-r${amount}`.slice(0, 64), amount, reason: reason.slice(0, 255) }),
      });
      if (!['200', '201'].includes(String(body.status_code))) throw new Error(`Midtrans menolak refund: ${String(body.status_message ?? body.status_code).replace(/\.+$/, '')}.`);
      return { status: String(body.transaction_status ?? 'refund'), refunded: Number(body.refund_amount) || amount };
    },

    /**
     * Cancels a QR so a late scan cannot pay it. True when the guest had paid it first: Midtrans
     * refuses to cancel a settled payment. Throws when Midtrans cannot say, and the QR keeps waiting.
     */
    async release(reference: string): Promise<boolean> {
      if (!REFERENCE.test(reference)) throw new Error('Referensi pembayaran tidak dikenal.');
      if (settled.has(reference) || reported.has(reference)) return true;
      const path = `/v2/${encodeURIComponent(orderOf(reference))}`;
      const cancel = await call(`${path}/cancel`, { method: 'POST' });
      const code = Number(cancel.body.status_code) || cancel.status;
      // 404: a Snap page whose QR the guest never opened has no transaction to cancel or pay.
      if (code !== 200 && code !== 404) {
        const { status, body } = await call(`${path}/status`);
        const now = String(body.transaction_status ?? '');
        if (PAID.has(now)) {
          settled.delete(reference);
          reported.set(reference, Date.now() + SETTLED_MS);
          charges.delete(reference);
          return true;
        }
        if (!OVER.has(now)) throw new Error(`Midtrans belum membatalkan QR lama: ${refusal(status, now ? cancel.body : body)}.`);
      }
      charges.delete(reference);
      return false;
    },
  };
}

export type Midtrans = ReturnType<typeof createMidtrans>;

/** A QR the booth draws (Core API), or Midtrans's Snap page that draws it (MIDTRANS_QRIS=snap). */
export interface QrisAnswer {
  qrString: string;
  checkoutUrl?: string;
  testUrl: string | null;
}

/** What the booth server needs from Midtrans: this computer's own keys, or the cloud payment service. */
export interface PaymentGateway {
  view(): MidtransView | Promise<MidtransView>;
  save(change: { serverKey?: string | null; signatureKey?: string | null }, by: string): Promise<MidtransView>;
  test(): Promise<{ ok: boolean; message: string }>;
  charge(reference: string, amount: number, expiresInMs: number): Promise<QrisAnswer>;
  paid(references: string[]): Promise<string[]>;
  notify(body: Record<string, unknown>): Promise<{ trusted: boolean; status: string }>;
  transaction(reference: string): Promise<MidtransTransaction>;
  refund(reference: string, amount: number, reason: string): Promise<{ status: string; refunded: number }>;
  release(reference: string): Promise<boolean>;
}

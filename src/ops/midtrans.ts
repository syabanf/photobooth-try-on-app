// Midtrans as the booth's QRIS gateway. The booth server holds the server key, makes each QR through
// Midtrans and asks whether it was paid (server/midtrans.ts); this side registers the charge and
// polls while a QR waits. Until a server key is saved on the booth computer, the simulator stands
// in, so the booth keeps its "Simulasi bayar" button for trials.

import type { PaidListener, PaymentGateway, QrisCharge, SimulatedGateway } from './adapters';

const POLL_MS = 3_000;

export class MidtransGateway implements PaymentGateway {
  private ready = false;
  private mode: 'sandbox' | 'production' | null = null;
  private readonly waiting = new Set<string>();
  private readonly testUrls = new Map<string, string>();
  private readonly listeners = new Set<PaidListener>();

  constructor(private readonly simulator: SimulatedGateway) {
    if (typeof document === 'undefined') return;
    void this.refresh();
    setInterval(() => {
      if (this.waiting.size && !document.hidden) void this.check();
    }, POLL_MS);
  }

  get simulated(): boolean {
    return !this.ready;
  }

  get label(): string {
    if (!this.ready) return this.simulator.label;
    return this.mode === 'production' ? 'Midtrans' : 'Midtrans sandbox';
  }

  /** Asks the booth server whether a server key is saved. No server, no key: the simulator. */
  async refresh(): Promise<void> {
    const reply = await fetch('/api/midtrans/ready').catch(() => null);
    const answer = reply?.ok ? ((await reply.json().catch(() => null)) as { ready: boolean; mode: MidtransGateway['mode'] } | null) : null;
    this.ready = answer?.ready ?? false;
    this.mode = answer?.mode ?? null;
  }

  async createQris(amount: number, reference: string, expiresInMs: number): Promise<QrisCharge> {
    // A key saved on Pembayaran after this page opened counts at the next QR.
    if (!this.ready && typeof document !== 'undefined') await this.refresh();
    if (!this.ready) return this.simulator.createQris(amount, reference);
    const reply = await fetch('/api/midtrans/charges', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference, amount, expiresInMs }),
    }).catch(() => null);
    if (!reply) throw new Error('Komputer booth tidak menjawab. Periksa jaringan lalu coba lagi.');
    const answer = (await reply.json().catch(() => ({}))) as { qrString?: string; checkoutUrl?: string; testUrl?: string | null; error?: string };
    // With MIDTRANS_QRIS=snap the booth server sends Midtrans's payment page instead of a QR; it
    // travels as the payment's qrString, and payCode() shows it as that page.
    const code = answer.qrString || answer.checkoutUrl;
    if (!reply.ok || !code) throw new Error(answer.error ?? 'Midtrans tidak membuat QR. Coba lagi.');
    this.waiting.add(reference);
    if (answer.testUrl) this.testUrls.set(reference, answer.testUrl);
    return { reference, amount, qrString: code };
  }

  onPaid(listener: PaidListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  release(reference: string): void {
    void this.cancel(reference).catch(() => {});
  }

  async cancel(reference: string): Promise<boolean> {
    if (!this.waiting.has(reference)) return false;
    const reply = await fetch(`/api/midtrans/charges/${encodeURIComponent(reference)}`, { method: 'DELETE' }).catch(() => null);
    if (!reply) throw new Error('Komputer booth tidak menjawab. Periksa jaringan lalu coba lagi.');
    const { paid, error } = (await reply.json().catch(() => ({}))) as { paid?: boolean; error?: string };
    if (!reply.ok) throw new Error(error ?? 'QR lama belum bisa dibatalkan. Coba lagi.');
    if (paid) this.report(reference);
    else this.waiting.delete(reference);
    return Boolean(paid);
  }

  testUrl(reference: string): string | undefined {
    return this.testUrls.get(reference);
  }

  simulatePaid(reference: string): void {
    this.simulator.simulatePaid(reference);
  }

  /** Asks the booth server which waiting QRs Midtrans reports paid. */
  async check(): Promise<void> {
    const refs = [...this.waiting].join(',');
    const reply = await fetch(`/api/midtrans/paid?refs=${encodeURIComponent(refs)}`).catch(() => null);
    if (!reply?.ok) return;
    const { paid } = (await reply.json()) as { paid: string[] };
    for (const reference of paid) this.report(reference);
  }

  private report(reference: string): void {
    if (!this.waiting.delete(reference)) return;
    for (const listener of this.listeners) listener(reference);
  }
}

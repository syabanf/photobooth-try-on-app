// The booth server's side of the cloud payment service (server/payment-service.ts). Set
// PAYMENT_SERVICE_URL and PAYMENT_SERVICE_TOKEN and the booth stops talking to Midtrans itself: it
// keeps no Midtrans key, and Midtrans's notifications go to the cloud instead of the booth.

import type { MidtransTransaction, MidtransView, PaymentGateway } from './midtrans';

export function createRemoteGateway(baseUrl: string, token: string, fetcher: typeof fetch = fetch): PaymentGateway {
  const base = baseUrl.replace(/\/+$/, '');
  const host = new URL(base).host;

  async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
    let reply: Response;
    try {
      reply = await fetcher(base + path, {
        ...init,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new Error(`Service pembayaran ${host} tidak menjawab. Cek internet komputer booth.`);
    }
    const body = (await reply.json().catch(() => ({}))) as T & { error?: string };
    if (!reply.ok) throw new Error(body.error ?? `Service pembayaran menjawab ${reply.status}.`);
    return body;
  }

  return {
    async view() {
      try {
        return { ...(await call<MidtransView>('/v1/view')), remote: host };
      } catch {
        // Pembayaran still opens, and says where the keys live, while the cloud is out of reach.
        return { hasKey: false, keyHint: '', mode: null, hasSignatureKey: false, sameKeys: false, notifications: [], updatedAt: null, updatedBy: null, remote: host };
      }
    },
    async save() {
      throw new Error(`Key Midtrans dikelola di service pembayaran ${host}, bukan di komputer booth.`);
    },
    test: () => call('/v1/test', { method: 'POST' }),
    charge: (reference, amount, expiresInMs) => call('/v1/charges', { method: 'POST', body: JSON.stringify({ reference, amount, expiresInMs }) }),
    paid: async (references) => (await call<{ paid: string[] }>(`/v1/paid?refs=${references.map(encodeURIComponent).join(',')}`)).paid,
    // Midtrans posts to the cloud; a post that reaches the booth anyway is not trusted.
    notify: async () => ({ trusted: false, status: '' }),
    transaction: (reference) => call<MidtransTransaction>(`/v1/transactions/${encodeURIComponent(reference)}`),
    refund: (reference, amount, reason) => call('/v1/refunds', { method: 'POST', body: JSON.stringify({ reference, amount, reason }) }),
    release: async (reference) => (await call<{ paid?: boolean }>(`/v1/charges/${encodeURIComponent(reference)}`, { method: 'DELETE' })).paid ?? false,
  };
}

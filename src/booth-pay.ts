// The photobooth's first step at the site root: the guest pays for one photo strip session by QRIS
// before picking a layout. The page runs with no sign-in, so it sells the way the kiosk does: the
// booth server lets it create booth orders and checks every price against its own catalog.

import type { AccountBackend } from './account/backend';
import type { Point } from './account/model';
import { setRoleOverrides } from './ops/access';
import { amountDue } from './ops/cart';
import { Ops } from './ops/ops';
import { methodAllowed } from './ops/payments';
import { openServerRecords } from './ops/server-store';
import { OpsStore } from './ops/store';
import { el, money, qrCanvas } from './ops/ui/kit';
import { qrClock, qrExact } from './ops/ui/pages/pos';
import { iconLine, type Paywall } from './booth-panel';
import { icon } from './icons';
import { APP_VERSION } from './version';

/** The business records as the kiosk sees them, for a booth that sells without anyone signed in. */
export async function openGuestSales(backend: AccountBackend, boothId: string): Promise<Ops | null> {
  const account = (await backend.current()) ?? (await backend.business());
  if (!account) return null;
  // A browser still signed in from /admin saves as that person, as the kiosk does; otherwise it sells for nobody.
  const me = await backend.me!().catch(() => null);
  const records = await openServerRecords(APP_VERSION, { display: me ? undefined : 'kiosk', onFailure: (message) => console.error(message), onVersion: () => location.reload(), onRoles: setRoleOverrides });
  const ops = new Ops(new OpsStore(records, account.id, account.business), account, { toast: () => {}, devicePointId: () => boothId });
  ops.sites = (await (await fetch('/api/public/sites')).json()) as typeof ops.sites;
  ops.useServer(me ?? { actorId: null, overrides: {} });
  return ops;
}

/** A Bayar step that cannot take money yet: it tells the guest why and keeps the layouts shut. */
export function blockedPaywall(message: string): Paywall {
  return {
    mount(host) {
      host.replaceChildren(el('p', 'callout', message));
      return () => {};
    },
  };
}

/** The first visit on a device when the venue has several booths: tap the booth this screen stands at. */
export function boothPicker(points: readonly Point[], pick: (id: string) => void): Paywall {
  return {
    mount(host) {
      const grid = el('div', 'choice-grid');
      for (const point of points) {
        const button = el('button', 'choice');
        button.type = 'button';
        button.append(iconLine('booth', point.name, 'strong'), el('span', 'choice-meta', point.code));
        button.addEventListener('click', () => pick(point.id));
        grid.append(button);
      }
      host.replaceChildren(iconLine('pin', 'Layar ini di booth mana?', 'strong'), grid);
      return () => {};
    },
  };
}

/** One photo strip session at this booth, paid by QRIS before the guest reaches the layouts. */
export function qrisPaywall(ops: Ops, boothId: string): Paywall {
  if (!ops.sites.points.some((point) => point.id === boothId && point.active)) return blockedPaywall('Booth perangkat ini tidak aktif. Aktifkan lagi di /admin, menu Booth.');
  const price = () => ops.modePrice(boothId, 'strip').price;
  return {
    mount(host, paid) {
      let orderId: string | null = null;
      let reference = '';
      let qr = '';
      let error = '';
      let stop: (() => void) | null = null;

      const order = () => {
        if (orderId) return ops.order(orderId);
        const created = ops.createOrder({
          lines: [{ kind: 'session', refId: ops.profile(boothId).categoryId, label: 'Photobooth', unitPrice: price(), qty: 1, mode: 'strip' }],
          presetId: null,
          voucherCode: '',
          channel: 'booth',
          branchId: ops.branchOf(boothId) ?? '',
          boothId,
        });
        orderId = created.id;
        return created;
      };

      const pay = async () => {
        if (qr) return;
        try {
          const payment = await ops.chargeQris(order().id);
          qr = payment.qrString ?? '';
          reference = payment.reference;
          error = '';
          stop = ops.store.subscribe(() => {
            if (orderId && amountDue(ops.order(orderId)) === 0) {
              stop?.();
              paid();
            }
          });
        } catch (e) {
          error = (e as Error).message;
        }
        draw();
      };

      function draw(): void {
        const { price: due, event } = ops.modePrice(boothId, 'strip');
        if (due === 0) {
          // A free event voucher, or no strip price set: the guest still passes through Bayar.
          const go = el('button', 'btn btn-primary btn-block', 'Lanjut');
          go.type = 'button';
          go.append(icon('chevron'));
          go.addEventListener('click', paid);
          host.replaceChildren(iconLine('sparkles', event ? `Gratis · ${event.code}` : 'Gratis · harga belum diatur', 'strong'), go);
          return;
        }
        const total = el('p', 'booth-pay-total');
        total.append(iconLine('aperture', 'Satu sesi'), el('strong', '', money(orderId ? amountDue(ops.order(orderId)) : due)));
        const parts: HTMLElement[] = [total];
        if (error) parts.push(el('p', 'callout', error));
        if (!methodAllowed(ops.payments, 'qris', 'booth')) {
          parts.push(el('p', 'callout', 'QRIS belum aktif di booth ini. Minta bantuan petugas.'));
        } else if (!qr) {
          const button = el('button', 'btn btn-primary btn-block');
          button.type = 'button';
          button.append(icon('qr'), document.createTextNode(`Bayar ${money(due)}`));
          button.addEventListener('click', () => {
            button.disabled = true;
            void pay();
          });
          parts.push(button);
        } else {
          const box = el('div', 'booth-qr');
          const text = el('div', 'booth-qr-text');
          text.append(iconLine('qr', 'Scan untuk bayar', 'strong'), iconLine('phone', 'm-banking atau e-wallet'));
          box.append(qrCanvas(qr, 168), text);
          parts.push(box);
          const payment = ops.order(orderId!).payments.find((entry) => entry.reference === reference);
          if (payment) {
            const exact = qrExact(ops, payment, { bahasa: true });
            if (exact) parts.push(exact);
            parts.push(qrClock(ops, orderId!, payment.id, (status) => {
              if (status === 'paid') return;
              stop?.();
              qr = '';
              error = status === 'expired' ? 'QR habis. Ketuk Bayar lagi.' : 'QR batal. Ketuk Bayar lagi.';
              draw();
            }, (time) => `Berlaku ${time}`));
          }
          const testUrl = ops.gateway.testUrl?.(reference);
          if (testUrl) parts.push(el('p', 'card-desc booth-pay-test', `Sandbox: tempel ${testUrl} di simulator.sandbox.midtrans.com, menu QRIS.`));
          if (ops.gateway.simulated) {
            const simulate = el('button', 'btn btn-ghost btn-block', 'Simulasi bayar (uji coba)');
            simulate.type = 'button';
            simulate.addEventListener('click', () => ops.gateway.simulatePaid!(reference));
            parts.push(simulate);
          }
        }
        host.replaceChildren(...parts);
      }

      draw();
      return () => stop?.();
    },
  };
}

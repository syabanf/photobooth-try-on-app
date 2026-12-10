// The photobooth's first step at the site root: the guest picks Cetak (a print from the booth
// printer plus the download QR) or Digital saja (the QR alone) and pays by QRIS before picking a
// layout. The page runs with no sign-in, so it sells the way the kiosk does: the booth server lets
// it create booth orders and checks every price against its own catalog.

import type { AccountBackend } from './account/backend';
import { setRoleOverrides } from './ops/access';
import { amountDue } from './ops/cart';
import type { PaperSize } from './ops/model';
import { pickPrinter } from './ops/printing';
import { Ops, type CartLine } from './ops/ops';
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

/** Every guest sheet is 4x6: a 4R print, or two 2x6 strips cut from one. */
export const GUEST_PRINT: PaperSize = '4R';

/** A Bayar step that cannot take money yet: it tells the guest why and keeps the layouts shut. */
export function blockedPaywall(message: string): Paywall {
  return {
    mount(host) {
      host.replaceChildren(el('p', 'callout', message));
      return () => {};
    },
  };
}

/** One photo strip session at this booth, paid by QRIS before the guest reaches the layouts. */
export function qrisPaywall(ops: Ops, boothId: string): Paywall {
  if (!ops.sites.points.some((point) => point.id === boothId && point.active)) return blockedPaywall('Booth perangkat ini tidak aktif. Aktifkan lagi di /admin, menu Booth.');
  const printPrice = () => ops.state.printPrices.find((entry) => entry.size === GUEST_PRINT)?.price ?? 0;
  /**
   * A print is on offer while a printer here takes the size, has paper, and hangs on the booth
   * computer: guests never see the browser's print dialog.
   */
  const printer = () => pickPrinter(ops.state.printers, boothId, GUEST_PRINT);
  const canPrint = () => !!(printer()?.serial || printer()?.queue);
  /** Why Cetak is shut, in words staff can act on. */
  const printBlocked = () => (printer() ? 'Printer belum tersambung ke komputer booth' : 'Printer sedang tidak siap');
  return {
    mount(host, paid) {
      let print = canPrint();
      let orderId: string | null = null;
      let reference = '';
      let qr = '';
      let error = '';
      let stop: (() => void) | null = null;

      const order = async () => {
        if (orderId) return ops.order(orderId);
        const lines: CartLine[] = [{ kind: 'session', refId: ops.profile(boothId).categoryId, label: 'Photobooth', unitPrice: ops.modePrice(boothId, 'strip').price, qty: 1, mode: 'strip' }];
        if (print) lines.push({ kind: 'print', refId: GUEST_PRINT, label: `Cetak ${GUEST_PRINT}`, unitPrice: printPrice(), qty: 1, size: GUEST_PRINT });
        const created = await ops.attempt(() => ops.createOrder({
          lines,
          presetId: null,
          voucherCode: '',
          channel: 'booth',
          branchId: ops.branchOf(boothId) ?? '',
          boothId,
        }));
        orderId = created.id;
        return created;
      };

      const pay = async () => {
        if (qr) return;
        try {
          const payment = await ops.chargeQris((await order()).id);
          qr = payment.qrString ?? '';
          reference = payment.reference;
          error = '';
          stop = ops.store.subscribe(() => {
            if (orderId && amountDue(ops.order(orderId)) === 0) {
              stop?.();
              paid({ print, orderId });
            }
          });
        } catch (e) {
          error = (e as Error).message;
        }
        draw();
      };

      /** Cetak or Digital saja, with what each costs; fixed once the order exists. */
      function choices(session: number): HTMLElement {
        const row = el('div', 'booth-choice');
        row.setAttribute('role', 'radiogroup');
        const option = (value: boolean, name: string, detail: string, total: number) => {
          const button = el('button', 'booth-choice-option');
          button.type = 'button';
          button.setAttribute('role', 'radio');
          button.setAttribute('aria-checked', String(print === value));
          button.disabled = !!orderId || (value && !canPrint());
          button.append(iconLine(value ? 'printer' : 'qr', name, 'strong'), el('span', 'booth-choice-detail', detail), el('span', 'booth-choice-price', total === 0 ? 'Gratis' : money(total)));
          button.addEventListener('click', () => {
            print = value;
            draw();
          });
          return button;
        };
        row.append(
          option(true, 'Cetak', canPrint() ? `Foto ${GUEST_PRINT} dari printer, plus QR unduh` : printBlocked(), session + printPrice()),
          option(false, 'Digital saja', 'Scan QR untuk unduh foto', session),
        );
        return row;
      }

      function draw(): void {
        if (print && !canPrint() && !orderId) print = false;
        const { price: session, event } = ops.modePrice(boothId, 'strip');
        const due = session + (print ? printPrice() : 0);
        const parts: HTMLElement[] = [choices(session)];
        if (due === 0) {
          // A free event voucher, or no price set: the guest still passes through Bayar.
          const go = el('button', 'btn btn-primary btn-block', 'Lanjut');
          go.type = 'button';
          go.append(icon('chevron'));
          go.addEventListener('click', () => paid({ print, orderId: null }));
          host.replaceChildren(...parts, iconLine('sparkles', event ? `Gratis · ${event.code}` : 'Gratis · harga belum diatur', 'strong'), go);
          return;
        }
        const total = el('p', 'booth-pay-total');
        total.append(iconLine('aperture', print ? `Satu sesi + cetak ${GUEST_PRINT}` : 'Satu sesi, digital'), el('strong', '', money(orderId ? amountDue(ops.order(orderId)) : due)));
        parts.push(total);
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

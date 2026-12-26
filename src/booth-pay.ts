// Ringkasan and Bayar at the site root: the guest picks Cetak (a print from the booth printer plus
// the download QR) or Digital saja (the QR alone), then pays by QRIS with the code shown large
// where the camera was. The page runs with no sign-in, so it sells the way the kiosk does: the booth server lets
// it create booth orders and checks every price against its own catalog.

import type { AccountBackend } from './account/backend';
import { setRoleOverrides } from './ops/access';
import { amountDue } from './ops/cart';
import type { PaperSize, Printer } from './ops/model';
import { pickPrinter } from './ops/printing';
import { Ops, type CartLine } from './ops/ops';
import { methodAllowed } from './ops/payments';
import { openServerRecords } from './ops/server-store';
import { OpsStore } from './ops/store';
import { el, isCheckoutPage, money, payCode } from './ops/ui/kit';
import { qrClock, qrExact } from './ops/ui/pages/pos';
import { iconLine, SOFTCOPY_QR, type BoothService, type Paywall } from './booth-panel';
import { icon } from './icons';
import { APP_VERSION } from './version';

/** The business records as the kiosk sees them, for a booth that sells without anyone signed in. */
export async function openGuestSales(backend: AccountBackend, boothId: string): Promise<Ops | null> {
  const account = (await backend.current()) ?? (await backend.business());
  if (!account) return null;
  // Always as the kiosk, for nobody: staff sign in to /admin on this same browser, and when that
  // sign-in ran out the server refused the guest's order and the QR never came.
  const records = await openServerRecords(APP_VERSION, { display: 'kiosk', onFailure: (message) => console.error(message), onVersion: () => location.reload(), onRoles: setRoleOverrides });
  const ops = new Ops(new OpsStore(records, account.id, account.business), account, { toast: () => {}, devicePointId: () => boothId });
  ops.sites = (await (await fetch('/api/public/sites')).json()) as typeof ops.sites;
  ops.useServer({ actorId: null, overrides: {} });
  return ops;
}

/** Every guest sheet is 4x6: a 4R print, or two 2x6 strips cut from one. */
export const GUEST_PRINT: PaperSize = '4R';

/** How Ringkasan names each service: the name, then what the guest gets. */
const SERVICE_LINES: Record<BoothService, [string, string]> = {
  biasa: ['Photobooth Biasa', `${GUEST_PRINT}, 1 sesi`],
  ai: ['Photobooth AI', `${GUEST_PRINT}, 1 foto AI di latar Dusun Bambu`],
};

/** A Bayar step that cannot take money yet: it tells the guest why and keeps the layouts shut. */
export function blockedPaywall(message: string): Paywall {
  return {
    mount(host) {
      host.replaceChildren(el('p', 'callout', message));
      return { stop: () => {}, back: () => false, pending: () => false };
    },
  };
}

/** The QRIS code where the camera was, with what to do under it. */
function stageQr(code: string): HTMLElement {
  const box = el('div', isCheckoutPage(code) ? 'booth-stage-qr booth-stage-checkout' : 'booth-stage-qr');
  box.append(payCode(code, 520), el('strong', '', 'Scan QRIS untuk membayar'), el('span', '', 'Selesaikan pembayaran di aplikasi m-banking atau e-wallet kamu.'));
  return box;
}

/**
 * One photo session at this booth, paid by QRIS before the guest reaches the layouts. Photobooth
 * Biasa takes no money while `cameraLive` says the camera is off: a guest once paid outside opening
 * hours with no camera plugged in.
 */
export function qrisPaywall(ops: Ops, boothId: string, cameraLive: () => boolean): Paywall {
  if (!ops.sites.points.some((point) => point.id === boothId && point.active)) return blockedPaywall('Booth perangkat ini tidak aktif. Aktifkan lagi di /admin, menu Booth.');
  const printPrice = () => ops.state.printPrices.find((entry) => entry.size === GUEST_PRINT)?.price ?? 0;
  /**
   * A print is on offer while a printer here takes the size, has paper, and hangs on the booth
   * computer: guests never see the browser's print dialog.
   */
  const printer = () => pickPrinter(ops.state.printers, boothId, GUEST_PRINT) ?? live;
  /** A printer the records call not ready but the booth computer reports ready. */
  let live: Printer | null = null;
  let asked = 0;
  const canPrint = () => !!(printer()?.serial || printer()?.queue);
  /** Why Cetak is shut, in words staff can act on. */
  const printBlocked = () => (printer() ? 'Printer belum tersambung ke komputer booth' : 'Printer sedang tidak siap');
  return {
    mount(host, view, service) {
      let orderId: string | null = null;
      let reference = '';
      let qr = '';
      /** The QR is open, but the guest stepped back to Ringkasan. */
      let summary = true;
      let error = '';
      let note = '';
      let stop: (() => void) | null = null;
      /** An unpaid QR is being closed at the gateway. */
      let dropping = false;
      /** Looks again while Ringkasan waits for the camera, so the button comes back once it is on. */
      let cameraCheck: ReturnType<typeof setTimeout> | undefined;
      const cameraOff = () => service === 'biasa' && !orderId && !cameraLive();

      /**
       * Closes the unpaid QR so the next payment gets a new one. False when the guest paid it first
       * (the subscription in pay() moves the booth on) or the gateway could not close it.
       */
      const dropQr = async (): Promise<boolean> => {
        if (dropping) return false;
        dropping = true;
        try {
          if (!(await ops.dropQris(orderId!))) return false;
          stop?.();
          qr = '';
          return true;
        } catch (e) {
          error = (e as Error).message;
          draw();
          return false;
        } finally {
          dropping = false;
        }
      };

      const order = async () => {
        if (orderId) return ops.order(orderId);
        // One photo, one price (Harga per foto); Photobooth AI adds a marker line, free, so Transaksi can tell it apart.
        const lines: CartLine[] = service === 'ai' ? [{ kind: 'preset', refId: 'facegen', label: 'Photobooth AI', unitPrice: ops.state.settings.presetPrice, qty: 1 }] : [];
        lines.push({ kind: 'print', refId: GUEST_PRINT, label: `Cetak ${GUEST_PRINT}`, unitPrice: printPrice(), qty: 1, size: GUEST_PRINT });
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
        // A static QRIS cannot be closed for certain, so its QR stays up until it runs out.
        if (qr && !ops.gateway.cancel) return show(false);
        if (qr && !(await dropQr())) return;
        if (cameraOff()) return draw();
        try {
          // The stored printer status changes only when staff open Perangkat, so a printer unplugged
          // since then still looks ready. Ask the booth computer before the guest pays for a print.
          const chosen = printer();
          if (!orderId && (chosen?.serial || chosen?.queue)) {
            const found = await ops.printerOnBooth(boothId, GUEST_PRINT);
            live = found.printer;
            if (!found.printer) {
              error = `${found.reason || printBlocked()}. Minta bantuan petugas.`;
              draw();
              return;
            }
          }
          const payment = await ops.chargeQris((await order()).id);
          qr = payment.qrString ?? '';
          reference = payment.reference;
          error = '';
          stop = ops.store.subscribe(() => {
            if (orderId && amountDue(ops.order(orderId)) === 0) {
              stop?.();
              qr = '';
              view.paid({ print: true, orderId }, true);
            }
          });
          show(false);
        } catch (e) {
          error = (e as Error).message;
          draw();
        }
      };

      /** Ringkasan, or Bayar with the code on the camera side. */
      function show(onSummary: boolean): void {
        summary = onSummary;
        note = '';
        view.phase(summary ? 'summary' : 'pay');
        view.stage(summary || !qr ? null : stageQr(qr));
        draw();
      }

      /** The one thing the booth sells: a 4R print, with the QR download. Without a ready printer it takes no money. */
      function product(total: number): HTMLElement {
        const card = el('div', 'booth-choice-option');
        card.setAttribute('aria-current', 'true');
        card.append(iconLine('printer', SOFTCOPY_QR ? `Cetak ${GUEST_PRINT} + digital` : `Cetak ${GUEST_PRINT}`, 'strong'), el('span', 'booth-choice-detail', `1 foto ${GUEST_PRINT} dari printer${SOFTCOPY_QR ? ', plus QR unduh' : ''}`), el('span', 'booth-choice-price', total === 0 ? 'Gratis' : money(total)));
        const row = el('div', 'booth-choice');
        row.append(card);
        return row;
      }

      function draw(): void {
        const due = printPrice() + (service === 'ai' ? ops.state.settings.presetPrice : 0);
        const amount = orderId ? amountDue(ops.order(orderId)) : due;
        const total = el('p', 'booth-pay-total');
        total.append(el('span', '', 'Total pembayaran'), el('strong', '', amount === 0 ? 'Gratis' : money(amount)));
        if (!summary && qr) {
          const parts: HTMLElement[] = [total];
          const payment = ops.order(orderId!).payments.find((entry) => entry.reference === reference);
          if (payment) {
            parts.push(qrClock(ops, orderId!, payment.id, (status) => {
              if (status === 'paid') return;
              stop?.();
              qr = '';
              error = status === 'expired' ? 'QR habis. Ketuk Lanjut Pembayaran untuk QR baru.' : 'QR batal. Ketuk Lanjut Pembayaran untuk QR baru.';
              show(true);
            }, (time) => `Selesaikan dalam ${time}`));
            const exact = qrExact(ops, payment, { bahasa: true });
            if (exact) parts.push(exact);
          }
          const testUrl = ops.gateway.testUrl?.(reference);
          if (testUrl) parts.push(el('p', 'booth-hint booth-pay-test', `Sandbox: tempel ${testUrl} di simulator.sandbox.midtrans.com, menu QRIS.`));
          if (ops.gateway.simulated) {
            const simulate = el('button', 'btn btn-ghost btn-block', 'Simulasi bayar (uji coba)');
            simulate.type = 'button';
            simulate.addEventListener('click', () => ops.gateway.simulatePaid!(reference));
            parts.push(simulate);
          }
          host.replaceChildren(...parts);
          return;
        }
        const name = el('p', 'booth-pay-service');
        const [label, detail] = SERVICE_LINES[service];
        name.append(iconLine(service === 'ai' ? 'sparkles' : 'camera', label, 'strong'), el('span', '', detail));
        const parts: HTMLElement[] = [name, product(due), total];
        if (error) parts.push(el('p', 'callout', error));
        if (note) parts.push(el('p', 'callout', note));
        clearTimeout(cameraCheck);
        if (cameraOff()) {
          parts.push(el('p', 'callout', 'Kamera belum menyala. Minta bantuan petugas.'));
          const wait = () => (cameraCheck = setTimeout(() => (cameraOff() ? wait() : draw()), 1000));
          wait();
        } else if (!canPrint() && !orderId) {
          parts.push(el('p', 'callout', `${printBlocked()}. Minta bantuan petugas.`));
          // The stored status changes only when staff open Perangkat, so ask the booth computer too.
          if (Date.now() - asked > 5_000) {
            asked = Date.now();
            void ops.printerOnBooth(boothId, GUEST_PRINT).then((found) => {
              live = found.printer;
              if (live) draw();
            });
          }
        } else if (due === 0) {
          // No price set: the guest still passes through Ringkasan.
          parts.push(iconLine('sparkles', 'Gratis · harga belum diatur', 'strong'));
          parts.push(primary('Lanjut', () => view.paid({ print: true, orderId: null }, false)));
        } else if (!methodAllowed(ops.payments, 'qris', 'booth')) {
          parts.push(el('p', 'callout', 'QRIS belum aktif di booth ini. Minta bantuan petugas.'));
        } else {
          parts.push(primary(qr && !ops.gateway.cancel ? 'Lihat QR lagi' : 'Lanjut Pembayaran', (button) => {
            button.disabled = true;
            void pay();
          }));
        }
        host.replaceChildren(...parts);
      }

      function primary(label: string, run: (button: HTMLButtonElement) => void): HTMLButtonElement {
        const button = el('button', 'btn btn-primary btn-block booth-primary');
        button.type = 'button';
        button.append(el('span', '', label), icon('chevron'));
        button.addEventListener('click', () => run(button));
        return button;
      }

      draw();
      return {
        stop: () => {
          stop?.();
          clearTimeout(cameraCheck);
          view.stage(null);
        },
        back() {
          if (!summary) {
            show(true);
            return true;
          }
          if (!qr) return false;
          if (ops.gateway.cancel) {
            void dropQr().then((dropped) => {
              if (!dropped) return;
              ops.cancelOrder(orderId!);
              view.leave();
            });
            return true;
          }
          // The guest may have scanned it already; leaving now could lose a paid session.
          note = 'QR masih berlaku. Selesaikan pembayaran, atau tunggu sampai waktunya habis.';
          draw();
          return true;
        },
        pending: () => !!qr,
      };
    },
  };
}

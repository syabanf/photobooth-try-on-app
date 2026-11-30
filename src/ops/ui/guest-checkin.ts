// The page a guest's phone opens from the QR on a queue ticket, when Dusun Bambu runs its booth
// server. It needs no sign-in: the link carries the ticket's random id, and the server answers
// for that ticket alone. The page asks again every few seconds, so a call to a booth shows up.

import { el } from './kit';

interface GuestTicket {
  number: string;
  status: 'waiting' | 'called' | 'done' | 'skipped';
  checkedIn: boolean;
  ahead: number;
  booth: string | null;
  brand: { name: string; accent: string; ink: string; background: string; logo: string };
}

const REFRESH_MS = 5_000;

async function ask(token: string, method: 'GET' | 'POST'): Promise<GuestTicket> {
  const response = await fetch(`/api/public/checkin/${encodeURIComponent(token)}`, { method });
  const body = (await response.json().catch(() => ({}))) as GuestTicket & { error?: string };
  if (!response.ok) throw new Error(body.error ?? 'Tiket tidak bisa dibuka sekarang. Coba lagi sebentar.');
  return body;
}

export function renderGuestCheckIn(token: string): void {
  document.body.classList.add('display-mode');
  const root = el('main', 'display display--checkin');
  const head = el('header', 'display-head');
  const content = el('section', 'display-content');
  root.append(head, content);
  document.body.replaceChildren(root);
  let branded = false;

  const brand = ({ brand }: GuestTicket) => {
    if (branded) return;
    branded = true;
    if (brand.accent) root.style.setProperty('--brand-accent', brand.accent);
    if (brand.ink) root.style.setProperty('--brand-ink', brand.ink);
    if (brand.background) root.style.setProperty('--brand-bg', brand.background);
    if (/^[a-f0-9]{32}$/.test(brand.logo)) {
      const logo = el('img', 'display-logo');
      logo.src = `/api/blobs/${brand.logo}`;
      logo.alt = brand.name;
      head.append(logo);
    } else {
      const name = el('span', 'display-brand', brand.name || 'Dusun Bambu');
      name.append(el('span', 'display-period', '.'));
      head.append(name);
    }
  };

  const draw = (ticket: GuestTicket) => {
    brand(ticket);
    content.replaceChildren(el('p', 'display-label', 'Tiket Anda'), el('p', 'display-queue', ticket.number));
    if (ticket.status === 'called') content.append(el('p', 'display-hero', `Silakan ke ${ticket.booth ?? 'booth'}`));
    else if (ticket.status !== 'waiting') content.append(el('p', 'display-label', ticket.status === 'done' ? 'Tiket ini sudah selesai.' : 'Tiket ini dilewati. Minta bantuan kasir.'));
    else if (ticket.checkedIn) content.append(el('p', 'display-label', ticket.ahead ? `Sudah check-in. ${ticket.ahead} antrean di depan Anda.` : 'Sudah check-in. Anda berikutnya.'));
    else {
      const button = el('button', 'btn btn-primary btn-lg', 'Saya sudah di sini, check-in');
      button.type = 'button';
      button.addEventListener('click', async () => {
        button.disabled = true;
        await ask(token, 'POST').then(draw, fail);
      });
      content.append(button);
    }
  };
  const fail = (error: Error) => content.replaceChildren(el('p', 'display-hero', 'Tiket tidak bisa dibuka'), el('p', 'display-label', error.message));

  const refresh = () => ask(token, 'GET').then(draw, fail);
  void refresh();
  setInterval(() => {
    if (document.visibilityState === 'visible') void refresh();
  }, REFRESH_MS);
}

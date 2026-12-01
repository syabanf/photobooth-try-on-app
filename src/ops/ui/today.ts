// The dashboard's booth card: today's Generated Photos prints and which booths are online, with each
// booth's prints and signal, scoped to the branches the person on this device sees. The booths run
// without payments for now, so the card counts photos, not money.

import { seesBranch } from '../access';
import type { Ops } from '../ops';
import { isOnline } from '../telemetry';
import { localTimeZone, zonedTime } from '../time';
import { badge, el, statRow } from './kit';
import { showDevicesTab } from './pages/devices';
import type { View } from '../../ui';

export function renderToday(ops: Ops, nav: (view: View) => void): HTMLElement {
  const { state } = ops;
  const actor = ops.actor();
  const zone = localTimeZone();
  const today = zonedTime(Date.now(), zone).date;
  const orders = state.orders.filter((order) => order.status === 'paid' && seesBranch(actor, order.branchId) && zonedTime(order.paidAt ?? order.createdAt, zone).date === today);
  /** Generated Photos printed today, by the orders that match. */
  const prints = (match: (order: (typeof orders)[number]) => boolean = () => true) =>
    orders.filter(match).flatMap((order) => order.lines).filter((line) => line.kind === 'preset').reduce((sum, line) => sum + line.qty, 0);
  const booths = ops.visibleBooths();
  const online = booths.filter((point) => isOnline(state.health.find((entry) => entry.boothId === point.id), Date.now())).length;
  const health = () => {
    showDevicesTab('health');
    nav('devices');
  };

  const card = el('section', 'card today-card');
  const head = el('header', 'card-head');
  const title = el('div');
  title.append(el('h2', 'card-title', 'Hari ini'), el('p', 'card-desc', `Foto dan booth untuk ${new Date().toLocaleDateString('id-ID', { dateStyle: 'full' })}.`));
  head.append(title);
  const body = el('div', 'card-body');
  body.append(
    statRow([
      { label: 'Generated Photos dicetak', value: String(prints()), hint: 'foto hari ini', onClick: () => nav('gallery') },
      { label: 'Booth online', value: `${online} / ${booths.length}`, onClick: health },
    ]),
  );

  const byBooth = el('div', 'rank-list');
  byBooth.append(el('p', 'kicker', 'Per booth'));
  for (const point of booths) {
    const signal = state.health.find((entry) => entry.boothId === point.id);
    const row = el('div', 'today-row');
    row.append(
      el('span', 'rank-name', point.name),
      signal ? (isOnline(signal, Date.now()) ? badge('Online', 'ok') : badge('Offline', 'error')) : badge('Tidak ada sinyal', 'muted'),
      el('span', 'rank-value', `${prints((order) => order.boothId === point.id)} foto`),
    );
    byBooth.append(row);
  }
  if (booths.length === 0) byBooth.append(el('p', 'card-desc', 'Belum ada booth.'));
  body.append(byBooth);

  const links = el('div', 'page-actions');
  for (const [label, view] of [['Photobooth', 'photobooth'], ['Generated Photos', 'presets'], ['Galeri', 'gallery']] as const) {
    const button = el('button', 'btn btn-outline btn-sm', label);
    button.type = 'button';
    button.addEventListener('click', () => nav(view));
    links.append(button);
  }
  body.append(links);
  card.append(head, body);
  return card;
}

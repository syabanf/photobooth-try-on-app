// Beranda's menu cards: one card per menu in the sidebar, each with the numbers that tell staff
// whether that part of the booth is ready, and the warnings that send them to fix it. Cards for
// pages this person may not open stay out.

import { aiEditEnabled } from '../../ai-edit';
import { call } from '../../account/server-backend';
import { STUDIO_BACKGROUNDS, SCENERY, NO_BACKGROUND } from '../../backgrounds';
import { tile } from '../../dom';
import type { IconName } from '../../icons';
import { LAYOUTS } from '../../photobooth';
import type { View } from '../../ui';
import { can } from '../access';
import type { Ops } from '../ops';
import { isOnline } from '../telemetry';
import { drillable, el } from './kit';
import { mayOpen } from './router';

export interface Attention {
  icon: IconName;
  text: string;
  action?: [string, () => void];
}

/** Whether Edit AI has a key: Akun AI for people who manage it, the booth's own check otherwise. */
async function aiKeyReady(ops: Ops): Promise<boolean> {
  if (!can(ops.actor(), 'settings.manage')) return aiEditEnabled();
  try {
    return (await call<{ hasKey: boolean }>('/api/ai/config')).hasKey;
  } catch {
    return aiEditEnabled();
  }
}

function menuCard(title: string, iconName: IconName, rows: [string, string][], open: () => void): HTMLElement {
  const card = el('section', 'card menu-card');
  const head = el('div', 'menu-card-head');
  head.append(tile(iconName, 'soft'), el('h3', 'card-title', title));
  const list = el('dl', 'menu-card-rows');
  for (const [label, value] of rows) list.append(el('dt', '', label), el('dd', '', value));
  card.append(head, list);
  return drillable(card, open, title);
}

export function renderMenuCards(ops: Ops, nav: (view: View) => void): HTMLElement {
  const { state } = ops;
  const content = state.boothContent;
  const backdrops = [...SCENERY, ...STUDIO_BACKGROUNDS.filter((background) => background.id !== NO_BACKGROUND.id)];
  const shownBackdrops = backdrops.filter((background) => !content.hiddenBackgrounds.includes(background.id)).length;
  const booths = ops.visibleBooths();
  const online = booths.filter((point) => isOnline(state.health.find((entry) => entry.boothId === point.id), Date.now())).length;
  const people = state.staff.filter((person) => person.active);

  const grid = el('div', 'menu-cards');
  const add = (view: View, card: () => HTMLElement) => mayOpen(ops, view) && grid.append(card());
  add('layouts', () =>
    menuCard('Konten booth', 'palette', [
      ['Layout tampil', `${LAYOUTS.length - content.hiddenLayouts.length} dari ${LAYOUTS.length}`],
      ['Latar tampil', `${shownBackdrops} dari ${backdrops.length}`],
      ['Edit AI', content.aiEnabled ? `Nyala · ${content.aiPlaces.filter((place) => place.active).length} tempat` : 'Mati'],
    ], () => nav('layouts')),
  );
  add('aiAccount', () => {
    const card = menuCard('Akun AI', 'key', [['Key OpenAI', 'Mengecek…']], () => nav('aiAccount'));
    void aiKeyReady(ops).then((ready) => (card.querySelector('dd')!.textContent = ready ? 'Terpasang' : 'Belum ada'));
    return card;
  });
  add('cameras', () =>
    menuCard('Kamera & CCTV', 'camera', [
      ['Kamera booth', `${state.cameras.length} diatur`],
      ['CCTV', `${state.cctv.length} kamera`],
      ['Booth online', `${online} dari ${booths.length}`],
    ], () => nav('cameras')),
  );
  add('staff', () =>
    menuCard('Pengguna', 'users', [
      ['Bisa masuk', `${people.filter((person) => ops.member(person.id)?.status === 'active').length} orang`],
      ['Total pengguna', `${people.length} orang`],
    ], () => nav('staff')),
  );
  return grid;
}

/** What needs fixing before the booths run well, each with the page that fixes it. */
export async function menuAttention(ops: Ops, nav: (view: View) => void): Promise<Attention[]> {
  const { state } = ops;
  const items: Attention[] = [];
  const go = (label: string, view: View): [string, () => void] | undefined => (mayOpen(ops, view) ? [label, () => nav(view)] : undefined);
  const content = state.boothContent;
  if (!content.aiEnabled) items.push({ icon: 'sparkles', text: 'Edit AI dimatikan, jadi tombolnya tidak muncul di layar Pilih frame.', action: go('Nyalakan', 'ai') });
  else if (!content.aiPlaces.some((place) => place.active)) items.push({ icon: 'sparkles', text: 'Edit AI menyala tapi tidak ada tempat yang aktif.', action: go('Atur', 'ai') });
  else if (!(await aiKeyReady(ops))) items.push({ icon: 'key', text: 'Edit AI belum punya key OpenAI.', action: go('Pasang key', 'aiAccount') });
  const waiting = state.helps.filter((help) => help.status === 'waiting');
  if (waiting.length) items.push({ icon: 'headset', text: `${waiting.length} tamu menunggu bantuan petugas.`, action: go('Buka', 'help') });
  const offline = ops.visibleBooths().filter((point) => {
    const signal = state.health.find((entry) => entry.boothId === point.id);
    return signal && !isOnline(signal, Date.now());
  });
  if (offline.length) items.push({ icon: 'offline', text: `${offline.length} booth offline: ${offline.map((point) => point.name).join(', ')}.`, action: go('Cek', 'cameras') });
  return items;
}

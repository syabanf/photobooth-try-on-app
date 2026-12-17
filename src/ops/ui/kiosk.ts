// The photo studio kiosk (#display=kiosk), the flow of WE Dusun Bambu Photo Studio: the queue camera
// photographs each party while they wait; at the kiosk they find their photo on a wall (or type
// their ticket number), see themselves in Dusun Bambu's best spots for free, tick the ones to print,
// pay, and take the prints and a softcopy QR. A session lasts eight minutes, then the screen starts
// over so the next party never sees the last one's photos. Inside the app (Generated Photos) the studio has
// a camera of its own: it photographs whoever walks past every few seconds, and those photos fill the
// wall instead.

import { celebrate } from '../../confetti';
import { saveShot } from '../../gallery';
import { icon, type IconName } from '../../icons';
import { canvasToBlob } from '../../render/overlay';
import { amountDue } from '../cart';
import { publishGallery } from '../delivery';
import type { FaceRecord, Preset, Ticket } from '../model';
import type { Ops } from '../ops';
import { methodAllowed } from '../payments';
import { renderPreset, type Placed } from '../presets';
import { el, money, payCode, qrCanvas } from './kit';
import { dueForReload } from './display-guard';
import { qrClock, qrExact } from './pages/pos';
import { faceBitmaps, fillTemplates, finishWithAi, type Render } from './preset-render';

type Step = 'welcome' | 'ticket' | 'wall' | 'areas' | 'pay' | 'making' | 'done';

const SESSION_MS = 8 * 60_000;
const DONE_MS = 25_000;
const STEPS: { step: Step; label: string }[] = [
  { step: 'wall', label: 'Foto kalian' },
  { step: 'areas', label: 'Pilih area' },
  { step: 'pay', label: 'Bayar' },
  { step: 'done', label: 'Cetak' },
];
/** The queue camera's spot, behind each party on the wall. */
const QUEUE: Preset = { id: 'antrean', name: '', layout: 'scene', scene: '/brand/latar-kabin.jpg', prompt: '', frameId: null, active: true, builtIn: true };

const SAMPLE_MS = 10_000;
const SAMPLES_KEPT = 12;

/** The studio's own camera, for the in-app studio. */
export interface StudioCamera {
  /** A camera photo when someone is in view, otherwise null. */
  sample(): Promise<HTMLCanvasElement | null>;
  /** The photo with its background cut away. */
  cutOut(photo: HTMLCanvasElement): Promise<HTMLCanvasElement>;
}

/** What one photo brings into the new photo: a party's faces, or a person cut out of a camera photo. */
type Load = () => Promise<{ faces: readonly ImageBitmap[]; person?: HTMLCanvasElement }>;

/** At most this many people stand together in one photo. */
const MOST_PEOPLE = 3;

/** A photo on the wall: a party from the queue camera, or a passer-by from the studio camera. */
interface Shot {
  id: string;
  at: number;
  url?: string;
  load: Load;
}


/** A party photographed in the queue: its ticket and the faces the camera took. */
interface Party {
  ticket: Ticket;
  faces: FaceRecord[];
  at: number;
  url?: string;
}

/** Ticket prefixes in use ("A", "B"), for the letter keys on the keypad. */
function prefixes(ops: Ops): string[] {
  const letters = new Set(ops.state.tickets.map((ticket) => /^[A-Z]+/.exec(ticket.number)?.[0]).filter((prefix): prefix is string => !!prefix));
  return [...letters].sort().slice(0, 6);
}

/** Mounty, the WE mascot, who keeps a guest company on the waiting and finished screens. */
function mascot(src: string, className: string): HTMLImageElement {
  const image = el('img', `kiosk-mascot ${className}`) as HTMLImageElement;
  image.src = src;
  image.alt = '';
  return image;
}

function card(className: string, ...content: (Node | null)[]): HTMLElement {
  const section = el('section', className);
  for (const node of content) if (node) section.append(node);
  return section;
}

const clockOf = (time: number) => new Date(time).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
function ago(time: number): string {
  const minutes = Math.max(1, Math.round((Date.now() - time) / 60_000));
  return minutes < 60 ? `${minutes} menit lalu` : `${Math.round(minutes / 60)} jam lalu`;
}

export function renderKiosk(ops: Ops, root: HTMLElement, head: HTMLElement, camera?: StudioCamera): void {
  const boothId = ops.hooks.devicePointId() ?? ops.sites.points.find((point) => point.active)?.id ?? null;
  if (!boothId) {
    root.append(card('kiosk-hero kiosk-hero--center', el('h1', 'kiosk-hero-title', 'Kiosk belum siap'), el('p', 'kiosk-hero-desc', 'Belum ada booth aktif. Minta bantuan petugas.')));
    return;
  }
  const booth = boothId;
  const faceBitmap = faceBitmaps();
  const progress = el('ol', 'kiosk-steps');
  progress.setAttribute('aria-label', 'Langkah');
  const timer = el('span', 'kiosk-timer');
  head.append(progress, timer);

  // In the app the studio opens on its wall of camera photos; a kiosk greets the party first.
  const home: Step = camera ? 'wall' : 'welcome';
  let step: Step = home;
  let error = '';
  let typed = '';
  let parties: Party[] = [];
  let samples: { id: string; at: number; blob: Blob; url: string }[] = [];
  let shown = 0;
  let areas: Render[] = [];
  let renderToken = 0;
  let viewing: Render | null = null;
  const picked = new Set<string>();
  /** Photos ticked on the wall, by shot id. */
  const selected = new Set<string>();
  let contact = '';
  let orderId: string | null = null;
  let qr = '';
  let reference = '';
  let stopWatching: (() => void) | null = null;
  let printed = 0;
  let printing = 0;
  /** True while OpenAI redraws the paid photos, before the first one prints. */
  let redrawing = false;
  let softcopy: string | null = null;

  // The booths run without payments for now, so every print is free and the Bayar step never shows.
  const price = () => 0;
  const chosen = () => areas.filter((render) => picked.has(render.preset.id));
  const due = () => (orderId ? amountDue(ops.order(orderId)) : chosen().length * price());

  // ---------- the session clock ----------
  let sessionEnds = 0;
  let doneTimer = 0;
  window.setInterval(() => {
    if (!sessionEnds) return void (timer.hidden = true);
    const left = Math.max(0, sessionEnds - Date.now());
    timer.hidden = false;
    timer.textContent = `${String(Math.floor(left / 60_000)).padStart(2, '0')}:${String(Math.floor((left % 60_000) / 1000)).padStart(2, '0')}`;
    // A QR waiting for payment or a print in progress keeps the session open.
    if (left === 0 && !(step === 'pay' && qr) && step !== 'making') restart();
  }, 500);

  function dropOrder(): void {
    stopWatching?.();
    stopWatching = null;
    if (orderId && ops.order(orderId).status === 'open' && amountDue(ops.order(orderId)) > 0) {
      try {
        ops.cancelOrder(orderId);
      } catch {
        // Part paid: the order stays open for staff to settle.
      }
    }
    orderId = null;
    qr = '';
    reference = '';
  }

  function clearAreas(): void {
    renderToken++;
    for (const render of areas) URL.revokeObjectURL(render.url);
    areas = [];
    viewing = null;
    picked.clear();
  }

  function restart(): void {
    dropOrder();
    clearTimeout(doneTimer);
    // Between parties is the safe moment for a long-running kiosk to start fresh.
    if (dueForReload()) return location.reload();
    clearAreas();
    selected.clear();
    typed = '';
    contact = '';
    softcopy = null;
    sessionEnds = 0;
    go(home);
  }

  function go(next: Step): void {
    step = next;
    error = '';
    if (next !== home && !sessionEnds) sessionEnds = Date.now() + SESSION_MS;
    draw();
    if (next === 'done') {
      celebrate(root);
      doneTimer = window.setTimeout(restart, DONE_MS);
    }
  }

  function fail(message: string): void {
    error = message;
    draw();
  }

  function button(label: string, className: string, run: () => unknown, iconName?: IconName): HTMLButtonElement {
    const element = el('button', `btn ${className}`, label);
    element.type = 'button';
    if (iconName) element.prepend(icon(iconName));
    // The button rests while its work runs, so a double tap asks for one QR or one print.
    element.addEventListener('click', async () => {
      if (element.disabled) return;
      element.disabled = true;
      try {
        await run();
      } catch (reason) {
        fail((reason as Error).message);
      } finally {
        element.disabled = false;
      }
    });
    return element;
  }

  function bar(...buttons: (HTMLElement | null)[]): HTMLElement {
    const row = el('div', 'kiosk-bar');
    for (const node of buttons) if (node) row.append(node);
    return row;
  }

  const banner = () => (error ? el('p', 'kiosk-error', error) : null);

  // ---------- the parties on the wall ----------
  /** Today's parties the queue camera photographed, newest first. */
  function loadParties(): void {
    if (camera) return;
    const today = new Date().toDateString();
    const byTicket = new Map<string, FaceRecord[]>();
    for (const face of ops.state.faces) {
      if (!face.ticketId || new Date(face.createdAt).toDateString() !== today) continue;
      byTicket.set(face.ticketId, [...(byTicket.get(face.ticketId) ?? []), face]);
    }
    const known = new Map(parties.map((entry) => [entry.ticket.id, entry]));
    parties = [...byTicket]
      .map(([ticketId, faces]) => {
        const ticket = ops.state.tickets.find((entry) => entry.id === ticketId);
        return ticket ? { ...known.get(ticketId), ticket, faces, at: Math.max(...faces.map((face) => face.createdAt)) } : null;
      })
      .filter((entry): entry is Party => entry !== null)
      .sort((a, b) => b.at - a.at)
      .slice(0, 12);
    void photographParties();
  }

  /** Each party's queue photo: everyone in it, in front of the queue camera's spot. */
  async function photographParties(): Promise<void> {
    for (const entry of parties) {
      if (entry.url) continue;
      const faces = await Promise.all(entry.faces.map(faceBitmap));
      const canvas = await renderPreset(QUEUE, faces, { brand: ops.state.branding.brandName || ops.account.business, accent: ops.state.branding.accent, ink: ops.state.branding.ink, date: new Date(entry.at) });
      entry.url = URL.createObjectURL(await canvasToBlob(canvas, 'image/jpeg', 0.85));
      if (step === 'wall') draw();
    }
  }

  /** The faces and the cut-out people in the photo being made. */
  let faces: readonly ImageBitmap[] = [];
  let cast: Placed[] = [];

  /** Brings every chosen photo into one new photo, the people spread evenly across it. */
  async function choose(loads: Load[]): Promise<void> {
    clearAreas();
    faces = [];
    cast = [];
    go('areas');
    const token = renderToken;
    try {
      const parts = await Promise.all(loads.map((load) => load()));
      if (token !== renderToken) return;
      faces = parts.flatMap((part) => part.faces);
      const people = parts.flatMap((part) => (part.person ? [part.person] : []));
      cast = people.map((image, index) => ({ image, x: (index + 1) / (people.length + 1) }));
    } catch (reason) {
      if (token === renderToken) fail((reason as Error).message);
      return;
    }
    await fillAreas();
  }

  /** Draws the spots again after someone moves, keeping the spot on screen and the ones ticked to print. */
  function restage(): void {
    const kept = [...picked];
    const shown = viewing?.preset.id;
    clearAreas();
    for (const id of kept) picked.add(id);
    draw();
    void fillAreas(shown);
  }

  const partyLoad = (entry: Party): Load => async () => ({ faces: await Promise.all(entry.faces.map(faceBitmap)) });

  // ---------- the studio camera ----------
  let sampling = false;
  /** Keeps a photo of whoever is in front of the camera now. Returns false when nobody is. */
  async function sample(): Promise<boolean> {
    if (!camera || sampling) return false;
    sampling = true;
    try {
      const photo = await camera.sample();
      if (!photo) return false;
      const blob = await canvasToBlob(photo, 'image/jpeg', 0.9);
      samples.unshift({ id: crypto.randomUUID(), at: Date.now(), blob, url: URL.createObjectURL(blob) });
      for (const dropped of samples.splice(SAMPLES_KEPT)) URL.revokeObjectURL(dropped.url);
      // The newest photo goes first, so the one being looked at moves down one place.
      if (step === 'wall') {
        if (shown) shown += 1;
        draw();
      }
      return true;
    } catch (reason) {
      console.warn('Studio camera sample skipped', reason);
      return false;
    } finally {
      sampling = false;
    }
  }

  if (camera) {
    window.setInterval(() => {
      // Only while the studio is on screen and nobody is busy choosing areas or paying.
      if (root.isConnected && !root.closest('[hidden]') && (step === 'welcome' || step === 'wall')) void sample();
    }, SAMPLE_MS);
  }

  async function photoOf(blob: Blob): Promise<HTMLCanvasElement> {
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
    bitmap.close();
    return canvas;
  }

  /** What the wall shows: the studio camera's photos, or the queue camera's parties. */
  function shots(): Shot[] {
    if (camera) return samples.map((entry) => ({ id: entry.id, at: entry.at, url: entry.url, load: async () => ({ faces: [], person: await camera.cutOut(await photoOf(entry.blob)) }) }));
    return parties.map((entry) => ({ id: entry.ticket.id, at: entry.at, url: entry.url, load: partyLoad(entry) }));
  }

  // ---------- 0. welcome ----------
  function welcomeStep(): HTMLElement[] {
    const headline = el('h1', 'kiosk-welcome-title', camera ? 'Kamera kami sudah memotret kalian. ' : 'Tadi kalian difoto di antrean. ');
    headline.append(el('span', 'kiosk-welcome-mark', 'Lihat jadinya!'));
    const badge = el('div', 'kiosk-welcome-badge');
    badge.append(el('span', '', 'Lihat dulu'), el('strong', '', 'gratis,'), el('strong', '', price() ? 'cetak kalau suka' : 'cetak juga gratis'));
    const text = el('div', 'kiosk-welcome-text');
    text.append(
      el('p', 'kiosk-welcome-kicker', 'Dusun Bambu · Photo Studio'),
      headline,
      el('p', 'kiosk-welcome-desc', `Kamera kami memotret saat kalian ${camera ? 'lewat' : 'mengantre'}, lalu menaruh kalian di sudut-sudut terbaik Dusun Bambu. Suka hasilnya? Cetak dan bawa pulang.`),
      bar(
        button('Cari foto kami', 'btn-gold btn-xl', () => {
          loadParties();
          shown = 0;
          go('wall');
        }, 'images'),
        camera ? null : button('Pakai nomor tiket', 'btn-glass btn-xl', () => go('ticket'), 'ticket'),
      ),
    );
    return [card('kiosk-welcome', text, badge)];
  }

  // ---------- ticket number, for a party that knows its ticket ----------
  function find(code: string): void {
    let ticket: Ticket;
    try {
      ticket = ops.findTicket(code);
    } catch {
      typed = '';
      return fail('Tiket tidak ditemukan. Cek nomornya, atau minta bantuan petugas.');
    }
    loadParties();
    const entry = parties.find((candidate) => candidate.ticket.id === ticket.id);
    if (!entry) {
      typed = '';
      return fail(`Kamera antrean belum memotret rombongan ${ticket.number}. Coba lagi sebentar, atau cari di dinding foto.`);
    }
    choose([partyLoad(entry)]);
  }

  function ticketStep(): HTMLElement[] {
    const display = el('p', `kiosk-typed${typed ? '' : ' is-empty'}`, typed || 'Nomor tiket');
    display.setAttribute('aria-live', 'polite');
    const letters = el('div', 'kiosk-letters');
    const keys = el('div', 'kiosk-keypad');
    const key = (label: string, run: () => void, className = '', into = keys) => {
      const element = el('button', `kiosk-key ${className}`, label);
      element.type = 'button';
      element.addEventListener('click', run);
      into.append(element);
    };
    const type = (char: string | null) => {
      typed = char === null ? typed.slice(0, -1) : (typed + char).slice(0, 8);
      error = '';
      draw();
    };
    for (const letter of prefixes(ops)) key(letter, () => type(letter), 'kiosk-key--letter', letters);
    for (const digit of ['1', '2', '3', '4', '5', '6', '7', '8', '9']) key(digit, () => type(digit));
    key('Hapus', () => type(null), 'kiosk-key--muted');
    key('0', () => type('0'));
    key('Cari', () => find(typed), 'kiosk-key--go');
    const heading = el('div');
    heading.append(el('h2', 'kiosk-big-title', 'Ketik nomor tiket kalian'), el('p', 'kiosk-desc', 'Nomornya tertulis di tiket antrean, misalnya A012.'));
    return [card('kiosk-card kiosk-pad kiosk-pad--solo', banner(), heading, display, letters.childElementCount ? letters : null, keys), bar(button('Kembali', 'btn-outline btn-xl', restart, 'chevron'))];
  }

  // ---------- 1. the wall of photos ----------
  function wallStep(): HTMLElement[] {
    const wallShots = shots();
    if (wallShots.length === 0) {
      const empty = camera
        ? card(
            'kiosk-hero kiosk-hero--center',
            mascot('/we/mounty.png', 'kiosk-mascot--wave'),
            el('h1', 'kiosk-hero-title', 'Belum ada yang terfoto'),
            el('p', 'kiosk-hero-desc', 'Kamera memotret setiap orang yang lewat. Berdiri di depan kamera sebentar, atau ambil foto sekarang.'),
            banner(),
            bar(button('Foto sekarang', 'btn-gold btn-xl', async () => {
              if (!(await sample())) fail('Tidak ada wajah terlihat. Lihat ke kamera lalu coba lagi.');
            }, 'camera')),
          )
        : card('kiosk-hero kiosk-hero--center', el('h1', 'kiosk-hero-title', 'Belum ada foto hari ini'), el('p', 'kiosk-hero-desc', 'Kamera antrean belum memotret rombongan mana pun. Coba lagi sebentar.'));
      // The in-app wall is the studio's first screen, so it has nothing to go back to.
      return camera ? [empty] : [empty, bar(button('Kembali', 'btn-outline btn-xl', restart))];
    }
    shown %= wallShots.length;
    const current = wallShots[shown];
    // Photos that rotated off the wall drop out of the selection.
    for (const id of selected) if (!wallShots.some((shot) => shot.id === id)) selected.delete(id);
    const ticked = wallShots.filter((shot) => selected.has(shot.id));
    const big = el('figure', 'kiosk-polaroid kiosk-polaroid--big');
    const bigImage = el('img');
    if (current.url) bigImage.src = current.url;
    bigImage.alt = `Foto ${clockOf(current.at)}`;
    const caption = el('figcaption', 'kiosk-polaroid-caption');
    caption.append(el('strong', '', ago(current.at)), el('span', '', `pukul ${clockOf(current.at)}`));
    big.append(bigImage, caption);
    const move = (by: number) => () => {
      shown = (shown + by + wallShots.length) % wallShots.length;
      draw();
    };
    const left = card(
      'kiosk-wall-pick',
      el('h2', 'kiosk-big-title', 'Yang mana foto kalian?'),
      el('p', 'kiosk-desc', camera ? `Kamera memotret orang yang lewat setiap 10 detik. Tandai sampai ${MOST_PEOPLE} foto, lalu kami gabungkan jadi satu foto baru.` : 'Foto dari antrean ada di dinding. Ketuk foto untuk melihatnya lebih besar.'),
      banner(),
      big,
      button(ticked.length > 1 ? `Gabungkan ${ticked.length} foto` : 'Ini kami!', 'btn-gold btn-xl btn-block', () => choose((ticked.length ? ticked : [current]).map((shot) => shot.load)), 'check'),
      bar(button('Sebelumnya', 'btn-outline btn-lg', move(-1)), button('Berikutnya', 'btn-outline btn-lg', move(1))),
    );
    const wall = el('div', 'kiosk-wall');
    wallShots.forEach((entry, index) => {
      const on = selected.has(entry.id);
      const tile = el('button', `kiosk-polaroid${index === shown ? ' is-current' : ''}${on ? ' is-picked' : ''}`);
      tile.type = 'button';
      if (camera) tile.setAttribute('aria-pressed', String(on));
      tile.style.setProperty('--tilt', `${((index * 37) % 7) - 3}deg`);
      const img = el('img');
      if (entry.url) img.src = entry.url;
      img.alt = `Foto ${clockOf(entry.at)}`;
      tile.append(img, el('span', 'kiosk-polaroid-caption', `${ago(entry.at)} · ${clockOf(entry.at)}`));
      if (on) {
        const mark = el('span', 'kiosk-polaroid-check');
        mark.append(icon('check'));
        tile.append(mark);
      }
      tile.addEventListener('click', () => {
        shown = index;
        // On the studio wall a tap ticks the photo; a second tap unticks it.
        if (camera) {
          if (on) selected.delete(entry.id);
          else if (selected.size >= MOST_PEOPLE) return fail(`Satu foto muat ${MOST_PEOPLE} orang. Hapus tanda di foto lain dulu.`);
          else selected.add(entry.id);
        }
        error = '';
        draw();
      });
      wall.append(tile);
    });
    return [card('kiosk-split kiosk-split--wall', left, wall)];
  }

  // ---------- 2. areas of Dusun Bambu ----------
  /** Fills every spot with the chosen faces and people. `show` picks the spot to view once it is drawn. */
  async function fillAreas(show?: string): Promise<void> {
    const token = renderToken;
    for await (const render of fillTemplates(ops, faces, cast)) {
      if (token !== renderToken) return URL.revokeObjectURL(render.url);
      areas.push(render);
      // The first spot starts ticked, so a new photo always has something to print.
      if (picked.size === 0) picked.add(render.preset.id);
      if (!viewing || render.preset.id === show) viewing = render;
      if (step === 'areas') draw();
    }
  }

  /** A slider per person, to move them left or right in the photo. */
  function positions(): HTMLElement | null {
    if (cast.length === 0) return null;
    const box = el('div', 'kiosk-cast');
    box.append(el('p', 'kiosk-field-label', cast.length > 1 ? 'Atur posisi tiap orang' : 'Atur posisi'));
    cast.forEach((member, index) => {
      const row = el('label', 'kiosk-cast-row');
      const face = el('canvas', 'kiosk-cast-face') as HTMLCanvasElement;
      face.width = 48;
      face.height = 64;
      const scale = Math.min(48 / member.image.width, 64 / member.image.height);
      face.getContext('2d')!.drawImage(member.image, (48 - member.image.width * scale) / 2, 0, member.image.width * scale, member.image.height * scale);
      const slider = el('input', 'kiosk-cast-slider') as HTMLInputElement;
      slider.type = 'range';
      slider.min = '5';
      slider.max = '95';
      slider.value = String(Math.round(member.x * 100));
      slider.setAttribute('aria-label', `Posisi orang ${index + 1}, kiri ke kanan`);
      // Redrawing every spot takes a moment, so it waits until the finger lets go.
      slider.addEventListener('change', () => {
        member.x = Number(slider.value) / 100;
        restage();
      });
      const ends = el('span', 'kiosk-cast-ends');
      ends.append(el('span', '', 'Kiri'), el('span', '', 'Kanan'));
      const track = el('span', 'kiosk-cast-track');
      track.append(slider, ends);
      row.append(face, track);
      box.append(row);
    });
    return box;
  }

  function areasStep(): HTMLElement[] {
    const preview = el('figure', 'kiosk-preview');
    if (viewing) {
      const img = el('img');
      img.src = viewing.url;
      img.alt = viewing.preset.name;
      preview.append(img, el('span', 'kiosk-watermark', 'Pratinjau'));
    } else preview.append(el('p', 'kiosk-desc', 'Menaruh kalian di sudut-sudut Dusun Bambu…'));
    const from = camera ? 'Foto asli dari kamera studio.' : 'Foto asli dari kamera antrean.';
    const note = el('p', 'kiosk-desc', `${from} ${price() ? 'Tanda PRATINJAU hilang setelah pembayaran.' : 'Tandai area yang ingin dicetak.'}`);
    const list = el('div', 'kiosk-areas');
    for (const render of areas) {
      const on = picked.has(render.preset.id);
      const tile = el('div', `kiosk-area${render === viewing ? ' is-viewing' : ''}`);
      const show = el('button', 'kiosk-area-show');
      show.type = 'button';
      const img = el('img');
      img.src = render.url;
      img.alt = render.preset.name;
      show.append(img);
      show.addEventListener('click', () => {
        viewing = render;
        draw();
      });
      const toggle = el('button', `kiosk-area-print${on ? ' is-on' : ''}`, 'Cetak');
      toggle.type = 'button';
      toggle.setAttribute('aria-pressed', String(on));
      if (on) toggle.prepend(icon('check'));
      toggle.addEventListener('click', () => {
        if (on) picked.delete(render.preset.id);
        else picked.add(render.preset.id);
        viewing = render;
        draw();
      });
      const foot = el('div', 'kiosk-area-foot');
      foot.append(el('span', 'kiosk-area-name', render.preset.name), toggle);
      tile.append(show, foot);
      list.append(tile);
    }
    const count = chosen().length;
    const total = el('div', 'kiosk-area-total');
    total.append(el('span', 'kiosk-desc', count ? `${count} foto dipilih` : 'Tandai minimal satu area'), el('strong', '', price() ? money(count * price()) : 'Gratis'));
    const next = button(price() ? 'Lanjut bayar' : 'Cetak sekarang', 'btn-gold btn-xl btn-block', () => (due() > 0 ? go('pay') : pay()), price() ? 'qr' : 'printer');
    next.disabled = count === 0;
    const side = card('kiosk-areas-side', el('h2', 'kiosk-big-title', 'Mau "main" ke mana?'), el('p', 'kiosk-desc', 'Ketuk area untuk melihat hasilnya, lalu tandai yang ingin dicetak.'), banner(), list, total, next);
    const main = card('kiosk-areas-main', preview, positions(), note, bar(button('Bukan kami', 'btn-outline btn-lg', () => go('wall'))));
    return [card('kiosk-split kiosk-split--areas', main, side)];
  }

  // ---------- 3. pay ----------
  async function order() {
    if (orderId) return ops.order(orderId);
    const created = await ops.attempt(() => ops.createOrder({
      lines: chosen().map((render) => ({ kind: 'preset' as const, refId: render.preset.id, label: `Foto latar · ${render.preset.name}`, unitPrice: price(), qty: 1 })),
      presetId: null,
      voucherCode: '',
      channel: 'booth',
      branchId: ops.branchOf(booth) ?? '',
      boothId: booth,
      customerEmail: contact.includes('@') ? contact : '',
    }));
    orderId = created.id;
    return created;
  }

  /** Free prints close the order at once; otherwise the QRIS callback settles it. */
  async function pay(): Promise<void> {
    if (qr) return;
    const current = await order();
    if (due() === 0 || current.status === 'paid') return make();
    const payment = await ops.chargeQris(orderId!);
    qr = payment.qrString ?? '';
    reference = payment.reference;
    error = '';
    stopWatching?.();
    stopWatching = ops.store.subscribe(() => {
      if (step === 'pay' && orderId && amountDue(ops.order(orderId)) === 0) {
        stopWatching?.();
        stopWatching = null;
        void make();
      }
    });
    draw();
  }

  function payStep(): HTMLElement[] {
    const thumbs = el('div', 'kiosk-pay-thumbs');
    for (const render of chosen()) {
      const img = el('img');
      img.src = render.url;
      img.alt = render.preset.name;
      thumbs.append(img);
    }
    const field = el('input', 'input kiosk-input');
    field.placeholder = '08xx xxxx xxxx atau email';
    field.value = contact;
    field.setAttribute('aria-label', 'WhatsApp atau email untuk softcopy');
    field.addEventListener('input', () => (contact = field.value.trim()));
    const lines = el('dl', 'kiosk-lines');
    lines.append(el('dt', '', `${chosen().length} foto + softcopy`), el('dd', '', money(chosen().length * price())));
    const left = card('kiosk-card', el('p', 'kiosk-kicker', 'Pesanan'), el('h2', 'kiosk-big-title', `${chosen().length} foto cetak`), thumbs, el('p', 'kiosk-field-label', 'WhatsApp atau email untuk softcopy'), field, lines);

    const right = el('section', 'kiosk-card kiosk-pay');
    right.append(el('p', 'kiosk-kicker', 'Ringkasan'));
    const total = el('div', 'kiosk-total');
    total.append(el('span', 'kiosk-kicker kiosk-kicker--ink', 'Total'), el('span', 'kiosk-total-value', money(due())));
    right.append(total);
    const problem = banner();
    if (problem) right.append(problem);
    if (qr) {
      const frame = el('div', 'kiosk-qris-frame');
      frame.append(payCode(qr, 300));
      right.append(frame, el('p', 'kiosk-desc', 'Pindai QRIS dengan m-banking atau e-wallet.'));
      const payment = ops.order(orderId!).payments.find((entry) => entry.reference === reference);
      if (payment) {
        const exact = qrExact(ops, payment, { bahasa: true });
        if (exact) right.append(exact);
        right.append(qrClock(ops, orderId!, payment.id, (status) => {
          if (status === 'paid') return;
          qr = '';
          reference = '';
          fail(status === 'expired' ? 'Waktu QR habis. Ketuk Bayar untuk QR baru.' : 'QR dibatalkan. Ketuk Bayar untuk QR baru.');
        }, (time) => `Berlaku ${time}`));
      }
      if (ops.gateway.simulated) right.append(button('Simulasi bayar (uji coba)', 'btn-ghost btn-lg', () => ops.gateway.simulatePaid!(reference)));
    } else if (methodAllowed(ops.payments, 'qris', 'booth')) {
      right.append(button(`Bayar ${money(due())} dengan QRIS`, 'btn-gold btn-xl btn-block', pay, 'qr'));
    } else {
      right.append(el('p', 'kiosk-desc', 'QRIS belum aktif di booth ini. Minta bantuan petugas.'));
    }
    const back = button('Pilih area lain', 'btn-outline btn-xl', () => {
      dropOrder();
      go('areas');
    });
    return [card('kiosk-split', left, right), bar(back)];
  }

  // ---------- 4. printing ----------
  async function make(): Promise<void> {
    if (step === 'making' || step === 'done') return;
    const renders = chosen();
    printed = 0;
    printing = renders.length;
    redrawing = true;
    go('making');
    for (const render of renders) areas[areas.indexOf(render)] = await finishWithAi(render);
    redrawing = false;
    draw();
    const number = orderId ? ops.order(orderId).number : '';
    let problem = '';
    const files = [];
    for (const render of chosen()) {
      const image = await canvasToBlob(render.canvas, 'image/jpeg', 0.92);
      files.push({ id: render.preset.id, kind: 'preset' as const, blob: image });
      // The device's gallery keeps a copy, so staff can reprint or share it later.
      await saveShot(image, 'preset', booth).catch((reason) => console.warn('Gallery copy skipped', reason));
      try {
        await ops.print(booth, image, ops.printSizeFor(booth), 1);
      } catch {
        problem = `Printer belum siap. Tunjukkan nomor pesanan ${number} ke petugas.`;
      }
      printed += 1;
      draw();
    }
    softcopy = await publishGallery(crypto.randomUUID().replaceAll('-', ''), ops.state.branding.brandName || ops.account.business, files, ops.state.settings.retentionDays);
    orderId = null;
    go('done');
    if (problem) fail(problem);
  }

  function printingCard(working: boolean): HTMLElement {
    const shots = el('div', 'kiosk-print-stack');
    for (const render of chosen().slice(0, 3)) {
      const photo = el('figure', 'kiosk-polaroid');
      const img = el('img');
      img.src = render.url;
      img.alt = render.preset.name;
      photo.append(img, el('span', 'kiosk-polaroid-caption', render.preset.name));
      shots.append(photo);
    }
    const count = printing || chosen().length;
    const meter = el('div', 'kiosk-meter');
    const fill = el('span');
    fill.style.width = `${Math.round(((working ? printed : count) / Math.max(1, count)) * 100)}%`;
    meter.append(fill);
    const text = el('div', 'kiosk-done-text');
    if (!working) text.append(mascot('/we/mounty-backpack.png', 'kiosk-mascot--done'));
    text.append(
      el('p', 'kiosk-kicker', redrawing ? 'AI sedang bekerja' : working ? 'Sedang mencetak' : 'Selesai'),
      el('h2', 'kiosk-big-title', redrawing ? 'Sebentar ya, AI lagi menempatkan kalian di foto.' : working ? `Yeay! ${count} foto kalian lagi dicetak.` : `${count} foto kalian sudah jadi!`),
      meter,
    );
    const problem = banner();
    if (problem) text.append(problem);
    if (!working && softcopy) {
      const soft = el('div', 'kiosk-softcopy');
      const words = el('div');
      words.append(el('strong', '', 'Softcopy foto kalian'), el('p', 'kiosk-desc', 'Pindai QR ini untuk mengunduh. Tautan berlaku sesuai masa simpan foto.'));
      soft.append(qrCanvas(softcopy, 120), words);
      text.append(soft);
    }
    if (!working) {
      text.append(
        el('p', 'kiosk-desc', 'Ambil cetakan di slot printer, ya. Jangan lupa tag @dusun_bambu saat posting momenmu.'),
        bar(
          button('Selesai', 'btn-primary btn-xl', restart, 'check'),
          button('Cari foto lain', 'btn-outline btn-xl', () => {
            clearTimeout(doneTimer);
            softcopy = null;
            loadParties();
            go('wall');
          }),
        ),
      );
    }
    return card('kiosk-split kiosk-split--done', shots, text);
  }

  function drawProgress(): void {
    progress.hidden = step === 'welcome' || step === 'ticket';
    // A free print has nothing to pay, so its steps skip Bayar.
    const steps = price() ? STEPS : STEPS.filter((entry) => entry.step !== 'pay');
    const at = steps.findIndex((entry) => entry.step === (step === 'making' ? 'done' : step));
    progress.replaceChildren();
    for (const [index, { label }] of steps.entries()) {
      const item = el('li', index < at ? 'is-done' : index === at ? 'is-active' : '');
      const mark = el('span', 'kiosk-step-mark');
      if (index < at) mark.append(icon('check'));
      else mark.textContent = String(index + 1);
      item.append(mark, el('span', 'kiosk-step-label', label));
      if (index === at) item.setAttribute('aria-current', 'step');
      progress.append(item);
    }
  }

  function draw(): void {
    const steps: Record<Step, () => HTMLElement[]> = {
      welcome: welcomeStep,
      ticket: ticketStep,
      wall: wallStep,
      areas: areasStep,
      pay: payStep,
      making: () => [printingCard(true)],
      done: () => [printingCard(false)],
    };
    drawProgress();
    root.classList.toggle('kiosk--welcome', step === 'welcome');
    root.replaceChildren(...steps[step]());
  }

  // New parties from the queue camera show up on the wall while it is open.
  ops.store.subscribe(() => {
    if (step === 'wall') loadParties();
  });
  draw();
}

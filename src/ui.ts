import { enter } from './motion';
import { openDialog } from './dialogs';
import { hydrateIcons, icon, type IconName } from './icons';

export type OpsView = 'setup' | 'usage' | 'layouts' | 'backdrops' | 'ai' | 'account' | 'cameras' | 'faces' | 'cctvFaces' | 'price' | 'inbox' | 'roles' | 'signins' | 'history' | 'pos' | 'queue' | 'sales' | 'payments' | 'reports' | 'vouchers' | 'frames' | 'branding' | 'devices' | 'help' | 'staff' | 'settings';
export type View = 'dashboard' | 'photobooth' | 'gallery' | 'sites' | 'session' | 'presets' | 'gate' | OpsView;

/** Views that show the camera stage. */
export const CAMERA_VIEWS: readonly View[] = ['photobooth', 'session', 'gate'];

/** Business pages, drawn by src/ops/ui into one container. */
export const OPS_VIEWS: readonly OpsView[] = ['setup', 'usage', 'layouts', 'backdrops', 'ai', 'account', 'cameras', 'faces', 'cctvFaces', 'price', 'inbox', 'roles', 'signins', 'history', 'pos', 'queue', 'sales', 'payments', 'reports', 'vouchers', 'frames', 'branding', 'devices', 'help', 'staff', 'settings'];
export const isOpsView = (view: View): view is OpsView => (OPS_VIEWS as readonly string[]).includes(view);
export type StatusKind = 'info' | 'warn' | 'error' | 'ok';

export interface UiHandlers {
  onHandControl(): void;
  onView(view: View): void;
  /** The round accent button in the rail and the bottom bar. */
  onCapture(): void;
  onRetry(): void;
}

export interface UiApi {
  /** Hides menu entries for pages the current person may not open. */
  setAllowed(check: (view: View) => boolean): void;
  setStatus(text: string, kind?: StatusKind, retry?: boolean): void;
  setView(view: View): void;
  setGalleryCount(count: number): void;
  setHandControl(on: boolean): void;
}

/** Wires a row of pill buttons so exactly one carries `is-active`, and reports the pick. */
export function segmented(container: HTMLElement, onPick: (button: HTMLButtonElement) => void): void {
  container.addEventListener('click', (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button');
    if (!button || !container.contains(button)) return;
    for (const other of container.querySelectorAll('button')) other.classList.toggle('is-active', other === button);
    onPick(button);
  });
}

const VIEWS: Record<View, { kicker: string; title: string; capture: string }> = {
  dashboard: { kicker: 'Ringkasan', title: 'Dashboard', capture: 'Buka kamera' },
  photobooth: { kicker: 'Foto dengan timer', title: 'Photobooth', capture: 'Mulai photobooth' },
  gallery: { kicker: 'Tersimpan di perangkat ini', title: 'Galeri', capture: 'Buka kamera' },
  sites: { kicker: 'Lokasi dan booth yang berjalan', title: 'Booth', capture: 'Buka kamera' },
  session: { kicker: 'Sesi pelanggan', title: 'Booth', capture: 'Buka kamera' },
  presets: { kicker: 'Foto dari kamera, di latar Dusun Bambu', title: 'Generated Photos', capture: 'Buka kamera' },
  gate: { kicker: 'Pindai tiket, foto rombongan', title: 'Gerbang', capture: 'Buka kamera' },
  setup: { kicker: 'Sebelum pelanggan datang', title: 'Panduan setup', capture: 'Buka kamera' },
  usage: { kicker: 'Layout, latar dan Edit AI yang dipilih tamu', title: 'Laporan foto', capture: 'Buka kamera' },
  layouts: { kicker: 'Apa yang tampil di photobooth', title: 'Konten booth', capture: 'Buka kamera' },
  backdrops: { kicker: 'Apa yang tampil di photobooth', title: 'Konten booth', capture: 'Buka kamera' },
  ai: { kicker: 'Apa yang tampil di photobooth', title: 'Konten booth', capture: 'Buka kamera' },
  account: { kicker: 'Login Anda sendiri', title: 'Akun saya', capture: 'Buka kamera' },
  cameras: { kicker: 'Kamera photobooth dan CCTV untuk AI', title: 'Kamera', capture: 'Buka kamera' },
  faces: { kicker: 'Siapa saja yang datang', title: 'Wajah', capture: 'Buka kamera' },
  inbox: { kicker: 'Panggilan petugas dan peringatan', title: 'Notifikasi', capture: 'Buka kamera' },
  price: { kicker: 'Satu foto 4R', title: 'Harga', capture: 'Buka kamera' },
  cctvFaces: { kicker: 'Wajah untuk Photobooth AI', title: 'Data wajah CCTV', capture: 'Buka kamera' },
  pos: { kicker: 'Penjualan', title: 'Kasir', capture: 'Buka kamera' },
  queue: { kicker: 'Pelanggan menunggu', title: 'Antrean', capture: 'Buka kamera' },
  sales: { kicker: 'Setiap rupiah', title: 'Transaksi', capture: 'Buka kamera' },
  payments: { kicker: 'Metode, biaya dan gateway', title: 'Pembayaran', capture: 'Buka kamera' },
  reports: { kicker: 'Penjualan, kasir, jam ramai dan tutup hari', title: 'Laporan', capture: 'Buka kamera' },
  vouchers: { kicker: 'Kode dan acara', title: 'Voucher', capture: 'Buka kamera' },
  frames: { kicker: 'Template cetak', title: 'Bingkai', capture: 'Buka kamera' },
  branding: { kicker: 'Layar booth dan galeri', title: 'Merek', capture: 'Buka kamera' },
  devices: { kicker: 'Kamera, printer dan peringatan', title: 'Perangkat', capture: 'Buka kamera' },
  help: { kicker: 'Tamu yang minta petugas', title: 'Bantuan', capture: 'Buka kamera' },
  staff: { kicker: 'Akses · siapa yang bisa masuk', title: 'Pengguna', capture: 'Buka kamera' },
  roles: { kicker: 'Akses · apa yang boleh tiap peran', title: 'Peran', capture: 'Buka kamera' },
  signins: { kicker: 'Akses · siapa yang masuk dan kapan', title: 'Log masuk', capture: 'Buka kamera' },
  history: { kicker: 'Semua perubahan', title: 'Riwayat aktivitas', capture: 'Buka kamera' },
  settings: { kicker: 'Harga dan aturan main', title: 'Harga dan aturan', capture: 'Buka kamera' },
};

/** Every page in the More sheet, grouped, with the icon its row shows. */
// The admin shows these pages for now: sales, reports, help calls, devices, the photos, the CCTV faces and the
// logins. The other pages still open by their address; they come back to the menu when needed.
const MENU: { group: string; items: [View, string, IconName][] }[] = [
  {
    group: 'Operasional',
    items: [
      // The first page after sign-in: the printers and the USB DSLR as the booth computer reads them,
      // then the photos over time.
      ['dashboard', 'Dashboard', 'dashboard'],
      // Every order, as Photobooth Biasa or Photobooth AI, with its payments and refunds.
      ['sales', 'Transaksi', 'receipt'],
      // Taps against payments, the softcopy pages and the sales reports.
      ['reports', 'Laporan', 'chart'],
      // Guests at a booth asking for staff.
      ['help', 'Panggilan petugas', 'headset'],
      // The booths, printers and cameras: their state and setup.
      ['devices', 'Status & config alat', 'printer'],
      // The camera each booth photographs with: Canon, Fujifilm, a webcam or a stream.
      ['cameras', 'Kamera', 'camera'],
      // The one price per photo.
      ['price', 'Harga', 'receipt'],
    ],
  },
  {
    group: 'Foto',
    items: [
      // Every sheet the booths made, Photobooth AI results included.
      ['gallery', 'Galeri hasil foto', 'images'],
      // The faces the venue cameras caught for Photobooth AI, deleted per day.
      ['cctvFaces', 'Data wajah CCTV', 'trash'],
    ],
  },
  {
    group: 'Akun',
    items: [
      // Other people's logins: add, change password, remove.
      ['staff', 'Pengguna', 'users'],
    ],
  },
];

/** The pages on the rail, above the groups. */
const TOP: [View, string, IconName][] = [];

/** Pages that sit as tabs under one rail item, so the rail lights that item for them. */
const RAIL_PARENT: Partial<Record<View, View>> = { backdrops: 'layouts', ai: 'layouts' };

const RAIL_KEY = 'rail-expanded';
const RAIL_GROUPS_KEY = 'rail-closed-groups';

/**
 * The rail: Dashboard, then each menu group under its heading. Expanded, a heading folds its
 * group away; collapsed to icons, headings become thin dividers and every page stays one tap away.
 */
function buildRail(nav: HTMLElement): void {
  const closed = new Set<string>(JSON.parse(readStored(RAIL_GROUPS_KEY) ?? '[]'));
  const item = (view: View, label: string, iconName: IconName) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'rail-item';
    button.dataset.view = view;
    button.title = label;
    const text = document.createElement('span');
    text.className = 'rail-label';
    text.textContent = label;
    button.append(icon(iconName), text);
    if (view === 'gallery') {
      const badge = document.createElement('span');
      badge.className = 'rail-badge';
      badge.dataset.galleryCount = '';
      badge.hidden = true;
      button.append(badge);
    }
    return button;
  };
  for (const [view, label, iconName] of TOP) nav.append(item(view, label, iconName));
  for (const { group, items } of MENU) {
    const section = document.createElement('div');
    section.className = 'rail-group';
    section.classList.toggle('is-closed', closed.has(group));
    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'rail-group-head';
    head.setAttribute('aria-expanded', String(!closed.has(group)));
    const name = document.createElement('span');
    name.textContent = group;
    head.append(name, icon('chevron'));
    head.addEventListener('click', () => {
      const close = !section.classList.contains('is-closed');
      section.classList.toggle('is-closed', close);
      head.setAttribute('aria-expanded', String(!close));
      if (close) closed.add(group);
      else closed.delete(group);
      writeStored(RAIL_GROUPS_KEY, JSON.stringify([...closed]));
    });
    const list = document.createElement('div');
    list.className = 'rail-group-items';
    list.append(...items.map(([view, label, iconName]) => item(view, label, iconName)));
    section.append(head, list);
    nav.append(section);
  }
}

/** A per-device preference. Storage can be refused, and then the setting is forgotten on reload. */
export function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStored(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Kept in memory for this visit only.
  }
}

export function mountUi(root: HTMLElement, handlers: UiHandlers): UiApi {
  hydrateIcons(root);
  const $ = <T extends Element>(selector: string) => root.querySelector<T>(selector)!;

  const status = $<HTMLElement>('#status');
  const retry = $<HTMLButtonElement>('#retry');
  const rail = $<HTMLElement>('#rail');
  const railToggle = $<HTMLButtonElement>('#railToggle');
  const captureButtons = [$<HTMLButtonElement>('#railCapture'), $<HTMLButtonElement>('#barCapture')];
  buildRail($<HTMLElement>('#railNav'));
  const navButtons = [...root.querySelectorAll<HTMLButtonElement>('[data-view]')];
  const countBadges = [...root.querySelectorAll<HTMLElement>('[data-gallery-count]')];

  retry.addEventListener('click', handlers.onRetry);
  const handToggle = $<HTMLButtonElement>('#handToggle');
  handToggle.addEventListener('click', handlers.onHandControl);
  for (const button of captureButtons) button.addEventListener('click', handlers.onCapture);
  for (const button of navButtons) {
    button.addEventListener('click', () => handlers.onView(button.dataset.view as View));
  }

  // The rail and the phone bar hold the busiest pages; More opens a sheet with the rest, leaving out
  // whatever the visible bar already shows.
  // The phone bar has no More button while the menu holds the photobooth alone.
  const moreButtons = [...root.querySelectorAll<HTMLButtonElement>('#barMore')];
  /** Pages the person on this device may open; the menus hide the rest. */
  let allowed: (view: View) => boolean = () => true;
  const openMore = () => {
    const onBar = new Set(navButtons.filter((button) => button.offsetParent !== null).map((button) => button.dataset.view));
    const body = MENU.flatMap(({ group, items }) => {
      const rows = items
        .filter(([view]) => !onBar.has(view) && allowed(view))
        .map(([view, label, iconName]) => {
          const row = document.createElement('button');
          row.type = 'button';
          row.className = 'pick-row';
          row.dataset.close = '';
          row.dataset.page = view;
          const tile = document.createElement('span');
          tile.className = 'tile tile--soft';
          tile.append(icon(iconName));
          const name = document.createElement('span');
          name.className = 'pick-name pick-text';
          name.textContent = label;
          row.append(tile, name, icon('chevron'));
          row.addEventListener('click', () => handlers.onView(view));
          return row;
        });
      if (rows.length === 0) return [];
      const section = document.createElement('div');
      section.className = 'pick-group';
      const heading = document.createElement('p');
      heading.className = 'kicker';
      heading.textContent = group;
      section.append(heading, ...rows);
      return [section];
    });
    // data-close on each row shuts the sheet after the view switches.
    openDialog({ title: 'Lainnya', body, footer: [] });
  };
  for (const button of moreButtons) button.addEventListener('click', openMore);
  const onMore = (view: View) => !navButtons.some((button) => button.dataset.view === view && button.getClientRects().length > 0);

  const setRailExpanded = (expanded: boolean) => {
    rail.classList.toggle('is-expanded', expanded);
    railToggle.setAttribute('aria-label', expanded ? 'Ciutkan menu' : 'Bentangkan menu');
    writeStored(RAIL_KEY, expanded ? '1' : '0');
  };
  // Expanded until someone collapses it: with every page in the rail, labels and headings matter.
  setRailExpanded(readStored(RAIL_KEY) !== '0');
  railToggle.addEventListener('click', () => setRailExpanded(!rail.classList.contains('is-expanded')));

  return {
    setAllowed(check) {
      allowed = check;
      for (const button of navButtons) button.hidden = !check(button.dataset.view as View);
      // A group with nothing this person may open leaves the rail too.
      for (const group of rail.querySelectorAll<HTMLElement>('.rail-group')) group.hidden = ![...group.querySelectorAll<HTMLButtonElement>('.rail-item')].some((button) => !button.hidden);
    },
    setStatus(text, kind = 'info', showRetry = false) {
      status.textContent = text;
      // The bar shows one line; the whole message stays readable on hover.
      status.title = text;
      status.dataset.kind = kind;
      retry.hidden = !showRetry;
    },
    setView(view) {
      const moved = $<HTMLElement>('.shell').dataset.view !== view;
      const railView = RAIL_PARENT[view] ?? view;
      for (const button of navButtons) button.dataset.active = String(button.dataset.view === railView);
      // The open page's group unfolds, so the rail always shows where you are.
      const current = navButtons.find((button) => button.dataset.view === railView)?.closest('.rail-group');
      if (current?.classList.contains('is-closed')) {
        current.classList.remove('is-closed');
        current.querySelector('.rail-group-head')?.setAttribute('aria-expanded', 'true');
      }
      for (const button of moreButtons) button.dataset.active = String(onMore(view));
      // Pages with their own look, such as the photobooth's forest green, style from this.
      $<HTMLElement>('.shell').dataset.view = view;
      $<HTMLElement>('#viewKicker').textContent = VIEWS[view].kicker;
      $<HTMLElement>('#viewTitle').textContent = VIEWS[view].title;
      const camera = CAMERA_VIEWS.includes(view);
      $<HTMLElement>('#stageView').hidden = !camera;
      // Camera status and hand control mean nothing on a page without the camera.
      $<HTMLElement>('.status-row').hidden = !camera;
      $<HTMLElement>('#handToggle').hidden = !camera;
      $<HTMLElement>('#cameraPick').hidden = !camera;
      $<HTMLElement>('#studioLink').hidden = view !== 'photobooth';
      $<HTMLElement>('#galleryView').hidden = view !== 'gallery';
      $<HTMLElement>('#sitesView').hidden = view !== 'sites';
      $<HTMLElement>('#dashboardView').hidden = view !== 'dashboard';
      $<HTMLElement>('#opsView').hidden = !isOpsView(view);
      $<HTMLElement>('#sessionPanel').hidden = view !== 'session';
      $<HTMLElement>('#presetPanel').hidden = true;
      $<HTMLElement>('#studioView').hidden = view !== 'presets';
      $<HTMLElement>('#gatePanel').hidden = view !== 'gate';
      $<HTMLElement>('#boothPanel').hidden = view !== 'photobooth';
      if (moved && view === 'dashboard') enter($('#dashboardView').children, { y: 16 });
      else if (moved && isOpsView(view)) enter([$('#opsView')], { y: 16 });
      for (const button of captureButtons) {
        button.setAttribute('aria-label', VIEWS[view].capture);
        button.title = VIEWS[view].capture;
      }
    },
    setHandControl(on) {
      handToggle.setAttribute('aria-pressed', String(on));
      $<HTMLElement>('#handHint').hidden = !on;
    },
    setGalleryCount(count) {
      for (const badge of countBadges) {
        badge.textContent = String(count);
        badge.hidden = count === 0;
      }
    },
  };
}

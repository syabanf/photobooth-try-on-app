// The gallery page: every saved snapshot and photobooth sheet, newest first.

import { formDialog } from './dialogs';
import { SHOT_LABELS, deleteShot, deleteShotsBefore, isMotion, listShots, type Shot, type ShotKind } from './gallery';
import { icon, iconButton } from './icons';
import { downloadBlob } from './render/overlay';
import { dayStarts } from './dashboard-stats';
import type { UsageKind } from './usage-stats';

export interface GalleryHandlers {
  onNewBooth(): void;
  onCount(count: number): void;
  onShare(shot: Shot): void;
  /** "Kiosk 1 · Grand Indonesia" for the point a shot came from, or null. */
  pointLabel(id: string | null | undefined): string | null;
  /** The name of a layout, backdrop or Edit AI place a sheet recorded. */
  choiceLabel(report: UsageKind, id: string): string;
}

export interface GalleryView {
  refresh(): Promise<void>;
  /** Shows only the shots behind a number on the dashboard; null shows them all. */
  show(filter: GalleryFilter | null): Promise<void>;
}

/** The shots behind a dashboard number. Every field narrows; none means all. */
export interface GalleryFilter {
  /** What the chip says, such as "Booth Saung, 7 hari terakhir". */
  label: string;
  /** Times in milliseconds: from inclusive, to exclusive. */
  from?: number;
  to?: number;
  pointIds?: string[];
  kinds?: ShotKind[];
  layouts?: string[];
  backgrounds?: string[];
  aiPlaces?: string[];
}

/** Sent on window with a GalleryFilter: a report row asks for the gallery to open on its sheets. */
export const OPEN_SHOTS_EVENT = 'vto:open-shots';

const keeps = (shot: Shot, filter: GalleryFilter) =>
  (filter.from === undefined || shot.createdAt >= filter.from) &&
  (filter.to === undefined || shot.createdAt < filter.to) &&
  (!filter.pointIds || filter.pointIds.includes(shot.pointId ?? '')) &&
  (!filter.kinds || filter.kinds.includes(shot.kind)) &&
  (!filter.layouts || filter.layouts.includes(shot.layout ?? '')) &&
  (!filter.backgrounds || filter.backgrounds.includes(shot.background ?? '')) &&
  (!filter.aiPlaces || filter.aiPlaces.includes(shot.aiPlace ?? ''));

/** Sheets saved before the layout master keep their old names. */
const OLD_LAYOUTS: Record<string, string> = { strip: 'Strip', grid: 'Grid', single: 'Tunggal' };

function describe(shot: Shot): string {
  if ((shot.kind !== 'photobooth' && shot.kind !== 'ai') || !shot.layout) return SHOT_LABELS[shot.kind];
  return `${SHOT_LABELS[shot.kind]} · ${OLD_LAYOUTS[shot.layout] ?? `Layout ${shot.layout}`}`;
}

export function extensionOf(blob: Blob): string {
  return { 'image/gif': 'gif', 'image/jpeg': 'jpg', 'video/mp4': 'mp4' }[blob.type.split(';')[0]] ?? (blob.type.startsWith('video/') ? 'webm' : 'png');
}

/** An image, or a muted looping clip for videos, live photos and BTS recordings. */
export function shotMedia(shot: Shot, url: string): HTMLElement {
  if (isMotion(shot)) {
    const video = document.createElement('video');
    video.src = url;
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.autoplay = true;
    video.setAttribute('aria-label', describe(shot));
    return video;
  }
  const img = document.createElement('img');
  img.src = url;
  img.alt = describe(shot);
  img.loading = 'lazy';
  return img;
}

/** The gallery's own dropdowns, each '' for everything. */
interface Picks {
  period: string;
  kind: string;
  point: string;
  layout: string;
  background: string;
  aiPlace: string;
}
const NO_PICKS: Picks = { period: '', kind: '', point: '', layout: '', background: '', aiPlace: '' };
const PERIODS: [string, string][] = [['', 'Semua waktu'], ['1', 'Hari ini'], ['7', '7 hari terakhir'], ['30', '30 hari terakhir'], ['90', '90 hari terakhir']];

/** What each dropdown reads from a shot. */
const FIELDS: { key: Exclude<keyof Picks, 'period'>; all: string; read: (shot: Shot) => string | null | undefined }[] = [
  { key: 'kind', all: 'Semua jenis', read: (shot) => shot.kind },
  { key: 'point', all: 'Semua booth', read: (shot) => shot.pointId },
  { key: 'layout', all: 'Semua layout', read: (shot) => shot.layout },
  { key: 'background', all: 'Semua latar', read: (shot) => shot.background },
  { key: 'aiPlace', all: 'Semua preset AI', read: (shot) => shot.aiPlace },
];

export function mountGalleryView(handlers: GalleryHandlers): GalleryView {
  const grid = document.querySelector<HTMLElement>('#galleryGrid')!;
  const meta = document.querySelector<HTMLElement>('#galleryMeta')!;
  document.querySelector<HTMLButtonElement>('#galleryNewBooth')!.addEventListener('click', handlers.onNewBooth);
  document.querySelector<HTMLButtonElement>('#galleryClear')!.addEventListener('click', clearDialog);
  let urls: string[] = [];
  let filter: GalleryFilter | null = null;
  let picks: Picks = { ...NO_PICKS };
  const tools = document.createElement('div');
  tools.className = 'table-tools gallery-tools';
  grid.before(tools);

  const nameOf = (key: keyof Picks, value: string): string => {
    if (key === 'kind') return SHOT_LABELS[value as ShotKind] ?? value;
    if (key === 'point') return handlers.pointLabel(value) ?? 'Booth terhapus';
    return OLD_LAYOUTS[value] ?? handlers.choiceLabel(key === 'aiPlace' ? 'ai' : (key as 'layout' | 'background'), value);
  };

  /** Redraws the dropdowns from the saved shots, so each offers only values that exist. */
  function drawTools(all: Shot[], shown: number, total: number): void {
    const controls: HTMLElement[] = [];
    const dropdown = (label: string, options: [string, string][], key: keyof Picks) => {
      const select = document.createElement('select');
      select.className = 'input select table-pick';
      select.setAttribute('aria-label', label);
      for (const [value, text] of options) select.add(new Option(text, value, false, value === picks[key]));
      select.addEventListener('change', () => {
        picks = { ...picks, [key]: select.value };
        void view.refresh();
      });
      controls.push(select);
    };
    dropdown('Periode', PERIODS, 'period');
    for (const field of FIELDS) {
      const values = [...new Set(all.map(field.read).filter((value): value is string => !!value))];
      if (!values.includes(picks[field.key])) picks[field.key] = '';
      if (values.length < 2) continue;
      const options = values.map((value): [string, string] => [value, nameOf(field.key, value)]).sort((a, b) => a[1].localeCompare(b[1], 'id'));
      dropdown(field.all.replace('Semua ', ''), [['', field.all], ...options], field.key);
    }
    const count = document.createElement('span');
    count.className = 'table-count';
    count.textContent = shown < total ? `${shown.toLocaleString('id-ID')} dari ${total.toLocaleString('id-ID')} foto` : `${total.toLocaleString('id-ID')} foto`;
    controls.push(count);
    if (Object.values(picks).some(Boolean)) {
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'btn btn-ghost btn-sm';
      clear.textContent = 'Hapus saringan';
      clear.addEventListener('click', () => {
        picks = { ...NO_PICKS };
        void view.refresh();
      });
      controls.push(clear);
    }
    tools.replaceChildren(...controls);
    tools.hidden = all.length === 0;
  }

  const picked = (shot: Shot, since: number | null) =>
    (since === null || shot.createdAt >= since) && FIELDS.every((field) => !picks[field.key] || field.read(shot) === picks[field.key]);

  function emptyState(): HTMLElement {
    const empty = document.createElement('div');
    empty.className = 'empty';
    const tile = document.createElement('span');
    tile.className = 'empty-icon';
    tile.append(icon('images'));
    const title = document.createElement('p');
    title.className = 'empty-title';
    title.textContent = 'Belum ada yang tersimpan';
    const desc = document.createElement('p');
    desc.className = 'empty-desc';
    desc.textContent = 'Lembar photobooth dan foto dari Generated Photos muncul di sini.';
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'btn btn-outline btn-sm';
    action.textContent = 'Buka photobooth';
    action.addEventListener('click', handlers.onNewBooth);
    empty.append(tile, title, desc, action);
    return empty;
  }

  function card(shot: Shot): HTMLElement {
    const url = URL.createObjectURL(shot.blob);
    urls.push(url);

    const article = document.createElement('article');
    article.className = 'shot';
    const frame = document.createElement('div');
    frame.className = 'shot-image';
    frame.append(shotMedia(shot, url));

    const when = document.createElement('div');
    when.className = 'shot-when';
    const kind = document.createElement('span');
    kind.className = 'shot-kind';
    kind.textContent = describe(shot);
    const date = document.createElement('span');
    date.className = 'shot-date';
    const point = handlers.pointLabel(shot.pointId);
    const stamp = new Date(shot.createdAt).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
    date.textContent = point ? `${stamp} · ${point}` : stamp;
    when.append(kind, date);

    const share = iconButton('share', 'Bagikan');
    share.addEventListener('click', () => handlers.onShare(shot));
    // The social sizes are laid out from a still, so clips download as they are.
    share.hidden = isMotion(shot);

    const download = iconButton('download', 'Unduh');
    download.addEventListener('click', () => downloadBlob(shot.blob, `${shot.kind}-${shot.createdAt}.${extensionOf(shot.blob)}`));

    // Two taps to delete: the first arms the button, the second removes the shot.
    const remove = iconButton('trash', 'Hapus');
    let armTimer = 0;
    const disarm = () => {
      remove.className = 'btn btn-ghost btn-icon';
      remove.replaceChildren(icon('trash'));
    };
    remove.addEventListener('click', async () => {
      if (!remove.classList.contains('btn-armed')) {
        remove.className = 'btn btn-sm btn-armed';
        remove.replaceChildren('Hapus?');
        armTimer = window.setTimeout(disarm, 3000);
        return;
      }
      clearTimeout(armTimer);
      await deleteShot(shot.id);
      await view.refresh();
    });

    const actions = document.createElement('div');
    actions.className = 'shot-actions';
    actions.append(share, download, remove);

    const footer = document.createElement('div');
    footer.className = 'shot-meta';
    footer.append(when, actions);
    article.append(frame, footer);
    return article;
  }

  /**
   * Hapus foto: guests' photos on this device and their softcopy pages on the booth server, all of
   * them or those older than a few days, so the disk does not fill up. Sales records stay.
   */
  function clearDialog(): void {
    formDialog({
      title: 'Hapus foto tamu',
      description: 'Menghapus foto di galeri ini dan halaman softcopy di server booth. QR yang sudah dibagikan ikut mati. Transaksi tetap tercatat. Foto yang dihapus tidak bisa dikembalikan.',
      submitLabel: 'Hapus',
      fields: [
        {
          name: 'days',
          label: 'Foto yang dihapus',
          value: '7',
          options: [
            { value: '7', label: 'Lebih lama dari 7 hari' },
            { value: '30', label: 'Lebih lama dari 30 hari' },
            { value: '1', label: 'Lebih lama dari 1 hari' },
            { value: '0', label: 'Semua foto' },
          ],
        },
      ],
      async submit(values) {
        const days = Number(values.days);
        const response = await fetch(`/api/gallery-clear?days=${days}`, { method: 'DELETE' });
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        if (!response.ok) throw new Error(body.error ?? `Server menjawab ${response.status}.`);
        await deleteShotsBefore(days ? Date.now() - days * 86_400_000 : Infinity);
        await view.refresh();
      },
    });
  }

  const view: GalleryView = {
    async refresh() {
      const all = await listShots();
      const drilled = filter ? all.filter((shot) => keeps(shot, filter!)) : all;
      const since = picks.period ? dayStarts(Number(picks.period), Date.now())[0] : null;
      const shots = drilled.filter((shot) => picked(shot, since));
      drawTools(drilled, shots.length, drilled.length);
      const narrowed = !!filter || Object.values(picks).some(Boolean);
      for (const url of urls) URL.revokeObjectURL(url);
      urls = [];
      const sheets = shots.filter((s) => s.kind === 'photobooth').length;
      meta.textContent =
        shots.length === 0 ? (narrowed ? 'Tidak ada foto yang cocok.' : 'Hanya tersimpan di perangkat ini.') : `${shots.length} ${narrowed ? `dari ${all.length} ` : ''}tersimpan · ${sheets} lembar photobooth`;
      if (filter) {
        const chip = document.createElement('span');
        chip.className = 'drill-chip';
        const text = document.createElement('span');
        text.textContent = `Disaring: ${filter.label}`;
        const clear = iconButton('close', 'Tampilkan semua foto');
        clear.addEventListener('click', () => void view.show(null));
        chip.append(text, clear);
        meta.append(' ', chip);
      }
      grid.replaceChildren(...(shots.length ? shots.map(card) : narrowed ? [] : [emptyState()]));
      handlers.onCount(all.length);
    },
    show(next) {
      filter = next;
      // A number from Beranda or Laporan says exactly what to show, so the dropdowns start clear.
      if (next) picks = { ...NO_PICKS };
      return view.refresh();
    },
  };
  return view;
}

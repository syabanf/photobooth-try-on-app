// The gallery page: every saved snapshot and photobooth sheet, newest first.

import { SHOT_LABELS, deleteShot, isMotion, listShots, type Shot, type ShotKind } from './gallery';
import { icon, iconButton } from './icons';
import { downloadBlob } from './render/overlay';

export interface GalleryHandlers {
  onNewBooth(): void;
  onCount(count: number): void;
  onShare(shot: Shot): void;
  /** "Kiosk 1 · Grand Indonesia" for the point a shot came from, or null. */
  pointLabel(id: string | null | undefined): string | null;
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
}

const keeps = (shot: Shot, filter: GalleryFilter) =>
  (filter.from === undefined || shot.createdAt >= filter.from) &&
  (filter.to === undefined || shot.createdAt < filter.to) &&
  (!filter.pointIds || filter.pointIds.includes(shot.pointId ?? '')) &&
  (!filter.kinds || filter.kinds.includes(shot.kind));

/** Sheets saved before the layout master keep their old names. */
const OLD_LAYOUTS: Record<string, string> = { strip: 'Strip', grid: 'Grid', single: 'Tunggal' };

function describe(shot: Shot): string {
  if (shot.kind !== 'photobooth' || !shot.layout) return SHOT_LABELS[shot.kind];
  return `Photobooth · ${OLD_LAYOUTS[shot.layout] ?? `Layout ${shot.layout}`}`;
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

export function mountGalleryView(handlers: GalleryHandlers): GalleryView {
  const grid = document.querySelector<HTMLElement>('#galleryGrid')!;
  const meta = document.querySelector<HTMLElement>('#galleryMeta')!;
  document.querySelector<HTMLButtonElement>('#galleryNewBooth')!.addEventListener('click', handlers.onNewBooth);
  let urls: string[] = [];
  let filter: GalleryFilter | null = null;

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

  const view: GalleryView = {
    async refresh() {
      const all = await listShots();
      const shots = filter ? all.filter((shot) => keeps(shot, filter!)) : all;
      for (const url of urls) URL.revokeObjectURL(url);
      urls = [];
      const sheets = shots.filter((s) => s.kind === 'photobooth').length;
      meta.textContent =
        shots.length === 0 ? (filter ? 'Tidak ada foto yang cocok.' : 'Hanya tersimpan di perangkat ini.') : `${shots.length} ${filter ? `dari ${all.length} ` : ''}tersimpan · ${sheets} lembar photobooth`;
      if (filter) {
        const chip = document.createElement('span');
        chip.className = 'drill-chip';
        const text = document.createElement('span');
        text.textContent = `Dari Beranda: ${filter.label}`;
        const clear = iconButton('close', 'Tampilkan semua foto');
        clear.addEventListener('click', () => void view.show(null));
        chip.append(text, clear);
        meta.append(' ', chip);
      }
      grid.replaceChildren(...(shots.length ? shots.map(card) : filter ? [] : [emptyState()]));
      handlers.onCount(all.length);
    },
    show(next) {
      filter = next;
      return view.refresh();
    },
  };
  return view;
}

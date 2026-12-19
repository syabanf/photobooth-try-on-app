// Photobooth AI on the guest screen: after paying, the guest finds their face among the faces the
// venue cameras caught in the last 24 hours, picks up to six, picks a Dusun Bambu background, and the face-generate
// server (scripts/face-generate.mjs) draws them into it. The pickers fill the camera side, where
// the thumbnails are large enough to find a face; the side panel shows what is picked.

import { icon } from './icons';
import type { AiPlace } from './ops/model';
import { el } from './ops/ui/kit';

export const MAX_AI_FACES = 6;

/** Whether this booth's server has a face-generate server to talk to; null when it did not answer. */
export async function aiBoothEnabled(): Promise<boolean | null> {
  try {
    const response = await fetch('/api/facegen/status', { cache: 'no-store' });
    return response.ok ? Boolean(((await response.json()) as { enabled?: boolean }).enabled) : null;
  } catch {
    return null;
  }
}

interface Item {
  id: string;
  url: string;
}

/** One screen of the AI flow: the grid for the camera side and the summary for the panel. */
export interface AiScreen {
  stage: HTMLElement;
  side: HTMLElement;
}

export interface AiPicker {
  /** Draws a step's screen; `ready` reports whether the guest may go on. */
  screen(step: 'faces' | 'place', ready: (ok: boolean) => void): AiScreen;
  faces(): string[];
  place(): string | null;
  /** Forgets the picks, for the next guest. */
  clear(): void;
}

/** A background file name as a guest reads it: "Danau-cantik-di-Dusun-Bambu-800x534.jpg" -> "Danau cantik di Dusun Bambu". */
export function placeLabel(file: string): string {
  return file
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/-\d+x\d+$/, '')
    .replace(/[-_]+/g, ' ')
    .trim();
}

/**
 * The face-generate server's backgrounds as Edit AI places, so Photobooth Biasa's Edit AI offers
 * the same Latar Dusun Bambu list as Photobooth AI. Empty when the server has none or cannot answer.
 */
export async function aiBackgroundPlaces(): Promise<AiPlace[]> {
  try {
    const response = await fetch('/api/facegen/backgrounds', { cache: 'no-store' });
    if (!response.ok) return [];
    const { backgrounds = [] } = (await response.json()) as { backgrounds?: Item[] };
    return backgrounds.map((item) => ({ id: item.id, label: placeLabel(item.id), backgroundId: null, prompt: placeLabel(item.id), active: true, photoUrl: item.url }));
  } catch {
    return [];
  }
}

export function mountAiPicker(): AiPicker {
  let faces: string[] = [];
  let place: string | null = null;

  async function load<T>(path: string, key: string): Promise<T[]> {
    const response = await fetch(path, { cache: 'no-store' });
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) throw new Error(String(body.error ?? `Server menjawab ${response.status}`));
    return (body[key] as T[]) ?? [];
  }

  /**
   * A grid that loads its items, with a reload button and a message when there are none. It shows
   * one page at a time, as many tiles as fit the camera side, with large Sebelumnya / Berikutnya
   * buttons: a touch screen guest never has to scroll.
   */
  function grid(kind: 'faces' | 'place', fill: (items: Item[]) => HTMLElement[]): HTMLElement {
    const stage = el('div', `ai-stage ai-stage--${kind}`);
    const head = el('div', 'ai-stage-head');
    const reload = el('button', 'btn btn-outline ai-reload');
    reload.type = 'button';
    reload.append(icon('refresh'), el('span', '', 'Muat ulang'));
    head.append(el('strong', '', kind === 'faces' ? 'Wajah yang tertangkap kamera hari ini' : 'Latar Dusun Bambu'), reload);
    const host = el('div', 'ai-grid');
    const pager = el('div', 'ai-pager');
    const prev = el('button', 'btn btn-outline ai-page-btn');
    prev.type = 'button';
    prev.append(icon('back'), el('span', '', 'Sebelumnya'));
    const nextPage = el('button', 'btn btn-outline ai-page-btn');
    nextPage.type = 'button';
    nextPage.append(el('span', '', 'Berikutnya'), icon('chevron'));
    const where = el('span', 'ai-page-count');
    pager.append(prev, where, nextPage);
    pager.hidden = true;
    stage.append(head, host, pager);

    let tiles: HTMLElement[] = [];
    let page = 0;
    let perPage = 0;

    /** How many tiles fit the grid's box: its columns times the rows a tile's height allows. */
    const measure = (): number => {
      const first = tiles[0];
      if (!first || !host.clientHeight) return tiles.length;
      const style = getComputedStyle(host);
      const columns = style.gridTemplateColumns.split(' ').filter(Boolean).length || 1;
      const gap = parseFloat(style.rowGap) || 0;
      const inner = host.clientHeight - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0);
      const rows = Math.max(1, Math.floor((inner + gap) / (first.offsetHeight + gap)));
      return columns * rows;
    };

    const draw = () => {
      const pages = Math.max(1, Math.ceil(tiles.length / perPage));
      page = Math.min(page, pages - 1);
      host.replaceChildren(...tiles.slice(page * perPage, (page + 1) * perPage));
      pager.hidden = pages <= 1;
      where.textContent = `Halaman ${page + 1} dari ${pages}`;
      prev.disabled = page === 0;
      nextPage.disabled = page >= pages - 1;
    };

    /** Lays the first tiles out to learn a tile's size, then fills the page with as many as fit. */
    const layout = () => {
      if (!tiles.length) return;
      // Measure with the pager in place, so the last row never hides under it.
      pager.hidden = false;
      host.replaceChildren(...tiles.slice(0, Math.max(perPage, 1)));
      const fits = measure();
      perPage = fits >= tiles.length ? tiles.length : fits;
      draw();
    };

    prev.addEventListener('click', () => {
      page -= 1;
      draw();
    });
    nextPage.addEventListener('click', () => {
      page += 1;
      draw();
    });
    new ResizeObserver(() => layout()).observe(host);

    const refresh = async () => {
      reload.disabled = true;
      tiles = [];
      page = 0;
      pager.hidden = true;
      host.replaceChildren(el('p', 'ai-empty', 'Memuat…'));
      try {
        const items = kind === 'faces' ? await load<Item>('/api/facegen/faces', 'faces') : await load<Item>('/api/facegen/backgrounds', 'backgrounds');
        if (!items.length) host.replaceChildren(el('p', 'ai-empty', kind === 'faces' ? 'Belum ada wajah hari ini. Berdiri di depan kamera sebentar, lalu ketuk Muat ulang.' : 'Belum ada latar di server. Minta bantuan petugas.'));
        else {
          tiles = fill(items);
          perPage = 1;
          layout();
        }
      } catch (error) {
        host.replaceChildren(el('p', 'ai-empty', `${(error as Error).message} Ketuk Muat ulang, atau minta bantuan petugas.`));
      } finally {
        reload.disabled = false;
      }
    };
    reload.addEventListener('click', () => void refresh());
    void refresh();
    return stage;
  }

  function tile(item: Item, label: string | null, picked: boolean, toggle: (button: HTMLButtonElement) => void): HTMLButtonElement {
    const button = el('button', `ai-tile${picked ? ' is-picked' : ''}`);
    button.type = 'button';
    button.setAttribute('aria-pressed', String(picked));
    const image = document.createElement('img');
    image.src = item.url;
    image.alt = label ?? 'Wajah';
    image.loading = 'lazy';
    const mark = el('span', 'ai-tile-mark');
    mark.append(icon('check'));
    button.append(image, mark);
    if (label) button.append(el('span', 'ai-tile-name', label));
    button.addEventListener('click', () => toggle(button));
    return button;
  }

  /** The picked faces. With `drop`, a tap takes one off, also when its tile sits on another page. */
  function pickedStrip(drop?: (id: string) => void): HTMLElement {
    const strip = el('div', 'ai-picked');
    for (const id of faces) {
      const image = document.createElement('img');
      image.src = `/api/facegen/faces/${id}`;
      image.alt = '';
      if (!drop) {
        strip.append(image);
        continue;
      }
      const button = el('button', 'ai-picked-face');
      button.type = 'button';
      button.setAttribute('aria-label', 'Hapus wajah ini');
      button.append(image, icon('close'));
      button.addEventListener('click', () => drop(id));
      strip.append(button);
    }
    return strip;
  }

  function facesScreen(ready: (ok: boolean) => void): AiScreen {
    const side = el('div', 'ai-side');
    let tiles = new Map<string, HTMLButtonElement>();
    const toggle = (id: string) => {
      const at = faces.indexOf(id);
      if (at >= 0) faces.splice(at, 1);
      else if (faces.length < MAX_AI_FACES) faces.push(id);
      const picked = faces.includes(id);
      tiles.get(id)?.classList.toggle('is-picked', picked);
      tiles.get(id)?.setAttribute('aria-pressed', String(picked));
      drawSide();
    };
    const drawSide = () => {
      side.replaceChildren(
        el('p', 'ai-count', `${faces.length} dari ${MAX_AI_FACES} wajah dipilih`),
        faces.length ? pickedStrip(toggle) : el('p', 'booth-hint', 'Ketuk wajahmu di samping. Ajak teman? Ketuk wajah mereka juga.'),
      );
      ready(faces.length > 0);
    };
    const stage = grid('faces', (items) => {
      // A face the server no longer lists cannot be generated.
      faces = faces.filter((id) => items.some((item) => item.id === id));
      drawSide();
      tiles = new Map(items.map((item) => [item.id, tile(item, null, faces.includes(item.id), () => toggle(item.id))]));
      return [...tiles.values()];
    });
    drawSide();
    return { stage, side };
  }

  function placeScreen(ready: (ok: boolean) => void): AiScreen {
    const side = el('div', 'ai-side');
    const drawSide = () => {
      side.replaceChildren(el('p', 'ai-count', place ? placeLabel(place) : 'Belum ada latar dipilih'), el('p', 'booth-hint', `${faces.length} wajah akan digambar di latar ini. Prosesnya sekitar 1 menit.`), pickedStrip());
      ready(place !== null);
    };
    const stage = grid('place', (items) => {
      if (place && !items.some((item) => item.id === place)) place = null;
      drawSide();
      // Every page's tiles, so picking one clears the mark on a tile of another page too.
      const tiles: HTMLButtonElement[] = items.map((item) =>
        tile(item, placeLabel(item.id), item.id === place, (button) => {
          place = item.id;
          for (const other of tiles) other.classList.toggle('is-picked', other === button);
          drawSide();
        }),
      );
      return tiles;
    });
    drawSide();
    return { stage, side };
  }

  return {
    screen: (step, ready) => (step === 'faces' ? facesScreen(ready) : placeScreen(ready)),
    faces: () => [...faces],
    place: () => place,
    clear() {
      faces = [];
      place = null;
    },
  };
}

/** Sends the picks to the face-generate server and returns the photo, drawn on a canvas for the sheet. */
export async function generateAiPhoto(faces: string[], background: string): Promise<HTMLCanvasElement> {
  const response = await fetch('/api/facegen/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // Landscape fits Layout L, the one-photo 4R sheet the AI photo prints on.
    body: JSON.stringify({ faces, background, format: '4r_landscape' }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `Server menjawab ${response.status}`);
  }
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas;
}

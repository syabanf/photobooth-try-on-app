// The booth's first screen: the latest Photobooth AI and Edit AI photos taken on this device, one
// after another where the camera would be. Until the booth has any, Dusun Bambu's own scenery shows.

import { listShots } from './gallery';
import { el } from './ops/ui/kit';

const SLIDE_MS = 5_000;
const MAX_PHOTOS = 12;
const SCENERY = ['danau-purbasari', 'jembatan-hutan', 'sarang', 'taman-kolam', 'kabin-malam'].map((name) => `/brand/latar-${name}.jpg`);

export interface Showcase {
  stage: HTMLElement;
  start(): void;
  stop(): void;
}

export function mountShowcase(): Showcase {
  const stage = el('div', 'showcase');
  const picture = el('img', 'showcase-photo');
  const caption = el('p', 'showcase-caption');
  stage.append(picture, caption);
  let timer = 0;
  /** Counts starts and stops, so a slow read of the gallery cannot draw after the guest moved on. */
  let turn = 0;
  let url = '';

  function show(source: Blob | string): void {
    URL.revokeObjectURL(url);
    url = typeof source === 'string' ? '' : URL.createObjectURL(source);
    picture.src = url || (source as string);
    picture.getAnimations().forEach((animation) => {
      animation.cancel();
      animation.play();
    });
  }

  /** One round of the photos, then reads the gallery again: new photos join, deleted ones leave. */
  async function round(): Promise<void> {
    const mine = turn;
    const photos = (await listShots().catch(() => [])).filter((shot) => shot.kind === 'ai').slice(0, MAX_PHOTOS);
    if (mine !== turn) return;
    const slides = photos.length ? photos.map((shot) => shot.blob) : SCENERY;
    caption.textContent = photos.length ? 'Hasil foto AI di booth ini' : 'Foto AI-mu bisa berlatar Dusun Bambu';
    stage.dataset.source = photos.length ? 'photos' : 'scenery';
    const next = (index: number) => {
      if (index === slides.length) return void round();
      show(slides[index]);
      timer = window.setTimeout(() => next(index + 1), SLIDE_MS);
    };
    next(0);
  }

  function stop(): void {
    turn += 1;
    clearTimeout(timer);
  }
  return {
    stage,
    start() {
      stop();
      void round();
    },
    stop,
  };
}

// The booth's first screen: the latest Photobooth AI and Edit AI photos taken on this device, one
// after another where the camera would be. The arrows and a swipe move them by hand. While the
// booth has few, Dusun Bambu's own scenery fills the round.

import { listShots } from './gallery';
import { iconButton } from './icons';
import { el } from './ops/ui/kit';

const SLIDE_MS = 5_000;
/** The slide in src/motion.css, with room to spare. */
const SLIDING_MS = 1_100;
const SWIPE_PX = 60;
const MAX_PHOTOS = 12;
/** With fewer photos than this, scenery joins the round. */
const FEW_PHOTOS = 3;
const SCENERY = ['danau-purbasari', 'jembatan-hutan', 'sarang', 'taman-kolam', 'kabin-malam'].map((name) => `/brand/latar-${name}.jpg`);

export interface Showcase {
  stage: HTMLElement;
  start(): void;
  stop(): void;
}

export function mountShowcase(): Showcase {
  const stage = el('div', 'showcase');
  const slides = el('div', 'showcase-slides');
  const caption = el('p', 'showcase-caption');
  const back = iconButton('chevron', 'Foto sebelumnya');
  const ahead = iconButton('chevron', 'Foto berikutnya');
  back.classList.add('showcase-back');
  ahead.classList.add('showcase-next');
  stage.append(slides, caption, back, ahead);
  let timer = 0;
  let queue: (Blob | string)[] = [];
  let at = 0;
  /** Counts moves and stops, so a slow photo cannot draw after the guest moved on. */
  let turn = 0;

  /** The gallery again at the end of each round: new photos join, deleted ones leave. */
  async function load(): Promise<void> {
    const photos = (await listShots().catch(() => [])).filter((shot) => shot.kind === 'ai').slice(0, MAX_PHOTOS);
    queue = [...photos.map((shot) => shot.blob), ...(photos.length < FEW_PHOTOS ? SCENERY : [])];
  }

  /** Slides the photo in over the last one, over its own blurred copy (--photo in style.css). */
  function show(url: string, picture: HTMLImageElement, by: number): void {
    const slide = el('div', 'showcase-slide');
    const ours = url.startsWith('blob:');
    slide.dataset.source = ours ? 'photos' : 'scenery';
    caption.textContent = ours ? 'Hasil foto AI di booth ini' : 'Foto AI-mu bisa berlatar Dusun Bambu';
    slide.style.setProperty('--photo', `url("${url}")`);
    slide.append(picture);
    const covered = [...slides.children];
    slides.style.setProperty('--from', by < 0 ? '-1' : '1');
    slides.append(slide);
    setTimeout(() => {
      for (const old of covered) {
        URL.revokeObjectURL(old.querySelector('img')!.src);
        old.remove();
      }
    }, SLIDING_MS);
  }

  /** Moves `by` photos, then goes on by itself after a while. */
  async function go(by: number): Promise<void> {
    stop();
    const mine = turn;
    at += by;
    if (!queue[at]) {
      await load();
      if (mine !== turn) return;
      at = by < 0 ? queue.length - 1 : 0;
    }
    const photo = queue[at];
    const url = typeof photo === 'string' ? photo : URL.createObjectURL(photo);
    const picture = el('img', 'showcase-photo');
    picture.src = url;
    picture.draggable = false;
    await picture.decode().catch(() => undefined);
    if (mine !== turn) return URL.revokeObjectURL(url);
    show(url, picture, by);
    timer = window.setTimeout(() => void go(1), SLIDE_MS);
  }

  function stop(): void {
    turn += 1;
    clearTimeout(timer);
  }

  back.addEventListener('click', () => void go(-1));
  ahead.addEventListener('click', () => void go(1));
  let grabbed = 0;
  slides.addEventListener('pointerdown', (event) => {
    grabbed = event.clientX;
    slides.setPointerCapture(event.pointerId);
  });
  slides.addEventListener('pointerup', (event) => {
    const moved = event.clientX - grabbed;
    if (Math.abs(moved) > SWIPE_PX) void go(moved > 0 ? -1 : 1);
  });

  return {
    stage,
    start() {
      queue = [];
      at = 0;
      void go(0);
    },
    stop,
  };
}

// Photobooth controls as a four-step flow (layout, background, stickers, print), plus the countdown,
// flash, progress and sheet preview drawn over the camera.

import { NO_BACKGROUND, SCENERY, STUDIO_BACKGROUNDS, imageBackground, loadBackground, paintedBackdrop, type Background } from './backgrounds';
import { icon } from './icons';
import { FRAMES, LAYOUTS, PAPER_LABELS, shotsFor, type BoothFrame, type BoothLayout, type LayoutDef } from './photobooth';
import { STICKERS, type StickerDef } from './stickers';
import { celebrate } from './confetti';
import { segmented } from './ui';
import type { BoothContent } from './ops/model';

export interface BoothSettings {
  layout: BoothLayout;
  frame: BoothFrame;
  seconds: number;
  caption: string;
}

export interface BoothPanelHandlers {
  onStart(): void;
  onCancel(): void;
  onOpenGallery(): void;
  /** Opens Edit AI for the finished run's shots. */
  onAiEdit(): void;
  /** Opens the share sheet for the finished sheet. */
  onShare(sheet: Blob): void;
  onBackground(background: Background): void;
  /** A backdrop under the mouse, shown on the camera until the pointer leaves; null when it leaves. */
  onBackgroundHover(background: Background | null): void;
  /** Any sheet setting changed, so the preview should redraw. */
  onSettingsChange(): void;
  onSticker(sticker: StickerDef): void;
  onClearStickers(): void;
}

export interface BoothPanel {
  settings(): BoothSettings;
  setRunning(running: boolean): void;
  setResult(blob: Blob): void;
  /** The sheet as it would print right now, shown on the camera; null hides it. */
  showPreview(sheet: HTMLCanvasElement | null): void;
  progress(done: number, total: number): void;
  countdown(seconds: number | null): void;
  flash(): void;
  hideHud(): void;
  /** Shows only the layouts and backdrops staff left on in Konten booth. */
  setContent(content: BoothContent): void;
}

type Step = 0 | 1 | 2 | 3 | 'result';

const STEPS = [
  { title: 'Mau gaya apa?', hint: 'Pilih susunan foto di lembar cetak.' },
  { title: 'Mau foto di mana?', hint: 'Pilih latar di belakangmu: tempat di Dusun Bambu, pemandangan, atau studio.' },
  { title: 'Kasih stiker, yuk!', hint: 'Ketuk stiker, lalu seret ke posisinya di kamera.' },
  { title: 'Siap bergaya!', hint: 'Pilih bingkai, timer dan keterangan, lalu mulai.' },
] as const;

/** A pose to try on each shot, from around Dusun Bambu. */
const POSES = [
  'Pose dayung sampan bareng-bareng',
  'Tunjuk ke atas, cari sarang Lutung Kasarung',
  'Peluk batang bambu, senyum lebar',
  'Muka kaget lihat tari api',
  'Bisik-bisik rahasia ke sebelah',
  'Pura-pura lompat setinggi mungkin',
  'Love sign pakai jari',
  'Gaya model sampul majalah',
];
const LAST_STEP = 3;

export function mountBoothPanel(handlers: BoothPanelHandlers): BoothPanel {
  const $ = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;
  const start = $<HTMLButtonElement>('#boothStart');
  const back = $<HTMLButtonElement>('#boothBack');
  const next = $<HTMLButtonElement>('#boothNext');
  const nav = $<HTMLElement>('#boothNav');
  const resultActions = $<HTMLElement>('#boothResultActions');
  const result = $<HTMLElement>('#boothResult');
  const hint = $<HTMLElement>('#boothStepHint');
  const title = $<HTMLElement>('#boothTitle');
  const count = $<HTMLElement>('#boothStepCount');
  const meta = $<HTMLElement>('#boothMeta');
  const stepper = $<HTMLElement>('#boothSteps');
  const steps = [...stepper.querySelectorAll<HTMLButtonElement>('.step')];
  const panels = [...document.querySelectorAll<HTMLElement>('.booth-flow .step-panel')];
  const hud = $<HTMLElement>('#boothHud');
  const shotLabel = $<HTMLElement>('#boothShotLabel');
  const dots = $<HTMLElement>('#boothDots');
  const countdownEl = $<HTMLElement>('#boothCountdown');
  const flashEl = $<HTMLElement>('#boothFlash');
  const frames = $<HTMLElement>('#boothFrames');
  const preview = $<HTMLElement>('#boothPreview');
  const previewCanvas = document.createElement('canvas');
  preview.append(previewCanvas);

  const settings: BoothSettings = {
    layout: 'C',
    frame: FRAMES[0],
    seconds: 3,
    caption: 'Dusun Bambu',
  };
  let step: Step = 0;
  let running = false;
  let latest: { blob: Blob; url: string } | null = null;

  function goTo(target: Step): void {
    step = target;
    const index = target === 'result' ? LAST_STEP + 1 : target;
    for (const panel of panels) panel.hidden = panel.dataset.panel !== String(target);
    steps.forEach((button, i) => {
      button.classList.toggle('is-active', i === index);
      button.classList.toggle('is-done', i < index);
    });
    title.textContent = target === 'result' ? 'Fotomu siap dibawa pulang!' : STEPS[target].title;
    hint.textContent = target === 'result' ? 'Tersimpan di galeri. Cetak, simpan, atau bagikan ke teman.' : STEPS[target].hint;
    count.textContent = target === 'result' ? 'Selesai' : `Langkah ${target + 1} dari ${STEPS.length}`;
    nav.hidden = target === 'result';
    stepper.hidden = target === 'result';
    resultActions.hidden = target !== 'result';
    back.disabled = target === 0;
    next.hidden = target === 'result' || target === LAST_STEP;
    start.hidden = target !== LAST_STEP;
  }

  /** Shot count and roughly how long the run takes, so there are no surprises after Start. */
  function describeRun(): void {
    const shots = shotsFor(settings.layout);
    const seconds = Math.round(shots * (settings.seconds + 0.7));
    meta.textContent = `${shots} foto · sekitar ${seconds} dtk · atau angkat ✌️ untuk mulai tanpa sentuh`;
  }

  function changed(): void {
    describeRun();
    handlers.onSettingsChange();
  }

  frames.replaceChildren(
    ...FRAMES.map((frame, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'swatch';
      button.classList.toggle('is-active', i === 0);
      button.dataset.frame = frame.id;
      button.style.background = `var(${frame.paper})`;
      button.setAttribute('aria-label', `Bingkai ${frame.label}`);
      button.title = frame.label;
      return button;
    }),
  );

  const showBackgrounds = mountScene(handlers);
  let hiddenLayouts = new Set<string>();
  drawLayouts($('#boothLayouts'), settings.layout, hiddenLayouts);

  segmented($('#boothLayouts'), (b) => {
    settings.layout = b.dataset.layout as BoothLayout;
    changed();
  });
  segmented($('#boothTimers'), (b) => {
    settings.seconds = Number(b.dataset.seconds);
    changed();
  });
  segmented(frames, (b) => {
    settings.frame = FRAMES.find((f) => f.id === b.dataset.frame) ?? FRAMES[0];
    $<HTMLElement>('#boothFrameName').textContent = settings.frame.label;
    changed();
  });
  $<HTMLInputElement>('#boothCaption').addEventListener('input', (event) => {
    settings.caption = (event.target as HTMLInputElement).value;
    changed();
  });

  steps.forEach((button, i) => button.addEventListener('click', () => goTo(i as Step)));
  back.addEventListener('click', () => {
    if (typeof step === 'number' && step > 0) goTo((step - 1) as Step);
  });
  next.addEventListener('click', () => {
    if (typeof step === 'number' && step < LAST_STEP) goTo((step + 1) as Step);
  });
  start.addEventListener('click', () => (running ? handlers.onCancel() : handlers.onStart()));
  $<HTMLButtonElement>('#boothAgain').addEventListener('click', () => goTo(0));
  $<HTMLButtonElement>('#boothOpenGallery').addEventListener('click', handlers.onOpenGallery);
  $<HTMLButtonElement>('#boothAiEdit').addEventListener('click', handlers.onAiEdit);
  $<HTMLButtonElement>('#boothShare').addEventListener('click', () => {
    if (latest) handlers.onShare(latest.blob);
  });

  describeRun();
  goTo(0);

  return {
    settings: () => ({ ...settings }),
    setRunning(isRunning) {
      running = isRunning;
      // A run can start from the rail or a ✌️ on any step; show the Print step so Cancel is at hand.
      if (isRunning) goTo(LAST_STEP);
      const label = document.createElement('span');
      label.textContent = isRunning ? 'Batal' : 'Mulai photobooth';
      start.replaceChildren(icon(isRunning ? 'close' : 'aperture'), label);
      start.classList.toggle('btn-primary', !isRunning);
      start.classList.toggle('btn-secondary', isRunning);
      back.disabled = isRunning;
      for (const button of steps) button.disabled = isRunning;
      if (isRunning) preview.hidden = true;
    },
    setResult(blob) {
      if (latest) URL.revokeObjectURL(latest.url);
      latest = { blob, url: URL.createObjectURL(blob) };
      const img = document.createElement('img');
      img.src = latest.url;
      img.alt = 'Lembar photobooth terbaru';
      result.replaceChildren(img);
      goTo('result');
      celebrate($<HTMLElement>('.stage-card'));
      resultActions.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    },
    showPreview(sheet) {
      preview.hidden = !sheet;
      if (!sheet) return;
      if (previewCanvas.width !== sheet.width) previewCanvas.width = sheet.width;
      if (previewCanvas.height !== sheet.height) previewCanvas.height = sheet.height;
      previewCanvas.getContext('2d')!.drawImage(sheet, 0, 0);
    },
    progress(done, total) {
      hud.hidden = false;
      shotLabel.textContent = done >= total ? 'Menyusun lembar fotomu…' : `Jepretan ${done + 1} dari ${total} · ${POSES[Math.floor(Math.random() * POSES.length)]}`;
      dots.replaceChildren(
        ...Array.from({ length: total }, (_, i) => {
          const dot = document.createElement('span');
          dot.classList.toggle('is-done', i < done);
          return dot;
        }),
      );
    },
    countdown(seconds) {
      countdownEl.hidden = seconds === null;
      if (seconds === null) return countdownEl.replaceChildren();
      const number = document.createElement('span');
      number.className = 'booth-countdown-number';
      number.textContent = String(seconds);
      const caption = document.createElement('span');
      caption.className = 'booth-countdown-caption';
      caption.textContent = seconds === 1 ? 'Senyum… cekrek!' : 'Siap-siap…';
      countdownEl.replaceChildren(number, caption);
    },
    flash() {
      flashEl.classList.remove('is-flashing');
      void flashEl.offsetWidth; // restart the animation on back-to-back shots
      flashEl.classList.add('is-flashing');
    },
    hideHud() {
      hud.hidden = true;
      countdownEl.hidden = true;
    },
    setContent(content) {
      hiddenLayouts = new Set(content.hiddenLayouts);
      // A layout switched off while picked gives way to the first one still on.
      if (hiddenLayouts.has(settings.layout)) {
        settings.layout = LAYOUTS.find((def) => !hiddenLayouts.has(def.id))?.id ?? settings.layout;
        changed();
      }
      drawLayouts($('#boothLayouts'), settings.layout, hiddenLayouts);
      showBackgrounds(new Set(content.hiddenBackgrounds));
    },
  };
}

/** A backdrop's small picture, as its tile shows it. */
export function backgroundPreview(background: Background): HTMLElement {
  const preview = document.createElement('span');
  preview.className = 'bg-preview';
  if (background.kind === 'none') preview.append(icon('close'));
  else if (background.kind === 'blur') preview.classList.add('bg-preview--blur');
  else if (background.thumb) preview.style.backgroundImage = `url("${background.thumb}")`;
  else if (background.image) preview.style.backgroundImage = `url("${background.image.src}")`;
  else preview.style.backgroundImage = `url("${paintedBackdrop(background, 96, 64).toDataURL()}")`;
  return preview;
}

/** Backdrop tiles, the upload tile and the sticker palette. Returns how to hide backdrops staff switched off. */
function mountScene(handlers: BoothPanelHandlers): (hidden: ReadonlySet<string>) => void {
  const scenery = document.querySelector<HTMLElement>('#sceneryGrid')!;
  const studio = document.querySelector<HTMLElement>('#boothBackgrounds')!;
  const upload = document.querySelector<HTMLInputElement>('#bgUpload')!;
  let custom: HTMLButtonElement | null = null;
  // Photos download on first use; these tokens let the latest pick or hover win a race.
  let pickToken = 0;
  let hoverToken = 0;

  const markActive = (id: string) => {
    for (const tile of document.querySelectorAll<HTMLElement>('.bg-tile')) {
      tile.classList.toggle('is-active', tile.dataset.bg === id);
    }
  };

  const withPhoto = async (tile: HTMLElement, background: Background) => {
    if (!background.src || background.image) return background;
    tile.classList.add('is-loading');
    try {
      return await loadBackground(background);
    } finally {
      tile.classList.remove('is-loading');
    }
  };

  const shell = (label: string, preview: HTMLElement) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'bg-tile';
    const caption = document.createElement('span');
    caption.textContent = label;
    button.append(preview, caption);
    return button;
  };

  const tile = (background: Background) => {
    const button = shell(background.label, backgroundPreview(background));
    button.dataset.bg = background.id;
    button.addEventListener('click', async () => {
      const token = ++pickToken;
      markActive(background.id);
      try {
        const ready = await withPhoto(button, background);
        if (token === pickToken) handlers.onBackground(ready);
      } catch (e) {
        console.warn(e);
      }
    });
    // Mouse only: on touch the tap applies at once and is just as easy to undo.
    button.addEventListener('pointerenter', async (event) => {
      if (event.pointerType !== 'mouse') return;
      const token = ++hoverToken;
      try {
        const ready = await withPhoto(button, background);
        if (token === hoverToken) handlers.onBackgroundHover(ready);
      } catch (e) {
        console.warn(e);
      }
    });
    button.addEventListener('pointerleave', () => {
      hoverToken++;
      handlers.onBackgroundHover(null);
    });
    return button;
  };

  scenery.replaceChildren(...SCENERY.map(tile));
  studio.replaceChildren(...STUDIO_BACKGROUNDS.map(tile));
  markActive(STUDIO_BACKGROUNDS[0].id);

  const uploadPreview = document.createElement('span');
  uploadPreview.className = 'bg-preview bg-preview--upload';
  uploadPreview.append(icon('upload'));
  const uploadTile = shell('Unggah', uploadPreview);
  uploadTile.addEventListener('click', () => upload.click());
  studio.append(uploadTile);

  upload.addEventListener('change', () => {
    const file = upload.files?.[0];
    upload.value = '';
    if (!file) return;
    const image = new Image();
    image.onload = () => {
      const background = imageBackground(image);
      custom?.remove();
      custom = tile(background);
      studio.insertBefore(custom, uploadTile);
      custom.click();
    };
    image.src = URL.createObjectURL(file);
  });

  segmented(document.querySelector<HTMLElement>('#bgTabs')!, (button) => {
    const showScenery = button.dataset.bgTab === 'scenery';
    scenery.hidden = !showScenery;
    studio.hidden = showScenery;
  });

  const palette = document.querySelector<HTMLElement>('#boothStickers')!;
  palette.replaceChildren(
    ...STICKERS.map((sticker) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `sticker-pick${sticker.kind === 'badge' ? ' sticker-pick--badge' : ''}`;
      button.textContent = sticker.text;
      button.setAttribute('aria-label', `Tambah stiker ${sticker.id}`);
      button.addEventListener('click', () => handlers.onSticker(sticker));
      return button;
    }),
  );
  document.querySelector<HTMLButtonElement>('#stickerClear')!.addEventListener('click', handlers.onClearStickers);

  return (hidden) => {
    // "Tanpa latar" always stays, so a guest can turn a backdrop off.
    for (const tile of document.querySelectorAll<HTMLElement>('.bg-tile[data-bg]')) tile.hidden = tile.dataset.bg !== NO_BACKGROUND.id && hidden.has(tile.dataset.bg!);
    const active = document.querySelector<HTMLButtonElement>('.bg-tile.is-active');
    if (active?.hidden) document.querySelector<HTMLButtonElement>(`.bg-tile[data-bg="${NO_BACKGROUND.id}"]`)?.click();
  };
}

/** One layout as a small drawing: the sheet with its photo windows where the print puts them. */
export function layoutTile(def: LayoutDef, active: boolean): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `layout-tile${active ? ' is-active' : ''}`;
  button.dataset.layout = def.id;
  const sheet = document.createElement('span');
  // A wide 4R sheet fills the tile's width; a tall strip or portrait sheet fills its height.
  sheet.className = `layout-sheet${def.width > def.height ? ' layout-sheet--wide' : ''}`;
  sheet.style.aspectRatio = `${def.width} / ${def.height}`;
  // A wide sheet fills the tile's width, up to the width that keeps it as tall as its slot.
  if (def.width > def.height) sheet.style.maxWidth = `${Math.round((64 * def.width) / def.height)}px`;
  for (const cell of def.cells) {
    const window = document.createElement('i');
    Object.assign(window.style, {
      left: `${(cell.x / def.width) * 100}%`,
      top: `${(cell.y / def.height) * 100}%`,
      width: `${(cell.w / def.width) * 100}%`,
      height: `${(cell.h / def.height) * 100}%`,
    });
    sheet.append(window);
  }
  const name = document.createElement('span');
  name.className = 'layout-name';
  name.textContent = `Layout ${def.id}`;
  const meta = document.createElement('span');
  meta.className = 'layout-meta';
  meta.textContent = `${def.cells.length} pose`;
  const slot = document.createElement('span');
  slot.className = 'layout-slot';
  slot.append(sheet);
  button.append(slot, name, meta);
  return button;
}

/** The layout master, strips first, then 4R prints. */
function drawLayouts(host: HTMLElement, current: BoothLayout, hidden: ReadonlySet<string>): void {
  host.replaceChildren(
    ...(['strip', '4r'] as const).map((paper) => {
      const group = document.createElement('div');
      group.className = 'layout-group';
      const heading = document.createElement('p');
      heading.className = 'kicker';
      heading.textContent = paper === 'strip' ? `${PAPER_LABELS.strip} · dicetak 2 lembar` : PAPER_LABELS['4r'];
      const grid = document.createElement('div');
      grid.className = 'layout-grid';
      grid.append(...LAYOUTS.filter((def) => def.paper === paper && !hidden.has(def.id)).map((def) => layoutTile(def, def.id === current)));
      group.append(heading, grid);
      // A paper size with every layout switched off leaves no empty heading behind.
      group.hidden = grid.childElementCount === 0;
      return group;
    }),
  );
}


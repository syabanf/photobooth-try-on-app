// Photobooth controls as a three-step flow (pay, layout, print), plus the countdown,
// flash, progress and sheet preview drawn over the camera.

import { paintedBackdrop, type Background } from './backgrounds';
import { icon, type IconName } from './icons';
import { FRAMES, LAYOUTS, PAPER_LABELS, shotsFor, type BoothFrame, type BoothLayout, type LayoutDef } from './photobooth';
import { celebrate } from './confetti';
import type { BoothContent } from './ops/model';
import { segmented } from './ui';
import { el, qrCanvas } from './ops/ui/kit';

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
  /** Prints the sheet on screen: the original, or the Edit AI version. */
  onPrint(sheet: Blob): void;
  /** Any sheet setting changed, so the preview should redraw. */
  onSettingsChange(): void;
}

export interface BoothPanel {
  settings(): BoothSettings;
  setRunning(running: boolean): void;
  setResult(blob: Blob): void;
  /** The phone download link for the latest sheet: 'loading' while it uploads, null when there is none. */
  setDownload(link: string | null | 'loading'): void;
  /** The sheet as it would print right now, shown on the camera; null hides it. */
  showPreview(sheet: HTMLCanvasElement | null): void;
  progress(done: number, total: number): void;
  countdown(seconds: number | null): void;
  flash(): void;
  hideHud(): void;
  /** Shows only the layouts staff left on in Konten booth. */
  setContent(content: BoothContent): void;
  /** Puts a payment before every run; null lets guests start for free. */
  setPaywall(paywall: Paywall | null): void;
  /** False while the guest still has to pay for this run. */
  ready(): boolean;
  /** What the guest paid for this run; null before paying or with no paywall. */
  receipt(): Receipt | null;
  /** The result's Cetak button: hidden with no print paid, then ready, printing, or done. */
  setPrint(state: PrintState): void;
}

export type PrintState = 'hidden' | 'ready' | 'printing' | 'done';

const PRINT_LABELS: Record<Exclude<PrintState, 'hidden'>, string> = { ready: 'Cetak foto ini', printing: 'Mencetak…', done: 'Sudah dicetak' };

/** What a paid run includes: a print from the booth printer, or the download QR alone. */
export interface Receipt {
  print: boolean;
  orderId: string | null;
}

/** Charges the guest for one run. mount draws the bill into host, calls paid() once settled, and returns a cleanup. */
export interface Paywall {
  mount(host: HTMLElement, paid: (receipt: Receipt) => void): () => void;
}

type Step = 0 | 1 | 2 | 'result';

const STEPS = [
  { title: 'Bayar dulu, yuk!', hint: 'Scan QRIS, lalu mulai berfoto.' },
  { title: 'Mau gaya apa?', hint: '' },
  { title: 'Siap bergaya!', hint: '' },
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
const LAST_STEP = 2;

export function mountBoothPanel(handlers: BoothPanelHandlers): BoothPanel {
  const $ = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;
  const start = $<HTMLButtonElement>('#boothStart');
  const back = $<HTMLButtonElement>('#boothBack');
  const next = $<HTMLButtonElement>('#boothNext');
  const nav = $<HTMLElement>('#boothNav');
  const resultActions = $<HTMLElement>('#boothResultActions');
  const result = $<HTMLImageElement>('#boothResult');
  const qr = $<HTMLElement>('#boothQr');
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
  const stageView = $<HTMLElement>('#stageView');
  const previewCanvas = document.createElement('canvas');
  preview.append(previewCanvas);

  const settings: BoothSettings = {
    layout: 'C',
    frame: FRAMES[0],
    seconds: 3,
    caption: 'Dusun Bambu',
  };
  let step: Step = 1;
  let running = false;
  let latest: { blob: Blob; url: string } | null = null;
  let paywall: Paywall | null = null;
  let paid = false;
  let receipt: Receipt | null = null;
  let unmountPay: (() => void) | null = null;

  const payable = () => !!paywall;
  const locked = () => payable() && !paid;
  /** The step Back stops at: payment until it is settled, then the layouts. */
  const first = () => (locked() ? 0 : 1);

  function lockSteps(): void {
    steps[0].hidden = !payable();
    steps.forEach((button, i) => {
      button.disabled = running || (i === 0 ? !locked() : locked());
    });
  }

  function goTo(wanted: Step): void {
    const target: Step = wanted === 'result' ? wanted : locked() ? 0 : Math.max(wanted, 1) as Step;
    step = target;
    unmountPay?.();
    unmountPay = null;
    if (target === 0 && paywall) {
      unmountPay = paywall.mount($<HTMLElement>('#boothPay'), (bought) => {
        paid = true;
        receipt = bought;
        goTo(1);
      });
      // The QR may have been paid while the bill was drawn.
      if (step !== 0) return;
    }
    const index = target === 'result' ? LAST_STEP + 1 : target;
    for (const panel of panels) panel.hidden = panel.dataset.panel !== String(target);
    steps.forEach((button, i) => {
      button.classList.toggle('is-active', i === index);
      button.classList.toggle('is-done', i < index);
    });
    title.textContent = target === 'result' ? 'Fotomu siap!' : STEPS[target].title;
    hint.textContent = target === 'result' ? '' : STEPS[target].hint;
    hint.hidden = !hint.textContent;
    const offset = payable() ? 0 : 1;
    count.textContent = target === 'result' ? 'Selesai' : `Langkah ${target + 1 - offset} dari ${STEPS.length - offset}`;
    nav.hidden = target === 'result';
    stepper.hidden = target === 'result';
    resultActions.hidden = target !== 'result';
    // The finished sheet takes the camera's place until the guest starts a new one.
    result.hidden = target !== 'result';
    if (target === 'result') preview.hidden = true;
    // The camera waits until the guest has paid: the bill gets the whole screen.
    stageView.classList.toggle('is-paying', target === 0);
    back.disabled = target === 'result' || target <= first();
    // The first step has nowhere to go back to, so its button stays out of the way.
    back.hidden = back.disabled;
    next.hidden = target === 'result' || target === 0 || target === LAST_STEP;
    start.hidden = target !== LAST_STEP;
    lockSteps();
  }

  /** Shot count and roughly how long the run takes, so there are no surprises after Start. */
  function describeRun(): void {
    const shots = shotsFor(settings.layout);
    const seconds = Math.round(shots * (settings.seconds + 0.7));
    meta.replaceChildren(metaChip('camera', `${shots} foto`), metaChip('clock', `±${seconds} dtk`), metaChip('hand', '✌️ mulai'));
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
  $<HTMLButtonElement>('#boothAgain').addEventListener('click', () => goTo(1));
  $<HTMLButtonElement>('#boothOpenGallery').addEventListener('click', handlers.onOpenGallery);
  $<HTMLButtonElement>('#boothAiEdit').addEventListener('click', handlers.onAiEdit);
  $<HTMLButtonElement>('#boothShare').addEventListener('click', () => {
    if (latest) handlers.onShare(latest.blob);
  });
  const printButton = $<HTMLButtonElement>('#boothPrint');
  printButton.addEventListener('click', () => {
    if (latest) handlers.onPrint(latest.blob);
  });

  describeRun();
  goTo(1);

  return {
    settings: () => ({ ...settings }),
    setRunning(isRunning) {
      running = isRunning;
      // A run can start from the rail or a ✌️ on any step; show the Print step so Cancel is at hand.
      if (isRunning) goTo(LAST_STEP);
      const label = document.createElement('span');
      label.textContent = isRunning ? 'Batal' : 'Mulai';
      start.replaceChildren(icon(isRunning ? 'close' : 'aperture'), label);
      start.classList.toggle('btn-primary', !isRunning);
      start.classList.toggle('btn-secondary', isRunning);
      back.disabled = isRunning || step === first();
      back.hidden = step === first();
      lockSteps();
      if (isRunning) preview.hidden = true;
    },
    setResult(blob) {
      // A paid run is spent: the next guest pays again.
      paid = false;
      if (latest) URL.revokeObjectURL(latest.url);
      latest = { blob, url: URL.createObjectURL(blob) };
      result.src = latest.url;
      goTo('result');
      celebrate($<HTMLElement>('.stage-card'));
      resultActions.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    },
    setDownload(link) {
      if (link === 'loading') return qr.replaceChildren(el('p', 'card-desc', 'Menyiapkan QR…'));
      if (!link) return qr.replaceChildren(el('p', 'card-desc', 'QR belum siap. Ketuk Bagikan.'));
      const text = el('div', 'booth-qr-text');
      text.append(iconLine('download', 'Scan untuk download', 'strong'), iconLine('wifi', 'Ponsel di Wi-Fi yang sama'));
      qr.replaceChildren(qrCanvas(link, 168), text);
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
    setPaywall(next) {
      paywall = next;
      paid = false;
      if (!running && step !== 'result') goTo(step);
    },
    ready: () => !locked(),
    receipt: () => (paid ? receipt : null),
    setPrint(state) {
      printButton.hidden = state === 'hidden';
      if (state === 'hidden') return;
      printButton.disabled = state !== 'ready';
      printButton.querySelector('span')!.textContent = PRINT_LABELS[state];
    },
    setContent(content) {
      hiddenLayouts = new Set(content.hiddenLayouts);
      // A layout switched off while picked gives way to the first one still on.
      if (hiddenLayouts.has(settings.layout)) {
        settings.layout = LAYOUTS.find((def) => !hiddenLayouts.has(def.id))?.id ?? settings.layout;
        changed();
      }
      drawLayouts($('#boothLayouts'), settings.layout, hiddenLayouts);
    },
  };
}

/** A short fact under the steps: an icon and a few words. */
function metaChip(name: IconName, text: string): HTMLElement {
  const chip = el('span', 'meta-chip');
  chip.append(icon(name), document.createTextNode(text));
  return chip;
}

/** One line of text led by an icon, for the QR captions. */
export function iconLine(name: IconName, text: string, tag: 'span' | 'strong' = 'span'): HTMLElement {
  const line = el(tag, 'icon-line');
  line.append(icon(name), document.createTextNode(text));
  return line;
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


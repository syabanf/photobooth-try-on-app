// The photobooth's guest flow, as the WE Photobooth wireframes draw it: pick the service, see what
// it costs, pay by QRIS, then layout (when staff offer more than one), the shots, frame,
// and print with a download QR. Photobooth AI swaps the layout and shots for picking faces the
// venue cameras caught and a place to draw them in (src/ai-booth.ts). Each screen is one step with
// a pictogram, a title, a short instruction and one main button.
// The camera side shows the AI photos (src/ai-showcase.ts) on the first screen, the faces the venue
// cameras caught (src/face-reel.ts) on Photobooth AI's bill, then the QRIS code, the live view, or
// the finished sheet. The DSLR's live view runs only on the screens that show it (showsCamera):
// Photobooth Biasa's bill, picking a layout, and the run.

import { mountShowcase } from './ai-showcase';
import { mountFaceReel } from './face-reel';
import { enter } from './motion';
import { paintedBackdrop, type Background } from './backgrounds';
import { icon, type IconName } from './icons';
import { FRAMES, LAYOUTS, PAPER_LABELS, shotsFor, type BoothFrame, type BoothLayout, type LayoutDef } from './photobooth';
import { celebrate } from './confetti';
import { segmented } from './ui';
import { el, qrCanvas } from './ops/ui/kit';

export interface BoothSettings {
  layout: BoothLayout;
  frame: BoothFrame;
  seconds: number;
  caption: string;
}

export interface BoothPanelHandlers {
  /** Takes the shots: the first run, or a retake. */
  onStart(): void;
  onCancel(): void;
  /** A guest tapped a service on the first screen. */
  onService(service: BoothService): void;
  /** The guest settled on a frame: compose the sheet, save it, print it if paid for, and show the QR. */
  onFinish(): Promise<void>;
  /** The guest left the finished screen; the next guest starts over. */
  onDone(): void;
  onOpenGallery(): void;
  /** Opens Edit AI for the run's shots, before the sheet is printed. */
  onAiEdit(): void;
  /** Puts the camera's own shots back on the sheet. */
  onAiUndo(): void;
  /** Opens the share sheet for the finished sheet. */
  onShare(sheet: Blob): void;
  /** Prints the sheet on screen again, after a print that did not come out. */
  onPrint(sheet: Blob): void;
  /** A sheet setting changed, so the preview should redraw. */
  onSettingsChange(): void;
  /** Photobooth AI: the picker for faces or the place, and whether the guest may go on. */
  aiScreen(step: 'faces' | 'place', ready: (ok: boolean) => void): { stage: HTMLElement; side: HTMLElement };
  /** Photobooth AI: generate the photo from the picks; on success the frame screen opens. */
  onAiGenerate(): Promise<void>;
  /** Photobooth AI: the pickers were left untouched; forgets the picks and says whether there were any. */
  onAiIdle(): boolean;
  /**
   * Whether the screen now open shows the live view. The DSLR's live view loads the booth computer,
   * so it runs only on the screens that show it.
   */
  onCameraNeeded(on: boolean): void;
}

/** The screens that show the live view: picking a layout, and the run itself. */
export const CAMERA_STEPS: readonly BoothStep[] = ['layout', 'ready'];

/** Whether a screen shows the live view. Photobooth Biasa's bill does too, as a preview of the shot. */
export const showsCamera = (step: BoothStep, service: BoothService): boolean => CAMERA_STEPS.includes(step) || (step === 'summary' && service === 'biasa');

export type BoothStep = 'welcome' | 'summary' | 'pay' | 'layout' | 'ready' | 'faces' | 'place' | 'frame' | 'output';

/** Photobooth Biasa takes the shots at the booth; Photobooth AI draws faces the venue cameras caught into a background. */
export type BoothService = 'biasa' | 'ai';

export interface BoothPanel {
  settings(): BoothSettings;
  step(): BoothStep;
  setRunning(running: boolean): void;
  /** The shots are taken: the guest picks a frame, or takes them again. */
  pickFrame(): void;
  /** Whether the sheet holds Edit AI's shots, so the guest can go back to the camera's own. */
  setAiEdited(edited: boolean): void;
  /** An Edit AI result went on the sheet: one of the run's MAX_AI_EDITS is spent. */
  countAiEdit(): void;
  /** The finished sheet: the flow moves to the last screen. */
  setResult(blob: Blob): void;
  /** The phone download link for the latest sheet: 'loading' while it uploads, null when there is none. */
  setDownload(link: string | null | 'loading'): void;
  /** The sheet as it would print right now; null hides it. */
  showPreview(sheet: HTMLCanvasElement | null): void;
  progress(done: number, total: number): void;
  countdown(seconds: number | null): void;
  flash(): void;
  hideHud(): void;
  /** Puts a payment before every run; null lets staff start for free. */
  setPaywall(paywall: Paywall | null): void;
  /** True while the guest stands on Siap Foto with the run paid for. */
  canStart(): boolean;
  /** What the guest paid for this run; null before paying or with no paywall. */
  receipt(): Receipt | null;
  /** The print on the last screen: none paid, printing, printed, or failed and ready to try again. */
  setPrint(state: PrintState): void;
  /** Shows the Photobooth AI card on the welcome screen. */
  setAiService(available: boolean): void;
}

export type PrintState = 'hidden' | 'ready' | 'printing' | 'done';

/** What a paid run includes: a print from the booth printer, or the download QR alone. */
export interface Receipt {
  print: boolean;
  orderId: string | null;
}

/** How a paywall talks back to the panel while it is on screen. */
export interface PayView {
  /** Ringkasan while the guest chooses, Bayar while the QR shows. */
  phase(phase: 'summary' | 'pay'): void;
  /** Puts the QR code where the camera was; null gives the camera back. */
  stage(node: HTMLElement | null): void;
  /** The guest left without paying: back to the welcome screen. */
  leave(): void;
  /** The run is settled: confirmed by the gateway, or free. */
  paid(receipt: Receipt, confirmed: boolean): void;
}

export interface PayHandle {
  stop(): void;
  /** Kembali while paying: true when the paywall handled it, false to leave for the welcome screen. */
  back(): boolean;
  /** True while a QR the guest may already have scanned is still open. */
  pending(): boolean;
}

/** Charges the guest for one run. */
export interface Paywall {
  mount(host: HTMLElement, view: PayView, service: BoothService): PayHandle;
}

interface Screen {
  icon: IconName;
  title: string;
  hint: string;
  /** The main button's label; none hides it. */
  next?: string;
  /** Where Kembali goes; none hides it. */
  back?: BoothStep;
}

/** The download QR and Bagikan at the end. Off for now: guests take the printed photo only. */
export const SOFTCOPY_QR = false;

const SCREENS: Record<BoothStep, Screen> = {
  welcome: { icon: 'aperture', title: 'Pilih jenis photobooth', hint: 'Ketuk salah satu untuk mulai.' },
  summary: { icon: 'receipt', title: 'Ringkasan', hint: 'Cek pesananmu, lalu bayar.', back: 'welcome' },
  pay: { icon: 'qr', title: 'Bayar sekarang', hint: 'Scan QR di samping untuk melanjutkan.', back: 'summary' },
  layout: { icon: 'grid', title: 'Pilih layout', hint: 'Mau berapa pose di lembar fotomu?', next: 'Lanjut' },
  ready: { icon: 'camera', title: 'Siap foto!', hint: 'Tekan tombol di bawah untuk mulai foto.', next: 'Mulai Foto', back: 'layout' },
  faces: { icon: 'users', title: 'Pilih wajahmu', hint: 'Ketuk wajahmu dan temanmu, paling banyak 6.', next: 'Lanjut' },
  place: { icon: 'pin', title: 'Pilih latar', hint: 'Mau difoto di mana?', next: 'Buat Foto AI', back: 'faces' },
  frame: { icon: 'frame', title: 'Pilih frame', hint: 'Pilih bingkai untuk fotomu.', next: SOFTCOPY_QR ? 'Download' : 'Cetak' },
  output: { icon: 'check', title: 'Selesai!', hint: SOFTCOPY_QR ? 'Scan QR untuk download softcopy fotomu.' : 'Ambil fotomu di printer.', next: 'Selesai' },
};

/** The screens in visit order, which tells Kembali from going on. */
const ORDER = Object.keys(SCREENS) as BoothStep[];

/** A step's title, as the guest reads it on screen. */
export const screenTitle = (step: BoothStep): string => SCREENS[step].title;

/** Retakes a paid run allows, so one guest does not hold the booth. */
export const MAX_RETAKES = 2;
/** Edit AI results a paid run may put on its sheet; each one holds the face server about 40 seconds. */
export const MAX_AI_EDITS = 2;
/**
 * Untouched this long, an unpaid summary or the finished screen gives way to the next guest. The
 * AI pickers keep the paid run but drop the faces picked, so they never join the next guest's photo.
 */
const IDLE_MS: Partial<Record<BoothStep, number>> = { summary: 60_000, faces: 90_000, place: 90_000, output: 120_000 };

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

const PRINT_LINES: Record<Exclude<PrintState, 'hidden'>, string> = {
  printing: 'Mencetak foto 4R…',
  done: 'Foto sudah dicetak (4R)',
  ready: 'Foto belum tercetak. Ketuk Cetak ulang.',
};

export function mountBoothPanel(handlers: BoothPanelHandlers): BoothPanel {
  const $ = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;
  const next = $<HTMLButtonElement>('#boothNext');
  const back = $<HTMLButtonElement>('#boothBack');
  const result = $<HTMLImageElement>('#boothResult');
  const qr = $<HTMLElement>('#boothQr');
  qr.hidden = !SOFTCOPY_QR;
  $<HTMLButtonElement>('#boothShare').hidden = !SOFTCOPY_QR;
  const outputs = $<HTMLElement>('#boothOutputs');
  const pictogram = $<HTMLElement>('#boothIcon');
  const title = $<HTMLElement>('#boothTitle');
  const hint = $<HTMLElement>('#boothStepHint');
  const meta = $<HTMLElement>('#boothMeta');
  const panels = [...document.querySelectorAll<HTMLElement>('.booth-flow .step-panel')];
  const counter = $<HTMLElement>('#boothCounter');
  const countdownEl = $<HTMLElement>('#boothCountdown');
  const flashEl = $<HTMLElement>('#boothFlash');
  const stageEl = $<HTMLElement>('#boothStage');
  const frames = $<HTMLElement>('#boothFrames');
  const preview = $<HTMLElement>('#boothPreview');
  const stageView = $<HTMLElement>('#stageView');
  const retake = $<HTMLButtonElement>('#boothRetake');
  const printButton = $<HTMLButtonElement>('#boothPrint');
  const aiUndo = $<HTMLButtonElement>('#boothAiUndo');
  const showcase = mountShowcase();
  const faceReel = mountFaceReel();
  const previewCanvas = document.createElement('canvas');
  preview.append(previewCanvas);

  const settings: BoothSettings = { layout: 'L', frame: FRAMES[0], seconds: 10, caption: 'Dusun Bambu' };
  let step: BoothStep = 'layout';
  let running = false;
  /** The AI photo is being made, which outlasts the idle limit with nobody touching the screen. */
  let generating = false;
  let latest: { blob: Blob; url: string } | null = null;
  let paywall: Paywall | null = null;
  let payment: PayHandle | null = null;
  let paid = false;
  let receipt: Receipt | null = null;
  let retakes = 0;
  let aiEdits = 0;
  const aiEdit = $<HTMLButtonElement>('#boothAiEdit');
  let print: PrintState = 'hidden';
  let idle = 0;
  /** The booth sells one 4R photo for now: Layout L, the one-photo sheet, whatever Konten booth says. */
  const hiddenLayouts = new Set<string>(LAYOUTS.filter((def) => def.id !== 'L').map((def) => def.id));
  let service: BoothService = 'biasa';
  let aiService = false;

  /** With one layout on there is nothing to pick, so the run opens on the live preview. */
  const oneLayout = () => LAYOUTS.length - hiddenLayouts.size === 1;
  const runStart = (): BoothStep => (oneLayout() ? 'ready' : 'layout');
  /** Staff run the booth with no paywall, so their flow starts at the run. */
  const start = (): BoothStep => (paywall ? 'welcome' : runStart());
  const backOf = (from: BoothStep): BoothStep | undefined => (from === 'ready' && oneLayout() ? undefined : SCREENS[from].back);

  function goTo(target: BoothStep): void {
    if (target !== step) {
      const x = ORDER.indexOf(target) > ORDER.indexOf(step) ? 48 : -48;
      enter([pictogram, title, hint, $('.booth-body'), next], { x });
    }
    step = target;
    const screen = SCREENS[target];
    const shown = target === 'summary' ? 'pay' : target === 'faces' || target === 'place' ? 'ai' : target;
    for (const panel of panels) panel.hidden = panel.dataset.panel !== shown;
    pictogram.replaceChildren(icon(screen.icon));
    title.textContent = screen.title;
    hint.textContent = screen.hint;
    labelNext();
    next.hidden = !screen.next;
    next.disabled = target === 'faces' || target === 'place';
    back.hidden = !backOf(target);
    stageView.dataset.step = target;
    // The sheet takes the camera's place on the last two screens; the live view comes back after.
    result.hidden = target !== 'output';
    if (target !== 'frame' && target !== 'layout' && target !== 'ready') preview.hidden = true;
    // The first screen shows the AI photos. On the bill Photobooth AI shows the faces the venue
    // cameras caught, Photobooth Biasa the live view.
    const reel = target === 'summary' && service === 'ai';
    if (target !== 'pay') showStage(target === 'welcome' ? showcase.stage : reel ? faceReel.stage : null);
    if (target === 'welcome') showcase.start();
    else showcase.stop();
    if (reel) faceReel.start();
    else faceReel.stop();
    handlers.onCameraNeeded(showsCamera(target, service));
    stageView.dataset.service = service;
    // The pickers fill the camera side; the panel shows what is picked.
    if (target === 'faces' || target === 'place') {
      const ai = handlers.aiScreen(target, (ok) => (next.disabled = !ok));
      showStage(ai.stage);
      $<HTMLElement>('#boothAi').replaceChildren(ai.side);
    }
    if (target === 'frame') {
      labelRetake();
      labelAiEdit();
    }
    // The live preview redraws on its own beat; the frame screen draws the run's shots once.
    if (target === 'frame') handlers.onSettingsChange();
    describeRun();
    armIdle();
  }

  /**
   * Ulangi foto says how many retakes are left. Once they are spent it stays on screen, switched
   * off, so the guest sees why instead of a button that vanished. Photobooth AI has no retake.
   */
  /** Edit AI says how many edits are left, and stays on screen switched off once they are spent. */
  function labelAiEdit(): void {
    const left = MAX_AI_EDITS - aiEdits;
    aiEdit.disabled = left <= 0;
    aiEdit.replaceChildren(icon('sparkles'), left > 0 ? `Edit AI (sisa ${left})` : 'Jatah Edit AI habis');
  }

  function labelRetake(): void {
    const left = MAX_RETAKES - retakes;
    retake.hidden = service === 'ai';
    retake.disabled = left <= 0;
    retake.replaceChildren(icon('repeat'), left > 0 ? `Ulangi foto (sisa ${left})` : 'Jatah ulang habis');
  }

  function labelNext(): void {
    const label = running ? 'Batal' : step === 'frame' && receipt?.print && SOFTCOPY_QR ? 'Cetak & Download' : SCREENS[step].next;
    next.querySelector('span')!.textContent = label ?? '';
  }

  function showStage(node: HTMLElement | null): void {
    stageEl.hidden = !node;
    stageEl.replaceChildren(...(node ? [node] : []));
  }

  /** The first screen with a paywall: open the bill, which reports when it is settled. */
  function openPayment(): void {
    payment?.stop();
    if (!paywall) return;
    payment = paywall.mount($<HTMLElement>('#boothPay'), {
      phase: (phase) => step !== phase && (step === 'summary' || step === 'pay') && goTo(phase),
      // The bill shows no QR yet, so Photobooth AI's caught faces stay on the camera side.
      stage: (node) => (step === 'summary' || step === 'pay') && showStage(node ?? (step === 'summary' && service === 'ai' ? faceReel.stage : null)),
      leave: reset,
      paid(bought, confirmed) {
        payment?.stop();
        payment = null;
        paid = true;
        receipt = bought;
        retakes = 0;
        aiEdits = 0;
        if (service === 'ai') goTo('faces');
        else if (oneLayout()) startRun();
        else goTo('layout');
        if (confirmed) hint.textContent = 'Pembayaran berhasil!';
      },
    }, service);
  }

  /** The countdown starts on its own once the camera is on; Siap Foto waits only after Batal. */
  function startRun(): void {
    goTo('ready');
    handlers.onStart();
  }

  /** Puts the booth back for the next guest. A run still being paid for is never dropped. */
  function reset(): void {
    service = 'biasa';
    paid = false;
    receipt = null;
    retakes = 0;
    aiEdits = 0;
    print = 'hidden';
    if (latest) URL.revokeObjectURL(latest.url);
    latest = null;
    result.removeAttribute('src');
    if (paywall) openPayment();
    goTo(start());
  }

  function armIdle(): void {
    clearTimeout(idle);
    const limit = IDLE_MS[step];
    if (!limit || running || generating) return;
    idle = window.setTimeout(() => {
      if (step === 'output') return finish();
      if ((step === 'faces' || step === 'place') && handlers.onAiIdle()) return goTo('faces');
      // A QR the guest may have scanned stays up until it expires.
      if (step === 'summary' && !payment?.pending()) reset();
    }, limit);
  }

  function finish(): void {
    handlers.onDone();
    reset();
  }

  /** Shot count and roughly how long the run takes, so there are no surprises after Mulai Foto. */
  function describeRun(): void {
    const shots = shotsFor(settings.layout);
    const seconds = Math.round(shots * (settings.seconds + 0.7));
    meta.replaceChildren(metaChip('camera', `${shots} foto`), metaChip('clock', `±${seconds} detik`), metaChip('hand', '✌️ juga bisa mulai'));
  }

  function drawOutputs(): void {
    const lines: HTMLElement[] = [];
    if (print !== 'hidden') lines.push(outputLine(print === 'done' ? 'check' : 'printer', PRINT_LINES[print], print));
    if (SOFTCOPY_QR) lines.push(outputLine('download', 'Download softcopy lewat QR', 'done'));
    outputs.replaceChildren(...lines);
    printButton.hidden = print !== 'ready';
  }

  frames.replaceChildren(
    // One frame template for now: the white sheet with the WE logo.
    ...FRAMES.slice(0, 1).map((frame, i) => {
      const button = el('button', `booth-frame${i === 0 ? ' is-active' : ''}`);
      button.type = 'button';
      button.dataset.frame = frame.id;
      const chip = el('span', 'booth-frame-chip');
      chip.style.background = `var(${frame.paper})`;
      button.append(chip, el('span', 'booth-frame-name', frame.label));
      return button;
    }),
  );

  drawLayouts($('#boothLayouts'), settings.layout, hiddenLayouts);
  /** A service picked on the welcome screen: its own bill, then Ringkasan. */
  function pickService(picked: BoothService): void {
    handlers.onService(picked);
    service = picked;
    openPayment();
    goTo('summary');
  }
  drawServices($('#boothServices'), aiService, pickService);

  segmented($('#boothLayouts'), (b) => {
    settings.layout = b.dataset.layout as BoothLayout;
    describeRun();
    handlers.onSettingsChange();
  });
  segmented($('#boothTimers'), (b) => {
    settings.seconds = Number(b.dataset.seconds);
    describeRun();
  });
  segmented(frames, (b) => {
    settings.frame = FRAMES.find((f) => f.id === b.dataset.frame) ?? FRAMES[0];
    handlers.onSettingsChange();
  });
  $<HTMLInputElement>('#boothCaption').addEventListener('input', (event) => {
    settings.caption = (event.target as HTMLInputElement).value;
    handlers.onSettingsChange();
  });

  next.addEventListener('click', () => {
    if (step === 'layout') startRun();
    else if (step === 'faces') goTo('place');
    else if (step === 'place') {
      next.disabled = true;
      generating = true;
      armIdle();
      // A failed generate stays here, so the guest can try again or pick another place.
      void handlers.onAiGenerate().finally(() => {
        next.disabled = false;
        generating = false;
        armIdle();
      });
    } else if (step === 'ready') running ? handlers.onCancel() : handlers.onStart();
    else if (step === 'frame') {
      next.disabled = true;
      // A sheet that failed to compose leaves the button free to try again.
      void handlers.onFinish().finally(() => (next.disabled = false));
    } else if (step === 'output') finish();
  });
  back.addEventListener('click', () => {
    if ((step === 'summary' || step === 'pay') && payment?.back()) return;
    const target = backOf(step);
    if (!target) return;
    if (target === 'welcome') reset();
    else goTo(target);
  });
  retake.addEventListener('click', () => {
    if (retakes >= MAX_RETAKES) return;
    retakes += 1;
    startRun();
  });
  $<HTMLButtonElement>('#boothOpenGallery').addEventListener('click', handlers.onOpenGallery);
  aiEdit.addEventListener('click', () => {
    if (aiEdits < MAX_AI_EDITS) handlers.onAiEdit();
  });
  aiUndo.addEventListener('click', handlers.onAiUndo);
  $<HTMLButtonElement>('#boothShare').addEventListener('click', () => {
    if (latest) handlers.onShare(latest.blob);
  });
  printButton.addEventListener('click', () => {
    if (latest) handlers.onPrint(latest.blob);
  });
  // Any touch on the booth restarts the idle clock.
  document.addEventListener('pointerdown', armIdle, { passive: true });

  describeRun();
  goTo(start());

  return {
    // The AI photo is one picture, so it always goes on Layout L, the one-photo 4R sheet.
    settings: () => ({ ...settings, ...(service === 'ai' ? { layout: 'L' as const } : {}) }),
    step: () => step,
    setAiService(available) {
      if (available === aiService) return;
      aiService = available;
      drawServices($('#boothServices'), aiService, pickService);
    },
    setRunning(isRunning) {
      running = isRunning;
      if (isRunning && step !== 'ready') goTo('ready');
      labelNext();
      next.classList.toggle('btn-primary', !isRunning);
      next.classList.toggle('btn-outline', isRunning);
      back.hidden = isRunning || !backOf(step);
      stageView.classList.toggle('is-running', isRunning);
      if (isRunning) preview.hidden = true;
      else {
        title.textContent = SCREENS[step].title;
        hint.textContent = SCREENS[step].hint;
      }
      armIdle();
    },
    pickFrame: () => goTo('frame'),
    setAiEdited(edited) {
      aiUndo.hidden = !edited;
    },
    countAiEdit() {
      aiEdits += 1;
      labelAiEdit();
    },
    setResult(blob) {
      if (latest) URL.revokeObjectURL(latest.url);
      latest = { blob, url: URL.createObjectURL(blob) };
      result.src = latest.url;
      // The paid run is spent; the receipt stays for the print on this screen.
      paid = false;
      goTo('output');
      drawOutputs();
      celebrate($<HTMLElement>('.stage-card'));
    },
    setDownload(link) {
      if (link === 'loading') return qr.replaceChildren(el('p', 'booth-hint', 'Menyiapkan QR…'));
      if (!link) return qr.replaceChildren(el('p', 'booth-hint', 'QR belum siap. Ketuk Bagikan.'));
      const text = el('div', 'booth-qr-text');
      text.append(iconLine('download', 'Scan untuk download', 'strong'), iconLine('wifi', 'Buka dari ponselmu'));
      qr.replaceChildren(qrCanvas(link, 240), text);
    },
    showPreview(sheet) {
      preview.hidden = !sheet;
      if (!sheet) return;
      if (previewCanvas.width !== sheet.width) previewCanvas.width = sheet.width;
      if (previewCanvas.height !== sheet.height) previewCanvas.height = sheet.height;
      previewCanvas.getContext('2d')!.drawImage(sheet, 0, 0);
    },
    progress(done, total) {
      counter.hidden = false;
      counter.textContent = `${Math.min(done + 1, total)}/${total}`;
      title.textContent = done >= total ? 'Menyusun fotomu…' : `Foto ${done + 1} dari ${total}`;
      hint.textContent = done >= total ? 'Sebentar, ya.' : POSES[Math.floor(Math.random() * POSES.length)];
    },
    countdown(seconds) {
      countdownEl.hidden = seconds === null;
      if (seconds === null) return countdownEl.replaceChildren();
      countdownEl.replaceChildren(el('span', 'booth-countdown-number', String(seconds)));
    },
    flash() {
      flashEl.classList.remove('is-flashing');
      void flashEl.offsetWidth; // restart the animation on back-to-back shots
      flashEl.classList.add('is-flashing');
    },
    hideHud() {
      counter.hidden = true;
      countdownEl.hidden = true;
    },
    setPaywall(wall) {
      paywall = wall;
      // A run already paid for keeps its place; anyone else starts over with the new bill.
      if (paid || running || step === 'faces' || step === 'place' || step === 'frame' || step === 'output') return;
      paid = false;
      if (paywall) openPayment();
      else payment?.stop();
      goTo(start());
    },
    canStart: () => step === 'ready' && !running && (!paywall || paid),
    receipt: () => (paywall ? receipt : null),
    setPrint(state) {
      print = state;
      drawOutputs();
    },
  };
}

/** The services on the welcome screen: Photobooth AI only while a face-generate server is set up. */
function drawServices(host: HTMLElement, ai: boolean, pick: (service: BoothService) => void): void {
  const card = (service: BoothService, name: IconName, label: string, detail: string) => {
    const button = el('button', 'booth-service');
    button.type = 'button';
    button.dataset.service = service;
    const tile = el('span', 'booth-service-icon');
    tile.append(icon(name));
    const text = el('span', 'booth-service-text');
    text.append(el('strong', '', label), el('span', '', detail));
    button.append(tile, text, icon('chevron'));
    button.addEventListener('click', () => pick(service));
    return button;
  };
  host.replaceChildren(card('biasa', 'camera', 'Photobooth Biasa', 'Foto langsung di booth'));
  if (ai) host.append(card('ai', 'sparkles', 'Photobooth AI', 'Pilih wajahmu, foto di latar Dusun Bambu'));
}

/** One line on the finished screen: what the guest gets and where it stands. */
function outputLine(name: IconName, text: string, state: string): HTMLElement {
  const line = el('li', 'booth-output');
  line.dataset.state = state;
  line.append(icon(name), el('span', '', text));
  return line;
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


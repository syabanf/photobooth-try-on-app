import type { FaceLandmarker, GestureRecognizer } from '@mediapipe/tasks-vision';
import { CAMERA_MESSAGES, classifyCameraError, startCamera } from './camera';
import { PHOTOBOOTH_CAMERA, describeSource, readMirror, readSource, writeMirror, type OpenedSource } from './camera-source';
import { pickCamera } from './camera-picker';
import { publishGallery } from './ops/delivery';
import { cropFace } from './faces';
import { mountGatePanel } from './ops/ui/gate-panel';
import { mountPresetPanel } from './ops/ui/preset-panel';
import { CaptureTrigger } from './capture-trigger';
import { Overlay, canvasToBlob, captureFrame } from './render/overlay';
import { detectFace, detectFaces, getFaceLandmarker } from './tracking/face';
import { NO_HAND, getGestureRecognizer, readHand } from './tracking/gesture';
import { HandCursor } from './hand-cursor';
import { nextTimestamp } from './tracking/vision';
import { CAMERA_VIEWS, isOpsView, mountUi, readStored, writeStored, type StatusKind, type View } from './ui';
import { mountBoothPanel, screenTitle, SOFTCOPY_QR, type Receipt } from './booth-panel';
import { mountBoothHelp } from './booth-help';
import { HELP_CATEGORIES } from './ops/help';
import { blockedPaywall, GUEST_PRINT, openGuestSales, qrisPaywall } from './booth-pay';
import { waitScreen } from './dialogs';
import { boothPrinters } from './ops/adapters';
import { findPrinter, pickPrinter } from './ops/printing';
import { NO_BACKGROUND } from './backgrounds';
import { countByPoint, saveShot } from './gallery';
import { OPEN_SHOTS_EVENT, mountGalleryView, type GalleryFilter } from './gallery-view';
import { choiceLabel } from './usage-labels';
import { mountShareDialog } from './share-dialog';
import { composeBooth, layoutDef, runBoothSession, shotsFor, type BoothLayout } from './photobooth';
import { browserStore, createLocalBackend, type AccountBackend } from './account/backend';
import { createServerBackend, hasServer } from './account/server-backend';
import { useBlobServer } from './ops/blobs';
import { openServerRecords } from './ops/server-store';
import { APP_VERSION } from './version';
import { openRecords } from './ops/big-store';
import type { Account, Sites } from './account/model';
import { mountAccountButton, signedIn } from './auth-screen';
import { ROLES, setRoleOverrides } from './ops/access';
import { mountSitesView, type SitesView } from './sites-view';
import { mountDashboard, type DashboardView } from './dashboard-view';
import { OpsStore } from './ops/store';
import { Ops } from './ops/ops';
import { SimulatedEdsdk, WebcamDriver } from './ops/adapters';
import { DslrDriver } from './dslr/driver';
import { mayOpen, mountOpsRouter, type OpsRouter } from './ops/ui/router';
import { GUIDES } from './ops/ui/guide';
import { startTour } from './ops/ui/tour';
import { openCount } from './ops/ui/pages/inbox';
import { mountSessionPanel } from './ops/ui/session-panel';
import { menuAttention, renderMenuCards } from './ops/ui/overview';
import { notice } from './ops/ui/kit';
import { askStaff } from './ops/ui/display-lock';
import { aiEditEnabled, openAiEdit } from './ai-edit';
import { aiBackgroundPlaces, aiBoothEnabled, generateAiPhoto, mountAiPicker, placeLabel } from './ai-booth';
import { BOOTH_CONTENT_EVENT, DEFAULT_AI_PLACES, DEVICE_POINT_KEY, contentFor, defaultBoothContent, fetchBoothContent } from './ops/booth-content';
import { openBoothWizard } from './ops/ui/booth-wizard';
import type { BoothContent } from './ops/model';

/** Where the staff app lives; the site root is the guests' photobooth. */
const ADMIN_PATH = '/admin';
/** The Generated Photo Studio web app that Generated Photos shows and the photobooth links to. */
const STUDIO_URL = 'https://photobooth.reddie.id/';

const video = document.querySelector<HTMLVideoElement>('#cam')!;
const overlay = new Overlay(document.querySelector<HTMLCanvasElement>('#overlay')!);
const handCursor = new HandCursor();
/** ✌️ in Photobooth: start at once, since every shot already has its own countdown. */
const boothTrigger = new CaptureTrigger({ gestures: ['Victory'], holdFrames: 8, countdownMs: 0, cooldownMs: 1000 });

const state = {
  lastVideoTime: -1,
  rafId: 0,
  cameraLive: false,
  face: null as FaceLandmarker | null,
  gesture: null as GestureRecognizer | null,
  status: '',
  /** The index-and-thumb cursor, for working the app from a step back. */
  handControl: false,
  /** Nothing shows until sign-in or the photobooth device opens its first page. */
  view: 'dashboard' as View,
  previewBusy: false,
  /** The frame screen's preview already shows the current frame and caption. */
  previewFramed: false,
  booth: {
    running: false,
    cancelled: false,
    /** False after a run until the hand drops, so a ✌️ held through the photos does not restart it. */
    armed: true,
  },
};

const ui = mountUi(document.body, {
  onView: showView,
  onCapture() {
    if (state.view === 'photobooth') void startPhotobooth();
    // The booth flow has its own start button; the accent button leaves it alone mid-session.
    else if (state.view !== 'session') showView('photobooth');
  },
  onHandControl() {
    state.handControl = !state.handControl;
    ui.setHandControl(state.handControl);
    handCursor.setEnabled(state.handControl);
    if (state.handControl) {
      if (!state.gesture) void loadGestureRecognizer();
      if (state.cameraLive) setStatus('Kontrol tangan aktif. Jepit untuk klik.', 'ok');
      else setStatus('Nyalakan kamera untuk memakai kontrol tangan.', 'warn');
    }
    syncLoop();
  },
  onRetry: () => void boot(),
});

const shareDialog = mountShareDialog();

/** The last finished run: the camera's shots, and Edit AI's version of them when the guest keeps one. */
let lastRun: {
  shots: HTMLCanvasElement[];
  ai: { shots: HTMLCanvasElement[]; place: string } | null;
  settings: ReturnType<typeof booth.settings>;
  date: Date;
  background: string;
} | null = null;

/** Puts Edit AI's shots on the run's sheet, or the camera's own with null, and redraws the preview. */
function useAiShots(ai: { shots: HTMLCanvasElement[]; place: string } | null): void {
  if (!lastRun) return;
  lastRun.ai = ai;
  booth.setAiEdited(ai !== null);
  schedulePreview();
}

/** The business records the guest page sells with, and the booth this device belongs to. */
let guestSales: { ops: Ops; boothId: string } | null = null;

/** The print the guest paid for and has not taken yet: one per paid run, cleared before it prints. */
let paidPrint: { receipt: Receipt; layout: BoothLayout } | null = null;

/** A DNP DS-RX1HS takes about 15 seconds per 4x6 sheet; give up watching after a minute. */
const PRINT_MS = 15_000;
const PRINT_WATCH_MS = 60_000;

/**
 * Resolves once the booth printer has gone busy and back to idle, or after a minute. The queue
 * shows the job as printing only a few seconds after `lp` returns, so idle counts as done only
 * after the usual print time has passed.
 */
async function printerFinished(target: { serial?: string; queue?: string }): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < PRINT_WATCH_MS) {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    const found = await boothPrinters().then((list) => findPrinter(list.printers, target), () => null);
    if (found?.state === 'stopped') throw new Error(found.problem || 'Printer berhenti');
    if (found?.state === 'idle' && Date.now() - started >= PRINT_MS) return;
  }
}

/** Prints the sheet on screen once, under a full-screen wait. Strips sit two to a 4x6 sheet, cut in half. */
async function printForGuest(blob: Blob): Promise<void> {
  const pending = paidPrint;
  if (!pending || !guestSales) return;
  const { ops, boothId } = guestSales;
  const { receipt, layout } = pending;
  paidPrint = null;
  booth.setPrint('printing');
  const wait = waitScreen('Sedang mencetak', 'Tunggu sebentar, fotomu keluar dari printer di samping booth.', PRINT_MS);
  try {
    wait.step(0, 2, 'Mengirim foto ke printer…');
    await ops.print(boothId, blob, GUEST_PRINT, 1, null, layoutDef(layout).paper === 'strip');
    wait.step(1, 2, 'Mencetak foto…');
    const printer = pickPrinter(ops.state.printers, boothId, GUEST_PRINT);
    if (printer) await printerFinished(printer);
    wait.step(2, 2, 'Selesai! Ambil fotomu di printer.');
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    booth.setPrint('done');
    setStatus('Foto sudah dicetak. Ambil di printer.', 'ok');
  } catch (error) {
    // Nothing came out, so the guest may try again.
    paidPrint = pending;
    booth.setPrint('ready');
    const order = receipt.orderId ? ` Tunjukkan pesanan ${ops.order(receipt.orderId).number} ke petugas.` : '';
    setStatus(`Foto belum tercetak: ${(error as Error).message}.${order}`, 'error');
    help.ask('print', `Foto belum tercetak: ${(error as Error).message}`);
  } finally {
    wait.close();
  }
}

/** Uploads a finished sheet to the booth's photo server and shows its download QR. */
async function offerDownload(blob: Blob, kind: 'photobooth' | 'ai', aiPlace = ''): Promise<void> {
  booth.setDownload('loading');
  const token = crypto.randomUUID().replaceAll('-', '');
  const brand = business?.ops.state.branding.brandName || 'Dusun Bambu';
  const link = await publishGallery(token, brand, [{ id: 'sheet', kind, blob }], business?.ops.state.settings.retentionDays ?? 30, { boothId: devicePoint(), aiPlace });
  booth.setDownload(link);
}

const aiPicker = mountAiPicker();

/** Photobooth AI: draw the picked faces into the picked place, then open the frame screen. */
async function generateForGuest(): Promise<void> {
  const place = aiPicker.place();
  const faces = aiPicker.faces();
  if (!place || !faces.length) return;
  const wait = waitScreen('Membuat foto AI', 'Wajah kalian sedang digambar di latar Dusun Bambu. Jangan tutup halaman ini.', 60_000);
  try {
    wait.step(0, 1, `Menggambar ${faces.length} wajah di ${placeLabel(place)}…`);
    const photo = await generateAiPhoto(faces, place);
    lastRun = { shots: [photo], ai: { shots: [photo], place: placeLabel(place) }, settings: booth.settings(), date: new Date(), background: NO_BACKGROUND.id };
    booth.pickFrame();
    setStatus('Foto AI sudah jadi. Pilih frame, lalu lanjut.', 'ok');
  } catch (error) {
    setStatus(`Photobooth AI gagal: ${(error as Error).message} Ketuk Buat Foto AI lagi.`, 'error');
  } finally {
    wait.close();
  }
}

/** Whether the photobooth screen now open shows the live view (CAMERA_STEPS in src/booth-panel.ts). */
let boothWantsCamera = false;

const booth = mountBoothPanel({
  onCameraNeeded(on) {
    boothWantsCamera = on;
    // The panel reports its first screen while this module is still loading.
    setTimeout(syncBoothCamera);
  },
  onStart: () => void startPhotobooth(),
  onService(service) {
    // Counted for Laporan, Klik dan bayar; a tap that fails to save never holds the guest up.
    void fetch('/api/public/taps', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ boothId: guestSales?.boothId, service }) }).catch(() => {});
  },
  onFinish: finishRun,
  onDone() {
    paidPrint = null;
    lastRun = null;
    aiPicker.clear();
  },
  aiScreen: (step, ready) => aiPicker.screen(step, ready),
  onAiGenerate: generateForGuest,
  async onAiEdit() {
    const run = lastRun;
    if (!run) return;
    // The same Latar Dusun Bambu list as Photobooth AI, from the face-generate server; the places
    // from Konten booth only when that server has none or cannot answer.
    const serverPlaces = await aiBackgroundPlaces();
    const places = serverPlaces.length ? serverPlaces : content.aiPlaces.filter((place) => place.active);
    // Every edit starts from the camera's shots, so a second try does not edit an edit.
    openAiEdit(run.shots, places, (shots, place) => {
      useAiShots({ shots, place });
      booth.countAiEdit();
      setStatus('Hasil Edit AI terpasang. Pilih frame, lalu lanjut.', 'ok');
    });
  },
  onAiUndo() {
    useAiShots(null);
    setStatus('Foto asli terpasang lagi.', 'ok');
  },
  onCancel: () => (state.booth.cancelled = true),
  onOpenGallery: () => showView('gallery'),
  onShare: (sheet) => void shareDialog.open(sheet, `photobooth-${Date.now()}`),
  onPrint: (sheet) => void printForGuest(sheet),
  onSettingsChange: schedulePreview,
});

/**
 * A two-note chime, plus a system notification while the admin sits in another tab or window, so
 * staff hear a guest asking for help. Browsers play sound only after the page had a click.
 */
function ringStaff(text: string): void {
  try {
    const audio = new AudioContext();
    [880, 660].forEach((frequency, index) => {
      const tone = audio.createOscillator();
      const volume = audio.createGain();
      const start = audio.currentTime + index * 0.25;
      tone.frequency.value = frequency;
      volume.gain.setValueAtTime(0.25, start);
      volume.gain.exponentialRampToValueAtTime(0.001, start + 0.4);
      tone.connect(volume).connect(audio.destination);
      tone.start(start);
      tone.stop(start + 0.4);
    });
    setTimeout(() => void audio.close(), 1000);
  } catch {
    // No sound on this browser: the notice on screen still shows.
  }
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') new Notification('Panggilan petugas', { body: text, tag: 'help' });
}

/** The last problem the guest page showed, sent along with a help request. */
let lastProblem = '';
const help = mountBoothHelp(document.querySelector<HTMLButtonElement>('#boothHelp')!, {
  sales: () => guestSales,
  screen: () => (state.booth.running ? 'Sedang foto' : screenTitle(booth.step())),
  orderId: () => booth.receipt()?.orderId ?? null,
  detail: () => [state.cameraLive ? '' : 'Kamera mati', lastProblem].filter(Boolean).join(' · '),
});

/** What staff left on in Konten booth; everything until the server answers. */
let content = defaultBoothContent();
/** Whether this computer's booth server knows the local AI server. */
let aiKey = false;

/** Applies what the server holds as this booth sees it: its own setup, or the defaults. */
function applyContent(next: BoothContent): void {
  content = contentFor(next, devicePoint() ?? readStored(DEVICE_POINT_KEY));
  // Edit AI shows only on the booth computer, with a key, switched on, and with a place to offer.
  document.querySelector<HTMLElement>('#boothAiEdit')!.hidden = !(aiKey && content.aiEnabled && content.aiPlaces.some((place) => place.active));
}

async function reloadContent(): Promise<void> {
  const [enabled, next, faceServer] = await Promise.all([aiEditEnabled(), fetchBoothContent(), aiBoothEnabled()]);
  aiKey = enabled;
  applyContent(next);
  // A booth server that is restarting says nothing about AI: keep what is on screen and ask again soon.
  if (faceServer === null) setTimeout(reloadContent, 3_000);
  else booth.setAiService(faceServer);
}
void reloadContent();
// A guest booth has no live connection, so it checks again on focus and every minute. That also
// brings Edit AI back when the page opened while the booth server was starting.
window.addEventListener('focus', reloadContent);
setInterval(reloadContent, 60_000);
// Saving on Konten booth in this window applies at once.
window.addEventListener(BOOTH_CONTENT_EVENT, (event) => applyContent((event as CustomEvent<BoothContent>).detail));

/** The shots a dashboard number asked for, waiting for the gallery to open. */
let shotFilter: GalleryFilter | null = null;
function openShots(filter: GalleryFilter): void {
  shotFilter = filter;
  showView('gallery');
}
// Report rows on the business pages open the gallery the same way the dashboard numbers do.
window.addEventListener(OPEN_SHOTS_EVENT, (event) => openShots((event as CustomEvent<GalleryFilter>).detail));
const gallery = mountGalleryView({
  onNewBooth: () => showView('photobooth'),
  onCount: (count) => ui.setGalleryCount(count),
  onShare: (shot) => void shareDialog.open(shot.blob, `${shot.kind}-${shot.createdAt}`),
  pointLabel: (id) => sites?.pointLabel(id) ?? null,
  choiceLabel: (report, id) => choiceLabel(report, id, business?.ops.state.boothContent.aiPlaces ?? DEFAULT_AI_PLACES)[0],
});

/** The booth server when the page came from it; otherwise this browser keeps everything. */
let backend: AccountBackend;
let onServer = false;
/** Set once someone signs in; the camera and the models wait for that. */
let sites: SitesView | null = null;
let dashboard: DashboardView | null = null;

/** The camera is on screen and drawn here, so backdrops and gestures apply. */
function onDevice(): boolean {
  return CAMERA_VIEWS.includes(state.view);
}

/** The loop runs while the camera is drawn here, or anywhere while the hand drives the cursor. */
function loopShouldRun(): boolean {
  return state.cameraLive && (onDevice() || state.handControl);
}

function syncLoop(): void {
  if (loopShouldRun()) startLoop();
  else cancelAnimationFrame(state.rafId);
}

function showView(view: View): void {
  if (view === state.view) return;
  if (state.booth.running) {
    setStatus('Selesaikan atau batalkan photobooth dulu.', 'warn');
    return;
  }
  if (state.view === 'session' && business?.session.step() !== 'mode' && !staffExitAuthorized) {
    setStatus('Selesaikan sesi booth ini sebelum pindah.', 'warn');
    return;
  }
  if (customerMode && CUSTOMER_VIEWS.includes(state.view) && view !== state.view) {
    setStatus('Buka Kontrol staf untuk keluar dari layar ini.', 'warn');
    return;
  }
  state.view = view;
  ui.setView(view);
  // The camera starts on the first page that needs it, so a manager's laptop never asks for it.
  // The photobooth turns it on and off by screen (syncBoothCamera).
  if (view === 'photobooth') syncBoothCamera();
  else if (CAMERA_VIEWS.includes(view) && !cameraRequested) {
    cameraRequested = true;
    void boot();
  }
  updateCustomerShell();
  if (view !== 'photobooth') booth.showPreview(null);
  if (view === 'photobooth') {
    schedulePreview();
  }
  // A dashboard number opens the gallery filtered once; any other way in shows every shot.
  if (view === 'gallery') {
    void gallery.show(shotFilter);
    shotFilter = null;
  }
  if (view === 'sites') void sites?.refresh();
  if (view === 'dashboard') void dashboard?.refresh();
  document.querySelector<HTMLElement>('#guideButton')!.hidden = !business || !GUIDES.some((guide) => guide.view === view);
  if (isOpsView(view)) business?.router.show(view);
  else business?.router.hide();
  if (view === 'session') business?.session.show();
  else business?.session.hide();
  business?.presets.hide();
  // Generated Photos is the Generated Photo Studio web app, framed in the page the first time it opens.
  if (view === 'presets' && !studioMounted) {
    studioMounted = true;
    const frame = document.createElement('iframe');
    frame.className = 'studio-frame';
    frame.src = STUDIO_URL;
    frame.title = 'Generated Photo Studio';
    // The studio photographs guests with this device's camera and goes full screen at the kiosk.
    frame.allow = 'camera; microphone; fullscreen; clipboard-write';
    document.querySelector<HTMLElement>('.studio-content')!.replaceChildren(frame);
  }
  if (view === 'gate') business?.gate.show();
  else business?.gate.hide();
  syncLoop();
}

// Sets the page's mirror class from this device's saved choice.
writeMirror(readMirror());
const stageEl = document.querySelector<HTMLElement>('.stage')!;

/** Shapes the stage like the video on screen, so no height goes to letterbox bars. */
function fitStage(): void {
  const source = video;
  if (source.videoWidth && source.videoHeight) {
    stageEl.style.aspectRatio = `${source.videoWidth} / ${source.videoHeight}`;
  }
}
video.addEventListener('loadedmetadata', fitStage);
video.addEventListener('resize', fitStage);

/** What the viewer sees right now, including the backdrop. */
function currentFrame(): HTMLCanvasElement {
  return captureFrame(video, overlay.canvas);
}

/**
 * Redraws the sheet preview: from the live camera while the guest picks a layout and the timer, and
 * from the run's own shots while they pick a frame.
 */
async function refreshPreview(): Promise<void> {
  if (state.view !== 'photobooth' || state.booth.running || state.previewBusy) return;
  const step = booth.step();
  const framing = step === 'frame' && lastRun;
  if (!framing && (step !== 'layout' && step !== 'ready' || !state.cameraLive || video.videoWidth === 0)) {
    booth.showPreview(null);
    return;
  }
  // The frame screen redraws only when a setting changes, not on the live beat.
  if (step === 'frame' && state.previewFramed) return;
  state.previewBusy = true;
  try {
    const settings = booth.settings();
    const shot = framing ? null : currentFrame();
    const shots = framing ? (lastRun!.ai ?? lastRun!).shots : Array.from({ length: shotsFor(settings.layout) }, () => shot!);
    state.previewFramed = !!framing;
    const sheet = await composeBooth(shots, settings.layout, settings.frame, settings.caption, new Date());
    if (state.view === 'photobooth' && !state.booth.running) booth.showPreview(sheet);
  } finally {
    state.previewBusy = false;
  }
}

let previewTimer = 0;
/** Redraws shortly after a setting changes, so typing a caption does not queue a redraw per key. */
function schedulePreview(): void {
  clearTimeout(previewTimer);
  state.previewFramed = false;
  previewTimer = window.setTimeout(() => void refreshPreview(), 120);
}

/** A run asked for before the camera was on. boot() starts it. */
let startWhenLive = false;

async function startPhotobooth(): Promise<void> {
  if (state.booth.running) return;
  if (!booth.canStart()) {
    setStatus('Bayar dulu dengan QRIS, lalu buka Siap Foto.', 'warn');
    return;
  }
  // The camera was off on the screen before this one. The status line already says how it is doing.
  if (!state.cameraLive) {
    startWhenLive = true;
    return;
  }
  const settings = booth.settings();
  const total = shotsFor(settings.layout);
  state.booth.running = true;
  state.booth.cancelled = false;
  booth.setRunning(true);
  booth.progress(0, total);
  setStatus('Photobooth berjalan. Ayo bergaya.', 'info');

  try {
    const shots = await runBoothSession(total, settings.seconds, {
      capture: currentFrame,
      countdown: (seconds) => booth.countdown(seconds),
      flash: () => booth.flash(),
      shot: (index) => booth.progress(index + 1, total),
      cancelled: () => state.booth.cancelled,
    });
    if (!shots) {
      setStatus('Photobooth dibatalkan.', 'info');
      return;
    }
    lastRun = { shots, ai: null, settings, date: new Date(), background: NO_BACKGROUND.id };
    booth.setAiEdited(false);
    booth.pickFrame();
    setStatus('Fotomu sudah siap. Pilih frame atau ulangi.', 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Photobooth gagal.', 'error');
  } finally {
    state.booth.running = false;
    state.booth.armed = false;
    booth.setRunning(false);
    booth.hideHud();
  }
}

/**
 * The guest picked a frame: compose the sheet from the run's shots, save it, show the download QR,
 * and print it straight away when the receipt includes a print.
 */
async function finishRun(): Promise<void> {
  const run = lastRun;
  if (!run) return;
  const { frame, caption } = booth.settings();
  const receipt = booth.receipt();
  const kind = run.ai ? 'ai' : 'photobooth';
  try {
    const sheet = await composeBooth((run.ai ?? run).shots, run.settings.layout, frame, caption, run.date);
    const blob = await canvasToBlob(sheet);
    await saveShot(blob, kind, devicePoint(), run.settings.layout, null, { background: run.background, aiPlace: run.ai?.place });
    booth.setPrint(receipt?.print ? 'printing' : 'hidden');
    booth.setResult(blob);
    if (SOFTCOPY_QR) void offerDownload(blob, kind, run.ai?.place);
    void gallery.refresh();
    if (receipt?.print) {
      paidPrint = { receipt, layout: run.settings.layout };
      await printForGuest(blob);
    } else setStatus('Lembar foto tersimpan di galeri.', 'ok');
  } catch (e) {
    console.error(e);
    setStatus('Lembar foto gagal disusun. Coba ketuk lagi.', 'error');
  }
}

function setStatus(text: string, kind: StatusKind = 'info', retry = false): void {
  if (state.status === text) return;
  state.status = text;
  if (kind === 'error') lastProblem = text;
  ui.setStatus(text, kind, retry);
}

async function loadGestureRecognizer(): Promise<void> {
  try {
    state.gesture = await getGestureRecognizer();
  } catch (e) {
    console.error(e);
    setStatus('Foto dengan gestur tidak tersedia. Pakai tombol Foto.', 'warn');
  }
}

function devicePoint(): string | null {
  return sites?.devicePointId() ?? null;
}

/** ✌️ on the photobooth page starts a run; every shot already has its own countdown. */
function gestureCapture(gesture: string | null): void {
  if (state.booth.running || state.view !== 'photobooth') return;
  if (gesture === null) state.booth.armed = true;
  if (state.booth.armed && boothTrigger.update(gesture, performance.now()).capture) void startPhotobooth();
}

function frame(): void {
  state.rafId = requestAnimationFrame(frame);
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || video.currentTime === state.lastVideoTime) return;
  state.lastVideoTime = video.currentTime;

  const width = video.videoWidth;
  const height = video.videoHeight;
  const timestamp = nextTimestamp();

  // One hand reading per frame feeds both the cursor and the capture gesture.
  const reading = state.gesture ? readHand(state.gesture, video, timestamp) : NO_HAND;
  if (state.handControl) handCursor.update(reading.hand, width / height, performance.now());
  gestureCapture(reading.gesture);
  if (!onDevice()) return;

  overlay.resize(width, height);
  overlay.clear();
}

function startLoop(): void {
  cancelAnimationFrame(state.rafId);
  state.rafId = requestAnimationFrame(frame);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) cancelAnimationFrame(state.rafId);
  else if (loopShouldRun()) startLoop();
});

/** The open camera source, closed before a different one starts. */
let camera: OpenedSource | null = null;

// The Devices page opens the same picker.
document.addEventListener('vto:pick-camera', () => void pickCamera(() => void boot()));
// The camera button on the photobooth: shows which camera is on, and opens the picker.
const cameraName = document.querySelector<HTMLElement>('#cameraName')!;
document.querySelector<HTMLAnchorElement>('#studioLink')!.href = STUDIO_URL;
document.querySelector('#cameraPick')!.addEventListener('click', () => void pickCamera(() => void boot()));
/** The name the camera itself reports, such as "FUJIFILM X-H2", or the chosen source's. */
function showCameraName(): void {
  const track = (video.srcObject as MediaStream | null)?.getVideoTracks()[0];
  // USB cameras end their name with the vendor and product ids, such as "(04cb:02f1)".
  cameraName.textContent = track?.label.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)$/i, '') || describeSource(liveSource);
}
// The Kamera & CCTV page shows this camera live, so it may start it before any camera page opens.
document.addEventListener('vto:start-camera', () => {
  if (cameraRequested) return;
  cameraRequested = true;
  void boot();
});

/** A 4:5 headshot of the person facing the camera, for AI presets. */
async function captureFace(): Promise<HTMLCanvasElement> {
  if (!state.cameraLive) throw new Error('Kamera belum menyala.');
  state.face ??= await getFaceLandmarker();
  const landmarks = detectFace(state.face, video, nextTimestamp());
  if (!landmarks) throw new Error('Wajah tidak ditemukan. Lihat lurus ke kamera lalu coba lagi.');
  return cropFace(video, landmarks);
}

/** Everyone in front of the entrance camera, one 4:5 headshot each. */
async function captureFaces(): Promise<HTMLCanvasElement[]> {
  if (!state.cameraLive) throw new Error('Kamera belum menyala.');
  const faces = await detectFaces(video);
  if (faces.length === 0) throw new Error('Tidak ada wajah terlihat. Minta rombongan melihat ke kamera.');
  return faces.map((landmarks) => cropFace(video, landmarks));
}

let cameraRequested = false;
/** The source the preview is showing, which for "auto" may be the DSLR. */
let liveSource = readSource();
/** Counts boots and stops, so a camera that answers after the guest moved on is closed, not shown. */
let cameraTurn = 0;
/** The status line the camera wrote last, which stopping it takes away again. */
let cameraMessage = '';

function cameraStatus(text: string, kind: StatusKind = 'info', retry = false): void {
  cameraMessage = text;
  setStatus(text, kind, retry);
}

/**
 * The photobooth's live view runs only on the screens that show it: the DSLR's stream loads the
 * booth computer, and the other screens hide it anyway. Leaving them closes the camera, which also
 * stops gphoto2 on the booth server; the next screen with the live view starts it again.
 */
function syncBoothCamera(): void {
  if (state.view !== 'photobooth') return;
  if (boothWantsCamera && !cameraRequested) {
    cameraRequested = true;
    void boot();
  } else if (!boothWantsCamera && cameraRequested) {
    cameraRequested = false;
    stopCamera();
  }
}

function stopCamera(): void {
  cameraTurn += 1;
  camera?.close();
  camera = null;
  state.cameraLive = false;
  startWhenLive = false;
  video.srcObject = null;
  cancelAnimationFrame(state.rafId);
  // A camera message, and its Coba lagi, belong to the screen that shows the camera. Another
  // message, such as the print's, stays.
  if (state.status === cameraMessage) setStatus('');
}

async function boot(): Promise<void> {
  const source = readSource();
  const turn = ++cameraTurn;
  cameraStatus(`Menyalakan ${describeSource(source).toLowerCase()}…`);
  camera?.close();
  camera = null;
  state.cameraLive = false;
  let opened: OpenedSource | null = null;
  try {
    // The USB DSLR comes first on every load, even where a webcam was picked before; the webcam is
    // the fallback when the DSLR does not answer. A chosen IP or network camera is left as it is.
    let shows = source;
    if (source.kind === 'auto' || source.kind === 'device') {
      opened = await startCamera(video, PHOTOBOOTH_CAMERA).catch(() => null);
      if (opened) shows = PHOTOBOOTH_CAMERA;
    }
    if (turn !== cameraTurn) return opened?.close();
    opened ??= await startCamera(video, source);
    if (turn !== cameraTurn) return opened.close();
    camera = opened;
    liveSource = shows;
  } catch (e) {
    if (turn !== cameraTurn) return;
    // IP camera failures carry their own explanation; browser errors map to a known message.
    const own = e instanceof Error && e.name === 'Error';
    const message = own ? (e as Error).message : CAMERA_MESSAGES[classifyCameraError(e)];
    cameraStatus(message, 'error', true);
    if (customerMode) help.ask('photo', message);
    console.error(e);
    return;
  }
  state.cameraLive = true;
  state.lastVideoTime = -1;
  showCameraName();
  cameraStatus('Siap', 'ok');
  void loadGestureRecognizer();
  if (loopShouldRun()) startLoop();
  const wanted = startWhenLive;
  startWhenLive = false;
  if (wanted && state.view === 'photobooth' && booth.step() === 'ready') void startPhotobooth();
}

ui.setView(state.view);
/** The preview follows the live camera, so it refreshes on a slow beat too. */
setInterval(() => void refreshPreview(), 1000);

/** The booth business layer, set up once someone signs in. */
let business: { ops: Ops; router: OpsRouter; session: ReturnType<typeof mountSessionPanel>; presets: ReturnType<typeof mountPresetPanel>; gate: ReturnType<typeof mountGatePanel> } | null = null;
/**
 * Screens a device can be handed to guests on: the menus and staff controls hide, and only a team
 * member's email and password bring them back. The booth flow needs the device linked to a booth;
 * the photobooth runs on any device.
 */
const CUSTOMER_VIEWS: View[] = ['session', 'photobooth'];
let customerMode = false;
let studioMounted = false;
let staffExitAuthorized = false;
const boothModeToggle = document.querySelector<HTMLButtonElement>('#boothModeToggle')!;

function updateCustomerShell(): void {
  const atBooth = (state.view === 'session' && !!sites?.devicePointId()) || state.view === 'photobooth';
  document.querySelector('.shell')!.classList.toggle('booth-customer-mode', atBooth && customerMode);
  boothModeToggle.hidden = !atBooth;
  boothModeToggle.textContent = customerMode ? 'Kontrol staf' : state.view === 'photobooth' ? 'Mode photobooth saja' : 'Mode pelanggan';
}

boothModeToggle.addEventListener('click', () => {
  if (!customerMode) {
    // The photobooth alone lives at the site root.
    if (state.view === 'photobooth') return location.assign('/');
    customerMode = true;
    updateCustomerShell();
    return;
  }
  if (business?.session.step() === 'shoot' || state.booth.running) {
    setStatus('Tunggu pemotretan selesai sebelum membuka kontrol staf.', 'warn');
    return;
  }
  // The guests' photobooth hands staff over to the sign-in at /admin.
  if (!business) return location.assign(ADMIN_PATH);
  const inSession = state.view === 'session' && business.session.step() !== 'mode';
  askStaff(
    { accounts: business.ops.accounts, accountId: business.ops.account.id, staff: business.ops.state.staff },
    {
      title: 'Buka kontrol staf',
      description: inSession
        ? 'Khusus petugas. Sesi yang berjalan tetap tersimpan agar staf bisa melanjutkannya.'
        : 'Khusus petugas. Perangkat ini kembali membuka sistem dengan menu staf.',
      submitLabel: 'Buka kontrol staf',
    },
    () => {
      customerMode = false;
      staffExitAuthorized = true;
      try {
        showView('photobooth');
      } finally {
        staffExitAuthorized = false;
      }
    },
  );
});

/**
 * The site root: the photobooth alone, full width with no menus and no sign-in, since it needs only
 * the camera, this device's gallery and its printer. Kontrol staf leads to /admin.
 */
function openGuest(): void {
  document.querySelector<HTMLElement>('.shell')!.hidden = false;
  customerMode = true;
  showView('photobooth');
  void gallery.refresh();
  // Every run starts at Bayar; the layouts stay shut until the booth's QRIS is paid.
  if (!onServer) return booth.setPaywall(blockedPaywall('Pembayaran butuh server booth. Buka photobooth dari alamat komputer booth.'));
  booth.setPaywall(blockedPaywall('Menyiapkan pembayaran…'));
  void startGuestPayments();
}

/**
 * Payments for this device's booth. Guests never pick a booth: the device keeps the one it has, or
 * takes the first active booth and goes straight to Bayar. Staff move a device in /admin, menu Booth.
 */
async function startGuestPayments(): Promise<void> {
  try {
    const { points } = (await (await fetch('/api/public/sites')).json()) as Sites;
    const active = points.filter((point) => point.active);
    const stored = readStored(DEVICE_POINT_KEY);
    const boothId = active.some((point) => point.id === stored) ? stored : active[0]?.id;
    if (!boothId) return booth.setPaywall(blockedPaywall('Belum ada booth aktif. Tambahkan di /admin, menu Booth.'));
    if (boothId !== stored) {
      // The layouts and price follow the booth, so reload them for the one this device just took.
      writeStored(DEVICE_POINT_KEY, boothId);
      reloadContent();
    }
    const ops = await openGuestSales(backend, boothId);
    guestSales = ops && { ops, boothId };
    booth.setPaywall(ops ? qrisPaywall(ops, boothId) : blockedPaywall('Pemilik Dusun Bambu belum diatur di server booth.'));
  } catch (error) {
    console.error('Photobooth payments unavailable', error);
    booth.setPaywall(blockedPaywall('Pembayaran tidak tersambung ke server booth. Muat ulang halaman ini.'));
  }
}

/** Heartbeats wait for the first camera start, so a page load never reports a camera as unplugged. */
let heartbeats = false;

async function startBusiness(account: Account): Promise<Ops> {
  let redraw = () => {};
  const server = onServer
    ? await openServerRecords(APP_VERSION, {
        onFailure: (message) => notice(message, 'error'),
        onVersion: () => notice('Server booth sudah memakai versi baru. Muat ulang halaman ini supaya data tetap cocok.', 'warn'),
        onRoles: (overrides) => {
          setRoleOverrides(overrides);
          redraw();
        },
      })
    : null;
  if (server) useBlobServer();
  const records = server ?? (await openRecords(() => notice('Perangkat ini gagal menyimpan perubahan terakhir. Biarkan jendela ini terbuka dan hubungi bantuan.', 'error')));
  const store = new OpsStore(records, account.id, account.business);
  const ops = new Ops(store, account, {
    toast: (message, kind) => notice(message, kind),
    devicePointId: () => sites?.devicePointId() ?? null,
  });
  ops.server = server;
  redraw = () => store.emit();
  ops.sites = await backend.sites();
  const router = mountOpsRouter(ops, showView);
  const session = mountSessionPanel(ops, {
    grab: currentFrame,
    countdown: (seconds) => booth.countdown(seconds),
    flash: () => booth.flash(),
    stage: stageEl,
    stageCard: document.querySelector<HTMLElement>('.stage-card')!,
    cameraLive: () => state.cameraLive,
    onSaved: () => void gallery.refresh(),
    openStaffControls: () => {
      if (customerMode) boothModeToggle.click();
      else {
        staffExitAuthorized = true;
        try { showView('photobooth'); }
        finally { staffExitAuthorized = false; }
      }
    },
  });
  const presets = mountPresetPanel(ops, {
    captureFace,
    countdown: (seconds) => booth.countdown(seconds),
    flash: () => booth.flash(),
    share: (blob, name) => void shareDialog.open(blob, name),
    onSaved: () => void gallery.refresh(),
  });
  const gate = mountGatePanel(ops, { captureFaces, flash: () => booth.flash() });
  business = { ops, router, session, presets, gate };

  // The device's camera follows its booth's setup: a DSLR on the network, the simulator, or the
  // webcam. Saving the setup on Devices builds the driver again and restarts the preview.
  const attachCamera = () => {
    const boothId = sites?.devicePointId();
    const profile = boothId ? ops.cameraProfile(boothId) : null;
    ops.camera?.close?.();
    ops.camera = profile?.driver === 'dslr' && profile.dslr
      ? new DslrDriver(profile.dslr)
      : profile?.driver === 'edsdk'
        ? new SimulatedEdsdk(() => ops.cameraProfile(boothId!).preview)
        : new WebcamDriver(() => (video.srcObject as MediaStream | null)?.getVideoTracks()[0] ?? null);
    if (profile) void ops.camera.apply('preview', profile.preview).catch(() => {});
    ops.camera.onChange((camera) => {
      const id = sites?.devicePointId();
      if (id && heartbeats) ops.heartbeat(id, camera);
    });
  };
  attachCamera();
  document.addEventListener('vto:camera-changed', () => {
    attachCamera();
    // On a photobooth screen without the live view, the new camera waits for the next one that has it.
    if (state.view !== 'photobooth' || boothWantsCamera) void boot();
  });

  return ops;
}

async function start(): Promise<void> {
  onServer = await hasServer();
  backend = onServer ? createServerBackend() : createLocalBackend(browserStore());
  // The address picks the app: / is the photobooth for guests, /admin is the staff app behind the
  // sign-in. An invitation link still goes to its sign-up form.
  if (location.pathname.replace(/\/+$/, '') !== ADMIN_PATH && !location.hash.startsWith('#invite=')) return openGuest();
  const session = await signedIn(backend);
  const { account } = session;
  document.querySelector<HTMLElement>('.shell')!.hidden = false;
  sites = mountSitesView(backend, account, {
    captureCounts: countByPoint,
    onDevicePoint: () => {
      if (state.view === 'dashboard') void dashboard?.refresh();
      // This computer now runs as another booth, with that booth's layouts, backdrops and AI.
      reloadContent();
    },
    editBooth: (list, point, locationId, done) => business && openBoothWizard({ ops: business.ops, backend, sites: list, point, locationId, onDone: done }),
    onSites: (latest) => {
      if (business) business.ops.sites = latest;
    },
  });
  await sites.refresh();
  const ops = await startBusiness(account);
  ops.accounts = backend;
  try {
    if (backend.me) ops.useServer(await backend.me());
    ops.adoptSession(session.member);
  } catch (error) {
    // Removed from the team since the last visit: back to the sign-in screen.
    await backend.signOut();
    alert((error as Error).message);
    location.reload();
    return;
  }
  // Telemetry and alerts every 30 seconds; the retention purge on start and every 6 hours. They
  // start once the server has named who uses this device, so their records carry that person.
  const tick = async () => {
    ops.sites = await backend.sites();
    const id = sites?.devicePointId();
    if (id && heartbeats) ops.heartbeat(id, ops.camera?.state() ?? { connected: state.cameraLive, battery: null, applied: null });
    else ops.checkAlerts();
    ops.expirePayments();
  };
  void tick();
  setInterval(() => void tick(), 30_000);
  void ops.purgeExpired();
  setInterval(() => void ops.purgeExpired(), 6 * 3_600_000);
  await ops.refreshMembers();
  mountAccountButton(backend, session, () => ROLES[ops.actor()?.role ?? 'operator'].label);
  // The menus follow whoever uses the device, including after a PIN switch.
  const applyAccess = () => ui.setAllowed((view) => mayOpen(ops, view));
  applyAccess();
  ops.store.subscribe(applyAccess);
  dashboard = mountDashboard(backend, {
    pointLabel: (id) => sites!.pointLabel(id),
    onNavigate: showView,
    onShots: openShots,
    menu: () => renderMenuCards(ops, showView),
    attention: () => menuAttention(ops, showView),
    printers: () => ops.state.printers,
    orders: () => ops.state.orders,
  });
  ops.store.subscribe(() => {
    if (state.view === 'dashboard') void dashboard?.refresh();
  });
  // The top bar: Panduan walks through the page on screen, the bell counts what is still open.
  const guideButton = document.querySelector<HTMLButtonElement>('#guideButton')!;
  guideButton.addEventListener('click', () => startTour(state.view));
  const inboxButton = document.querySelector<HTMLButtonElement>('#inboxButton')!;
  const inboxCount = document.querySelector<HTMLElement>('#inboxCount')!;
  inboxButton.hidden = false;
  inboxButton.addEventListener('click', () => showView('inbox'));
  const countInbox = () => {
    const open = openCount(ops.state);
    inboxCount.textContent = String(open);
    inboxCount.hidden = open === 0;
  };
  countInbox();
  ops.store.subscribe(countInbox);
  // A guest asking for staff shows up on every staff screen at once, not only on Bantuan.
  const heard = new Set(ops.state.helps.map((help) => help.id));
  ops.store.subscribe(() => {
    for (const help of ops.state.helps) {
      if (heard.has(help.id)) continue;
      heard.add(help.id);
      if (help.status !== 'waiting' || !mayOpen(ops, 'help')) continue;
      const text = `${ops.boothName(help.boothId)} minta bantuan: ${HELP_CATEGORIES[help.category]}.`;
      notice(text, 'warn');
      ringStaff(text);
    }
  });
  // The system notification needs the staff's yes once, asked on their first click.
  document.addEventListener('click', () => {
    if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
  }, { once: true });
  // Staff land on the Dashboard, the first page of the short admin menu; without it on Transaksi,
  // or on the photobooth. Pages left off the menu open by address, such as /admin#settings.
  const linked = location.hash.slice(1) as View;
  const landing: View = (isOpsView(linked) || linked === 'dashboard') && mayOpen(ops, linked) ? linked : mayOpen(ops, 'dashboard') ? 'dashboard' : mayOpen(ops, 'sales') ? 'sales' : 'photobooth';
  // The page starts on the dashboard, so showing it again needs its numbers drawn by hand.
  if (landing === state.view) void dashboard.refresh();
  else showView(landing);
  void gallery.refresh();
  heartbeats = true;
  const id = sites.devicePointId();
  if (id && ops.camera) ops.heartbeat(id, ops.camera.state());
}

// An error no handler caught still reaches the person at the screen, once per message a minute.
const reported = new Map<string, number>();
function reportUncaught(reason: unknown): void {
  const message = reason instanceof Error ? reason.message : String(reason ?? 'Kesalahan tidak dikenal');
  // The browser raises this for layout timing; it never means something broke.
  if (message.includes('ResizeObserver loop')) return;
  console.error(reason);
  if (Date.now() - (reported.get(message) ?? 0) < 60_000) return;
  reported.set(message, Date.now());
  notice(`Terjadi kesalahan: ${message}`, 'error');
}
window.addEventListener('error', (event) => reportUncaught(event.error ?? event.message));
window.addEventListener('unhandledrejection', (event) => reportUncaught(event.reason));

void start();

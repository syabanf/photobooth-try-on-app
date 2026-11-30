import type { FaceLandmarker, GestureRecognizer, ImageSegmenter, NormalizedLandmark, PoseLandmarker } from '@mediapipe/tasks-vision';
import { faceOutline, glassesFrame, hatFrame, itemRect, packFrame, unpackFrame, type HeadFrame } from './anchors';
import { CAMERA_MESSAGES, classifyCameraError, startCamera } from './camera';
import { describeSource, readSource, type OpenedSource } from './camera-source';
import { pickCamera } from './camera-picker';
import { cropFace } from './faces';
import { mountGatePanel } from './ops/ui/gate-panel';
import { mountPresetPanel } from './ops/ui/preset-panel';
import { CaptureTrigger, type TriggerState } from './capture-trigger';
import { DEFAULT_ITEMS, createUploadItem, loadImage, placementOf, type CatalogItem, type Category, type ItemImage } from './catalog';
import { DEBUG, drawLandmarkDots } from './debug';
import { CONTROL, NOMINAL_SHAPE, garmentControls, readBody, torsoQuad } from './garment';
import { OneEuroFilter } from './filter';
import { mlsSimilarity, type ControlPair, type Vec } from './mls';
import { GarmentLayer } from './render/garment-layer';
import { Overlay, canvasToBlob, captureFrame, type ItemShadow } from './render/overlay';
import { detectFace, detectFaces, getFaceLandmarker } from './tracking/face';
import { NO_HAND, getGestureRecognizer, readHand } from './tracking/gesture';
import { HandCursor } from './hand-cursor';
import { detectPose, getPoseLandmarker } from './tracking/pose';
import { getSegmenter, segmentForVideo, type SegmentMask } from './tracking/segmenter';
import { nextTimestamp } from './tracking/vision';
import { COMMONS_HATS, loadStoreCatalog } from './store-catalog';
import { CAMERA_VIEWS, isOpsView, mountUi, type Mode, type StatusKind, type View } from './ui';
import { mountBoothPanel } from './booth-panel';
import { NO_BACKGROUND, drawBackdrop, type Background } from './backgrounds';
import { BackgroundLayer } from './render/background-layer';
import { StickerLayer, drawStickers, type PlacedSticker } from './stickers';
import { coverCrop } from './fit';
import { countByPoint, saveShot } from './gallery';
import { mountGalleryView, type GalleryFilter } from './gallery-view';
import { mountShareDialog } from './share-dialog';
import { composeBooth, runBoothSession, shotsFor } from './photobooth';
import { readStoredKey, storeKey } from './decart-key';
import type { RealTimeClient } from '@decartai/sdk';
import { browserStore, createLocalBackend, type AccountBackend } from './account/backend';
import { createServerBackend, hasServer } from './account/server-backend';
import { useBlobServer } from './ops/blobs';
import { openServerRecords } from './ops/server-store';
import { APP_VERSION } from './version';
import { openRecords } from './ops/big-store';
import type { Account } from './account/model';
import { mountAccountButton, signedIn } from './auth-screen';
import { ROLES, setRoleOverrides } from './ops/access';
import { mountSitesView, type SitesView } from './sites-view';
import { mountDashboard, type DashboardView } from './dashboard-view';
import { OpsStore } from './ops/store';
import { Ops } from './ops/ops';
import { SimulatedEdsdk, WebcamDriver } from './ops/adapters';
import { DslrDriver } from './dslr/driver';
import { mayOpen, mountOpsRouter, type OpsRouter } from './ops/ui/router';
import { mountSessionPanel } from './ops/ui/session-panel';
import { renderToday } from './ops/ui/today';
import { notice } from './ops/ui/kit';
import { confirmDialog } from './dialogs';

/**
 * Sample products from dummyjson.com and hats from Wikimedia fill the try-on rail in development.
 * A production build leaves them out unless VITE_DEMO_CATALOG=1, so customers see only the
 * venue's own items and the booth never waits on those sites.
 */
const DEMO_CATALOG = import.meta.env.DEV || import.meta.env.VITE_DEMO_CATALOG === '1';

/** The Decart SDK (and LiveKit behind it) loads the first time someone uses AI mode or an AI blend. */
const decartSdk = () => import('./decart');

/** One Euro settings for landmarks in pixels: steady while the wearer holds still, quick to follow a turn. */
const TRACK_FILTER = { minCutoff: 1.2, beta: 0.01 };
const LOST_FRAME_GRACE = 8;
/** Frames between segmentation passes. The body silhouette drifts slowly next to the landmarks. */
const SEGMENT_EVERY = 2;
const MESH_COLUMNS = 8;
const MESH_ROWS = 10;

/** Back to front, so hats cover glasses and both sit over clothing. */
const DRAW_ORDER: readonly Category[] = ['clothing', 'glasses', 'hat'];

type RigidCategory = 'glasses' | 'hat';
type Detector = 'face' | 'pose';

const DETECTOR_OF: Record<Category, Detector> = { glasses: 'face', hat: 'face', clothing: 'pose' };
const FRAME_OF: Record<RigidCategory, (lm: NormalizedLandmark[], w: number, h: number) => HeadFrame> = {
  glasses: glassesFrame,
  hat: hatFrame,
};
/** The shadow each item casts on the face, in frame widths: a brim falls further than a pair of frames. */
const SHADOW_OF: Record<RigidCategory, ItemShadow> = {
  glasses: { drop: 0.03, blur: 0.02, alpha: 0.25 },
  hat: { drop: 0.06, blur: 0.05, alpha: 0.35 },
};
const frameFilters: Record<RigidCategory, OneEuroFilter> = {
  glasses: new OneEuroFilter(TRACK_FILTER),
  hat: new OneEuroFilter(TRACK_FILTER),
};
const garmentFilter = new OneEuroFilter(TRACK_FILTER);

const video = document.querySelector<HTMLVideoElement>('#cam')!;
const remoteVideo = document.querySelector<HTMLVideoElement>('#remote')!;
const overlay = new Overlay(document.querySelector<HTMLCanvasElement>('#overlay')!);
const garmentLayer = new GarmentLayer();
const handCursor = new HandCursor();
const backgroundLayer = new BackgroundLayer();
const stickers = new StickerLayer(document.querySelector<HTMLElement>('.stage-card')!, () => visibleVideo());
/** ✌️ in Try on: a 3 second countdown, then one snapshot. */
const snapTrigger = new CaptureTrigger({ gestures: ['Victory'], holdFrames: 8, countdownMs: 3000, cooldownMs: 3000 });
/** ✌️ in Photobooth: start at once, since every shot already has its own countdown. */
const boothTrigger = new CaptureTrigger({ gestures: ['Victory'], holdFrames: 8, countdownMs: 0, cooldownMs: 1000 });

const state = {
  activeTab: 'glasses' as Category,
  items: [...(DEMO_CATALOG ? COMMONS_HATS : []), ...DEFAULT_ITEMS],
  worn: { glasses: null, hat: null, clothing: null } as Record<Category, CatalogItem | null>,
  images: { glasses: null, hat: null, clothing: null } as Record<Category, ItemImage | null>,
  /** Rigid placement for face items; clothing uses the garment mesh instead. */
  smoothed: { glasses: null, hat: null } as Record<RigidCategory, HeadFrame | null>,
  /** The face oval on screen, which keeps an item's shadow off the room behind the head. */
  faceOutline: null as Vec[] | null,
  garment: null as ControlPair[] | null,
  /** Live size trim per category, so one catalog suits different builds and camera distances. */
  size: { glasses: 1, hat: 1, clothing: 1 } as Record<Category, number>,
  lostFrames: { face: 0, pose: 0 } as Record<Detector, number>,
  lastVideoTime: -1,
  frameCount: 0,
  rafId: 0,
  cameraLive: false,
  face: null as FaceLandmarker | null,
  pose: null as PoseLandmarker | null,
  gesture: null as GestureRecognizer | null,
  segmenter: null as ImageSegmenter | null,
  mask: null as SegmentMask | null,
  status: '',
  /** Last message the render loop wrote, so it only overwrites its own text. */
  loopStatus: null as string | null,
  mode: 'local' as Mode,
  /** The index-and-thumb cursor, for working the app from a step back. */
  handControl: false,
  decart: null as RealTimeClient | null,
  view: 'tryon' as View,
  background: NO_BACKGROUND,
  /** A backdrop tile under the mouse, shown instead of the chosen one until the pointer leaves. */
  hoverBackground: null as Background | null,
  previewBusy: false,
  booth: {
    running: false,
    cancelled: false,
    /** False after a run until the hand drops, so a ✌️ held through the photos does not restart it. */
    armed: true,
  },
};

const ui = mountUi(document.body, {
  onCategory(category) {
    state.activeTab = category;
    refreshUi();
  },
  onSize(factor) {
    state.size[state.activeTab] = factor;
  },
  onSelect: toggleItem,
  onUpload(file) {
    if (file.type !== 'image/png') {
      setStatus('Unggah PNG dengan latar transparan.', 'warn');
      return;
    }
    const item = createUploadItem(file, state.activeTab);
    state.items.push(item);
    showView('tryon');
    void wear(item);
  },
  onSnapshot: takeSnapshot,
  onView: showView,
  onCapture() {
    if (state.view === 'photobooth') void startPhotobooth();
    else if (state.view === 'tryon') void takeSnapshot();
    // The booth flow has its own start button; the accent button leaves it alone mid-session.
    else if (state.view !== 'session') showView('tryon');
  },
  onMode: switchMode,
  onConnectAi: connectAi,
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
  onRetry() {
    void (state.cameraLive ? loadNeededDetectors() : boot());
  },
});

const shareDialog = mountShareDialog();

const booth = mountBoothPanel({
  onStart: () => void startPhotobooth(),
  onCancel: () => (state.booth.cancelled = true),
  onOpenGallery: () => showView('gallery'),
  onShare: (sheet) => void shareDialog.open(sheet, `photobooth-${Date.now()}`),
  onBackground(background) {
    state.background = background;
    state.hoverBackground = null;
    if (background.kind !== 'none') void loadSegmenter();
    schedulePreview();
  },
  onBackgroundHover(background) {
    state.hoverBackground = background;
    if (background && background.kind !== 'none') void loadSegmenter();
  },
  onSettingsChange: schedulePreview,
  onSticker: (sticker) => stickers.add(sticker),
  onClearStickers: () => stickers.clear(),
});

/** The shots a dashboard number asked for, waiting for the gallery to open. */
let shotFilter: GalleryFilter | null = null;
const gallery = mountGalleryView({
  onNewBooth: () => showView('photobooth'),
  onCount: (count) => ui.setGalleryCount(count),
  onShare: (shot) => void shareDialog.open(shot.blob, `${shot.kind}-${shot.createdAt}`),
  pointLabel: (id) => sites?.pointLabel(id) ?? null,
});

/** The booth server when the page came from it; otherwise this browser keeps everything. */
let backend: AccountBackend;
let onServer = false;
/** Set once someone signs in; the camera and the models wait for that. */
let sites: SitesView | null = null;
let dashboard: DashboardView | null = null;

/** The camera is on screen and drawn here: try-on overlays, backdrops and tracking apply. */
function onDevice(): boolean {
  return state.mode === 'local' && CAMERA_VIEWS.includes(state.view);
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
  if (customerMode && state.view === 'session' && view !== 'session') {
    setStatus('Buka Kontrol staf untuk keluar dari booth.', 'warn');
    return;
  }
  state.view = view;
  ui.setView(view);
  // The camera starts on the first page that needs it, so a manager's laptop never asks for it.
  if (CAMERA_VIEWS.includes(view) && !cameraRequested) {
    cameraRequested = true;
    void boot();
  }
  updateCustomerShell();
  stickers.setVisible(view === 'photobooth');
  if (view !== 'photobooth') booth.showPreview(null);
  if (view === 'photobooth') {
    // Load segmentation up front so hovering a backdrop previews it at once.
    void loadSegmenter();
    schedulePreview();
  }
  // A dashboard number opens the gallery filtered once; any other way in shows every shot.
  if (view === 'gallery') {
    void gallery.show(shotFilter);
    shotFilter = null;
  }
  if (view === 'sites') void sites?.refresh();
  if (view === 'dashboard') void dashboard?.refresh();
  if (isOpsView(view)) business?.router.show(view);
  else business?.router.hide();
  if (view === 'session') business?.session.show();
  else business?.session.hide();
  if (view === 'presets') business?.presets.show();
  else business?.presets.hide();
  if (view === 'gate') business?.gate.show();
  else business?.gate.hide();
  syncLoop();
}

/** The video on screen: Decart's generated stream once it arrives, otherwise the camera. */
function visibleVideo(): HTMLVideoElement {
  return state.mode === 'ai' && !remoteVideo.hidden ? remoteVideo : video;
}

const stageEl = document.querySelector<HTMLElement>('.stage')!;

/** Shapes the stage like the video on screen, so no height goes to letterbox bars. */
function fitStage(): void {
  const source = visibleVideo();
  if (source.videoWidth && source.videoHeight) {
    stageEl.style.aspectRatio = `${source.videoWidth} / ${source.videoHeight}`;
  }
}
for (const element of [video, remoteVideo]) {
  element.addEventListener('loadedmetadata', fitStage);
  element.addEventListener('resize', fitStage);
}

/** What the viewer sees right now, including the garment. */
function currentFrame(): HTMLCanvasElement {
  const source = visibleVideo();
  return captureFrame(source, source === video ? overlay.canvas : null);
}

/** A photobooth shot: the frame plus the stickers placed on it. */
function boothFrame(): HTMLCanvasElement {
  const frame = currentFrame();
  drawStickers(frame, stickers.list());
  return frame;
}

/** The backdrop as a still at camera size, for Decart's reference; null for blur, which has no picture. */
async function scenePicture(background: Background): Promise<Blob | null> {
  if (background.kind === 'blur') return null;
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  drawBackdrop(canvas.getContext('2d')!, background, canvas.width, canvas.height);
  return canvasToBlob(canvas, 'image/jpeg', 0.9);
}

/** Has Decart redraw one shot in the scene, fits the result back to the shot's size, then adds the stickers. */
async function blendShot(
  shot: HTMLCanvasElement,
  placed: readonly PlacedSticker[],
  apiKey: string,
  scene: Promise<Blob | null>,
): Promise<HTMLCanvasElement> {
  const { blendIntoScene } = await decartSdk();
  const blended = await createImageBitmap(await blendIntoScene(apiKey, await canvasToBlob(shot, 'image/jpeg', 0.92), await scene));
  const out = document.createElement('canvas');
  out.width = shot.width;
  out.height = shot.height;
  const crop = coverCrop(blended.width, blended.height, out.height / out.width);
  out.getContext('2d')!.drawImage(blended, crop.x, crop.y, crop.w, crop.h, 0, 0, out.width, out.height);
  drawStickers(out, placed);
  return out;
}

function shownBackground(): Background {
  return state.hoverBackground ?? state.background;
}

/** The backdrop only applies in the photobooth, and needs the on-device segmenter. */
function backgroundActive(): boolean {
  return state.view === 'photobooth' && shownBackground().kind !== 'none';
}

/** Redraws the sheet preview from the live camera: what Start would print right now. */
async function refreshPreview(): Promise<void> {
  if (state.view !== 'photobooth' || state.booth.running || state.previewBusy) return;
  if (!state.cameraLive || visibleVideo().videoWidth === 0) {
    booth.showPreview(null);
    return;
  }
  state.previewBusy = true;
  try {
    const settings = booth.settings();
    const shot = boothFrame();
    const shots = Array.from({ length: shotsFor(settings.layout) }, () => shot);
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
  previewTimer = window.setTimeout(() => void refreshPreview(), 120);
}

async function startPhotobooth(): Promise<void> {
  if (state.booth.running) return;
  if (!state.cameraLive) {
    setStatus('Nyalakan kamera dulu.', 'warn');
    return;
  }
  const settings = booth.settings();
  const blend = settings.blend === 'ai';
  if (blend && state.background.kind === 'none') {
    setStatus('Pilih latar untuk paduan AI.', 'warn');
    return;
  }
  if (blend && !settings.apiKey) {
    setStatus('Tempel API key Decart untuk paduan AI.', 'warn');
    return;
  }
  const total = shotsFor(settings.layout);
  // Each blend starts as soon as its shot is taken, so Decart works through the next countdown.
  const scene = blend ? scenePicture(state.background) : Promise.resolve(null);
  const blends: Promise<HTMLCanvasElement>[] = [];
  state.booth.running = true;
  state.booth.cancelled = false;
  booth.setRunning(true);
  booth.progress(0, total);
  setStatus('Photobooth berjalan. Ayo bergaya.', 'info');

  try {
    const shots = await runBoothSession(total, settings.seconds, {
      // The blend adds the stickers after Decart, so the model never redraws them.
      capture: blend ? currentFrame : boothFrame,
      countdown: (seconds) => booth.countdown(seconds),
      flash: () => booth.flash(),
      shot: (index, _total, frame) => {
        booth.progress(index + 1, total);
        if (!blend) return;
        const pending = blendShot(frame, [...stickers.list()], settings.apiKey, scene);
        // Handled by Promise.all below; this stops a failure during the run, or after a cancel, going unhandled.
        pending.catch(() => {});
        blends.push(pending);
      },
      cancelled: () => state.booth.cancelled,
    });
    if (!shots) {
      setStatus('Photobooth dibatalkan.', 'info');
      return;
    }
    if (blend) {
      booth.working('Memadukan dengan AI…');
      setStatus(`Decart sedang memadukan ${total} foto ke latar…`, 'info');
    }
    const final = blend ? await Promise.all(blends) : shots;
    const sheet = await composeBooth(final, settings.layout, settings.frame, settings.caption, new Date());
    const blob = await canvasToBlob(sheet);
    await saveShot(blob, 'photobooth', devicePoint(), settings.layout);
    booth.setResult(blob);
    await gallery.refresh();
    setStatus('Lembar foto tersimpan di galeri.', 'ok');
  } catch (e) {
    console.error(e);
    // The Decart SDK rejects with plain { code, message } objects rather than Errors.
    const reason = (e as { message?: string } | null)?.message ?? String(e);
    setStatus(blend ? `Paduan AI gagal: ${reason}` : 'Photobooth gagal.', 'error');
  } finally {
    state.booth.running = false;
    state.booth.armed = false;
    booth.setRunning(false);
    booth.hideHud();
  }
}

/** Swaps between the on-device overlay and the generated stream coming back from Decart. */
function switchMode(mode: Mode): void {
  if (state.mode === mode) return;
  state.mode = mode;
  ui.setMode(mode);

  if (mode === 'local') {
    state.decart?.disconnect();
    state.decart = null;
    remoteVideo.hidden = true;
    remoteVideo.srcObject = null;
    video.hidden = false;
    overlay.canvas.hidden = false;
    syncLoop();
    setStatus('Siap', 'ok');
    return;
  }

  overlay.clear();
  syncLoop();
  setStatus('Tempel API key Decart, lalu tekan Hubungkan.');
}

async function connectAi(apiKey: string): Promise<void> {
  if (!apiKey) {
    setStatus('Mode ini butuh API key Decart.', 'warn');
    return;
  }
  const stream = video.srcObject as MediaStream | null;
  if (!stream) {
    setStatus('Nyalakan kamera dulu.', 'warn');
    return;
  }

  storeKey(apiKey);
  setStatus('Menghubungkan ke Decart…');
  try {
    const { connect: connectDecart, wearGarment } = await decartSdk();
    state.decart = await connectDecart(apiKey, stream, {
      onRemoteStream(remote) {
        remoteVideo.srcObject = remote;
        remoteVideo.hidden = false;
        video.hidden = true;
        overlay.canvas.hidden = true;
        setStatus('Streaming ke Decart. Ditagih per detik.', 'ok');
      },
      onClosed: (reason) => setStatus(`Decart: ${reason}`, 'warn', true),
      onError: (message) => setStatus(`Decart: ${message}`, 'error'),
    });
    const worn = state.worn.clothing;
    if (worn) await wearGarment(state.decart, worn);
  } catch (e) {
    console.error(e);
    setStatus(e instanceof Error ? `Decart: ${e.message}` : 'Decart tidak bisa dihubungi.', 'error', true);
  }
}

function setStatus(text: string, kind: StatusKind = 'info', retry = false): void {
  if (state.status === text) return;
  state.status = text;
  ui.setStatus(text, kind, retry);
}

function wornCategories(): Category[] {
  return DRAW_ORDER.filter((category) => state.worn[category] !== null);
}

function neededDetectors(): Set<Detector> {
  return new Set(wornCategories().map((category) => DETECTOR_OF[category]));
}

function refreshUi(): void {
  ui.setTabs(state.activeTab, wornCategories());
  ui.setSize(state.size[state.activeTab]);
  ui.renderStrip(
    state.items.filter((item) => item.category === state.activeTab),
    state.worn[state.activeTab]?.id ?? null,
  );
}

function forget(category: Category): void {
  if (category === 'clothing') {
    state.garment = null;
    garmentFilter.reset();
  } else {
    state.smoothed[category] = null;
    frameFilters[category].reset();
  }
}

function takeOff(category: Category): void {
  state.worn[category] = null;
  state.images[category] = null;
  forget(category);
  refreshUi();
}

async function wear(item: CatalogItem): Promise<void> {
  const { category } = item;
  state.worn[category] = item;
  state.images[category] = null;
  forget(category);
  refreshUi();
  try {
    const image = await loadImage(item.src);
    if (state.worn[category] === item) state.images[category] = image;
  } catch {
    setStatus(`${item.name} tidak bisa dibaca.`, 'error');
    takeOff(category);
    return;
  }
  if (state.cameraLive) await loadNeededDetectors();
}

function toggleItem(item: CatalogItem): void {
  if (state.mode === 'ai') {
    if (item.category !== 'clothing') {
      setStatus('Decart AI hanya mengganti pakaian.', 'warn');
      return;
    }
    state.worn.clothing = item;
    refreshUi();
    const client = state.decart;
    if (client) {
      decartSdk()
        .then(({ wearGarment }) => wearGarment(client, item))
        .catch((e) => setStatus(`Decart: ${e.message}`, 'error'));
    }
    return;
  }
  if (state.worn[item.category]?.id === item.id) takeOff(item.category);
  else void wear(item);
}

async function loadNeededDetectors(): Promise<boolean> {
  const missing = [...neededDetectors()].filter((detector) => state[detector] === null);
  if (missing.length === 0) {
    setStatus('Siap', 'ok');
    return true;
  }
  setStatus('Memuat model…');
  try {
    for (const detector of missing) {
      if (detector === 'face') state.face = await getFaceLandmarker();
      else state.pose = await getPoseLandmarker();
    }
    if (neededDetectors().has('pose')) void loadSegmenter();
    setStatus('Siap', 'ok');
    return true;
  } catch (e) {
    console.error(e);
    setStatus('Model pelacak gagal dimuat. Periksa koneksi internet.', 'error', true);
    return false;
  }
}

/** Segmentation only sharpens the result, so a failure leaves the garment drawn without occlusion. */
async function loadSegmenter(): Promise<void> {
  if (state.segmenter) return;
  try {
    state.segmenter = await getSegmenter();
  } catch (e) {
    console.warn('Segmentation unavailable, drawing the garment without occlusion', e);
  }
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

async function takeSnapshot(): Promise<void> {
  if (!state.cameraLive) {
    setStatus('Nyalakan kamera dulu.', 'warn');
    return;
  }
  try {
    await saveShot(await canvasToBlob(currentFrame()), 'snapshot', devicePoint());
    await gallery.refresh();
    setStatus('Foto tersimpan di galeri.', 'ok');
  } catch (e) {
    setStatus('Foto gagal.', 'error');
    console.error(e);
  }
}

function detectAll(needed: Set<Detector>, timestamp: number): Record<Detector, NormalizedLandmark[] | null> {
  return {
    face: needed.has('face') && state.face ? detectFace(state.face, video, timestamp) : null,
    pose: needed.has('pose') && state.pose ? detectPose(state.pose, video, timestamp) : null,
  };
}

function drawRigid(category: RigidCategory, lm: NormalizedLandmark[] | null, width: number, height: number): void {
  const item = state.worn[category];
  const image = state.images[category];
  if (!item || !image) return;

  if (lm) {
    const raw = packFrame(FRAME_OF[category](lm, width, height));
    state.smoothed[category] = unpackFrame(frameFilters[category].filter(raw, performance.now() / 1000));
  } else if (state.lostFrames.face > LOST_FRAME_GRACE) {
    forget(category);
  }

  const frame = state.smoothed[category];
  if (!frame) return;
  overlay.draw({
    frame,
    image: image.source,
    rect: itemRect(frame, placementOf(item, state.size[category]), image),
    shadow: SHADOW_OF[category],
    face: state.faceOutline,
    video,
  });
}

/** Warps the garment onto the pose skeleton so it follows the torso and the arms. */
function drawClothing(lm: NormalizedLandmark[] | null, width: number, height: number): void {
  const item = state.worn.clothing;
  const image = state.images.clothing;
  if (!item || !image) return;

  const body = lm ? readBody(lm, width, height) : null;
  if (body) {
    const shape = image.shape ?? NOMINAL_SHAPE;
    const next = garmentControls(shape, body, item.scale * state.size.clothing, image);
    const eased = garmentFilter.filter(next.flatMap((c) => [c.to.x, c.to.y]), performance.now() / 1000);
    state.garment = next.map((c, i) => ({ from: c.from, to: { x: eased[i * 2], y: eased[i * 2 + 1] } }));
  } else if (state.lostFrames.pose > LOST_FRAME_GRACE) {
    forget('clothing');
  }

  if (!state.garment) return;
  const layer = garmentLayer.render({
    image: image.source,
    deform: mlsSimilarity(state.garment),
    columns: MESH_COLUMNS,
    rows: MESH_ROWS,
    video,
    width,
    height,
    mask: state.mask,
    neck: state.garment[CONTROL.NECK].to,
    torso: torsoQuad(state.garment),
  });
  overlay.ctx.drawImage(layer, 0, 0);
}

function trackingStatus(needed: Set<Detector>): { text: string; kind: StatusKind } | null {
  if (needed.has('face') && state.lostFrames.face > LOST_FRAME_GRACE) {
    return { text: 'Wajah tidak terdeteksi.', kind: 'warn' };
  }
  if (needed.has('pose') && state.lostFrames.pose > LOST_FRAME_GRACE) {
    return { text: 'Mundur sedikit agar kedua bahu terlihat.', kind: 'warn' };
  }
  return null;
}

/** Shows a loop message, or restores "Ready" once the loop has nothing to say and nobody else wrote since. */
function setLoopStatus(next: { text: string; kind: StatusKind } | null): void {
  if (next) {
    setStatus(next.text, next.kind);
    state.loopStatus = next.text;
  } else if (state.loopStatus !== null) {
    if (state.status === state.loopStatus) setStatus('Siap', 'ok');
    state.loopStatus = null;
  }
}

/** ✌️ handling: a snapshot countdown on Try on, an immediate run on Photobooth. */
function gestureCapture(gesture: string | null): TriggerState {
  const idle: TriggerState = { secondsLeft: null, capture: false };
  if (state.booth.running) return idle;
  if (state.view === 'photobooth') {
    if (gesture === null) state.booth.armed = true;
    if (state.booth.armed && boothTrigger.update(gesture, performance.now()).capture) void startPhotobooth();
    return idle;
  }
  return state.view === 'tryon' ? snapTrigger.update(gesture, performance.now()) : idle;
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
  const capture = gestureCapture(reading.gesture);

  if (!onDevice()) {
    if (capture.capture) {
      state.loopStatus = null;
      void takeSnapshot();
    } else {
      setLoopStatus(capture.secondsLeft === null ? null : { text: `Memotret dalam ${capture.secondsLeft}…`, kind: 'info' });
    }
    return;
  }

  overlay.resize(width, height);
  const needed = neededDetectors();
  const landmarks = detectAll(needed, timestamp);
  for (const detector of ['face', 'pose'] as const) {
    state.lostFrames[detector] = landmarks[detector] ? 0 : state.lostFrames[detector] + 1;
  }
  if (landmarks.face) state.faceOutline = faceOutline(landmarks.face, width, height);
  else if (state.lostFrames.face > LOST_FRAME_GRACE) state.faceOutline = null;

  state.frameCount += 1;
  if (!(needed.has('pose') || backgroundActive()) || !state.segmenter) state.mask = null;
  else if (state.frameCount % SEGMENT_EVERY === 0) {
    state.mask = segmentForVideo(state.segmenter, video, timestamp);
  }

  overlay.clear();
  if (backgroundActive()) {
    const backdrop = backgroundLayer.render(shownBackground(), video, state.mask, width, height);
    if (backdrop) overlay.ctx.drawImage(backdrop, 0, 0);
  }
  for (const category of wornCategories()) {
    if (category === 'clothing') drawClothing(landmarks.pose, width, height);
    else drawRigid(category, landmarks.face, width, height);
  }

  if (DEBUG) {
    for (const lm of Object.values(landmarks)) {
      if (lm) drawLandmarkDots(overlay.ctx, lm, width, height);
    }
  }

  if (capture.capture) {
    state.loopStatus = null;
    void takeSnapshot();
    return;
  }
  if (capture.secondsLeft !== null) {
    overlay.drawCountdown(capture.secondsLeft);
    setLoopStatus({ text: `Memotret dalam ${capture.secondsLeft}…`, kind: 'info' });
    return;
  }
  setLoopStatus(trackingStatus(needed));
}

function startLoop(): void {
  cancelAnimationFrame(state.rafId);
  state.rafId = requestAnimationFrame(frame);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) cancelAnimationFrame(state.rafId);
  else if (loopShouldRun()) startLoop();
});

async function loadStoreItems(): Promise<void> {
  if (!DEMO_CATALOG) return;
  try {
    const storeItems = await loadStoreCatalog();
    state.items.unshift(...storeItems);
    refreshUi();
  } catch (e) {
    console.warn('Store catalog unavailable, showing bundled samples only', e);
  }
}

/** The open camera source, closed before a different one starts. */
let camera: OpenedSource | null = null;

const cameraName = document.querySelector<HTMLElement>('#cameraName')!;
document.querySelector('#cameraPick')!.addEventListener('click', () => void pickCamera(() => void boot()));
// The Devices page opens the same picker.
document.addEventListener('vto:pick-camera', () => void pickCamera(() => void boot()));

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

async function boot(): Promise<void> {
  ui.setSnapshotEnabled(false);
  const source = readSource();
  cameraName.textContent = describeSource(source);
  setStatus(`Menyalakan ${describeSource(source).toLowerCase()}…`);
  camera?.close();
  camera = null;
  state.cameraLive = false;
  try {
    camera = await startCamera(video, source);
  } catch (e) {
    // IP camera failures carry their own explanation; browser errors map to a known message.
    const own = e instanceof Error && e.name === 'Error';
    setStatus(own ? (e as Error).message : CAMERA_MESSAGES[classifyCameraError(e)], 'error', true);
    console.error(e);
    return;
  }
  state.cameraLive = true;
  state.lastVideoTime = -1;
  ui.setSnapshotEnabled(true);
  void loadGestureRecognizer();
  if ((await loadNeededDetectors()) && loopShouldRun()) startLoop();
}

refreshUi();
ui.setMode('local');
ui.setView('tryon');
stickers.setVisible(false);
/** The preview follows the live camera, backdrop and stickers, so it refreshes on a slow beat too. */
setInterval(() => void refreshPreview(), 1000);
ui.setAiKey(readStoredKey());
void loadStoreItems();

/** The booth business layer, set up once someone signs in. */
let business: { ops: Ops; router: OpsRouter; session: ReturnType<typeof mountSessionPanel>; presets: ReturnType<typeof mountPresetPanel>; gate: ReturnType<typeof mountGatePanel> } | null = null;
let customerMode = false;
let staffExitAuthorized = false;
const boothModeToggle = document.querySelector<HTMLButtonElement>('#boothModeToggle')!;

function updateCustomerShell(): void {
  const atBooth = state.view === 'session' && !!sites?.devicePointId();
  document.querySelector('.shell')!.classList.toggle('booth-customer-mode', atBooth && customerMode);
  boothModeToggle.hidden = !atBooth;
  boothModeToggle.textContent = customerMode ? 'Kontrol staf' : 'Mode pelanggan';
}

boothModeToggle.addEventListener('click', () => {
  if (customerMode) {
    if (business?.session.step() === 'shoot') {
      setStatus('Tunggu pemotretan selesai sebelum membuka kontrol staf.', 'warn');
      return;
    }
    const inSession = business?.session.step() !== 'mode';
    confirmDialog({
      title: 'Buka kontrol staf?',
      message: inSession ? 'Sesi yang berjalan tetap tersimpan agar staf bisa melanjutkannya.' : 'Layar pelanggan ditutup dan menu staf dibuka.',
      confirmLabel: 'Buka kontrol staf',
      async run() {
        customerMode = false;
        staffExitAuthorized = true;
        try {
          showView('dashboard');
        } finally {
          staffExitAuthorized = false;
        }
      },
    });
  } else {
    customerMode = true;
    updateCustomerShell();
  }
});
/** Where each role starts its day: the cashier at the till, the operator at the booth. */
function homeView(ops: Ops): View {
  const role = ops.actor()?.role;
  const home: View = role === 'cashier' ? 'pos' : role === 'operator' ? 'session' : 'dashboard';
  return mayOpen(ops, home) ? home : 'dashboard';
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
    openLocations: () => showView('sites'),
    openStaffControls: () => {
      if (customerMode) boothModeToggle.click();
      else {
        staffExitAuthorized = true;
        try { showView('dashboard'); }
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
    void boot();
  });

  // Telemetry and alerts every 30 seconds; the retention purge on start and every 6 hours.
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
  return ops;
}

async function start(): Promise<void> {
  onServer = await hasServer();
  backend = onServer ? createServerBackend() : createLocalBackend(browserStore());
  const session = await signedIn(backend);
  const { account } = session;
  document.querySelector<HTMLElement>('.shell')!.hidden = false;
  sites = mountSitesView(backend, account, {
    captureCounts: countByPoint,
    onOpenSites: () => showView('sites'),
    onDevicePoint: () => {
      if (state.view === 'dashboard') void dashboard?.refresh();
    },
    onSites: (latest) => {
      if (business) business.ops.sites = latest;
    },
  });
  await sites.refresh();
  // The setup guide's "Link device" step opens the same picker as the dashboard.
  document.addEventListener('vto:pick-device', () => sites?.pickDevicePoint());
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
  await ops.refreshMembers();
  mountAccountButton(backend, session, () => ROLES[ops.actor()?.role ?? 'operator'].label);
  // The menus follow whoever uses the device, including after a PIN switch.
  const applyAccess = () => ui.setAllowed((view) => mayOpen(ops, view));
  applyAccess();
  ops.store.subscribe(applyAccess);
  dashboard = mountDashboard(backend, {
    devicePointId: () => sites!.devicePointId(),
    pointLabel: (id) => sites!.pointLabel(id),
    onNavigate: showView,
    onShots: (filter) => {
      shotFilter = filter;
      showView('gallery');
    },
    onPickPoint: () => sites!.pickDevicePoint(),
    today: () => renderToday(ops, showView),
  });
  ops.store.subscribe(() => {
    if (state.view === 'dashboard') void dashboard?.refresh();
  });
  // A kiosk linked to a point opens on the booth flow; a manager's device opens on the dashboard.
  customerMode = !!sites.devicePointId();
  showView(customerMode ? 'session' : homeView(ops));
  void gallery.refresh();
  await wear(DEFAULT_ITEMS[0]);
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

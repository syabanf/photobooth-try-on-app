// Kamera: the two cameras a booth needs, and nothing else to choose.
// - Kamera photobooth photographs guests. It is always the DSLR on the booth computer's USB port,
//   read by gphoto2 through the booth server (gphoto2://usb), so there is one button, not a wizard.
// - CCTV untuk Photobooth AI sends an RTSP address to the AI server, which reads guests' faces from
//   it. The faces themselves are on Data wajah CCTV (cctv-faces.ts).

import { PHOTOBOOTH_CAMERA, USB_DSLR, describeSource, readSource, writeSource, type CameraSource } from '../../../camera-source';
import { formDialog } from '../../../dialogs';
import type { PageContext } from '../router';
import { act, badge, el, notice, page, section, statRow } from '../kit';
import { request } from './cctv-faces';

/** The one photobooth camera: the USB DSLR, as live view through the booth server. */

const usesUsbDslr = (source: CameraSource) => source.kind === 'ip' && source.url === USB_DSLR;

/** Makes this device's photobooth camera the USB DSLR, and restarts the camera on it. */
export function usePhotoboothCamera(): void {
  writeSource(PHOTOBOOTH_CAMERA);
  document.dispatchEvent(new Event('vto:camera-changed'));
}

export function renderCameras({ redraw }: PageContext): HTMLElement {
  const root = page('Kamera', 'Dua kamera: kamera photobooth yang memotret tamu, dan CCTV yang dibaca server AI untuk Photobooth AI.');

  // ---------- Kamera photobooth ----------
  const booth = el('section', 'cam-now');
  booth.append(el('h2', 'cam-ask-title', 'Kamera photobooth'));
  booth.append(el('p', 'card-desc', 'DSLR (Canon) di port USB komputer booth, dibaca lewat gphoto2. Nyalakan kamera, sambungkan kabel USB, dial di mode foto, Wi-Fi dan Bluetooth kamera mati.'));

  const ready = usesUsbDslr(readSource());
  const status = el('p', `cam-check-status`, ready ? `Terpasang: ${describeSource(readSource())}.` : `Perangkat ini masih memakai ${describeSource(readSource())}.`);
  status.dataset.state = ready ? 'ok' : 'error';
  booth.append(status);

  const grid = el('div', 'cctv-grid');
  const tile = el('figure', 'cctv-tile');
  const screen = el('div', 'cam-screen');
  // The booth's own camera element, shown here: opening a second live view would take the DSLR
  // away from the booth screen, since gphoto2 serves one reader at a time.
  const cam = document.querySelector<HTMLVideoElement>('#cam');
  const live = el('video') as HTMLVideoElement;
  Object.assign(live, { muted: true, autoplay: true, playsInline: true });
  const attach = () => {
    if (cam?.srcObject) live.srcObject = cam.srcObject;
  };
  attach();
  if (!cam?.srcObject) {
    document.dispatchEvent(new Event('vto:start-camera'));
    cam?.addEventListener('playing', attach, { once: true });
  }
  screen.append(live);
  const caption = el('figcaption', 'cctv-caption');
  const captionText = el('div');
  captionText.append(el('strong', '', 'Live view'), el('span', 'card-desc', 'Gambar muncul beberapa detik setelah kamera menyala.'));
  caption.append(captionText);
  tile.append(screen, caption);
  grid.append(tile);
  booth.append(grid);

  const actions = el('div', 'cam-wizard-nav');
  actions.append(
    act(ready ? 'Sambungkan ulang kamera' : 'Pakai kamera DSLR USB', 'btn btn-primary', () => {
      usePhotoboothCamera();
      notice('Kamera photobooth: DSLR USB (gphoto2).', 'ok');
      redraw();
    }, 'camera'),
  );
  booth.append(actions);
  root.body.append(booth);

  // ---------- CCTV untuk Photobooth AI: its own section, with Sambungkan kamera ----------
  root.body.append(cameraSection(redraw));
  return root.root;
}

/** What the face server says about its CCTV stream; the camera password is already hidden. */
interface Stream {
  running: boolean;
  source: string;
  preset: string;
  fps: number;
  frames: number;
  error: string | null;
}
let stream: Stream | null = null;

const PRESETS = [
  { value: 'accurate', label: 'Akurat (bawaan)' },
  { value: 'balanced', label: 'Seimbang' },
  { value: 'fast', label: 'Cepat' },
  { value: 'crowd-ultra', label: 'Keramaian' },
];

/** Asks for the RTSP address and sends it to the face server, which starts reading faces from it. */
function connectCctv(done: () => void): void {
  formDialog({
    title: 'Sambungkan kamera CCTV',
    description: 'Alamat RTSP dari kamera atau NVR. Booth mengirimnya ke server AI, yang harus satu jaringan dengan kamera.',
    submitLabel: 'Mulai',
    fields: [
      { name: 'source', label: 'Alamat RTSP', value: '', placeholder: 'rtsp://user:sandi@192.168.1.20:554/stream1' },
      { name: 'preset', label: 'Mode deteksi', value: stream?.preset || 'accurate', options: PRESETS },
    ],
    async submit(values) {
      stream = await request<Stream>('/api/cctv-stream', 'POST', { source: values.source, preset: values.preset });
      done();
    },
  });
}

/** When the status was last asked for, so opening Kamera reads it again but a redraw does not. */
let streamAskedAt = 0;

/** The RTSP camera the face server watches: its state, and Sambungkan or Hentikan. */
function cameraSection(redraw: () => void): HTMLElement {
  if (Date.now() - streamAskedAt > 5_000) {
    streamAskedAt = Date.now();
    void request<Stream>('/api/cctv-stream', 'GET').then((next) => {
      stream = next;
      redraw();
    }, () => {});
  }
  const camera = section('Kamera CCTV untuk Photobooth AI', 'Server AI membaca kamera ini dan menyimpan wajah terbaik tiap orang. Booth menyalakannya lagi otomatis kalau stream berhenti sendiri, sampai petugas menekan Hentikan. Kata sandi kamera tidak ditampilkan.');
  const refresh = (next: Stream) => {
    stream = next;
    redraw();
  };
  camera.actions.append(act(stream?.running ? 'Ganti kamera' : 'Sambungkan kamera', 'btn btn-primary btn-sm', () => connectCctv(redraw), 'camera'));
  if (stream?.running) camera.actions.append(act('Hentikan', 'btn btn-outline btn-sm', async () => refresh(await request<Stream>('/api/cctv-stream', 'DELETE')), 'close'));
  if (!stream) {
    camera.body.append(el('p', 'card-desc', 'Status kamera belum terbaca.'));
    return camera.root;
  }
  camera.body.append(
    statRow([
      { label: 'Status', value: stream.running ? 'Berjalan' : 'Mati', hint: stream.source || 'Belum ada kamera' },
      { label: 'Kecepatan', value: `${stream.fps.toFixed(1)} fps`, hint: `${stream.frames.toLocaleString('id-ID')} frame diproses` },
    ]),
  );
  if (stream.error) camera.body.append(el('p', 'callout', stream.error));
  else if (stream.running) camera.body.append(badge('Wajah baru masuk ke Data wajah CCTV', 'ok'));
  return camera.root;
}

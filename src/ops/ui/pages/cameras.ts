// Kamera: the two cameras a booth needs, and nothing else to choose.
// - Kamera photobooth photographs guests. It is always the DSLR on the booth computer's USB port,
//   read by gphoto2 through the booth server (gphoto2://usb), so there is one button, not a wizard.
// - CCTV untuk Photobooth AI sends an RTSP address to the AI server, which reads guests' faces from
//   it (cctv-faces.ts).

import { USB_DSLR, describeSource, readSource, writeSource, type CameraSource } from '../../../camera-source';
import type { PageContext } from '../router';
import { act, el, notice, page } from '../kit';
import { cameraSection } from './cctv-faces';

/** The one photobooth camera: the USB DSLR, as live view through the booth server. */
export const PHOTOBOOTH_CAMERA: CameraSource = { kind: 'ip', url: USB_DSLR, format: 'mjpeg' };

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

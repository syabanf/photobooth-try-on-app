// The camera dialog on the photobooth. The photobooth camera is always the DSLR on the booth
// computer's USB port, read by gphoto2 (gphoto2://usb), so the dialog only reconnects it and sets
// the mirror. CCTV for Photobooth AI is set on the admin Kamera page.

import { USB_DSLR, readMirror, writeMirror, writeSource, type CameraSource } from './camera-source';
import { formDialog } from './dialogs';

const PHOTOBOOTH_CAMERA: CameraSource = { kind: 'ip', url: USB_DSLR, format: 'mjpeg' };

export async function pickCamera(onPick: (source: CameraSource) => void): Promise<void> {
  formDialog({
    title: 'Kamera photobooth',
    description: 'DSLR (Canon) di port USB komputer booth, lewat gphoto2. Nyalakan kamera dan sambungkan kabel USB, lalu ketuk Sambungkan.',
    submitLabel: 'Sambungkan',
    fields: [
      {
        name: 'mirror',
        label: 'Cermin',
        value: readMirror(),
        hint: 'Nyala: layar dan foto dibalik seperti cermin. Matikan kalau tulisan di foto harus terbaca normal.',
      },
    ],
    async submit(values) {
      writeMirror(Boolean(values.mirror));
      writeSource(PHOTOBOOTH_CAMERA);
      onPick(PHOTOBOOTH_CAMERA);
    },
  });
}

// Kamera & CCTV as a guided setup. The page asks "Mau setup apa?" and each answer opens a short
// wizard. Kamera: pick the booth, pick how its camera connects (Canon over the network, a DSLR over
// USB, a webcam or IP stream, or the simulator), and for a webcam on this device pick it and check
// the picture. CCTV: name, link, check. Below sit what is set up now, live.

import { checkIpUrl, describeSource, guessFormat, listCameras, playableUrl, readSource, writeSource, type CameraSource } from '../../../camera-source';
import { cameraSetupForm } from '../../../dslr/setup-dialog';
import { icon, type IconName } from '../../../icons';
import type { CctvCamera } from '../../model';
import type { PageContext } from '../router';
import { act, el, notice, page } from '../kit';

type Kind = 'camera' | 'cctv';

const CHOICES: { kind: Kind; icon: IconName; title: string; detail: string }[] = [
  { kind: 'camera', icon: 'camera', title: 'Kamera', detail: 'Kamera yang memotret: Canon lewat Wi-Fi, DSLR lewat USB, Fujifilm, webcam atau stream IP.' },
  { kind: 'cctv', icon: 'tv', title: 'CCTV', detail: 'Kamera pemantau di area booth, tampil langsung di halaman ini.' },
];

const STEPS: Record<Kind, string[]> = {
  camera: ['Pilih booth', 'Cara tersambung', 'Pilih kamera', 'Cek gambar'],
  cctv: ['Nama dan area', 'Link stream', 'Cek gambar'],
};

/** The booth choice that means this device alone, with no booth profile behind it. */
const DEVICE_ONLY = 'device';

/** The wizard in progress. It lives as long as the page, so a redraw keeps the person's place. */
const wizard: {
  kind: Kind | null;
  step: number;
  type: 'usb' | 'ip';
  deviceId: string;
  url: string;
  format: 'auto' | 'mjpeg' | 'video';
  name: string;
  boothId: string;
  editing: string | null;
  error: string;
} = { kind: null, step: 0, type: 'usb', deviceId: '', url: '', format: 'auto', name: '', boothId: '', editing: null, error: '' };

function start(kind: Kind, from: Partial<typeof wizard> = {}): void {
  Object.assign(wizard, { kind, step: 0, type: 'usb', deviceId: '', url: '', format: 'auto', name: '', boothId: '', editing: null, error: '' }, from);
}

/** A stream link on screen: an image for MJPEG, a video otherwise. `onState` hears whether it plays. */
function streamView(url: string, format: 'mjpeg' | 'video', onState?: (ok: boolean) => void): HTMLElement {
  if (format === 'mjpeg') {
    const image = el('img') as HTMLImageElement;
    image.addEventListener('load', () => onState?.(true), { once: true });
    image.addEventListener('error', () => onState?.(false), { once: true });
    image.src = playableUrl(url);
    image.alt = '';
    return image;
  }
  const video = el('video') as HTMLVideoElement;
  Object.assign(video, { muted: true, autoplay: true, playsInline: true, loop: true });
  video.addEventListener('playing', () => onState?.(true), { once: true });
  video.addEventListener('error', () => onState?.(false), { once: true });
  video.src = playableUrl(url);
  return video;
}

/** A screen with a status line under it, for checking that a camera shows a picture. */
function checkScreen(media: (report: (ok: boolean) => void) => HTMLElement): HTMLElement {
  const box = el('div', 'cam-check');
  const status = el('p', 'cam-check-status', 'Menunggu gambar…');
  const report = (ok: boolean) => {
    status.textContent = ok ? 'Gambar masuk. Kamera siap dipakai.' : 'Gambar tidak masuk. Cek link, kabel atau izin kamera, lalu kembali.';
    status.dataset.state = ok ? 'ok' : 'error';
  };
  const screen = el('div', 'cam-screen');
  screen.append(media(report));
  box.append(screen, status);
  return box;
}

/** A USB or built-in camera, opened for the check step and closed when the page draws again. */
let checking: MediaStream | null = null;
function stopChecking(): void {
  checking?.getTracks().forEach((track) => track.stop());
  checking = null;
}

function usbPreview(deviceId: string): HTMLElement {
  return checkScreen((report) => {
    const video = el('video') as HTMLVideoElement;
    Object.assign(video, { muted: true, autoplay: true, playsInline: true });
    video.style.transform = 'scaleX(-1)';
    navigator.mediaDevices
      .getUserMedia({ video: deviceId ? { deviceId: { exact: deviceId } } : true, audio: false })
      .then((stream) => {
        checking = stream;
        video.srcObject = stream;
        video.addEventListener('playing', () => report(true), { once: true });
      })
      .catch(() => report(false));
    return video;
  });
}

export function renderCameras({ ops, redraw }: PageContext): HTMLElement {
  stopChecking();
  const root = page('Kamera & CCTV', 'Pilih yang mau disiapkan, lalu ikuti langkahnya. Setiap langkah bisa diulang dari sini.');
  const booths = ops.visibleBooths();
  const go = (change: Partial<typeof wizard>) => {
    Object.assign(wizard, { error: '' }, change);
    redraw();
  };
  const fail = (message: string) => go({ error: message });

  // ---------- Mau setup apa? ----------
  const ask = el('section', 'cam-ask');
  ask.append(el('h2', 'cam-ask-title', 'Mau setup apa?'));
  const choices = el('div', 'cam-choices');
  for (const choice of CHOICES) {
    const card = el('button', `cam-choice${wizard.kind === choice.kind ? ' is-active' : ''}`);
    card.type = 'button';
    const tile = el('span', 'cam-choice-icon');
    tile.append(icon(choice.icon));
    card.append(tile, el('strong', '', choice.title), el('span', 'card-desc', choice.detail));
    card.addEventListener('click', () => {
      start(choice.kind);
      redraw();
    });
    choices.append(card);
  }
  ask.append(choices);
  root.body.append(ask);

  // ---------- the wizard ----------
  if (wizard.kind) {
    const kind = wizard.kind;
    const steps = STEPS[kind];
    const box = el('section', 'cam-wizard');
    const stepper = el('ol', 'cam-steps');
    steps.forEach((label, index) => {
      const item = el('li', index < wizard.step ? 'is-done' : index === wizard.step ? 'is-active' : '');
      const mark = el('span', 'cam-step-mark');
      if (index < wizard.step) mark.append(icon('check'));
      else mark.textContent = String(index + 1);
      item.append(mark, el('span', '', label));
      stepper.append(item);
    });
    const body = el('div', 'cam-wizard-body');
    const nav = el('div', 'cam-wizard-nav');
    // This device alone skips the connection step, so Kembali from its camera list goes to the booths.
    const previous = kind === 'camera' && wizard.step === 2 && wizard.boothId === DEVICE_ONLY ? 0 : wizard.step - 1;
    const back = act(wizard.step ? 'Kembali' : 'Batal', 'btn btn-outline', () => go(wizard.step ? { step: previous } : { kind: null }));
    const next = (label: string, run: () => unknown) => act(label, 'btn btn-primary', run, 'chevron');
    const field = (label: string, input: HTMLElement, hint = '') => {
      const wrap = el('label', 'field');
      wrap.append(el('span', 'field-label', label), input);
      if (hint) wrap.append(el('span', 'field-hint', hint));
      return wrap;
    };
    const text = (value: string, placeholder: string, write: (value: string) => void) => {
      const input = el('input', 'input') as HTMLInputElement;
      input.value = value;
      input.placeholder = placeholder;
      input.addEventListener('input', () => write(input.value.trim()));
      return input;
    };
    const options = (pairs: [string, string][], value: string, write: (value: string) => void) => {
      const select = el('select', 'input') as HTMLSelectElement;
      for (const [optionValue, label] of pairs) select.append(new Option(label, optionValue, false, optionValue === value));
      select.addEventListener('change', () => write(select.value));
      return select;
    };
    const ipFields = () => [
      field('Link stream', text(wizard.url, 'rtsp://admin:sandi@192.168.1.30:554/stream1', (value) => (wizard.url = value)), 'Link RTSP dari kamera atau CCTV (rtsp://user:sandi@IP:554/...), atau link MJPEG atau HLS. RTSP diputar lewat server booth. DSLR di port USB komputer booth (mis. Canon 200D II): ketik gphoto2://usb.'),
      field('Jenis stream', options([['auto', 'Deteksi dari link'], ['mjpeg', 'MJPEG (motion JPEG)'], ['video', 'Video (HLS, MP4, WebM)']], wizard.format, (value) => (wizard.format = value as typeof wizard.format))),
    ];
    const checkedUrl = () => {
      const url = checkIpUrl(wizard.url);
      return { url, format: wizard.format === 'auto' ? guessFormat(url) : wizard.format };
    };

    if (kind === 'camera') {
      const device = ops.hooks.devicePointId();
      if (wizard.step === 0) {
        body.append(el('p', 'cam-q', 'Kamera untuk booth mana?'));
        const list = el('div', 'cam-list');
        const row = (id: string, label: string, iconName: IconName, note = '') => {
          const button = el('button', `cam-list-row${wizard.boothId === id ? ' is-active' : ''}`);
          button.type = 'button';
          button.append(icon(iconName), el('span', '', label));
          if (note) button.append(el('span', 'badge badge--muted', note));
          // A device with no booth goes straight to its own webcam or IP camera.
          button.addEventListener('click', () => go({ boothId: id, step: id === DEVICE_ONLY ? 2 : 1 }));
          list.append(button);
        };
        for (const point of booths) row(point.id, point.name, 'booth', point.id === device ? 'Perangkat ini' : '');
        if (!device) row(DEVICE_ONLY, 'Hanya perangkat ini', 'camera', 'Tanpa booth');
        body.append(list);
      } else if (wizard.step === 1) {
        body.append(el('p', 'cam-q', `Kamera ${ops.boothName(wizard.boothId)} tersambung lewat apa?`));
        const form = cameraSetupForm(ops, wizard.boothId, (choice) => {
          // A webcam on this device still needs its camera picked; everything else is done.
          if (choice === 'browser' && wizard.boothId === device) return go({ step: 2 });
          notice(`Kamera ${ops.boothName(wizard.boothId)} disimpan.`, 'ok');
          go({ kind: null });
        });
        form.save.textContent = 'Simpan dan lanjut';
        body.append(form.body);
        nav.append(back, form.save);
      } else if (wizard.step === 2) {
        body.append(el('p', 'cam-q', 'Pilih kameranya'));
        const types = el('div', 'pill-tabs');
        for (const [type, label] of [['usb', 'USB atau bawaan'], ['ip', 'Kamera IP']] as const) {
          const tab = el('button', `pill-tab${wizard.type === type ? ' is-active' : ''}`, label);
          tab.type = 'button';
          tab.addEventListener('click', () => go({ type }));
          types.append(tab);
        }
        body.append(types);
        if (wizard.type === 'usb') {
          const list = el('div', 'cam-list');
          list.append(el('p', 'card-desc', 'Mencari kamera…'));
          void listCameras().then((cameras) => {
            list.replaceChildren();
            if (!cameras.length) list.append(el('p', 'card-desc', 'Tidak ada kamera terdeteksi. Colokkan kamera, nyalakan, lalu buka langkah ini lagi.'));
            cameras.forEach((camera, index) => {
              const label = camera.label || `Kamera ${index + 1}`;
              const fuji = /fujifilm|x webcam/i.test(label);
              const pick = el('button', `cam-list-row${wizard.deviceId === camera.deviceId ? ' is-active' : ''}`);
              pick.type = 'button';
              pick.append(icon(fuji ? 'aperture' : 'camera'), el('span', '', label));
              if (fuji) pick.append(el('span', 'badge badge--ok', 'Fujifilm'));
              pick.addEventListener('click', () => go({ deviceId: camera.deviceId, name: label, step: 3 }));
              list.append(pick);
            });
            if (cameras.some((camera) => !camera.label)) list.append(el('p', 'field-hint', 'Nama kamera muncul setelah browser diberi izin kamera.'));
          });
          body.append(list);
          nav.append(back);
        } else {
          body.append(...ipFields());
          nav.append(back, next('Cek gambar', () => {
            try {
              checkedUrl();
              go({ step: 3 });
            } catch (error) {
              fail((error as Error).message);
            }
          }));
        }
      } else {
        body.append(el('p', 'cam-q', 'Gambarnya sudah masuk?'));
        const ip = wizard.type === 'ip' ? checkedUrl() : null;
        body.append(ip ? checkScreen((report) => streamView(ip.url, ip.format, report)) : usbPreview(wizard.deviceId));
        nav.append(back, next('Pakai kamera ini', () => {
          const source: CameraSource = ip ? { kind: 'ip', ...ip } : { kind: 'device', deviceId: wizard.deviceId, label: wizard.name };
          stopChecking();
          writeSource(source);
          document.dispatchEvent(new Event('vto:camera-changed'));
          notice(`Kamera foto: ${describeSource(source)}.`, 'ok');
          go({ kind: null });
        }));
      }
    }

    if (kind === 'cctv') {
      if (wizard.step === 0) {
        body.append(
          el('p', 'cam-q', 'Beri nama dan pilih area yang dipantau'),
          field('Nama', text(wizard.name, 'Contoh: CCTV antrean Saung', (value) => (wizard.name = value))),
          field('Memantau', options([['', 'Area umum'], ...booths.map((point): [string, string] => [point.id, point.name])], wizard.boothId, (value) => (wizard.boothId = value))),
        );
        nav.append(back, next('Lanjut', () => (wizard.name ? go({ step: 1 }) : fail('Isi nama CCTV dulu.'))));
      } else if (wizard.step === 1) {
        body.append(el('p', 'cam-q', `Link stream ${wizard.name}`), ...ipFields());
        nav.append(back, next('Cek gambar', () => {
          try {
            checkedUrl();
            go({ step: 2 });
          } catch (error) {
            fail((error as Error).message);
          }
        }));
      } else {
        const stream = checkedUrl();
        body.append(el('p', 'cam-q', 'Gambarnya sudah masuk?'), checkScreen((report) => streamView(stream.url, stream.format, report)));
        nav.append(back, next('Simpan CCTV', () => {
          const fields = { name: wizard.name, boothId: wizard.boothId || null, ...stream };
          ops.edit('devices.manage', 'cctv.save', `${wizard.name} disimpan.`, (draft) => {
            const existing = draft.cctv.find((entry) => entry.id === wizard.editing);
            if (existing) Object.assign(existing, fields);
            else draft.cctv.push({ id: ops.store.id(), ...fields });
          });
          go({ kind: null });
        }));
      }
    }

    if (!nav.childElementCount) nav.append(back);
    if (wizard.error) body.prepend(el('p', 'cam-error', wizard.error));
    box.append(stepper, body, nav);
    root.body.append(box);
  }

  // ---------- what is set up now ----------
  const now = el('section', 'cam-now');
  now.append(el('h2', 'cam-ask-title', 'Yang terpasang'));
  const grid = el('div', 'cctv-grid');
  const deviceTile = el('figure', 'cctv-tile');
  const deviceScreen = el('div', 'cam-screen');
  const cam = document.querySelector<HTMLVideoElement>('#cam');
  const live = el('video') as HTMLVideoElement;
  Object.assign(live, { muted: true, autoplay: true, playsInline: true });
  live.style.transform = 'scaleX(-1)';
  const attach = () => {
    if (!cam?.srcObject) return;
    live.srcObject = cam.srcObject;
  };
  attach();
  if (!cam?.srcObject) {
    document.dispatchEvent(new Event('vto:start-camera'));
    cam?.addEventListener('playing', attach, { once: true });
  }
  deviceScreen.append(live);
  const deviceCaption = el('figcaption', 'cctv-caption');
  const deviceText = el('div');
  deviceText.append(el('strong', '', 'Kamera foto'), el('span', 'card-desc', describeSource(readSource())));
  deviceCaption.append(deviceText);
  deviceTile.append(deviceScreen, deviceCaption);
  grid.append(deviceTile);
  for (const camera of ops.state.cctv) {
    const tile = el('figure', 'cctv-tile');
    const screen = el('div', 'cam-screen');
    screen.append(streamView(camera.url, camera.format));
    const caption = el('figcaption', 'cctv-caption');
    const words = el('div');
    words.append(el('strong', '', camera.name), el('span', 'card-desc', camera.boothId ? ops.boothName(camera.boothId) : 'Area umum'));
    const edit = act('Ubah', 'btn btn-outline btn-sm', () => {
      start('cctv', { name: camera.name, boothId: camera.boothId ?? '', url: camera.url, format: camera.format, editing: camera.id });
      redraw();
    });
    const remove = act('Hapus', 'btn btn-ghost btn-sm', () => {
      ops.edit('devices.manage', 'cctv.delete', `${camera.name} dihapus.`, (draft) => {
        draft.cctv = draft.cctv.filter((entry: CctvCamera) => entry.id !== camera.id);
      });
      redraw();
    });
    caption.append(words, edit, remove);
    tile.append(screen, caption);
    grid.append(tile);
  }
  now.append(grid);
  root.body.append(now);
  return root.root;
}

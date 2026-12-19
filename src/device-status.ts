// Beranda's Printer & kamera card: what the booth computer can read right now from its printers
// (CUPS or the Windows spooler, through /api/printers) and its USB DSLR (gphoto2, through
// /api/usb-camera/status), beside the prints and failures the records count today. The AI server has
// its own group, filled separately: it may take a minute to time out when its machine is off.

import { el, stat } from './dom';
import type { IconName } from './icons';
import { boothPrinters, type BoothPrinter } from './ops/adapters';
import type { Printer } from './ops/model';
import { findPrinter } from './ops/printing';

export interface UsbCameraStatus {
  /** Still-image cameras on USB; null where the booth computer cannot list them. */
  usb: { id: string; name: string }[] | null;
  live: { running: boolean; viewers: number; since: number | null };
  lastRun: { at: number; seconds: number; frames: boolean; stopped: boolean; error: string } | null;
  details: {
    model: string | null;
    battery: number | string | null;
    lens: string | null;
    serial: string | null;
    shotsLeft: number | null;
    card: { total: number; free: number | null } | null;
    at: number;
  } | null;
}

type Tone = 'ok' | 'warn' | 'error' | 'muted';

const time = (at: number) => new Date(at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
const gb = (bytes: number) => `${(bytes / 1024 ** 3).toLocaleString('id-ID', { maximumFractionDigits: 1 })} GB`;
const count = (value: number) => value.toLocaleString('id-ID');
const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

async function cameraStatus(): Promise<UsbCameraStatus> {
  const response = await fetch('/api/usb-camera/status', { credentials: 'same-origin' });
  if (response.status === 403) throw new Error('Status kamera hanya terbaca dari komputer di jaringan booth.');
  if (!response.ok) throw new Error(`Server booth menjawab ${response.status}.`);
  return (await response.json()) as UsbCameraStatus;
}

function pill(text: string, tone: Tone): HTMLElement {
  return el('span', `device-pill device-pill--${tone}`, text);
}

/** One number of a device as its own small card, red or amber when it needs staff. */
function card(label: string, value: string, hint: string, iconName: IconName, tone: Tone = 'muted'): HTMLElement {
  const box = stat(label, value, hint, iconName, 'soft');
  box.classList.add('device-stat', `device-stat--${tone}`);
  return box;
}

/** A device: its name, state and labels on one line, a problem when there is one, then its cards. */
function group(title: string, status: HTMLElement, meta: (string | null | undefined)[], problem: string, cards: HTMLElement[]): HTMLElement {
  const box = el('div', 'device-group');
  const head = el('div', 'device-head');
  const name = el('div', 'device-title');
  name.append(el('h3', 'device-name', title), status);
  head.append(name, el('p', 'device-meta', meta.filter(Boolean).join(' · ')));
  const row = el('div', 'stat-row stat-row--cards device-cards');
  row.append(...cards);
  box.append(head);
  if (problem) box.append(el('p', 'device-problem', problem));
  if (cards.length) box.append(row);
  return box;
}

function printerGroup(record: Printer | null, found: BoothPrinter | null, system: string): HTMLElement {
  const day = today();
  const status = !found
    ? pill(system === 'none' ? 'Tidak ada sistem cetak' : 'Tidak terlihat', 'error')
    : found.state === 'stopped'
      ? pill('Berhenti', 'error')
      : found.state === 'printing'
        ? pill('Sedang mencetak', 'ok')
        : pill('Siap', 'ok');
  const paper = found?.paperLeft ?? null;
  const low = record !== null && paper !== null && paper <= record.lowThreshold;
  const failedToday = record?.failed?.[day] ?? 0;
  const problem = found?.problem || (found ? '' : 'Printer tidak terlihat di komputer booth: cek kabel USB dan nyalakan printer.');
  const cards = [
    card('Sisa kertas', paper === null ? (record ? count(record.paperLeft) : '–') : count(paper), paper === null ? 'lembar, dari catatan' : low ? 'lembar · hampir habis' : `lembar${record ? ` · catatan ${count(record.paperLeft)}` : ''}`, 'package', low ? 'warn' : 'muted'),
  ];
  if (record) {
    cards.push(
      card('Dicetak hari ini', count(record.printed?.[day] ?? 0), 'lembar', 'printer'),
      card('Gagal hari ini', count(failedToday), 'kali', 'alert', failedToday ? 'error' : 'muted'),
    );
  }
  return group(record?.name ?? found?.model ?? 'Printer', status, [found?.model.split(' - ')[0], found?.serial || record?.serial, found?.queue || record?.queue], problem, cards);
}

function cameraGroup(camera: UsbCameraStatus): HTMLElement {
  const usb = camera.usb?.[0];
  const status = camera.usb === null ? pill('Tidak terbaca', 'muted') : !usb ? pill('Tidak tersambung', 'error') : camera.live.running ? pill('Live view jalan', 'ok') : pill('Tersambung', 'ok');
  const info = usb ? camera.details : null;
  const last = camera.lastRun;
  const problem = usb
    ? last?.error && !camera.live.running ? `Live view terakhir (${time(last.at)}) gagal: ${last.error}` : ''
    : camera.usb ? 'Tidak ada kamera di USB. Sambungkan kabel data, nyalakan kamera, putar dial ke mode movie.' : '';
  const cards: HTMLElement[] = [];
  if (info) {
    const battery = typeof info.battery === 'number' ? info.battery : null;
    cards.push(card('Baterai', battery === null ? String(info.battery ?? '–') : `${battery}%`, battery !== null && battery <= 25 ? 'segera isi daya' : `dibaca ${time(info.at)}`, 'sun', battery !== null && battery <= 25 ? 'warn' : 'muted'));
    if (info.card) cards.push(card('Kartu memori', info.card.free === null ? '–' : gb(info.card.free), `kosong dari ${gb(info.card.total)}`, 'images'));
    if (info.shotsLeft !== null) cards.push(card('Sisa jepretan', count(info.shotsLeft), 'foto muat di kartu', 'aperture'));
  }
  if (usb) {
    cards.push(card('Live view', camera.live.running ? `${camera.live.viewers} layar` : 'Mati', camera.live.running && camera.live.since ? `sejak ${time(camera.live.since)}` : 'menyala di layar kamera', 'video', camera.live.running ? 'ok' : 'muted'));
  }
  return group(info?.model ?? usb?.name ?? 'Kamera DSLR', status, [info?.lens, info?.serial ? `Serial ${info.serial}` : null, usb?.id], problem, cards);
}

function failed(title: string, message: string): HTMLElement {
  return group(title, pill('Tidak terbaca', 'muted'), [], message, []);
}

/** Fills the card with each printer the records know or the booth computer finds, and the USB DSLR. */
export async function renderDeviceStatus(host: HTMLElement, records: readonly Printer[]): Promise<void> {
  const [printers, camera] = await Promise.allSettled([boothPrinters(), cameraStatus()]);
  const blocks: HTMLElement[] = [];
  if (printers.status === 'fulfilled') {
    const { system, printers: found } = printers.value;
    const linked = records.filter((record) => record.serial || record.queue);
    const matched = new Set<BoothPrinter>();
    for (const record of linked) {
      const os = findPrinter(found, record);
      if (os) matched.add(os);
      blocks.push(printerGroup(record, os, system));
    }
    // A printer the booth computer sees that no record names yet.
    for (const os of found) if (!matched.has(os)) blocks.push(printerGroup(null, os, system));
    if (!blocks.length) blocks.push(failed('Printer', 'Belum ada printer di komputer booth.'));
  } else {
    blocks.push(failed('Printer', (printers.reason as Error).message));
  }
  blocks.push(camera.status === 'fulfilled' ? cameraGroup(camera.value) : failed('Kamera DSLR', (camera.reason as Error).message));
  host.replaceChildren(...blocks);
}

/** What GET /api/cctv-stream says: the AI server's CCTV stream and every face it keeps. */
interface AiServerStatus {
  running: boolean;
  source: string;
  fps: number;
  faces: number;
  error: string | null;
}

/** The AI server: whether its API answers, its CCTV, and the faces recorded. Hidden from staff who may not see faces. */
export async function renderAiServer(host: HTMLElement): Promise<void> {
  const read = async <T,>(path: string): Promise<T | null> => {
    const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store' });
    if (response.status === 403) return null;
    const body = (await response.json().catch(() => ({}))) as T & { error?: string };
    if (!response.ok) throw new Error(body.error ?? `Server booth menjawab ${response.status}.`);
    return body;
  };
  try {
    const [server, recorded] = await Promise.all([read<AiServerStatus>('/api/cctv-stream'), read<{ days: { date: string; count: number }[] }>('/api/cctv-faces')]);
    if (!server || !recorded) return host.replaceChildren();
    const todayCount = recorded.days.find((day) => day.date === today())?.count ?? 0;
    host.replaceChildren(
      group('Server AI', pill('API aktif', 'ok'), [], server.error ? `CCTV: ${server.error}` : '', [
        card('Wajah hari ini', count(todayCount), 'wajah terekam', 'users'),
        card('Semua wajah', count(server.faces), `tersimpan dari ${count(recorded.days.length)} hari`, 'images'),
        card('CCTV', server.running ? 'Berjalan' : 'Mati', server.running ? `${server.fps.toFixed(1)} fps` : 'nyalakan dari server AI', 'video', server.running ? 'ok' : 'warn'),
      ]),
    );
  } catch (error) {
    host.replaceChildren(group('Server AI', pill('API tidak aktif', 'error'), [], (error as Error).message, []));
  }
}

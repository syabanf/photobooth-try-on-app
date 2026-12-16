// Data wajah CCTV: the local AI server's address, the CCTV camera it reads faces from, and the faces
// it caught around the venue, which guests pick from in Photobooth AI. Staff see how many faces each
// day holds and delete a day, or all of them, so faces do not stay on that server longer than the
// venue needs (UU PDP).

import { confirmDialog, formDialog } from '../../../dialogs';
import type { PageContext } from '../router';
import { act, badge, dateRange, el, inRange, page, section, statRow, table } from '../kit';

interface Day {
  date: string;
  count: number;
}

/** The last answer from the server; null until the first one arrives. */
let loaded: { days: Day[]; error: string } | null = null;
let loading = false;
const range = { from: '', to: '' };
/** The day whose faces show as pictures under the table, with the pictures once loaded. */
let opened: { date: string; faces: { id: string; url: string }[] | null } | null = null;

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

/** GET /api/ai/config (scripts/ai-config.mjs): the address, never the token. */
interface ServerConfig {
  url: string;
  source: 'saved' | 'env' | null;
  updatedAt: number | null;
  updatedBy: string | null;
  hasToken: boolean;
}
let config: ServerConfig | null = null;
/** The last Tes koneksi answer, shown until the address changes. */
let tested: { ok: boolean; message: string; backgrounds: number; faces: number } | null = null;

async function request<T>(path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', send?: unknown): Promise<T> {
  const response = await fetch(path, { method, cache: 'no-store', ...(send ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(send) } : {}) });
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? `Server menjawab ${response.status}.`);
  return body;
}

const call = <T,>(method: 'GET' | 'DELETE', date = '') => request<T>(`/api/cctv-faces${date ? `?date=${date}` : ''}`, method);

async function load(redraw: () => void): Promise<void> {
  if (loading) return;
  loading = true;
  try {
    config = await request<ServerConfig>('/api/ai/config', 'GET');
    const [faces, camera] = await Promise.all([call<{ days: Day[] }>('GET'), request<Stream>('/api/cctv-stream', 'GET')]);
    loaded = { days: faces.days, error: '' };
    stream = camera;
  } catch (error) {
    loaded = { days: [], error: (error as Error).message };
  } finally {
    loading = false;
    redraw();
  }
}

const dayLabel = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

export function renderCctvFaces({ redraw }: PageContext): HTMLElement {
  const view = page('Data wajah CCTV', 'Wajah yang ditangkap kamera di area Dusun Bambu, yang dipilih tamu di Photobooth AI. Hapus per tanggal, atau semua sekaligus. Wajah yang dihapus tidak bisa dikembalikan.');
  if (!loaded) {
    void load(redraw);
    view.body.append(el('p', 'card-desc', 'Memuat data wajah…'));
    return view.root;
  }

  const remove = (date: string, count: number) =>
    confirmDialog({
      title: date ? `Hapus wajah ${dayLabel(date)}?` : 'Hapus semua wajah CCTV?',
      message: `${count.toLocaleString('id-ID')} wajah dihapus dari server face generate dan tidak bisa dikembalikan. Tamu tidak bisa memilih wajah itu lagi di Photobooth AI.`,
      confirmLabel: 'Hapus',
      async run() {
        await call('DELETE', date);
        loaded = null;
        opened = null;
        redraw();
      },
    });

  view.body.append(serverSection(redraw));
  if (!config?.url) return view.root;
  view.body.append(cameraSection(redraw));
  const days = loaded.days.filter((day) => inRange(range, day.date));
  const { error } = loaded;
  const total = days.reduce((sum, day) => sum + day.count, 0);
  const stored = loaded.days.reduce((sum, day) => sum + day.count, 0);
  view.actions.append(
    act('Muat ulang', 'btn btn-outline', () => {
      loaded = null;
      redraw();
    }, 'refresh'),
  );
  // Hapus semua clears every day on the server, whatever the date fields show.
  if (stored > 0) view.actions.append(act('Hapus semua', 'btn btn-primary', () => remove('', stored), 'trash'));

  if (error) {
    view.body.append(el('p', 'callout', error));
    return view.root;
  }
  view.body.append(
    dateRange(range, redraw),
    statRow([
      { label: 'Wajah tersimpan', value: total.toLocaleString('id-ID') },
      { label: 'Hari dengan wajah', value: days.length.toLocaleString('id-ID'), hint: days.length ? `Terlama ${dayLabel(days[days.length - 1].date)}` : undefined },
    ]),
    table(
      [
        { label: 'Tanggal', cell: (day: Day) => dayLabel(day.date) },
        { label: 'Wajah', className: 'num', cell: (day: Day) => day.count.toLocaleString('id-ID') },
        {
          label: '',
          cell: (day: Day) => {
            const actions = el('div', 'row-actions');
            actions.append(
              act(opened?.date === day.date ? 'Tutup' : 'Lihat wajah', 'btn btn-outline btn-sm', () => showDay(opened?.date === day.date ? null : day.date, redraw), 'images'),
              act('Hapus', 'btn btn-ghost btn-sm', () => remove(day.date, day.count), 'trash'),
            );
            return actions;
          },
        },
      ],
      days,
      { empty: 'Tidak ada wajah tersimpan di server face generate.' },
    ),
  );
  if (opened) {
    const faces = section(`Wajah ${dayLabel(opened.date)}`, 'Wajah yang ditangkap kamera CCTV hari itu, terbaru dulu. Tamu memilih dari wajah 24 jam terakhir.');
    if (!opened.faces) faces.body.append(el('p', 'card-desc', 'Memuat wajah…'));
    else if (!opened.faces.length) faces.body.append(el('p', 'card-desc', 'Tidak ada wajah.'));
    else {
      const grid = el('div', 'face-grid');
      for (const face of opened.faces) {
        const image = el('img') as HTMLImageElement;
        image.src = face.url;
        image.alt = '';
        image.loading = 'lazy';
        grid.append(image);
      }
      faces.body.append(grid);
    }
    view.body.append(faces.root);
  }
  return view.root;
}

/** Opens one day's face pictures under the table, or closes them with null. */
function showDay(date: string | null, redraw: () => void): void {
  opened = date ? { date, faces: null } : null;
  redraw();
  if (!date) return;
  void request<{ faces: { id: string; url: string }[] }>(`/api/facegen/faces?date=${date}`, 'GET').then(
    ({ faces }) => {
      if (opened?.date === date) opened = { date, faces };
      redraw();
    },
    () => {
      if (opened?.date === date) opened = { date, faces: [] };
      redraw();
    },
  );
}

const PRESETS = [
  { value: 'accurate', label: 'Akurat (bawaan)' },
  { value: 'balanced', label: 'Seimbang' },
  { value: 'fast', label: 'Cepat' },
  { value: 'crowd-ultra', label: 'Keramaian' },
];

/** Asks for the RTSP address and sends it to the face server, which starts reading faces from it. */
export function connectCctv(done: () => void): void {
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

let streamAsked = false;

/** The RTSP camera the face server watches: its state, and Sambungkan or Hentikan. Kamera shows it too. */
export function cameraSection(redraw: () => void): HTMLElement {
  if (!stream && !streamAsked) {
    streamAsked = true;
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
  else if (stream.running) camera.body.append(badge('Wajah baru masuk ke daftar di bawah', 'ok'));
  return camera.root;
}

/** Where the local AI server is: its address, Ubah, and Tes koneksi. */
function serverSection(redraw: () => void): HTMLElement {
  const server = section('Server AI', 'Server face generate di jaringan booth. Semua AI booth lewat server ini: wajah CCTV, Photobooth AI dan Edit AI.');
  const reload = () => {
    loaded = null;
    tested = null;
    redraw();
  };
  server.actions.append(
    act(config?.url ? 'Ubah alamat' : 'Isi alamat', 'btn btn-primary btn-sm', () =>
      formDialog({
        title: 'Alamat server AI',
        description: 'Alamat dan port server face generate. Kosongkan untuk kembali ke FACEGEN_URL di .env.',
        submitLabel: 'Simpan',
        fields: [
          { name: 'url', label: 'Alamat server', value: config?.source === 'saved' ? config.url : '', placeholder: config?.url || 'http://192.168.10.91:8000' },
          { name: 'token', label: 'Token (opsional)', value: '', placeholder: config?.hasToken ? 'Tersimpan. Kosongkan untuk tetap memakai yang lama.' : 'Hanya bila server di balik proxy bertoken' },
        ],
        async submit(values) {
          const token = String(values.token).trim();
          await request('/api/ai/config', 'PUT', { url: String(values.url).trim(), ...(token ? { token } : {}) });
          reload();
        },
      }), 'edit'),
  );
  if (config?.url) {
    server.actions.append(
      act('Tes koneksi', 'btn btn-outline btn-sm', async () => {
        tested = await request('/api/ai/test', 'POST');
        redraw();
      }, 'refresh'),
    );
  }
  if (!config?.url) {
    server.body.append(el('p', 'callout', 'Alamat server AI belum diisi. Photobooth AI dan Edit AI tidak tampil di booth sampai alamatnya diisi.'));
    return server.root;
  }
  const saved = config.source === 'saved' && config.updatedAt ? `Diubah ${config.updatedBy ?? ''} ${new Date(config.updatedAt).toLocaleString('id-ID')}` : 'Dari .env komputer booth';
  server.body.append(statRow([{ label: 'Alamat', value: config.url, hint: `${saved}${config.hasToken ? ' · dengan token' : ''}` }]));
  if (tested) {
    server.body.append(
      tested.ok
        ? badge(`${tested.message} ${tested.backgrounds} latar, ${tested.faces} wajah.`, 'ok')
        : el('p', 'callout', tested.message),
    );
  }
  return server.root;
}

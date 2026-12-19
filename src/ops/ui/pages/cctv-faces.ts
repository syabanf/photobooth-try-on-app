// Data wajah CCTV: the local AI server's address and the faces it caught around the venue, which
// guests pick from in Photobooth AI. The camera it reads is set on Kamera (cameras.ts). Staff see how many faces each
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

export async function request<T>(path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', send?: unknown): Promise<T> {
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
    loaded = { days: (await call<{ days: Day[] }>('GET')).days, error: '' };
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

// Bantuan: what guests at the booths asked staff for, newest first. Staff take a waiting request,
// go to the booth and close it; every step names who did it and when. A new request shows up here
// and as a notice without a reload.

import { openDialog } from '../../../dialogs';
import { HELP_CATEGORIES, HELP_STATUS } from '../../help';
import type { HelpRequest, HelpStatus } from '../../model';
import type { PageContext } from '../router';
import { act, badge, dateRange, dateTime, el, inRange, page, pills, table, type BadgeKind } from '../kit';

/** What staff check at the booth for each kind of call, in the order that fixes it fastest. */
const TROUBLESHOOT: Record<HelpRequest['category'], string[]> = {
  screen: [
    'Ketuk layar sekali. Kalau ada dialog terbuka, tutup dengan tombol X atau Tutup.',
    'Kalau layar tetap diam, tekan F5 atau Cmd+R untuk muat ulang. Pesanan yang sudah dibayar tidak hilang.',
    'Cek kabel sentuh (USB) monitor. Cabut lalu colok lagi.',
    'Kalau Chrome tertutup, buka lagi http://localhost:4173 dalam mode layar penuh.',
  ],
  payment: [
    'Buka Transaksi dan cari pesanan booth ini. Status Lunas berarti uang sudah masuk.',
    'Kalau tamu sudah bayar tapi status belum lunas, minta bukti di ponsel tamu (nominal, jam, ID transaksi).',
    'Cocokkan dengan dashboard Midtrans. Kalau uang masuk, konfirmasi pesanan secara manual.',
    'Kalau QR kedaluwarsa dan tamu belum bayar, ketuk Kembali lalu Lanjut Pembayaran untuk QR baru.',
  ],
  photo: [
    'Cek kamera menyala, lensa terbuka dan kabel USB terpasang.',
    'Buka Kamera di admin, lalu Kamera photobooth. Pastikan kameranya terpilih dan gambarnya masuk.',
    'Tutup aplikasi lain yang memakai kamera (Zoom, EOS Utility, Photo Booth), lalu muat ulang layar booth.',
    'Untuk Photobooth AI tanpa wajah: buka Dashboard, cek CCTV Berjalan di Server AI, lalu minta tamu berdiri di depan CCTV sebentar.',
  ],
  print: [
    'Buka Status & config alat, tab Printer. Status harus Siap.',
    'Kalau Printer tidak tersambung: cek kabel USB dan tombol power printer.',
    'Cek kertas dan ribbon. Ganti kalau sisa 0 atau lampu printer berkedip.',
    'Setelah beres, cetak ulang dari Transaksi: buka pesanan, lalu Cetak ulang. Satu pesanan tetap satu cetakan.',
  ],
};

const TONE: Record<HelpStatus, BadgeKind> = { waiting: 'warn', handling: 'info', done: 'ok' };
let tab: HelpStatus = 'waiting';
const days = { from: '', to: '' };

export function renderHelp({ ops, redraw }: PageContext): HTMLElement {
  const view = page('Bantuan', 'Permintaan dari tamu di booth. Terima saat Anda menuju booth, lalu selesaikan setelah masalahnya beres.');
  const helps = ops.state.helps.filter((help) => inRange(days, help.at));
  const count = (status: HelpStatus) => helps.filter((help) => help.status === status).length;
  view.actions.append(
    pills(
      (['waiting', 'handling', 'done'] as const).map((status) => ({ value: status, label: `${HELP_STATUS[status]} · ${count(status)}` })),
      tab,
      (status) => {
        tab = status;
        redraw();
      },
    ),
    dateRange(days, redraw),
  );

  const person = (id: string | null) => (id ? (ops.state.staff.find((staff) => staff.id === id)?.name ?? 'Staf terhapus') : '—');
  const orderNumber = (id: string | null) => {
    if (!id) return '—';
    try {
      return ops.order(id).number;
    } catch {
      return '—';
    }
  };
  const step = (help: HelpRequest) => {
    if (help.status === 'done') return '';
    const taking = help.status === 'waiting';
    // Only the person who took a request closes it.
    if (!taking && help.staffId !== ops.actor()?.id) return '';
    return act(taking ? 'Terima' : 'Selesaikan', taking ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm', () => ops.advanceHelp(help.id), taking ? 'hand' : 'check');
  };

  const rows = helps.filter((help) => help.status === tab).sort((a, b) => (tab === 'waiting' ? a.at - b.at : b.at - a.at));
  view.body.append(
    table<HelpRequest>(
      [
        { label: 'Waktu', cell: (help) => dateTime(help.at) },
        { label: 'Booth', cell: (help) => ops.boothName(help.boothId) },
        { label: 'Kendala', cell: (help) => HELP_CATEGORIES[help.category] },
        { label: 'Layar', cell: (help) => help.screen || '—' },
        { label: 'Pesanan', cell: (help) => orderNumber(help.orderId) },
        { label: 'Status', cell: (help) => badge(HELP_STATUS[help.status], TONE[help.status]) },
        { label: 'Petugas', cell: (help) => person(help.staffId) },
        { label: '', cell: step },
      ],
      rows,
      {
        empty: tab === 'waiting' ? 'Tidak ada tamu yang menunggu bantuan.' : 'Belum ada.',
        onRow: (help) => {
          const lines = help.history.map((entry) => el('li', '', `${dateTime(entry.at)} · ${HELP_STATUS[entry.status]}${entry.staffId ? ` · ${person(entry.staffId)}` : ''}`));
          const list = el('ol', 'help-history');
          list.append(...lines);
          const fix = el('ol', 'guide-steps');
          fix.append(...TROUBLESHOOT[help.category].map((line) => el('li', 'guide-step', line)));
          const action = step(help);
          openDialog({
            title: `${HELP_CATEGORIES[help.category]} · ${ops.boothName(help.boothId)}`,
            description: help.detail || 'Booth tidak mengirim keterangan lain.',
            body: [el('strong', '', 'Cara mengatasi'), fix, el('strong', '', 'Riwayat'), list],
            footer: action ? [action] : [],
          });
        },
      },
    ),
  );
  return view.root;
}

// Panduan: for each admin page, the steps staff take and the buttons they click, in order. Each page
// shows its own steps in a folded box on top; the Panduan page lists them all. A word in [brackets]
// is a button or menu to click and shows as a chip.

import type { View } from '../../ui';
import { el } from './kit';

export interface Guide {
  view: View;
  title: string;
  steps: string[];
}

export const GUIDES: readonly Guide[] = [
  {
    view: 'sales',
    title: 'Melihat transaksi',
    steps: ['Klik [Transaksi] di menu.', 'Pilih tanggal di [Dari tanggal] dan [Sampai tanggal].', 'Pilih [Photobooth Biasa] atau [Photobooth AI] di pilihan jenis.', 'Klik baris pesanan untuk melihat detail, cetak struk atau refund.'],
  },
  {
    view: 'help',
    title: 'Menanggapi panggilan petugas',
    steps: ['Klik [Panggilan petugas] di menu. Panggilan baru juga muncul sebagai notifikasi.', 'Klik [Terima] lalu datangi booth.', 'Setelah beres, klik [Selesaikan].'],
  },
  {
    view: 'devices',
    title: 'Cek booth dan printer',
    steps: ['Klik [Status & config alat] di menu.', 'Tab [Booth] menunjukkan booth online atau offline.', 'Tab [Printer], lalu [Baca printer booth] untuk melihat printer dan sisa kertas.', 'Tab [Peringatan] untuk masalah kertas, printer dan kamera.'],
  },
  {
    view: 'price',
    title: 'Mengubah harga per foto',
    steps: ['Klik [Harga] di menu.', 'Klik [Ubah harga].', 'Isi harga, lalu klik [Simpan]. Booth memakai harga baru untuk tamu berikutnya.'],
  },
  {
    view: 'gallery',
    title: 'Melihat hasil foto',
    steps: ['Klik [Galeri hasil foto] di menu.', 'Saring dengan [Periode], jenis atau latar.', 'Klik foto untuk membuka, unduh atau membagikannya.'],
  },
  {
    view: 'cameras',
    title: 'Memasang kamera foto',
    steps: ['Klik [Kamera foto] di menu, lalu [Kamera].', 'Pilih booth, lalu cara tersambung: [Canon lewat Wi-Fi atau LAN], [DSLR lewat USB] atau [Webcam atau stream IP].', 'Untuk Fujifilm, EOS Webcam Utility atau webcam: pilih [USB atau bawaan], pilih kameranya, lalu [Pakai kamera ini].'],
  },
  {
    view: 'cctvFaces',
    title: 'Server AI, kamera CCTV dan data wajah',
    steps: ['Klik [Data wajah CCTV] di menu.', 'Di Server AI, klik [Ubah alamat], isi alamat server (mis. http://192.168.10.91:8000), klik [Simpan], lalu [Tes koneksi].', 'Klik [Sambungkan kamera], isi alamat RTSP, pilih mode, lalu klik [Mulai].', 'Untuk berhenti, klik [Hentikan].', 'Hapus wajah satu hari dengan [Hapus] di barisnya, atau semua dengan [Hapus semua].'],
  },
  {
    view: 'staff',
    title: 'Mengelola pengguna',
    steps: ['Klik [Pengguna] di menu.', 'Klik [Tambah pengguna], isi nama, email dan peran, lalu simpan.', 'Klik [Ubah] untuk mengganti peran atau kata sandi, [Hapus] untuk mencabut akses.'],
  },
];

/** "Klik [Harga] di menu." with each [word] as a chip. */
function stepLine(text: string): HTMLElement {
  const line = el('li', 'guide-step');
  for (const [at, part] of text.split(/\[([^\]]+)\]/).entries()) line.append(at % 2 ? el('span', 'guide-click', part) : part);
  return line;
}

export function guideSteps(guide: Guide): HTMLElement {
  const list = el('ol', 'guide-steps');
  list.append(...guide.steps.map(stepLine));
  return list;
}

/** The folded Panduan box on top of a page, or null for a page without one. */
export function guideBox(view: View): HTMLElement | null {
  const guide = GUIDES.find((entry) => entry.view === view);
  if (!guide) return null;
  const box = el('details', 'guide-box');
  box.append(el('summary', 'guide-summary', `Panduan: ${guide.title}`), guideSteps(guide));
  return box;
}

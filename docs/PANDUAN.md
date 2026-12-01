# Panduan pemakaian Dusun Bambu Photobooth

Panduan ini untuk pemilik dan tim Dusun Bambu: cara menyalakan sistem, masuk, dan menjalankan tugas harian sesuai peran. Bagian teknis untuk pengembang ada di [README](../README.md).

## Isi

1. [Gambaran singkat](#1-gambaran-singkat)
2. [Menyalakan sistem](#2-menyalakan-sistem)
3. [Masuk pertama kali dan menambah tim](#3-masuk-pertama-kali-dan-menambah-tim)
4. [Peran dan izin](#4-peran-dan-izin)
5. [Kasir: satu shift dari buka sampai tutup](#5-kasir-satu-shift-dari-buka-sampai-tutup)
6. [Supervisor: refund dan persetujuan](#6-supervisor-refund-dan-persetujuan)
7. [Operator booth: antrean dan sesi foto](#7-operator-booth-antrean-dan-sesi-foto)
8. [Pemilik dan admin: laporan dan angka yang bisa diklik](#8-pemilik-dan-admin-laporan-dan-angka-yang-bisa-diklik)
9. [Ganti orang di satu perangkat](#9-ganti-orang-di-satu-perangkat)
10. [Layar TV, layar pelanggan, dan kiosk](#10-layar-tv-layar-pelanggan-dan-kiosk)
11. [Backup dan pemulihan](#11-backup-dan-pemulihan)
12. [Kalau ada masalah](#12-kalau-ada-masalah)
13. [Mencoba dengan data contoh](#13-mencoba-dengan-data-contoh)

---

## 1. Gambaran singkat

Semua perangkat di Dusun Bambu (meja kasir, booth, kiosk, TV antrean) membuka aplikasi dari **komputer booth**. Komputer itu menjalankan server dan database PostgreSQL. Akibatnya:

- Penjualan di satu kasir langsung terlihat di kasir lain, di TV, dan di Laporan.
- Penjualan baru dianggap selesai setelah database menyimpannya. Layar "Lunas" muncul sesudah itu.
- Izin diperiksa di server. Kasir tidak bisa mengubah harga atau data staf, walaupun mencoba lewat browser.
- Pesanan, refund, dan shift tidak bisa dihapus. Riwayat aktivitas tidak bisa diubah.

## 2. Menyalakan sistem

### Komputer booth (Linux dengan Docker)

Dikerjakan sekali oleh pemilik atau teknisi.

1. Salin folder aplikasi ke komputer booth.
2. Buat berkas `deploy/.env` berisi:

   ```
   POSTGRES_PASSWORD=isi-dengan-kata-sandi-panjang-acak
   PHOTO_PUBLIC_ORIGIN=http://<IP-komputer-booth>:4173
   ```

3. Jalankan:

   ```bash
   cd deploy
   docker compose up -d --build
   ```

   Langkah build butuh internet sekali untuk mengunduh model kamera. Setelah itu sistem menyala sendiri setiap komputer dinyalakan ulang.

4. Buka `http://127.0.0.1:4173` di komputer booth. Perangkat lain di jaringan venue membuka `http://<IP-komputer-booth>:4173`.

Tablet yang memakai kamera butuh HTTPS. Caranya ada di README bagian "Other devices over HTTPS (nginx)".

### Mengecek sistem jalan

Buka **Perangkat → Server**. Isinya harus "Tersambung", lengkap dengan waktu simpan terakhir dan versi server.

## 3. Masuk pertama kali dan menambah tim

### Pemilik

1. Buka aplikasi. Layar pertama meminta **Atur pemilik Dusun Bambu**.
2. Isi nama, email, dan kata sandi (minimal 8 karakter, berisi huruf dan angka), lalu tekan **Simpan dan masuk**.
3. Ikuti **Panduan setup** (menu Pengaturan). Panduan itu memandu lokasi, booth, harga, pembayaran, kamera, printer, merek, bingkai, dan tim.

### Menambah anggota tim

1. Buka **Pengguna** lalu tekan **Tambah orang**.
2. Isi nama, peran, email, dan PIN 4 digit. Supervisor dan admin wajib punya PIN karena merekalah yang menyetujui refund.
3. Setelah disimpan, tekan **Salin tautan** dan kirim tautan undangan itu ke orangnya.
4. Orang itu membuka tautan, membuat kata sandi sendiri, lalu masuk.

Pemilik juga sebaiknya mengatur PIN miliknya di **Pengguna**, supaya bisa menyetujui refund saat supervisor tidak ada.

Kalau ada yang berhenti bekerja, buka orang itu di **Pengguna** dan matikan aksesnya. Riwayat penjualannya tetap tersimpan.

## 4. Peran dan izin

| Peran | Bisa melakukan |
|---|---|
| Pemilik | Semua hal. Izin pemilik tidak bisa dikurangi, supaya selalu ada yang bisa membereskan tim. |
| Admin | Semua hal kecuali mengelola tim |
| Supervisor | Berjualan, menyetujui refund dan diskon, mengelola shift, voucher, dan perangkat, melihat laporan |
| Kasir | Berjualan, membuka dan menutup shift, mengelola antrean, melihat transaksi |
| Operator booth | Menjalankan booth dan antrean |

Pemilik bisa mengubah izin tiap peran di **Peran dan izin**. Perubahan langsung berlaku di semua perangkat. Tombol **Kembali ke standar** mengembalikan izin bawaan.

Menu yang tidak boleh dibuka seseorang tetap terlihat, tapi saat dibuka halamannya menampilkan "Tidak tersedia untuk peran Anda".

## 5. Kasir: satu shift dari buka sampai tutup

Kasir yang masuk langsung dibawa ke halaman **Kasir**.

### Buka shift

1. Hitung uang modal di laci.
2. Ketik jumlahnya, atau pilih Rp100.000, Rp200.000, atau Rp500.000, lalu tekan **Buka shift**.

Penjualan di kasir baru bisa dilakukan setelah shift dibuka.

### Berjualan

1. Pilih item dari tab **Sesi**, **Cetak**, **Merchandise**, atau **Cetak ulang**. Atur jumlahnya dengan − dan +.
2. Kalau pelanggan punya voucher (misalnya PELAJAR), ketik kodenya di **Kode voucher**.
3. Isi email pelanggan kalau mereka ingin struk lewat email.
4. Tekan **Bayar**, lalu pilih metodenya:
   - **Tunai:** ketik uang yang diterima atau pilih nominal cepat, lalu tekan **Terima tunai**. Kembalian tampil di layar.
   - **QRIS:** pelanggan memindai QR. Pesanan lunas sendiri begitu pembayaran masuk.
   - **Kartu:** pilih terminal EDC, isi kode approval, lalu catat pembayarannya.
   - **E-wallet:** pilih e-wallet, isi nomor referensi, lalu catat pembayarannya.
5. Layar **Lunas** menampilkan nomor antrean dan kode sesi. Pelanggan membawa kode sesi itu ke booth. Dari layar ini kasir bisa **Cetak struk**, **Kirim struk**, lalu **Penjualan baru**.

Kalau muncul pesan galat setelah menekan bayar, berarti penjualan **belum** tersimpan. Baca pesannya, lalu ulangi.

### Membatalkan pesanan

Pesanan yang belum dibayar dibatalkan dengan **Batalkan pesanan** di jendela pembayaran. Pesanan yang sudah dibayar harus di-refund (lihat bagian 6).

### Tutup shift

1. Tekan **Tutup shift**.
2. Hitung semua uang tunai di laci, termasuk modal awal, lalu ketik jumlahnya. Aplikasi sengaja tidak menampilkan jumlah seharusnya sebelum kasir menghitung.
3. Kalau selisihnya lebih dari Rp50.000, aplikasi meminta hitung ulang. Ketik jumlah yang sama sekali lagi untuk tetap menutup shift.
4. Slip shift menampilkan penjualan per metode, refund, uang seharusnya, uang yang dihitung, dan selisihnya. Shift yang sudah ditutup tidak bisa dibuka lagi.

## 6. Supervisor: refund dan persetujuan

### Refund

1. Buka **Transaksi**, lalu ketuk pesanan yang dimaksud.
2. Tekan **Refund** di baris item yang dikembalikan.
3. Isi alasannya. Supervisor, admin, atau pemilik mengetik PIN-nya di **PIN supervisor**.
4. Server memeriksa PIN itu. Refund tercatat atas nama kasir yang meminta dan supervisor yang menyetujui.

PIN yang salah 5 kali membuat isian PIN di perangkat itu dijeda 5 menit.

Kalau muncul "Belum ada pemilik, admin atau supervisor yang punya PIN", atur PIN di **Pengguna** dulu.

### Konfirmasi QRIS manual

Kadang pelanggan sudah membayar QRIS, tapi pembayarannya tidak masuk otomatis. Untuk kasus itu:

1. Buka **Pembayaran**, lalu cari pembayaran yang masih menunggu.
2. Isi referensi dari aplikasi bank atau e-wallet pelanggan, lalu masukkan PIN supervisor.

## 7. Operator booth: antrean dan sesi foto

### Antrean

- **Buat tiket** menerbitkan nomor untuk pelanggan yang datang langsung.
- **Panggil berikutnya** memanggil pelanggan yang paling lama menunggu. Nomornya muncul di TV.
- **Panggil ulang** membuat nomor berkedip lagi di TV.
- **Sudah dilayani** menyelesaikan tiket, dan **Tidak datang** melewatinya.
- Pelanggan yang terlambat bisa dikembalikan ke **Depan** atau **Belakang** antrean.

### Sesi foto di booth

1. Buka **Booth** di perangkat yang terhubung ke booth itu.
2. Pelanggan memasukkan kode sesi dari struk kasir, memakai voucher, atau membayar QRIS di layar booth.
3. Booth menjalankan hitung mundur, memotret, lalu mencetak hasilnya. Pelanggan bisa memindai QR untuk mengambil foto di ponselnya.

### Check-in tamu dari ponsel

Tiket dengan pilihan **Pelanggan sudah di sini** dimatikan (misalnya tamu yang memesan lebih dulu) dicetak dengan QR. Tamu memindai QR itu dengan ponselnya, tanpa perlu masuk akun:

1. Halaman menampilkan nomor tiket dan tombol **Saya sudah di sini, check-in**.
2. Setelah check-in, halaman menampilkan berapa antrean di depannya.
3. Saat booth memanggil, halaman berubah sendiri menjadi **Silakan ke Booth …** dalam beberapa detik.

Ponsel tamu harus tersambung ke jaringan venue yang bisa membuka komputer booth.

### Preset AI dan gerbang

- **Gerbang:** pindai tiket rombongan. Kamera memotret semua wajah dan menyimpannya di tiket itu.
- **Preset AI:** wajah rombongan muncul di template sampul majalah, Polaroid, poster film, dan lainnya, lalu dicetak setelah dibayar.

## 8. Pemilik dan admin: laporan dan angka yang bisa diklik

### Beranda

Kartu **Hari ini** berisi pendapatan, booth yang online, peringatan terbuka, dan antrean. **Setiap angka bisa diklik:**

- **Pendapatan** membuka pesanan lunas hari ini.
- Baris **Per cabang** dan **Per booth** membuka pesanan cabang atau booth itu.
- **Booth online** dan **Peringatan terbuka** membuka halaman Perangkat.
- **Menunggu di antrean** membuka Antrean.

Di bawahnya ada grafik **hasil foto**. Angka total, kolom per hari, kotak Foto dan Lembar photobooth, serta baris per booth dan per lokasi membuka **Galeri** yang hanya berisi foto itu. Chip **Dari Beranda: …** menyebut saringannya; tekan × untuk melihat semua foto lagi.

### Laporan

1. Pilih rentang tanggal: Hari ini, 7 hari, 30 hari, Bulan ini, atau tanggal sendiri.
2. Saring per lokasi, booth, saluran (kasir atau booth), atau orang.
3. Pilih pembanding: periode sebelumnya, tahun lalu, atau tanpa pembanding.
4. Pindah tab sesuai kebutuhan:

| Tab | Isinya |
|---|---|
| Ringkasan | Pendapatan bersih, transaksi, rata-rata, sesi, cetakan, diskon dan refund, grafik per hari |
| Penjualan | Pendapatan per hari, cabang, booth, shift, bingkai, atau mode |
| Produk | Sesi, preset AI, cetakan, cetak ulang, dan merchandise, plus daftar terlaris |
| Pembayaran | Per metode, beserta biaya proses dan refund |
| Tunai | Laci setiap shift: seharusnya, dihitung, dan selisih |
| Jam ramai | Peta hari dan jam, untuk menyusun jadwal kru dan happy hour |
| Kasir | Penjualan, refund, dan pembatalan per orang |
| Voucher dan diskon | Pemakaian setiap voucher dan preset diskon |
| Lantai | Tiket, lama menunggu, rombongan difoto, dan cetakan AI |
| Rekonsiliasi | Mencocokkan ekspor settlement QRIS dari gateway |

**Setiap angka di Laporan bisa diklik.** Kotak angka, kolom grafik harian, bar perbandingan, sel jam ramai, dan baris tabel membuka **Transaksi** yang sudah tersaring sesuai tanggal dan filter laporan.

Di atas daftar transaksi muncul chip **Dari laporan: …** yang menyebut filternya, berikut jumlah pesanan dan totalnya. Tekan **Hapus** di chip itu untuk kembali ke semua transaksi.

Contoh: di tab **Jam ramai**, klik sel Senin 14.00 untuk melihat semua pesanan Senin pukul 14.00 sampai 15.00 dalam rentang itu.

### Menyaring tabel

Setiap tabel yang berisi 6 baris atau lebih punya alat saring di atasnya. Ini berlaku di Transaksi, Laporan, Pembayaran, Voucher, Pengguna, dan halaman lain.

- **Saring tabel ini:** ketik kata apa saja, misalnya nomor pesanan, nama item, nama kasir, atau "refund". Kalau diisi beberapa kata, yang tampil hanya baris yang memuat semua kata itu.
- **Dropdown per kolom:** kolom yang isinya berulang, seperti Status, Tempat, Dibayar dengan, Oleh, atau Cabang, mendapat pilihan sendiri. Contoh: pilih **Sudah refund** di Status untuk melihat pesanan yang sudah di-refund saja.
- Di kanan tertulis jumlah baris yang tampil, misalnya "10 dari 300 baris". **Hapus saringan** mengembalikan semua baris.
- Saringan tetap terpasang saat data baru masuk dari perangkat lain.

Tabel pesanan di Transaksi menampilkan 300 pesanan terbaru, jadi saringan tabel hanya menyaring 300 pesanan itu. Untuk mencari di semua pesanan, pakai filter tanggal dan kotak **Cari nomor, item, kode, alasan** di atasnya.

Setiap tabel bisa diekspor ke CSV, dan Penjualan, Produk, serta Pembayaran juga ke XLSX. **Cetak tutup hari** mencetak satu halaman A4 untuk hari terakhir dalam rentang.

### Riwayat aktivitas dan log masuk

- **Riwayat aktivitas** mencatat siapa melakukan apa dan kapan: penjualan, refund, shift, perubahan harga, perubahan staf.
- **Log masuk** mencatat setiap masuk, gagal masuk, akun terkunci, dan perubahan akses.

## 9. Ganti orang di satu perangkat

Satu tablet kasir bisa dipakai bergantian tanpa keluar-masuk akun:

1. Buka **Pengguna**, lalu tekan **Ganti pengguna**.
2. Pilih nama orangnya dan ketik PIN-nya.

Sejak itu semua penjualan tercatat atas nama orang tersebut, dan menu mengikuti izin perannya. Server memeriksa PIN, jadi aplikasi tidak bisa diakali dari browser.

## 10. Layar TV, layar pelanggan, dan kiosk

- **Layar TV** (dari halaman Antrean) menampilkan nomor yang dipanggil.
- **Layar pelanggan** (dari halaman Kasir) menampilkan keranjang dan QR pembayaran ke pelanggan.
- **Kiosk swalayan** (dari halaman Antrean) melayani rombongan tanpa staf: pindai tiket, pilih wajah dan template, bayar, lalu cetak.

Layar-layar ini terbuka dalam keadaan terkunci. Staf membukanya lewat ikon gembok di pojok, dengan email dan kata sandi anggota tim yang aktif.

Layar TV, layar pelanggan, dan kiosk dibuka **tanpa login**: cukup buka tautannya di perangkat itu. Layar-layar ini hanya melihat data yang dibutuhkan, tanpa PIN, email, atau nomor HP staf dan tamu. TV dan layar pelanggan hanya menampilkan data, sedangkan kiosk hanya boleh menjual preset AI di booth-nya, membatalkan pesanannya sendiri, dan mencetak. Hanya dashboard staf yang butuh login.

Jalankan browser TV dan kiosk dalam mode layar penuh, misalnya `chrome --kiosk`, supaya pengunjung tidak bisa menutup tab.

### Perangkat khusus photobooth

Komputer atau tablet di area photobooth bisa langsung membuka **Photobooth** layar penuh, **tanpa login** dan tanpa menu sistem. Photobooth hanya memakai kamera, galeri di perangkat itu, dan printernya, jadi tidak perlu akun. Perangkat staf tetap membuka sistem seperti biasa.

Ada tiga cara menjadikan perangkat sebagai photobooth:

- Di halaman **Masuk**, tekan **Buka photobooth** di bagian bawah.
- Buka tautan `http://<IP-komputer-booth>:4173/#photobooth` di perangkat itu.
- Dari sistem, buka **Photobooth**, lalu tekan **Mode photobooth saja** di kanan atas.

Pilihan ini tersimpan di perangkat tersebut. Setelah dimuat ulang atau dinyalakan lagi, perangkat langsung kembali ke Photobooth. Menu dan tombol akun disembunyikan, jadi tamu hanya melihat kamera dan langkah photobooth.

Untuk keluar, tekan **Kontrol staf** lalu masukkan email dan kata sandi anggota tim yang aktif. Perangkat kembali ke halaman Masuk, atau langsung ke sistem kalau browser itu masih menyimpan sesi. Kata sandi yang salah dihitung sama seperti saat masuk.

Halaman **Booth** (sesi berbayar) tetap butuh login, karena halaman itu mencatat pesanan. Di perangkat yang terhubung ke booth, **Mode pelanggan** menyembunyikan menu, dan keluarnya juga dengan email serta kata sandi.

## 11. Backup dan pemulihan

Database menyimpan semua penjualan, refund, shift, akun, dan pengaturan.

### Backup harian

Jadwalkan `deploy/backup.sh` di cron komputer booth:

```
15 23 * * *  /opt/dusun-bambu/deploy/backup.sh >> /var/log/dusun-bambu-backup.log 2>&1
```

Script ini menyimpan berkas ke `deploy/backups` dan menyimpan 14 berkas terbaru. Salin folder itu secara rutin ke flashdisk atau komputer lain. Backup yang ada di disk yang sama ikut hilang kalau disknya rusak.

Volume `booth-data` juga perlu di-backup. Isinya foto pelanggan, logo, bingkai, iklan, dan token QRIS.

### Memulihkan

```bash
cd deploy
docker compose exec -T db pg_restore -U booth -d dusunbambu --clean --if-exists < backups/<nama-berkas>.dump
```

## 12. Kalau ada masalah

| Pesan atau gejala | Artinya | Yang dilakukan |
|---|---|---|
| "Tidak tersambung ke server booth" | Perangkat tidak bisa menghubungi komputer booth. Penjualan terakhir **belum** tersimpan. | Periksa Wi-Fi dan pastikan komputer booth menyala, lalu ulangi penjualan. |
| "Data berubah di perangkat lain. Ulangi langkah ini." | Perangkat lain menyimpan lebih dulu. Layar sudah memuat data terbaru. | Ulangi langkah yang tadi. |
| "Anda tidak punya izin untuk tindakan ini." | Peran orang di perangkat ini tidak mengizinkannya. | Minta orang yang berwenang, atau **Ganti pengguna**. |
| "Harga … tidak sesuai daftar harga" atau "Total … tidak sesuai" | Harga di perangkat ini berbeda dengan daftar harga di server, misalnya karena pemilik baru mengubah harga. | Muat ulang halaman, lalu ulangi penjualan. |
| "Buka shift sebelum berjualan." | Belum ada shift terbuka di cabang ini. | Buka shift di halaman Kasir. |
| "PIN salah 5 kali…" | Isian PIN di perangkat ini dijeda. | Tunggu 5 menit. |
| "Server booth sudah memakai versi baru…" | Aplikasi di komputer booth baru diperbarui. | Muat ulang halaman. |
| Perangkat → Server menunjukkan "Terputus" | Koneksi ke server terputus. | Periksa jaringan. Di komputer booth, jalankan `docker compose ps` di folder `deploy`. |

## 13. Mencoba dengan data contoh

Untuk latihan atau demo, **jangan di komputer booth sungguhan**. Jalankan di komputer pengembang:

```bash
pnpm build:server
DATABASE_URL=postgres://booth:dev@127.0.0.1:54329/dusunbambu pnpm db:reset
DATABASE_URL=postgres://booth:dev@127.0.0.1:54329/dusunbambu pnpm dev
```

Hasilnya: satu akun untuk setiap peran dan 30 hari transaksi (sekitar 1.000 pesanan, shift, refund, voucher, sesi booth, dan tiket). Email, kata sandi, dan PIN uji tercantum di [server/seed/accounts.md](../server/seed/accounts.md).

Latihan yang disarankan:

1. Masuk sebagai **Budi (kasir)**: buka shift, jual satu sesi, bayar tunai, lalu tutup shift.
2. Masih sebagai Budi, coba refund. Aplikasi meminta PIN supervisor. Ketik PIN **Sari (supervisor)**.
3. Masuk sebagai **Rizky (pemilik)**: buka Laporan, lalu klik angka-angkanya dan lihat transaksi di baliknya.
4. Masuk sebagai **Dimas (operator)**: lihat bahwa menu Kasir dan Laporan tertutup untuk peran ini.

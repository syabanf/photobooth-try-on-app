# Instalasi WE Photobooth Dusun Bambu

Panduan memasang booth di satu komputer: aplikasi, database, kamera foto, printer DNP, server AI lokal dan kamera CCTV. Semua jalan di Docker. Setelah terpasang, cara memakai admin ada di menu **Panduan** di `/admin`.

## 1. Yang disiapkan

| Barang | Catatan |
|---|---|
| Komputer booth | macOS (Docker lewat Colima atau Docker Desktop) atau Linux (Docker Engine 28+ dengan Compose) |
| Google Chrome | Untuk layar booth dan admin |
| Monitor sentuh 1920×1080 | Layar tamu, landscape |
| Kamera foto | Canon EOS, Fujifilm seri X, atau webcam. Lihat bagian 8 |
| Printer DNP DS-RX1HS | Lewat USB, kertas 4R |
| Server face generate | Mesin GPU yang menjalankan `dusbam-face-generate` di port 8000, satu jaringan dengan kamera CCTV |
| Kamera CCTV | Punya alamat RTSP, misalnya `rtsp://user:sandi@192.168.1.20:554/stream1` |
| Akun Midtrans | Server key untuk QRIS |
| Internet | Sekali saat build, lalu untuk QRIS |

Booth tidak memakai OpenAI. Kolom `OPENAI_*` di `.env.example` boleh dibiarkan kosong.

## 2. Instalasi software dan library

Docker sudah membawa semua library booth: Node 24, ffmpeg, gphoto2, PostgreSQL 16, nginx, dan CUPS dengan Gutenprint (Linux). Di komputer booth cukup pasang software di bawah ini.

### macOS

1. **Homebrew**, pengelola paket. Ikuti perintah di [brew.sh](https://brew.sh), lalu tutup dan buka lagi Terminal.
2. **Git, Docker dan Colima:**

```bash
brew install git docker docker-compose colima
```

3. Daftarkan `docker compose` sebagai plugin Docker:

```bash
mkdir -p ~/.docker/cli-plugins && ln -sfn "$(brew --prefix)/opt/docker-compose/bin/docker-compose" ~/.docker/cli-plugins/docker-compose
```

4. Nyalakan Colima (mesin virtual tempat Docker jalan), 4 CPU dan 4 GB RAM cukup:

```bash
colima start --vm-type vz --cpu 4 --memory 4 --disk 40
```

5. Supaya Colima menyala sendiri setelah Mac restart:

```bash
brew services start colima
```

6. **Google Chrome:**

```bash
brew install --cask google-chrome
```

7. **Driver printer DNP:** pasang Gutenprint 5.3 untuk macOS dari situs resminya, [gimp-print.sourceforge.io](https://gimp-print.sourceforge.io). Setelah terpasang, DNP DS-RX1HS muncul di System Settings → Printers & Scanners.
8. **Aplikasi kamera**, sesuai kamera yang dipakai (lihat bagian 8): EOS Webcam Utility dari situs Canon, atau FUJIFILM X Webcam dari situs Fujifilm.

Cek hasilnya:

```bash
git --version && docker compose version && colima status
```

### Linux (Ubuntu atau Debian)

1. **Git dan curl:**

```bash
sudo apt update && sudo apt install -y git curl
```

2. **Docker Engine dengan Compose**, lewat skrip resmi Docker:

```bash
curl -fsSL https://get.docker.com | sudo sh
```

3. Izinkan akun ini memakai Docker tanpa `sudo`, lalu keluar dan masuk lagi:

```bash
sudo usermod -aG docker "$USER"
```

4. **Google Chrome:** unduh paket `.deb` dari [google.com/chrome](https://www.google.com/chrome), lalu:

```bash
sudo apt install -y ./google-chrome-stable_current_amd64.deb
```

Driver printer (Gutenprint), gphoto2 dan ffmpeg sudah ada di dalam container, tidak perlu dipasang di Linux.

Cek hasilnya:

```bash
git --version && docker compose version
```

### Tanpa Docker (untuk developer)

Hanya untuk mengembangkan atau menguji kode. Booth sungguhan memakai Docker.

| Software | Versi | Pasang di macOS |
|---|---|---|
| Node.js | 24 atau lebih baru | `brew install node` |
| pnpm | 9 | `corepack enable` |
| ffmpeg | untuk RTSP | `brew install ffmpeg` |
| gphoto2 | untuk DSLR USB | `brew install gphoto2` |
| PostgreSQL | 16, opsional | `brew install postgresql@16` |

Lalu dari folder project:

```bash
pnpm install
```

```bash
pnpm models
```

```bash
pnpm dev
```

`pnpm models` mengunduh model wajah, pose dan latar sekali, supaya kamera tidak bergantung internet. `pnpm dev` membuka aplikasi di `http://localhost:5173`. Tanpa `DATABASE_URL`, data disimpan di browser saja.

## 3. Ambil kode

```bash
git clone https://github.com/syabanf/photobooth-try-on-app.git
```

```bash
cd photobooth-try-on-app
```

## 4. Isi `.env`

```bash
cp .env.example .env
```

Buka `.env` dan isi:

```bash
MIDTRANS_SERVER_KEY=<server key dari dashboard Midtrans>
MIDTRANS_ENV=production
FACEGEN_URL=http://192.168.10.91:8000
```

- `MIDTRANS_ENV=sandbox` untuk uji coba, `production` untuk tamu sungguhan.
- `FACEGEN_URL` adalah alamat awal server face generate. Setelah booth jalan, alamat ini bisa diganti dari admin: **Data wajah CCTV → Server AI → Ubah alamat**, lalu **Tes koneksi**.
- `FACEGEN_TOKEN` diisi hanya kalau server itu ada di balik proxy yang meminta token.
- `.env` tidak ikut git. Jangan kirim isinya ke siapa pun.

Cek server AI bisa dijangkau dari komputer ini:

```bash
curl http://192.168.10.91:8000/api/health
```

Jawabannya harus `{"status":"ok", ...}`.

## 5. Siapkan Docker

```bash
cd deploy
```

```bash
sh setup.sh
```

`setup.sh` menulis `deploy/.env` sekali: kata sandi database acak dan alamat komputer ini untuk QR foto. Di Mac, file itu juga memakai printer dari System Settings Mac.

### Khusus macOS dengan Colima: izin jaringan lokal

Tanpa izin ini, container tidak bisa menjangkau server AI di jaringan (gejalanya `ECONNREFUSED` dan admin menulis "Server face generate tidak menjawab").

1. Buka **System Settings → Privacy & Security → Local Network**.
2. Nyalakan **Colima** / **limactl**, atau aplikasi terminal yang menjalankan Colima.
3. Jalankan ulang Colima. Semua container di Mac ikut restart.

```bash
colima restart
```

## 6. Jalankan booth

Dari folder `deploy`:

```bash
docker compose up -d --build
```

Build pertama butuh beberapa menit. Setelah itu container menyala sendiri setiap Docker hidup.

Cek booth bisa menjangkau server AI:

```bash
curl http://127.0.0.1:4173/api/facegen/status
```

Jawabannya harus `{"enabled":true}`.

Alamat booth:

| Alamat | Dipakai untuk |
|---|---|
| `http://localhost:4173` | Layar tamu di komputer booth. Hanya alamat ini yang boleh mencetak, memakai kamera booth dan AI |
| `http://localhost:4173/admin` | Admin, dari komputer booth |
| `http://<IP-booth>:4180` | Ponsel tamu yang scan QR softcopy, dan admin dari perangkat lain |

Beri komputer booth IP tetap di router, karena QR softcopy memuat alamat itu.

## 7. Masuk pertama kali

1. Buka `http://localhost:4173/admin`.
2. Database kosong meminta akun **Pemilik**: isi nama, email dan kata sandi.
3. Tambah staf lewat **Pengguna → Tambah pengguna**.

## 8. Kamera foto (Canon EOS, Fujifilm, webcam)

Semua kamera diatur dari `/admin#cameras`: klik **Kamera**, pilih booth, lalu pilih **Cara tersambung**. Ada empat cara. Pilih satu sesuai kamera dan komputernya.

| Kamera | Cara | Komputer booth | Kualitas foto |
|---|---|---|---|
| Canon EOS dengan Wi-Fi (CCAPI) | Canon lewat Wi-Fi atau LAN | Semua | Resolusi penuh dari kamera |
| Canon EOS lewat USB | EOS Webcam Utility, lalu Webcam | macOS, Windows | Seukuran video (1080p) |
| Canon/Nikon lewat USB di PC Windows | DSLR lewat USB (digiCamControl) | Windows | Resolusi penuh dari kamera |
| DSLR lewat USB (gphoto2) | Kamera photobooth | Linux, macOS lewat `deploy/mac-usb.mjs` | Live view sekitar 960×640 |
| Fujifilm seri X | Webcam USB (UVC) atau FUJIFILM X Webcam | Semua | Seukuran video (1080p) |
| Webcam biasa | Webcam atau stream IP | Semua | Seukuran video |

Untuk semua kamera:
- Pakai adaptor daya (dummy battery), karena baterai habis di tengah acara.
- Matikan auto power off dan sleep di menu kamera.
- Pasang kamera di tripod, lensa sekitar 24 sampai 35 mm, fokus ke posisi tamu berdiri.
- Pakai mode foto (P atau M). Matikan tampilan info layar dan grid supaya live view bersih.

### A. Canon EOS lewat Wi-Fi (CCAPI)

Booth memotret langsung dengan kamera dan mengambil file JPEG resolusi penuh.

1. Kamera harus mendukung Canon CCAPI (mis. EOS R6, R5, R8, R50, R10, 200D II) dan CCAPI-nya sudah diaktifkan dengan aplikasi aktivasi dari Canon Developer Community, sekali per kamera.
2. Di kamera: **Wireless settings → Wi-Fi function → Connect to smartphone/PC (CCAPI)**, sambungkan ke Wi-Fi yang sama dengan komputer booth. Catat IP yang tampil di layar kamera.
3. Kunci IP kamera di router supaya tidak berubah.
4. Di admin: **Kamera → pilih booth → Canon lewat Wi-Fi atau LAN**, isi **Alamat IP kamera**, port 8080.
5. Centang yang dipakai: **Live view sebagai pratinjau booth**, **Memotret dengan DSLR**, **Pantau baterai**. Klik **Simpan dan lanjut**.

### B. Canon EOS lewat USB sebagai webcam

Paling mudah untuk Mac. Foto diambil dari video, jadi kualitasnya 1080p.

1. Pasang **EOS Webcam Utility** dari situs Canon di komputer booth.
2. Colokkan kamera lewat USB, nyalakan di mode video atau foto.
3. Di admin: **Kamera → pilih booth → Webcam atau stream IP → USB atau bawaan**, pilih **EOS Webcam Utility**, cek gambar, lalu **Pakai kamera ini**.

### C. DSLR lewat USB di PC Windows (digiCamControl)

1. Pasang **digiCamControl** di PC Windows yang tersambung USB ke kamera. Nyalakan **Webserver** di pengaturannya (port 5513).
2. Di admin: **Kamera → pilih booth → DSLR lewat USB**, isi **Alamat IP PC** itu.

### D. DSLR lewat USB di booth Linux (gphoto2)

Untuk booth Linux dengan `docker-compose.usb.yml` (ditambahkan `setup.sh`). Kamera seperti Canon EOS 250D dan 200D II terbaca lewat libgphoto2 di dalam container booth.

1. Di Ubuntu desktop, matikan gvfs untuk kamera sekali saja. Tanpa langkah ini, Ubuntu mengklaim kamera begitu dicolok dan gphoto2 mendapat "Could not claim the USB device":
   ```bash
   systemctl --user mask --now gvfs-gphoto2-volume-monitor
   ```
2. Colokkan kamera lewat USB dan nyalakan. Cek dari Linux: `docker compose exec booth gphoto2 --auto-detect` harus menampilkan nama kamera.
3. Buka kiosk. Perangkat yang belum memilih kamera memakai DSLR lebih dulu, dan pindah ke webcam kalau DSLR tidak menjawab. Untuk memilih DSLR secara tegas: **Kamera → Kamera photobooth → Sambungkan**.

Live view DSLR boleh dibuka di beberapa layar sekaligus, misalnya kiosk dan halaman Kamera di admin. Booth membaca kamera dengan satu proses gphoto2 dan membagikan frame yang sama ke semua layar. Proses itu berhenti saat layar terakhir ditutup.

Di Mac, Docker tidak melihat port USB. Jalankan `node deploy/mac-usb.mjs` di Mac (butuh `brew install gphoto2`). Helper itu membaca kamera di Mac, dan booth di Docker mengambil live view darinya lewat `USB_CAMERA_URL` di `docker-compose.mac.yml`.

### E. Fujifilm seri X

Booth otomatis memilih kamera Fujifilm kalau sumber kamera dibiarkan **Kamera bawaan**.

1. Kamera yang punya mode webcam USB (mis. X-H2, X-H2S, X-T5, X-S20): **Setup → Connection setting → PC connection mode → USB WEBCAM**. Kamera lain: pasang **FUJIFILM X Webcam** dari situs Fujifilm di komputer booth.
2. Colokkan lewat USB dan nyalakan.
3. Di admin: **Kamera → pilih booth → Webcam atau stream IP → USB atau bawaan**. Kamera Fujifilm muncul dengan tanda **Fujifilm**. Pilih, cek gambar, lalu **Pakai kamera ini**.

### F. Webcam biasa

Colokkan webcam, lalu **Kamera → pilih booth → Webcam atau stream IP → USB atau bawaan**, pilih webcam-nya.

Setelah memilih kamera, buka `http://localhost:4173` dan izinkan kamera saat Chrome bertanya. Chrome hanya memberi satu aplikasi akses ke kamera USB, jadi tutup Zoom, Photo Booth atau aplikasi kamera lain.

## 9. Printer DNP

### macOS

1. Colokkan printer lewat USB dan nyalakan.
2. Tambahkan di **System Settings → Printers & Scanners** dengan driver Gutenprint DNP DS-RX1HS.
3. Di admin, buka `/admin#devices`, tab **Printer**, klik **Baca printer booth**, lalu **Tambah** di baris printer DNP dan pilih booth-nya.

Kalau macOS menampilkan printer sebagai "Unnamed Device", cabut kabel USB, matikan printer, nyalakan lagi, lalu colokkan.

### Linux

Matikan CUPS bawaan komputer, karena hanya satu program yang boleh memegang printer:

```bash
sudo systemctl disable --now cups cups-browsed
```

Lalu daftarkan printer di CUPS milik container:

```bash
docker compose exec cups lpinfo -v
```

```bash
docker compose exec cups lpadmin -p Booth -E -v '<alamat gutenprint dari lpinfo>' -m '<model DNP>'
```

Setelah itu ikuti langkah 3 di bagian macOS.

Booth hanya menerima pembayaran kalau printer siap. Tanpa printer, layar Ringkasan menulis "Minta bantuan petugas".

## 10. Harga

Buka **Harga → Ubah harga**, isi harga per foto (sekarang Rp45.000), lalu **Simpan**. Harga ini dipakai untuk Photobooth Biasa dan Photobooth AI: 1 foto 4R tercetak plus QR softcopy.

## 11. Kamera CCTV untuk Photobooth AI

1. Buka **Kamera**.
2. Di bagian Kamera CCTV untuk Photobooth AI, klik **Sambungkan kamera**, isi alamat RTSP kamera, pilih **Mode deteksi** (Akurat untuk bawaan), lalu **Mulai**.
3. Booth meneruskan alamat itu ke server face generate (`POST /api/stream/start`). Server itu yang membuka kamera dan menyimpan wajah terbaik tiap orang.
4. Status di halaman yang sama menunjukkan Berjalan atau Mati, fps dan frame yang diproses. Wajah baru muncul di **Data wajah CCTV**, per tanggal.

Tamu memilih wajah dari daftar hari itu di Photobooth AI. Hapus wajah secara rutin dengan **Hapus** per tanggal atau **Hapus semua**, karena itu data pribadi pengunjung.

Model wajah InsightFace di server face generate berlisensi riset dan non-komersial. Pastikan lisensinya beres sebelum dipakai untuk tamu berbayar.

## 12. Layar booth

Buka Chrome layar penuh di komputer booth:

```bash
open -a "Google Chrome" --args --kiosk --kiosk-printing http://localhost:4173
```

Di Linux:

```bash
google-chrome --kiosk --kiosk-printing http://localhost:4173
```

Izinkan kamera saat Chrome bertanya. Matikan sleep layar di pengaturan sistem.

## 13. Cek sebelum buka

- [ ] Layar awal menampilkan **Photobooth Biasa** dan **Photobooth AI**. Tanpa kartu AI berarti `FACEGEN_URL` kosong atau server AI tidak terjangkau.
- [ ] Ringkasan menampilkan harga yang benar dan tombol **Lanjut Pembayaran**.
- [ ] Uji satu sesi dengan `MIDTRANS_ENV=sandbox` sampai foto tercetak, lalu kembalikan ke `production`.
- [ ] **Status & config alat** menunjukkan booth online dan printer terdaftar.
- [ ] **Data wajah CCTV** menunjukkan kamera Berjalan.

## 14. Backup dan update

Container `backup` menyimpan satu salinan database per hari di `deploy/backups` dan menyimpan 14 yang terbaru. Salin folder itu ke tempat lain secara berkala. Cara memulihkan tertulis di `deploy/backup.sh`.

Update ke versi baru:

```bash
git pull
```

```bash
cd deploy && docker compose up -d --build
```

`docker compose down` mematikan booth tanpa menghapus data. Jangan pakai `docker compose down -v`, karena perintah itu menghapus database dan semua foto.

## 15. Masalah yang sering muncul

| Gejala | Penyebab dan jalan keluar |
|---|---|
| "Server face generate tidak menjawab" | Server AI mati, IP di `FACEGEN_URL` salah, atau (Mac) izin Local Network untuk Colima belum menyala. Lihat bagian 5 |
| Kartu Photobooth AI tidak muncul | `FACEGEN_URL` kosong. Isi `.env`, lalu `docker compose up -d` dari `deploy` |
| Daftar wajah kosong | Kamera CCTV belum disambungkan, atau belum ada orang lewat hari ini |
| Pembayaran tidak bisa dimulai | Printer belum siap, atau server key Midtrans salah |
| Kamera tidak muncul di daftar | Kamera mati, kabel USB hanya untuk daya, atau aplikasi lain (Zoom, EOS Utility) sedang memakai kamera |
| Live view Canon Wi-Fi tidak muncul | IP kamera berubah, atau kamera dan booth beda Wi-Fi. Cek IP di layar kamera |
| Foto tidak keluar padahal status tercetak | Printer tidak terbaca USB. Matikan printer, cabut dan colok lagi kabelnya |
| QR softcopy tidak bisa dibuka di ponsel | Ponsel tidak satu Wi-Fi dengan booth, atau IP booth berubah. Perbaiki `PHOTO_PUBLIC_ORIGIN` di `deploy/.env` |

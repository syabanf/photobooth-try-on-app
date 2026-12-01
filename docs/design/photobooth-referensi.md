# Referensi desain: Photobooth Dusun Bambu

Tiga layar referensi dari pemilik produk, 1 Desember 2026, untuk alur photobooth yang dipakai tamu. Gambar aslinya simpan di `docs/design/referensi/` dengan nama di bawah.

## Gaya umum

- **Latar layar:** hijau hutan tua, sekitar `#10261f` sampai `#142e26`. Kartu di atasnya satu tingkat lebih terang, sekitar `#1e3a32`, dengan sudut membulat besar (±24 px).
- **Aksen:** kuning keemasan `#e9c46a` untuk tombol utama (Ambil foto, Kirim tautan, tombol +), cincin hitung mundur, dan sorotan teks (`@dusun_bambu`, nama merek di pojok). Teks di atas kuning berwarna hijau tua.
- **Tombol sekunder:** garis tipis putih atau hijau muda, isi transparan, bentuk pil.
- **Judul:** huruf sans tebal dan padat (heavy grotesk), besar, kalimat santai berbahasa Indonesia. Di atasnya label kecil huruf kapital berjarak: `LANGKAH 2 DARI 4`.
- **Isi teks:** sans biasa, putih atau hijau muda pucat untuk keterangan.
- **Ornamen:** garis bambu tipis vertikal dengan ruas (garis pendek horizontal) di sisi kiri dan kanan bingkai kamera, bukan latar polos.
- **Nada:** santai dan akrab: "Cakep!", "Siap bergaya!", "Senyum... cekrek!", "Fotomu siap dibawa pulang!".

## Layar 1: `langkah-2-ambil-foto.png`

- Kiri: kamera besar dalam kartu, label `Live kamera` (titik merah) di kiri atas dan `Bingkai: Lutung Kasarung · Strip 3 foto` di kanan atas.
- Garis putus-putus menandai area foto, dengan teks di bawah: "Pastikan semua masuk dalam garis putus-putus".
- Hitung mundur di tengah: angka besar dalam lingkaran bergaris kuning, lalu "Senyum... cekrek!".
- Kanan: `LANGKAH 2 DARI 4`, judul **Siap bergaya!**, `Jepretan 1 / 3` dengan tiga kotak (yang aktif bergaris kuning), kartu **Ide gaya** berisi saran pose yang terkait tempat ("dayung sampan", sarang Lutung Kasarung).
- Bawah kanan: tombol kuning besar **Ambil foto** (ikon kamera), tombol garis **Ganti bingkai**.

## Layar 2: `langkah-3-poles.png` (latar terang)

- Latar hijau sangat pucat `#eef2ef`; kartu putih.
- Kiri: strip 3 foto dalam bingkai cokelat kayu/bambu `#6b4a2f`, keterangan krem di bawah: `Lutung Kasarung · 01.12.26`. Di samping tiap foto ada tombol **Ulang** untuk mengambil ulang foto itu saja.
- Kanan: `LANGKAH 3 DARI 4`, judul **Cakep! Mau dipoles sedikit?**, keterangan "Pilih filter, atau ulang foto yang kurang pas."
- **Filter:** Natural, Senja hangat, Hutan pagi, Klasik (kartu dengan pratinjau warna, yang terpilih bergaris tebal hijau tua).
- **Tambahan:** `Logo Dusun Bambu · aktif`, `Tulis ucapan singkat`.
- Bawah: **Ulangi semua** (garis) dan **Cetak & simpan →** (hijau tua, panah kuning).

## Layar 3: `langkah-4-bawa-pulang.png`

- `LANGKAH 4 DARI 4`, judul **Fotomu siap dibawa pulang!**, merek `dusun bambu` kuning di kanan atas.
- Tiga kartu sejajar:
  - **Cetak:** `[HARGA] / lembar tambahan`, pengatur jumlah lembar (− hijau, angka, + kuning), status "Sedang mencetak... 2 dari 2" dengan bilah kemajuan kuning, "Ambil cetakan di slot bawah kiosk, ya."
  - **Unduh versi digital** (kartu terang di tengah): QR besar, "Scan dengan kamera HP. Tautan aktif 7 hari: foto, strip, dan GIF."
  - **Kirim ke HP:** isian `Nomor WhatsApp`, tombol kuning **Kirim tautan**, "Jangan lupa tag @dusun_bambu saat posting momenmu."
- Bawah: "Layar kembali ke awal otomatis dalam 60 detik" dan tombol terang **Selesai**.

## Alur empat langkah

1. Pilih bingkai dan tata letak (misalnya bingkai bertema tempat: Lutung Kasarung).
2. Ambil foto: hitung mundur per jepretan, ide gaya.
3. Poles: filter, ulang per foto, logo dan ucapan.
4. Bawa pulang: cetak, QR unduhan, kirim ke WhatsApp, kembali ke awal otomatis.

## Catatan untuk implementasi

- Hurufnya belum ditentukan. Yang paling mirip adalah grotesk tebal seperti Bricolage Grotesque (lisensi OFL). Hurufnya perlu diunduh dan dibundel supaya jalan tanpa internet, jadi tunggu persetujuan dulu.
- Kirim ke WhatsApp butuh penyedia WhatsApp Business. Sampai itu siap, tombolnya mencatat permintaan di Pesan terkirim, seperti notifikasi lain.
- Bingkai bertema tempat (Lutung Kasarung dan lainnya) dibuat di halaman Bingkai.

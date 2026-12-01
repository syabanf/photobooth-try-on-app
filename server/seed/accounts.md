# Akun data contoh

`pnpm db:seed` (atau `pnpm db:reset`) membuat akun ini. Kata sandi dan PIN hanya untuk uji coba: seed menolak jalan dengan `NODE_ENV=production`, jadi akun ini tidak pernah ada di komputer booth sungguhan.

| Peran | Nama | Email | Kata sandi | PIN |
|---|---|---|---|---|
| Pemilik | Rizky Pratama | rizky@dusunbambu.test | Pemilik-uji-2026 | 1111 |
| Admin | Nadia Admin | nadia@dusunbambu.test | Admin-uji-2026 | 2222 |
| Supervisor | Sari Supervisor | sari@dusunbambu.test | Supervisor-uji-2026 | 3333 |
| Kasir | Budi Kasir | budi@dusunbambu.test | Kasir-uji-2026 | 4444 |
| Kasir | Wulan Kasir | wulan@dusunbambu.test | Kasir-uji-2026 | 5555 |
| Operator booth | Dimas Operator | dimas@dusunbambu.test | Operator-uji-2026 | 6666 |
| Operator booth | Ayu Operator | ayu@dusunbambu.test | Operator-uji-2026 | 7777 |

## Isi data

- Lokasi Dusun Bambu Lembang dengan Booth Saung, Booth Leuweung, dan Kiosk Gerbang.
- 30 hari terakhir: sekitar 1.000 pesanan, lebih ramai di akhir pekan dan jam 13.00 sampai 16.00.
- Kasir: tunai, e-wallet, dan kartu. Budi dan Wulan bergantian shift, buka 09.00 dengan modal Rp300.000, tutup 21.00. Sebagian besar laci pas, beberapa selisih kecil.
- Booth: tiket antrean, bayar QRIS, lalu sesi foto.
- Refund dengan persetujuan Sari, beberapa pesanan batal, voucher PELAJAR (15%), dan diskon Rombongan 10% oleh supervisor.
- Suvenir: gantungan kunci, bingkai kayu, dan kaos.

## Mencoba semua alur tanpa bayar

- **Hari ini gratis:** preset dicetak Rp0, dan voucher acara `UJICOBA` membuat setiap sesi di semua booth gratis. Kasir tetap memakai harga biasa.
- **Wajah dummy:** tiket yang masih menunggu, A981 sampai A988, sudah membawa 2–4 wajah ilustrasi dari gerbang (`server/seed/wajah/`, gambar buatan, bukan foto orang). Ketik nomornya di kiosk atau di Preset AI.
- **Printer:** setiap booth punya printer DNP berisi 700 lembar.
- **ID booth tetap**, jadi tautan tidak berubah setelah seed ulang:
  - Kiosk Gerbang: `/#display=kiosk&booth=booth-gerbang`
  - Booth Saung: `/#display=kiosk&booth=booth-saung`
  - Booth Leuweung: `/#display=kiosk&booth=booth-leuweung`
  - TV antrean: `/#display=queue`
  - Photobooth tanpa login: `/#photobooth`

Seed memakai generator acak dengan benih tetap, jadi jumlah pesanan dan polanya sama setiap kali dijalankan.

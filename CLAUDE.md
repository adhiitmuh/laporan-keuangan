# Laporan Keuangan — Toko Harmonis Sentral

Kas, pembelian & supplier, piutang, PO/anggaran, rekening, tutup kasir, cocokkan mutasi bank. Vanilla JS: `index.html` + `app.js` (ES module, modular SDK 10.14.1) + `style.css` + `mutasi.js`. Live di `adhiitmuh.github.io/laporan-keuangan/`.
Auth & data di project **harmoni-indonesia** (app `harmoni-auth`, `db = authDb`). Semua koleksi app ini berawalan `lk_`. Project lama `laporan-keuangan-hs` (`oldDb`) hanya untuk migrasi (Admin → MIGRASI DATA) — jangan tulis ke sana.
Aturan kerja lintas app: lihat `harmoni-indonesia/CLAUDE.md`. Naikkan `?v=` di link `app.js` dan `style.css` setiap mengubah file itu.

## Ini app UANG — wajib
- Setiap rumus saldo hanya ada di satu fungsi (lihat Saldo). Jangan menghitung ulang saldo di tempat lain.
- Koreksi angka (saldo awal, setoran kasir, modal laci) selalu dicatat ke `lk_log_privat` (jenis, lama, baru, oleh).
- Teks dari database ke `innerHTML` lewat `esc()`; link lewat `safeUrl()`.
- Ada keraguan data (selisih, dobel, salah sumber) → tampilkan peringatan untuk diperiksa staf/Owner, jangan memutuskan otomatis.

## Firestore rules
Sumber resmi: `harmoni-indonesia/firestore.rules` (bagian "Data Laporan Keuangan"), di-deploy CI repo itu. `firebase/firestore.rules` di repo ini salinan LAMA — jangan diedit/deploy; ubah rules di repo portal. `firebase/storage.rules.snippet` = path Storage (`nota-pembelian/`, `bukti-transfer/`, `po-photos/`).

## Role (`users/{uid}.apps.laporan_keuangan`)
`{akses, role:'pemilik'|'pengurus'|'kasir', approver:true?}`. Owner portal (`role:'owner'`) = `developer` (akses penuh); role `developer` lama di apps → dibaca `pengurus`.
- `ROLE_PAGES` (app.js) menentukan menu: kasir = Tutup Kasir, Kasir, Pengajuan, Pembelian · pemilik = lihat saja (form disembunyikan) · pengurus = semua kecuali Admin; halaman Kasir untuk pengurus hanya lihat (`isKasirLihatSaja`).
- Rules: transaksi hanya boleh diubah/dihapus role penginputnya (`inputByRole`/`pengajuRole`); lintas role hanya field status (approval pembelian, konfirmasi pengajuan, status piutang/PO/anggaran). Data baru wajib `inputByRole` = role sendiri.

## Koleksi (harmoni-indonesia, prefix `lk_`)
- `lk_kasir` — entri kas {tgl, jenis:'pemasukan'|'pengeluaran', kategori, jumlah, via:'tunai'|'transfer', rekeningId, ket, inputBy*, autoFromBeli?, sumberPiutangId?}
- `lk_pembelian` (statusApproval, buktiTransfer, fotoNota) — kasir hanya menginput (form), TIDAK boleh membaca: riwayat disembunyikan + listener tidak dipasang untuk kasir, rules menolak read; kasir wajib foto nota + konfirmasi ringkasan sebelum simpan · `lk_suppliers` · `lk_sup_filter`
- `lk_piutang` + `lk_piutang_bayar` (cicilan) — sumber uang wajib dipilih; hapus piutang ikut menghapus cicilan & entri kasnya
- `lk_pengajuan_kas` — pengeluaran: status `cek` (Owner) → `approval` (user `approver`, bukan pengaju) → `done` (masuk `lk_kasir`) | `rejected`; `pending` = alur lama (dikonfirmasi Kasir). Edit setelah masuk kas: khusus Owner, ikut mengubah entri kas + tercatat.
- `lk_pengajuan_transfer` — pengurus mengajukan, Owner menyetujui → baru dicatat di `lk_mutasi` (transfer tunai ↔ rekening)
- `lk_tutup_kasir/{tgl}` — laporan laci harian (modalAwal, penjualan tunai, nonTunai[{label,jumlah}], setoran, selisih, status `menunggu`/`diterima`/`dikembalikan`)
- `lk_rekening` · `lk_po` · `lk_anggaran` · `lk_kategori` (custom; non-Admin membuat `status:'pending'`) · `lk_cek_mutasi` (hasil Cocokkan Mutasi) · `lk_log_privat` (Owner) · `lk_settings/saldo-awal`, `lk_settings/backup` · `lk_users` (user lama, untuk nama penginput)
- Kategori sistem: `KATEGORI_SISTEM` di app.js (penjualan, bayar-supplier, piutang, terima-piutang, gaji, operasional, lainnya, pribadi, non-bisnis).

## Saldo (satu rumus)
- Tunai: `hitungSaldoTunai()` = saldo awal + entri kas via tunai + transfer masuk − keluar + setoran Tutup Kasir yang sudah **Diterima**.
- Laci: `tkSaldoLaci()`; setoran belum diterima = `tkSetoranTransit()`.
- Kasir tidak mencatat pengeluaran dari kas Tunai langsung: uang laci lewat Tutup Kasir, lainnya lewat Pengajuan.
- Owner: kartu "Cek & Hitung Kas Tunai" di Dashboard (`renderCekTunai`) membandingkan uang fisik dengan aplikasi dan menampilkan kemungkinan penyebab selisih.

## Cocokkan Mutasi
`mutasi.js` membaca rekening koran bank (PDF teks/CSV/Excel) → `{tgl, ket, kredit, debit}`. File ini DIPAKAI JUGA oleh Custom Order — bila diubah, salin ke repo `custom-order-harmoni`. QRIS/transfer di Tutup Kasir dicocokkan dengan uang masuk bank dalam jam kerja kasir (jam tutup otomatis saat Simpan).

## Lain-lain
- Link WA hanya manual: `tawarkanWA()` → `api.whatsapp.com/send?text=`.
- Tabel: judul kolom tetap terlihat saat digulir (tinggi dari `--tinggi-topbar`).
- Export Excel pakai SheetJS (`xlsx@0.18.5`).
- Pilih bulan: `<input type="month">` biasa; di Safari Mac (tidak mendukung) `month-picker.js` menggantinya dengan ‹ bulan tahun › — nilai tetap `yyyy-MM` di input asli. Naikkan juga `?v=` file itu bila diubah.

// ═══════════════════════════════════════════════════════════════════════════════
// Firebase imports (SDK v10.14.1 via CDN)
// ═══════════════════════════════════════════════════════════════════════════════
import { initializeApp }                          from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  EmailAuthProvider,
  reauthenticateWithCredential,
  updatePassword,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import { getStorage, ref as storageRef, uploadBytes, getDownloadURL } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js';
import {
  getFirestore,
  collection,
  doc,
  addDoc,
  setDoc,
  getDoc,
  updateDoc,
  deleteDoc,
  getDocs,
  onSnapshot,
  query,
  orderBy,
  serverTimestamp,
  Timestamp,
  writeBatch,
  runTransaction,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

// ═══════════════════════════════════════════════════════════════════════════════
// Firebase config
// ═══════════════════════════════════════════════════════════════════════════════
const firebaseConfig = {
  apiKey:            'AIzaSyAScvbOX6pJLvIXMgP7O5QqM85ZgTfX-Go',
  authDomain:        'laporan-keuangan-hs.firebaseapp.com',
  projectId:         'laporan-keuangan-hs',
  storageBucket:     'laporan-keuangan-hs.firebasestorage.app',
  messagingSenderId: '1029348456158',
  appId:             '1:1029348456158:web:8de02f1258e332ba96344f',
  measurementId:     'G-0HTZZ3Z4KX',
};

// Project lama — hanya dipakai untuk migrasi data (lihat MIGRASI DATA di bawah)
const oldDataApp = initializeApp(firebaseConfig, 'data');
const oldDb      = getFirestore(oldDataApp);
const oldAuth    = getAuth(oldDataApp);

// Auth terpusat via harmoni-indonesia
const harmoniConfig = {
  apiKey:            'AIzaSyA9V5Lw40pDeAWeQKijYCkdvnag8AlEe74',
  authDomain:        'harmoni-indonesia.firebaseapp.com',
  projectId:         'harmoni-indonesia',
  storageBucket:     'harmoni-indonesia.firebasestorage.app',
  messagingSenderId: '825719884876',
  appId:             '1:825719884876:web:a8fd78d382e0f98cf6b8e9',
};
const harmoniApp = initializeApp(harmoniConfig, 'harmoni-auth');
const auth       = getAuth(harmoniApp);
const authDb     = getFirestore(harmoniApp);

// Data app — Firestore & Storage di project yang sama dengan auth, supaya
// request.auth terbawa ke rules. Semua koleksi app ini memakai prefix lk_.
const db      = authDb;
const storage = getStorage(harmoniApp);

// ═══════════════════════════════════════════════════════════════════════════════
// State in-memory (diisi oleh onSnapshot)
// ═══════════════════════════════════════════════════════════════════════════════
let suppliers       = [];
let pembelian       = [];
let kasirData       = [];
let users           = [];  // lk_users — daftar user lama, untuk nama "Diinput Oleh"
let harmoniUsers    = [];  // users di portal Harmoni (hanya owner yang bisa baca)
let poData          = [];
let rekening        = [];
let anggaranData    = [];  // anggaran non-PO
let piutangData     = [];  // piutang (uang dipinjamkan)
let piutangBayar    = [];  // riwayat pembayaran piutang
let mutasiData      = [];  // transfer internal tunai ↔ rekening
let kategoriData    = [];  // kategori (sistem + custom + pending)
let pengajuanData   = [];  // pengajuan pengeluaran (pending/done/rejected)
let pengajuanTransfer = [];  // pengajuan transfer pengurus (menunggu/disetujui/ditolak)
let saldoAwalTunai  = 0;   // dari Firestore settings/saldo-awal
let editingSupId    = null; // id supplier yang sedang diedit
let bayarPembelianId   = null; // id pembelian yang sedang dikonfirmasi bayar

// User yang sedang login
let currentUser     = null; // Firebase Auth user object
let currentUserData = null; // Firestore users/{uid} document data
// Nama lama (username) yang sudah tersimpan di catatan → nama tampilan
const NAMA_LAMA = { adhiitmuhsoc: 'Adi' };
const nm = n => NAMA_LAMA[n] || n;
let currentRole     = null; // string: 'developer' | 'pemilik' | 'pengurus' | 'kasir'


// Unsubscribe handles untuk onSnapshot
const unsubs = [];

// ═══════════════════════════════════════════════════════════════════════════════
// Utils
// ═══════════════════════════════════════════════════════════════════════════════
const rupiah       = n => 'Rp ' + Number(n || 0).toLocaleString('id-ID');
const today        = () => new Date().toISOString().split('T')[0];
// Tinggi menu atas (berbeda di HP/iPad/desktop) → batas tinggi tabel supaya judul kolom tetap terlihat
function aturTinggiTopbar() { const t = document.querySelector('.topbar'); if (t && t.offsetHeight) document.documentElement.style.setProperty('--tinggi-topbar', t.offsetHeight + 'px') }
window.addEventListener('resize', aturTinggiTopbar); setTimeout(aturTinggiTopbar, 300); setTimeout(aturTinggiTopbar, 2000);
const formatRibuan = n => Number(n || 0).toLocaleString('id-ID');
const parseRibuan  = s => Number(String(s).replace(/\./g, '').replace(/,/g, '')) || 0;
const monthOf = d => (d ? String(d).slice(0, 7) : '');

// Escape teks dari database sebelum dimasukkan ke innerHTML (cegah XSS)
const esc = v => String(v ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Hanya izinkan link http(s) untuk href
const safeUrl = u => (/^https?:\/\//i.test(String(u || '')) ? esc(u) : '#');

// Auto-format input angka dengan titik ribuan saat user mengetik
const RIBUAN_IDS = [
  'beli-qty','beli-harga','beli-total','kas-jumlah','ang-target',
  'piu-jumlah','piu-cicilan','bayar-jumlah','mut-jumlah',
  'saldo-awal-tunai','rek-saldo-awal','kas-piu-cicilan','pgj-jumlah',
];
RIBUAN_IDS.forEach(id => {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener('input', () => {
    const raw    = el.value.replace(/\./g, '').replace(/[^0-9]/g, '');
    const cursor = el.selectionStart;
    const before = el.value.slice(0, cursor).replace(/\./g, '').replace(/[^0-9]/g, '').length;
    el.value = raw ? Number(raw).toLocaleString('id-ID') : '';
    // Hitung ulang posisi cursor setelah titik ditambahkan
    let pos = 0, count = 0;
    for (let i = 0; i < el.value.length; i++) {
      if (el.value[i] !== '.') count++;
      if (count === before) { pos = i + 1; break; }
    }
    el.setSelectionRange(pos, pos);
  });
});

// Helper: kembalikan field inputBy untuk disimpan ke Firestore
function inputByFields() {
  return {
    inputBy:     currentUser?.uid || '',
    inputByNama: currentUserData?.nama || currentUser?.email || '',
    inputByRole: currentRole || '',
  };
}

// Helper: render badge "Diinput Oleh" dari data dokumen
function inputByBadge(item) {
  const nama = item.inputByNama || item.inputBy || '';
  const role = item.inputByRole || users.find(u => u.uid === item.inputBy)?.role || '';
  if (!nama) return '<span class="text-muted-sm">–</span>';
  const roleColor = role === 'pengurus' ? '#7c3aed' : role === 'developer' ? '#15803d' : '#2563eb';
  return `<span style="font-size:11px;color:${roleColor};font-weight:600">👤 ${esc(nama)}</span>${role ? `<br><span style="font-size:10px;color:#9ca3af">${esc(role)}</span>` : ''}`;
}

// Hak ubah/hapus transaksi — sama dengan rules Firestore:
// Admin bisa semua; pengurus & kasir hanya transaksi yang diinput role-nya sendiri;
// hapus hanya Admin & pengurus. Data lama tanpa inputByRole hanya bisa diubah Admin.
const roleInput = item => item?.inputByRole || item?.pengajuRole || '';
function canModify(item) {
  return currentRole === 'developer'
    || (['pengurus', 'kasir'].includes(currentRole) && roleInput(item) === currentRole);
}
function canRemove(item) {
  return currentRole === 'developer' || (currentRole === 'pengurus' && roleInput(item) === 'pengurus');
}

// Kategori bawaan sistem — di-seed ke Firestore saat first-run setup.
// Status='approved', isSystem=true (tidak bisa dihapus).
const KATEGORI_SISTEM = [
  { key: 'penjualan',      label: 'Penjualan',          jenis: 'pemasukan',   tipe: 'bisnis' },
  { key: 'bayar-supplier', label: 'Bayar Supplier',     jenis: 'pengeluaran', tipe: 'bisnis' },
  { key: 'piutang',        label: 'Piutang / Pinjaman', jenis: 'pengeluaran', tipe: 'bisnis' },
  { key: 'terima-piutang', label: 'Penerimaan Piutang', jenis: 'pemasukan',   tipe: 'bisnis' },
  { key: 'gaji',           label: 'Gaji Karyawan',      jenis: 'pengeluaran', tipe: 'bisnis' },
  { key: 'operasional',    label: 'Operasional',        jenis: 'pengeluaran', tipe: 'bisnis' },
  { key: 'lainnya',        label: 'Lainnya',            jenis: 'both',        tipe: 'bisnis' },
  { key: 'pribadi',        label: 'Pribadi / Pemilik',  jenis: 'pengeluaran', tipe: 'non-bisnis' },
  { key: 'non-bisnis',     label: 'Non-Bisnis Lainnya', jenis: 'pengeluaran', tipe: 'non-bisnis' },
];

// Fallback label map (kalau kategoriData belum loaded)
const KATEGORI_LABEL_FALLBACK = Object.fromEntries(KATEGORI_SISTEM.map(k => [k.key, k.label]));

// Dynamic helpers — pakai kategoriData (Firestore), fallback ke sistem
function getKategoriLabel(key) {
  const found = kategoriData.find(k => k.key === key && k.status === 'approved');
  return found?.label || KATEGORI_LABEL_FALLBACK[key] || key;
}
function isKategoriNonBisnis(key) {
  const found = kategoriData.find(k => k.key === key);
  if (found) return found.tipe === 'non-bisnis';
  // fallback ke kategori sistem
  return KATEGORI_SISTEM.find(k => k.key === key)?.tipe === 'non-bisnis';
}
function approvedKategori() {
  return kategoriData.filter(k => k.status === 'approved');
}
function pendingKategori() {
  return kategoriData.filter(k => k.status === 'pending');
}

// Seed kategori sistem ke Firestore (idempotent — pakai setDoc by key)
async function seedKategoriSistem() {
  for (const k of KATEGORI_SISTEM) {
    await setDoc(doc(db, 'lk_kategori', k.key), {
      key: k.key, label: k.label, jenis: k.jenis, tipe: k.tipe,
      status: 'approved', isSystem: true,
      createdAt: serverTimestamp(),
    }, { merge: true });
  }
}
function toast(msg, type = 'success') {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'toast ' + type;
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add('hidden'), 3000);
}

function showEl(id)  { document.getElementById(id)?.classList.remove('hidden'); }
function hideEl(id)  { document.getElementById(id)?.classList.add('hidden'); }
function setEl(id, v){ const e = document.getElementById(id); if (e) e.textContent = v; }

// ═══════════════════════════════════════════════════════════════════════════════
// Screen switching
// ═══════════════════════════════════════════════════════════════════════════════
function showScreen(name) {
  // name: 'loading' | 'login' | 'app'
  document.getElementById('global-loading').classList.toggle('hidden', name !== 'loading');
  document.getElementById('login-screen').classList.toggle('hidden', name !== 'login');
  document.getElementById('app').classList.toggle('hidden', name !== 'app');
  if (name === 'app') setTimeout(aturTinggiTopbar, 50);
}

// ═══════════════════════════════════════════════════════════════════════════════
// Role-based nav / UI
// ═══════════════════════════════════════════════════════════════════════════════
const ROLE_PAGES = {
  developer: ['dashboard', 'pembelian', 'kasir', 'tutupkasir', 'pengajuan', 'supplier', 'po', 'rekening', 'piutang', 'transfer', 'cocokmutasi', 'laporan', 'admin'],
  pemilik:   ['dashboard', 'pembelian', 'kasir', 'tutupkasir', 'pengajuan', 'rekening', 'piutang', 'transfer', 'laporan'],
  pengurus:  ['dashboard', 'pembelian', 'kasir', 'tutupkasir', 'pengajuan', 'supplier', 'po', 'rekening', 'piutang', 'transfer', 'cocokmutasi', 'laporan'],
  kasir:     ['tutupkasir', 'kasir', 'pengajuan', 'pembelian'],
};

// Halaman Kasir untuk pengurus hanya untuk dilihat — input/edit/hapus kas oleh kasir & admin.
// (Entri kas otomatis dari bayar pembelian & piutang tetap dibuat dari halaman masing-masing.)
const isKasirLihatSaja = () => currentRole === 'pengurus';

// Alur pengajuan pengeluaran: pengaju → cek Owner → approval (user bertanda approver) → masuk kas.
// Status: 'cek' → 'approval' → 'done' | 'rejected'. 'pending' = pengajuan alur lama (dikonfirmasi Kasir).
const isApproverPengajuan = () => currentUserData?.apps?.laporan_keuangan?.approver === true;
const PGJ_DALAM_PROSES = ['cek', 'approval', 'pending'];

// Aksi yang boleh dilakukan user saat ini pada satu pengajuan
function aksiPengajuan(p) {
  const milikSaya = p.pengajuId && p.pengajuId === currentUser?.uid;
  return {
    cek:        p.status === 'cek' && currentRole === 'developer',
    setujui:    p.status === 'approval' && isApproverPengajuan() && !milikSaya,
    konfirmasi: p.status === 'pending' && ['developer', 'kasir'].includes(currentRole),
    tolak:      (p.status === 'cek' && currentRole === 'developer')
             || (p.status === 'approval' && isApproverPengajuan() && !milikSaya)
             || (p.status === 'pending' && ['developer', 'kasir'].includes(currentRole)),
    batal:      milikSaya && (p.status === 'cek' || p.status === 'approval'),
    ingatkan:   milikSaya && (p.status === 'cek' || p.status === 'approval'),
  };
}

// ── Kabari via WhatsApp (tanpa nomor tersimpan: WhatsApp terbuka, user memilih kontak) ──
const LK_URL_PENGAJUAN = 'https://adhiitmuh.github.io/laporan-keuangan/#pengajuan';

function pesanPengajuan(p, judul, tambahan = []) {
  return [
    judul,
    '',
    `Dari: ${p.pengajuNama || '-'}`,
    `Tanggal: ${p.tgl}`,
    `Kategori: ${getKategoriLabel(p.kategori)}`,
    `Jumlah: ${rupiah(p.jumlah)}`,
    `Via: ${p.via === 'transfer' ? rekeningName(p.rekeningId) : 'Tunai'}`,
    p.supplierId ? `Supplier: ${supplierName(p.supplierId)}` : null,
    p.piuNama ? `Peminjam: ${p.piuNama}` : null,
    p.ket ? `Keterangan: ${p.ket}` : null,
    ...tambahan,
    '',
    LK_URL_PENGAJUAN,
  ].filter(v => v !== null).join('\n');
}

function tawarkanWA(teksModal, pesan) {
  confirmDelete(teksModal, () => {
    window.open('https://api.whatsapp.com/send?text=' + encodeURIComponent(pesan), '_blank');
  }, '📲 Kirim WA');
}

function applyRoleUI(role) {
  // Nav buttons
  document.querySelectorAll('.nav-btn').forEach(btn => {
    const page = btn.dataset.page;
    const allowed = (ROLE_PAGES[role] || []).includes(page);
    btn.style.display = allowed ? '' : 'none';
  });

  // Hide action forms for pengawas (read-only)
  const isReadOnly = role === 'pemilik';
  ['form-pembelian-wrap', 'form-kasir-wrap', 'form-supplier-wrap', 'form-po-wrap', 'form-anggaran-wrap', 'form-piutang-wrap', 'form-mutasi-wrap'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = isReadOnly ? 'none' : '';
  });

  const btnMutasi = document.getElementById('btn-simpan-mutasi');
  if (btnMutasi) btnMutasi.textContent = role === 'developer' ? 'Simpan Transfer' : 'Ajukan Transfer ke Adi';

  // Filter lanjutan riwayat kas (cari, per hari/rentang, sumber, kategori, penginput, asal, Excel) — hanya Owner & pengurus
  const filterLanjut = ['developer', 'pengurus'].includes(role);
  ['filter-kas-cari', 'btn-kas-hari-ini', 'filter-kas-sumber', 'filter-kas-kategori', 'filter-kas-oleh', 'filter-kas-asal', 'btn-reset-kas', 'btn-export-kas', 'btn-export-rek', 'kas-filter-info']
    .forEach(id => { const el = document.getElementById(id); if (el) el.style.display = filterLanjut ? '' : 'none'; });
  document.querySelectorAll('.kas-f-tgl:not(.kas-f-bulan)').forEach(el => { el.style.display = filterLanjut ? '' : 'none'; });
  if (!filterLanjut) {
    ['filter-kas-cari', 'filter-kas-tgl', 'filter-kas-sampai', 'filter-kas-sumber', 'filter-kas-kategori', 'filter-kas-oleh', 'filter-kas-asal']
      .forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  }

  // Kasir hanya menginput nota pembelian; riwayat (termasuk foto nota) hanya pengurus & Owner.
  // Rules Firestore juga menolak kasir membaca lk_pembelian.
  const beliTanpaRiwayat = role === 'kasir';
  document.getElementById('beli-foto-label').innerHTML = role === 'kasir'
    ? 'Foto Nota <span style="color:#ef4444">*</span>' : 'Foto Nota <span style="color:#9ca3af;font-weight:400">(opsional)</span>';
  document.getElementById('riwayat-pembelian-wrap').style.display = beliTanpaRiwayat ? 'none' : '';
  document.getElementById('beli-kasir-note').style.display = beliTanpaRiwayat ? '' : 'none';

  const kasirLihatSaja = role === 'pengurus';
  ['form-kasir-wrap', 'kasir-antrian-wrap'].forEach(id => {
    const el = document.getElementById(id);
    if (el && kasirLihatSaja) el.style.display = 'none';
  });

  // Form pengajuan pengeluaran — hanya admin & pengurus (kasir tidak ajukan, hanya konfirmasi)
  // Approver tidak membuat pengajuan pengeluaran (pengajuannya sendiri tidak bisa ia setujui)
  const canAjukan = role === 'developer' || (role === 'pengurus' && !isApproverPengajuan());
  const formPgj = document.getElementById('form-pengajuan-wrap');
  if (formPgj) formPgj.style.display = canAjukan ? '' : 'none';
  const notePgj = document.getElementById('pengajuan-approver-note');
  if (notePgj) notePgj.style.display = role === 'pengurus' && isApproverPengajuan() ? '' : 'none';


  // Saldo awal hanya admin & pengurus
  // Pengurus tidak punya halaman Admin — tombol backup ditaruh di Laporan
  const backupWrap = document.getElementById('laporan-backup-wrap');
  if (backupWrap) backupWrap.style.display = role === 'pengurus' ? '' : 'none';

  const saldoForms = ['form-saldo-tunai-wrap', 'form-rekening-wrap'];
  const showSaldo  = role === 'developer' || role === 'pengurus';
  saldoForms.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = showSaldo ? '' : 'none';
  });
  // Saldo awal / koreksi saldo hanya Owner — pengurus tetap bisa menambah rekening (saldo awal 0)
  const hanyaOwner = role === 'developer';
  const ft = document.getElementById('form-saldo-tunai-wrap'); if (ft && !hanyaOwner) ft.style.display = 'none';
  const fs = document.getElementById('rek-saldo-awal-wrap'); if (fs) fs.style.display = hanyaOwner ? '' : 'none';
  const lp = document.getElementById('log-privat-wrap'); if (lp) lp.style.display = hanyaOwner ? '' : 'none';

  // Hide hapus buttons via CSS class on the column header (rendered dynamically too)
  document.querySelectorAll('.col-aksi').forEach(th => {
    th.style.display = isReadOnly ? 'none' : '';
  });
  document.querySelectorAll('.col-aksi-kasir').forEach(th => {
    if (kasirLihatSaja) th.style.display = 'none';
  });

  // Approval UI hanya untuk admin & pengurus
  const canApprove = role === 'developer' || role === 'pengurus';
  document.querySelectorAll('.col-approval').forEach(el => {
    el.style.display = canApprove ? '' : 'none';
  });

  // Tombol "Ajukan Kategori" — hanya admin/pengurus/kasir (bukan pengawas)
  const btnAjukan = document.getElementById('btn-ajukan-kategori');
  if (btnAjukan) btnAjukan.style.display = ['developer', 'pengurus', 'kasir'].includes(role) ? '' : 'none';
  const btnAjukanPgj = document.getElementById('btn-ajukan-kategori-pgj');
  if (btnAjukanPgj) btnAjukanPgj.style.display = ['developer', 'pengurus'].includes(role) ? '' : 'none';
}

// Helper: apakah role saat ini boleh approve
function canApprove() {
  return currentRole === 'developer' || currentRole === 'pengurus';
}

function setUserBadge(data) {
  setEl('user-name', data.nama || data.email || '');
  const badge = document.getElementById('user-role-badge');
  if (badge) {
    badge.textContent = data.role;
    badge.className = 'role-badge role-' + data.role;
    badge.style.display = data.role === 'developer' ? 'none' : '';   // Owner tanpa badge
  }
  const welcomeName = document.getElementById('dash-welcome-name');
  if (welcomeName) welcomeName.textContent = (data.nama || data.email || '').split(' ')[0];
  const welcomeDate = document.getElementById('dash-welcome-date');
  if (welcomeDate) {
    const now = new Date();
    welcomeDate.textContent = now.toLocaleDateString('id-ID', { weekday:'long', day:'numeric', month:'long', year:'numeric' });
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Navigation
// ═══════════════════════════════════════════════════════════════════════════════
function navigateTo(page) {
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.page === page));
  // Menu bisa digeser ke samping di layar sempit — pastikan menu aktif terlihat
  document.querySelector(`.nav-btn[data-page="${page}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  const pageEl = document.getElementById('page-' + page);
  if (pageEl) pageEl.classList.add('active');
  // Simpan halaman di URL supaya refresh tetap di halaman yang sama
  history.replaceState(null, '', '#' + page);

  if (page === 'dashboard') renderDashboard();
  if (page === 'laporan')   renderLaporan();
  if (page === 'admin')     renderUsers();
  if (page === 'rekening')  renderRekening();
  if (page === 'piutang')   renderPiutang();
  if (page === 'cocokmutasi') isiPilihanRekeningMutasi();
  if (page === 'tutupkasir') renderTutupKasir();
  if (page === 'transfer')  { renderMutasi(); renderPengajuanTransfer(); }
  if (page === 'pengajuan') {
    populatePengajuanKategoriSelect();
    const tglEl = document.getElementById('pgj-tgl');
    if (tglEl && !tglEl.value) tglEl.value = today();
    renderPengajuanPending();
    renderPengajuanRiwayat();
  }
  if (page === 'po') {
    generatePONumber().then(n => { const el = document.getElementById('po-nomor'); if (el) el.value = n; });
    if (!document.getElementById('tbody-po-items').children.length) addItemRow();
    renderPO();
  }
}

document.querySelectorAll('.nav-btn').forEach(btn => {
  btn.addEventListener('click', () => navigateTo(btn.dataset.page));
});

// ═══════════════════════════════════════════════════════════════════════════════
// LOGIN SCREEN
// ═══════════════════════════════════════════════════════════════════════════════
document.getElementById('btn-login').addEventListener('click', doLogin);
document.getElementById('login-password').addEventListener('keydown', e => {
  if (e.key === 'Enter') doLogin();
});

async function doLogin() {
  const identifier = document.getElementById('login-email').value.trim();
  const password   = document.getElementById('login-password').value;
  const errEl      = document.getElementById('login-error');
  errEl.classList.add('hidden');

  if (!identifier || !password) { errEl.textContent = 'Email dan password wajib diisi.'; errEl.classList.remove('hidden'); return; }

  hideEl('btn-login');
  showEl('login-loading');

  // Login lewat akun Harmoni — hanya email (data username tidak bisa dibaca sebelum login)
  if (!identifier.includes('@')) {
    errEl.textContent = 'Masukkan email akun Harmoni Anda.';
    errEl.classList.remove('hidden');
    return;
  }

  try {
    await signInWithEmailAndPassword(auth, identifier, password);
    // onAuthStateChanged handle selanjutnya — termasuk cek active
  } catch (e) {
    errEl.textContent = friendlyError(e.code);
    errEl.classList.remove('hidden');
    showEl('btn-login');
    hideEl('login-loading');
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// LOGOUT
// ═══════════════════════════════════════════════════════════════════════════════
document.getElementById('btn-logout').addEventListener('click', async () => {
  stopListeners();
  await signOut(auth);
  currentUser     = null;
  currentUserData = null;
  currentRole     = null;
  harmoniUsers    = [];
  document.getElementById('backup-reminder').style.display = 'none';
  showScreen('login');
  document.getElementById('login-password').value = '';
  document.getElementById('login-error').classList.add('hidden');
});

// ═══════════════════════════════════════════════════════════════════════════════
// onAuthStateChanged — titik utama alur app
// ═══════════════════════════════════════════════════════════════════════════════
showScreen('loading');

// Tolak login: keluar dari akun & kembalikan form login supaya bisa coba akun lain
async function rejectLogin(msg) {
  await signOut(auth).catch(() => {});
  showScreen('login');
  showEl('btn-login');
  hideEl('login-loading');
  const errEl = document.getElementById('login-error');
  errEl.textContent = msg;
  errEl.classList.toggle('hidden', !msg);
}

onAuthStateChanged(auth, async (firebaseUser) => {
  if (!firebaseUser) {
    showScreen('login');
    showEl('btn-login');
    hideEl('login-loading');
    return;
  }

  // Ambil data user dari harmoni-indonesia (portal terpusat)
  try {
    const userDoc = await getDoc(doc(authDb, 'users', firebaseUser.uid));
    if (!userDoc.exists()) {
      await rejectLogin('Akun tidak terdaftar di portal Harmoni.');
      return;
    }
    const rawData = userDoc.data();

    // Cek aktif
    if (!rawData.aktif) {
      await rejectLogin('Akun belum diaktifkan. Hubungi admin.');
      return;
    }

    // Tentukan role: owner dapat developer, staff baca dari apps.laporan_keuangan
    let mappedRole;
    if (rawData.role === 'owner') {
      mappedRole = 'developer';
    } else {
      const appAccess = rawData.apps?.laporan_keuangan;
      if (!appAccess?.akses) {
        await rejectLogin('Akun ini tidak memiliki akses ke Laporan Keuangan.');
        return;
      }
      mappedRole = appAccess.role || 'kasir';
      // Akses penuh (developer) hanya untuk akun Owner portal; data lama 'developer' → pengurus
      if (mappedRole === 'developer') mappedRole = 'pengurus';
    }

    const userData = { ...rawData, role: mappedRole, email: firebaseUser.email, isOwner: rawData.role === 'owner' };
    // Nama Owner masih berupa username → tampilkan & simpan sebagai "Adi"
    if (userData.isOwner && (!userData.nama || NAMA_LAMA[userData.nama])) {
      userData.nama = 'Adi';
      updateDoc(doc(db, 'users', firebaseUser.uid), { nama: 'Adi' }).catch(() => {});
    }

    currentUser     = firebaseUser;
    currentUserData = userData;
    currentRole     = mappedRole;

    setUserBadge(userData);
    applyRoleUI(currentRole);
    startListeners();
    showScreen('app');
    const allowedPages = ROLE_PAGES[currentRole] || ['dashboard'];
    const hashPage     = location.hash.slice(1);
    navigateTo(allowedPages.includes(hashPage) ? hashPage : allowedPages[0]);

  } catch (e) {
    console.error('Error loading user data:', e);
    await rejectLogin('Gagal memuat data akun. Periksa koneksi lalu coba lagi.');
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// Realtime listeners (onSnapshot)
// ═══════════════════════════════════════════════════════════════════════════════
// onSnapshot dengan pesan error — tanpa ini, data yang gagal dimuat terlihat seperti kosong
// Listener yang gagal (jaringan putus, tab iPad lama tertidur, token kedaluwarsa) dicoba ulang otomatis.
// `kunci` menandai data penting untuk saldo: Dashboard menunggu semuanya termuat sebelum menghitung,
// supaya tidak tampil saldo salah (mis. Tunai minus karena saldo awal / transfer belum termuat).
const dataSiap = new Set();
const DATA_SALDO = ['kasir', 'rekening', 'mutasi', 'saldo-awal', 'tutup-kasir'];
const saldoSiap = () => DATA_SALDO.every(k => dataSiap.has(k));
function onSnap(ref, cb, kunci = null) {
  let unsub = null, coba = 0, berhenti = false;
  const pasang = () => {
    unsub = onSnapshot(ref, snap => {
      coba = 0;
      const baru = kunci && !dataSiap.has(kunci);
      if (kunci) dataSiap.add(kunci);
      cb(snap);
      if (baru && saldoSiap()) renderDashboard();
    }, err => {
      console.error('Listener gagal:', kunci || '', err);
      if (berhenti) return;
      coba++;
      if (coba <= 6) setTimeout(() => { if (!berhenti) pasang(); }, Math.min(30000, 1000 * 2 ** coba));
      else toast(err.code === 'permission-denied'
        ? 'Gagal memuat data: akun Anda tidak punya izin akses'
        : 'Gagal memuat data — muat ulang halaman', 'error');
    });
  };
  pasang();
  return () => { berhenti = true; if (unsub) unsub(); };
}

function startListeners() {
  stopListeners();

  // suppliers
  unsubs.push(onSnap(query(collection(db, 'lk_suppliers'), orderBy('createdAt', 'asc')), snap => {
    suppliers = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    populateSupplierSelects();
    renderSupplier();
    renderDashboard();
  }));

  // pembelian (kasir tidak boleh membaca riwayat — lihat applyRoleUI)
  if (currentRole !== 'kasir') unsubs.push(onSnap(query(collection(db, 'lk_pembelian'), orderBy('tgl', 'desc')), snap => {
    pembelian = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderPembelian();
    renderSupplier();
    renderDashboard();
  }));
  else pembelian = [];

  // kasir
  unsubs.push(onSnap(query(collection(db, 'lk_kasir'), orderBy('tgl', 'desc')), snap => {
    kasirData = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    isiFilterKasLain();
    renderKasir();
    renderPembelian(); // status Lunas/Hutang di tabel pembelian ikut kas
    renderSupplier();
    renderDashboard();
  }, 'kasir'));

  // tutup kasir harian
  unsubs.push(onSnap(query(collection(db, 'lk_tutup_kasir'), orderBy('tgl', 'desc')), snap => {
    tkData = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderTutupKasir();
    tkSegarkanForm();
    renderDashboard();
  }, 'tutup-kasir'));

  // users portal Harmoni — rules hanya izinkan owner membaca semua user
  if (currentUserData?.isOwner) {
    unsubs.push(onSnap(collection(authDb, 'users'), snap => {
      harmoniUsers = snap.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (a.nama || a.email || '').localeCompare(b.nama || b.email || ''));
      renderUsers();
    }));
  }

  // users (admin only — tapi kita tetap load untuk keperluan tampil nama)
  unsubs.push(onSnap(query(collection(db, 'lk_users'), orderBy('createdAt', 'asc')), snap => {
    users = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    if (currentRole === 'developer') renderUsers();
  }));

  // rekening
  unsubs.push(onSnap(query(collection(db, 'lk_rekening'), orderBy('createdAt', 'asc')), snap => {
    rekening = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    populateRekeningSelects();
    isiFilterSumberKas();
    renderRekening();
    renderDashboard();
    tkSegarkanForm();
  }, 'rekening'));

  // purchase orders
  unsubs.push(onSnap(query(collection(db, 'lk_po'), orderBy('createdAt', 'desc')), snap => {
    poData = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderPO();
    renderDashboard();
  }));

  // anggaran lainnya
  unsubs.push(onSnap(query(collection(db, 'lk_anggaran'), orderBy('createdAt', 'desc')), snap => {
    anggaranData = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderAnggaran();
    renderDashboard();
  }));

  // mutasi internal
  unsubs.push(onSnap(query(collection(db, 'lk_mutasi'), orderBy('tgl', 'desc')), snap => {
    mutasiData = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderDashboard();
    renderRekening();
    renderMutasi();
  }, 'mutasi'));

  // Catatan pribadi Owner (koreksi saldo) — tidak bisa dibaca role lain
  if (currentRole === 'developer') {
    unsubs.push(onSnap(query(collection(db, 'lk_log_privat'), orderBy('at', 'desc')), snap => {
      const el = document.getElementById('log-privat'); if (!el) return;
      const l = snap.docs.map(d => d.data());
      el.innerHTML = l.length ? `<div class="table-wrap"><table><thead><tr><th>Waktu</th><th>Rekening</th><th>Saldo sebelum</th><th>Saldo sesudah</th><th>Selisih</th><th>Catatan</th></tr></thead><tbody>${l.map(x => `<tr><td>${x.at?.toDate ? esc(x.at.toDate().toLocaleString('id-ID')) : ''}</td><td>${esc(x.rekeningNama || '')}</td><td>${rupiah(x.saldoLama)}</td><td>${rupiah(x.saldoBaru)}</td><td class="${x.selisih < 0 ? 'text-red' : 'text-green'}">${rupiah(x.selisih)}</td><td>${esc(x.catatan || '')}</td></tr>`).join('')}</tbody></table></div>` : '<p style="font-size:13px;color:#94a3b8">Belum ada koreksi.</p>';
    }));
  }

  // Cocokkan mutasi: pengajuan pengurus & riwayat (hanya Owner & pengurus)
  if (['developer', 'pengurus'].includes(currentRole)) {
    unsubs.push(onSnap(query(collection(db, 'lk_cek_mutasi'), orderBy('createdAt', 'desc')), snap => {
      cekMutasiData = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      renderDaftarCm();
    }));
  }

  // pengajuan transfer dari pengurus (belum memengaruhi saldo sampai disetujui Owner)
  unsubs.push(onSnap(query(collection(db, 'lk_pengajuan_transfer'), orderBy('createdAt', 'desc')), snap => {
    pengajuanTransfer = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderPengajuanTransfer();
  }));

  // piutang
  unsubs.push(onSnap(query(collection(db, 'lk_piutang'), orderBy('createdAt', 'desc')), snap => {
    piutangData = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderPiutang();
    renderDashboard();
  }));
  unsubs.push(onSnap(query(collection(db, 'lk_piutang_bayar'), orderBy('createdAt', 'asc')), snap => {
    piutangBayar = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderPiutang();
    renderDashboard();
  }));

  // pengajuan pengeluaran (Pengurus → Kasir konfirmasi)
  unsubs.push(onSnap(query(collection(db, 'lk_pengajuan_kas'), orderBy('createdAt', 'desc')), snap => {
    pengajuanData = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderPengajuanPending();
    renderPengajuanRiwayat();
    updatePendingPengajuanBadge();
  }));

  // kategori (dinamis: sistem + custom + pending)
  unsubs.push(onSnap(collection(db, 'lk_kategori'), async snap => {
    kategoriData = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    // Auto-seed: kalau kategori sistem belum ada (database lama), seed sekarang (admin only)
    if (currentRole === 'developer' && KATEGORI_SISTEM.some(k => !kategoriData.find(x => x.key === k.key))) {
      try { await seedKategoriSistem(); } catch {}
    }
    populateKategoriSelect();
    populatePengajuanKategoriSelect();
    isiFilterKasLain();
    renderPendingKategori();
    tkSegarkanForm();
    renderKategoriAktif();
    updatePendingKategoriBadge();
    // Re-render halaman yang bergantung ke label kategori
    renderKasir();
    renderLaporanIfActive();
  }));

  // settings (saldo awal)
  // Pengingat backup — untuk role yang boleh backup, muncul jika backup terakhir > 7 hari
  if (BACKUP_ROLES.includes(currentRole)) {
    unsubs.push(onSnap(doc(db, 'lk_settings', 'backup'), snap => {
      const last = snap.data()?.lastAt?.toDate();
      const hari = last ? Math.floor((Date.now() - last) / 86400000) : null;
      const el   = document.getElementById('backup-reminder');
      el.style.display = hari !== null && hari < BACKUP_INTERVAL_HARI ? 'none' : 'flex';
      document.getElementById('backup-reminder-text').textContent = last
        ? `⚠️ Sudah ${hari} hari sejak backup terakhir (${last.toLocaleDateString('id-ID')}). Yuk backup data sekarang.`
        : '⚠️ Data belum pernah di-backup. Yuk backup data sekarang.';
    }));
  }

  unsubs.push(onSnap(doc(db, 'lk_settings', 'saldo-awal'), snap => {
    const d = snap.data() || {};
    saldoAwalTunai = Number(d.tunai || 0);
    // isi form input jika sudah ada
    const inputEl = document.getElementById('saldo-awal-tunai');
    if (inputEl && !inputEl.dataset.dirty) inputEl.value = saldoAwalTunai ? formatRibuan(saldoAwalTunai) : '';
    renderDashboard();
    renderRekening();
  }, 'saldo-awal'));
}

function stopListeners() {
  unsubs.forEach(u => u && u());
  unsubs.length = 0;
  dataSiap.clear();
}

// Tab yang lama tidak dibuka (iPad/HP) bisa kehilangan koneksi data — muat ulang data saat dibuka lagi
let _tabDisembunyikan = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { _tabDisembunyikan = Date.now(); return; }
  if (_tabDisembunyikan && Date.now() - _tabDisembunyikan > 5 * 60 * 1000 && currentUser) {
    _tabDisembunyikan = 0;
    startListeners();
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// Helper: supplier name & stats
// ═══════════════════════════════════════════════════════════════════════════════
function rekeningName(id) {
  if (!id || id === 'tunai') return 'Tunai';
  const r = rekening.find(x => x.id === id);
  return r ? `${r.nama} (${r.bank})` : id;
}


// Petunjuk form piutang: dari kas (uang diserahkan sekarang) vs tidak dicatat ke kas
function updatePiuSumberHint() {
  const sel = document.getElementById('piu-sumber');
  const hint = document.getElementById('piu-sumber-hint');
  if (!sel || !hint) return;
  hint.textContent = !sel.value ? 'Pilih Tunai/rekening hanya kalau uangnya benar-benar diserahkan sekarang. Piutang lama atau nota barang → "Tidak dicatat ke kas".' : sel.value === 'none'
    ? 'Saldo kas tidak berubah; piutang & total aset bertambah. Untuk piutang lama atau barang yang dibawa dulu (belum bayar).'
    : 'Uang diserahkan sekarang dari akun ini: saldonya berkurang, piutang bertambah, total aset tetap.';
}
document.getElementById('piu-sumber')?.addEventListener('change', updatePiuSumberHint);

function populateRekeningSelects() {
  // Dropdown kasir + pengajuan (pilih rekening transfer)
  ['kas-rekening', 'pgj-rekening'].forEach(selId => {
    const sel = document.getElementById(selId);
    if (!sel) return;
    const prevVal = sel.value;
    const firstOpt = sel.options[0].cloneNode(true);
    sel.innerHTML = '';
    sel.appendChild(firstOpt);
    rekening.forEach(r => {
      const opt = document.createElement('option');
      opt.value = r.id;
      opt.textContent = `${r.nama} (${r.bank})`;
      sel.appendChild(opt);
    });
    sel.value = prevVal;
  });

  // Dropdown modal bayar supplier (Tunai + semua rekening)
  // Sumber dana di form Pembelian (Tunai/Transfer = langsung lunas)
  const beliSumSel = document.getElementById('beli-sumber');
  if (beliSumSel) {
    const prev = beliSumSel.value;
    beliSumSel.innerHTML = '<option value="">-- Pilih sumber dana --</option>' + (currentRole === 'kasir' ? '' : '<option value="tunai">💵 Tunai (kas)</option>')
      + rekening.map(r => `<option value="${esc(r.id)}">🏦 ${esc(r.nama)} (${esc(r.bank)})</option>`).join('');
    beliSumSel.value = prev;
  }
  const bayarRekSel = document.getElementById('bayar-rekening');
  if (bayarRekSel) {
    const prevBayar = bayarRekSel.value;
    bayarRekSel.innerHTML = '<option value="">-- Pilih sumber dana --</option><option value="tunai">💵 Tunai</option>';
    rekening.forEach(r => {
      const opt = document.createElement('option');
      opt.value = r.id;
      opt.textContent = `🏦 ${r.nama} (${r.bank})`;
      bayarRekSel.appendChild(opt);
    });
    if (prevBayar) bayarRekSel.value = prevBayar;
  }

  // Dropdown kas untuk cicilan piutang & ambil lagi (Tunai + rekening + tidak dicatat)
  ['bayar-piu-sumber', 'ambil-sumber', 'piu-sumber'].forEach(selId => {
    const sel = document.getElementById(selId);
    if (!sel) return;
    const prevVal = sel.value;
    sel.innerHTML = '<option value="tunai">💵 Tunai</option>';
    rekening.forEach(r => {
      const opt = document.createElement('option');
      opt.value = r.id;
      opt.textContent = `🏦 ${r.nama} (${r.bank})`;
      sel.appendChild(opt);
    });
    const none = document.createElement('option');
    none.value = 'none';
    none.textContent = '— Tidak dicatat ke kas';
    sel.appendChild(none);
    // Form piutang: wajib pilih sumber (dulu otomatis Tunai → pinjaman lama / nota barang ikut mengurangi kas Tunai)
    if (selId === 'piu-sumber') sel.insertAdjacentHTML('afterbegin', '<option value="">-- Uang diserahkan dari mana? --</option>');
    sel.value = prevVal || (selId === 'piu-sumber' ? '' : 'tunai');
  });
  updatePiuSumberHint();

  // Dropdown mutasi: dari & ke (Tunai + semua rekening)
  ['mut-dari', 'mut-ke'].forEach(selId => {
    const sel = document.getElementById(selId);
    if (!sel) return;
    const prevVal = sel.value;
    sel.innerHTML = '<option value="tunai">💵 Tunai</option>';
    rekening.forEach(r => {
      const opt = document.createElement('option');
      opt.value = r.id;
      opt.textContent = `🏦 ${r.nama} (${r.bank})`;
      sel.appendChild(opt);
    });
    sel.value = prevVal || 'tunai';
  });
}

function supplierName(id) {
  return suppliers.find(s => s.id === id)?.nama || id || '-';
}

// Pembelian yang ditolak tidak dihitung sebagai hutang / total pembelian
const pembelianAktif = () => pembelian.filter(p => p.statusApproval !== 'ditolak');

function supplierStats(supId) {
  const totalBeli  = pembelianAktif()
    .filter(p => p.supplierId === supId)
    .reduce((a, p) => a + Number(p.total || 0), 0);
  const totalBayar = kasirData
    .filter(k => k.kategori === 'bayar-supplier' && k.supplierId === supId)
    .reduce((a, k) => a + Number(k.jumlah || 0), 0);
  return { totalBeli, totalBayar, hutang: Math.max(0, totalBeli - totalBayar) };
}

function populateSupplierSelects() {
  ['beli-supplier', 'filter-beli-supplier', 'kas-supplier', 'filter-kas-supplier', 'po-supplier', 'filter-po-supplier', 'pgj-supplier'].forEach(selId => {
    const sel = document.getElementById(selId);
    if (!sel) return;
    const prevVal = sel.value;
    const firstOpt = sel.options[0].cloneNode(true);
    sel.innerHTML = '';
    sel.appendChild(firstOpt);
    suppliers.forEach(s => {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = `${s.nama} (${s.asal})`;
      sel.appendChild(opt);
    });
    sel.value = prevVal;
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
// DASHBOARD
// ═══════════════════════════════════════════════════════════════════════════════
// Saldo kas Tunai aplikasi: saldo awal + kas lewat Tunai + transfer antar akun + setoran kasir yang sudah diterima
function hitungSaldoTunai() {
  const mMasuk  = mutasiData.filter(m => m.ke   === 'tunai').reduce((a, m) => a + Number(m.jumlah || 0), 0);
  const mKeluar = mutasiData.filter(m => m.dari === 'tunai').reduce((a, m) => a + Number(m.jumlah || 0), 0);
  return saldoAwalTunai
    + kasirData.filter(k => !k.via || k.via === 'tunai').reduce((a, k) => a + (k.jenis === 'pemasukan' ? 1 : -1) * Number(k.jumlah || 0), 0)
    + mMasuk - mKeluar + tkSetoranDiterima();
}

// ── Cek & Hitung Kas Tunai (Owner): bandingkan uang asli dengan aplikasi, tunjukkan kemungkinan penyebab ──
function renderCekTunai() {
  const wrap = document.getElementById('cek-tunai-wrap'); if (!wrap) return;
  wrap.style.display = currentRole === 'developer' ? '' : 'none'; if (currentRole !== 'developer') return;
  const tglIn = document.getElementById('cek-tunai-tgl'); if (!tglIn.value) tglIn.value = today();
  const tunaiKas = kasirData.filter(k => !k.via || k.via === 'tunai');
  const tkUrut = tkTerurut(), tkPertama = tkUrut[0]?.tgl || '', tkBelum = tkData.filter(t => t.status !== 'diterima');
  const kasPertama = tunaiKas.map(k => k.tgl).filter(Boolean).sort()[0] || '';
  const sebelumTk = tkPertama ? tunaiKas.filter(k => k.tgl < tkPertama) : [];
  const jualTunaiSblm = sebelumTk.filter(k => k.jenis === 'pemasukan' && k.kategori === 'penjualan').length;
  const ganjil = tunaiKas.filter(k => Number(k.jumlah || 0) % 1000 !== 0);
  const sumJ = l => l.reduce((a, k) => a + (k.jenis === 'pemasukan' ? 1 : -1) * Number(k.jumlah || 0), 0);
  const li = [];
  li.push(`Saldo Tunai di aplikasi: <b>${rupiah(hitungSaldoTunai())}</b> = saldo awal ${rupiah(saldoAwalTunai)} + kas Tunai ${rpTanda(sumJ(tunaiKas))} + setoran kasir diterima ${rupiah(tkSetoranDiterima())} + transfer antar akun.`);
  li.push(`Catatan Tunai paling awal: <b>${kasPertama ? esc(labelTglTk(kasPertama)) : '–'}</b>. Saldo awal Tunai tidak bertanggal — pastikan angka ${rupiah(saldoAwalTunai)} adalah uang tunai <i>sebelum</i> tanggal itu.`);
  if (tkPertama) li.push(`Tutup Kasir pertama: <b>${esc(labelTglTk(tkPertama))}</b>. Setoran UL sebelum tanggal ini <b>tidak masuk</b> ke Tunai aplikasi${jualTunaiSblm ? '' : ' (tidak ada catatan penjualan tunai sebelum tanggal itu)'} — kalau di buku manual ada setoran sebelum tanggal ini, itulah selisihnya.`);
  if (tkBelum.length) li.push(`<span style="color:#c2410c">${tkBelum.length} Tutup Kasir belum ditekan <b>Terima</b> (setoran ${rupiah(tkBelum.reduce((a, t) => a + tkSetoranBersih(t), 0))} belum masuk Tunai).</span>`);
  if (ganjil.length) li.push(`${ganjil.length} catatan Tunai tidak bulat ribuan (sering tanda salah ketik/salah sumber): ` + ganjil.slice(0, 8).map(k => `${esc(k.tgl)} ${k.jenis === 'pemasukan' ? '+' : '−'}${rupiah(k.jumlah)} <span class="text-muted-sm">${esc((k.ket || getKategoriLabel(k.kategori)).slice(0, 40))}</span>`).join('; ') + (ganjil.length > 8 ? ' …' : ''));
  document.getElementById('cek-tunai-diag').innerHTML = `<ul style="margin:0;padding-left:18px;font-size:13px;line-height:1.7">${li.map(x => `<li>${x}</li>`).join('')}</ul>`;
  hitungCekTunai();
}
function hitungCekTunai() {
  const fisik = parseRibuan(document.getElementById('cek-tunai-fisik').value), btn = document.getElementById('btn-cek-tunai-catat'), el = document.getElementById('cek-tunai-hasil');
  if (!fisik) { el.innerHTML = ''; btn.disabled = true; return; }
  const app = hitungSaldoTunai(), sel = fisik - app;
  el.innerHTML = sel === 0 ? '<div class="tk-cek tk-ok">✅ Sama persis dengan aplikasi.</div>'
    : `<div class="tk-cek tk-beda">Uang asli ${rupiah(fisik)} − aplikasi ${rupiah(app)} = <b>${rpTanda(sel)}</b> (${sel > 0 ? 'uang asli lebih banyak — ada pemasukan Tunai yang belum tercatat atau pengeluaran yang salah sumber' : 'uang asli lebih sedikit — ada pengeluaran Tunai yang belum tercatat'}). Koreksi akan dicatat sebagai <b>${sel > 0 ? 'Pemasukan' : 'Pengeluaran'} Tunai ${rupiah(Math.abs(sel))}</b>.</div>`;
  btn.disabled = sel === 0;
}
document.getElementById('cek-tunai-fisik')?.addEventListener('input', e => { e.target.value = e.target.value ? formatRibuan(parseRibuan(e.target.value)) : ''; hitungCekTunai(); });
document.getElementById('btn-cek-tunai-catat')?.addEventListener('click', () => {
  if (currentRole !== 'developer') return;
  const fisik = parseRibuan(document.getElementById('cek-tunai-fisik').value), tgl = document.getElementById('cek-tunai-tgl').value || today();
  const alasan = document.getElementById('cek-tunai-alasan').value.trim(), app = hitungSaldoTunai(), sel = fisik - app;
  if (!fisik || !sel) return;
  if (!alasan) { toast('Tulis alasan koreksi dulu', 'error'); document.getElementById('cek-tunai-alasan').focus(); return; }
  confirmDelete(`Catat <b>${sel > 0 ? 'Pemasukan' : 'Pengeluaran'} Tunai ${rupiah(Math.abs(sel))}</b> tanggal ${esc(tgl)}?<br><small>Alasan: ${esc(alasan)}<br>Setelah ini saldo Tunai aplikasi = ${rupiah(fisik)}.</small>`, async () => {
    try {
      await addDoc(collection(db, 'lk_kasir'), { tgl, jenis: sel > 0 ? 'pemasukan' : 'pengeluaran', kategori: 'lainnya', jumlah: Math.abs(sel), via: 'tunai', rekeningId: null, supplierId: null,
        ket: `Koreksi hitung kas tunai: ${alasan} (uang asli ${rupiah(fisik)}, aplikasi ${rupiah(app)})`, koreksiKasTunai: true, uangFisik: fisik, saldoAplikasi: app, ...inputByFields(), createdAt: serverTimestamp() });
      toast('Koreksi tercatat — saldo Tunai sekarang sama dengan uang asli');
      ['cek-tunai-fisik', 'cek-tunai-alasan'].forEach(id => { document.getElementById(id).value = ''; }); hitungCekTunai();
    } catch (e) { toast('Gagal: ' + e.message, 'error'); }
  }, 'Catat koreksi');
});

function renderDashboard() {
  // Jangan hitung saldo sebelum kas, rekening, transfer, saldo awal & tutup kasir termuat semua
  if (!saldoSiap()) {
    ['dash-pemasukan', 'dash-pengeluaran', 'dash-saldo', 'dash-total-aset', 'dash-perlu-disiapkan', 'bw-saldo', 'bw-perlu'].forEach(id => setEl(id, '⏳ Memuat…'));
    const tb = document.getElementById('tbody-saldo-rek');
    if (tb) tb.innerHTML = `<tr><td colspan="3" class="empty-note">⏳ Memuat saldo… (${DATA_SALDO.filter(k => !dataSiap.has(k)).join(', ')})</td></tr>`;
    return;
  }
  const totalMasuk    = kasirData.filter(k => k.jenis === 'pemasukan').reduce((a, k) => a + Number(k.jumlah || 0), 0);
  const totalKeluar   = kasirData.filter(k => k.jenis === 'pengeluaran').reduce((a, k) => a + Number(k.jumlah || 0), 0);
  const totalBeli     = pembelianAktif().reduce((a, p) => a + Number(p.total || 0), 0);
  const totalBayarSup = kasirData.filter(k => k.kategori === 'bayar-supplier').reduce((a, k) => a + Number(k.jumlah || 0), 0);
  const totalHutang   = suppliers.reduce((a, s) => a + supplierStats(s.id).hutang, 0);
  const totalSaldoAwalRekening = rekening.reduce((a, r) => a + Number(r.saldoAwal || 0), 0);

  // Modal awal laci kasir pertama = saldo awal laci (lihat Tutup Kasir)
  const saldo = saldoAwalTunai + totalSaldoAwalRekening + tkSaldoAwalLaci() + totalMasuk - totalKeluar;
  const totalPOAktif = poData
    .filter(p => p.status === 'pending' || p.status === 'dikirim')
    .reduce((a, p) => a + Number(p.totalNilai || 0), 0);
  const totalAnggaranLain = anggaranData
    .filter(a => a.status !== 'selesai' && a.status !== 'dibatalkan')
    .reduce((a, x) => a + Number(x.target || 0), 0);
  const totalKebutuhan  = totalPOAktif + totalAnggaranLain;
  const perluDisiapkan  = Math.max(0, totalKebutuhan - saldo);

  // Piutang aktif
  const totalPiutangAktif = piutangData
    .filter(p => p.status !== 'lunas')
    .reduce((a, p) => {
      const { dibayar, diambil } = piutangStats(p.id);
      return a + Math.max(0, Number(p.jumlah || 0) + diambil - dibayar);
    }, 0);

  setEl('dash-pemasukan',      rupiah(totalMasuk));
  setEl('dash-pengeluaran',    rupiah(totalKeluar));
  setEl('dash-saldo',          rupiah(saldo));
  setEl('dash-hutang',         rupiah(totalHutang));
  setEl('dash-pembelian',      rupiah(totalBeli));
  setEl('dash-bayar-supplier', rupiah(totalBayarSup));
  setEl('dash-po-aktif',       rupiah(totalPOAktif));
  setEl('dash-perlu-disiapkan', rupiah(perluDisiapkan));
  setEl('dash-piutang',        rupiah(totalPiutangAktif));
  setEl('dash-total-aset',     rupiah(saldo + totalPiutangAktif));
  const perluCard = document.getElementById('dash-perlu-card');
  if (perluCard) perluCard.className = 'card ' + (perluDisiapkan > 0 ? 'card-red' : 'card-green');

  setEl('bw-po-aktif',       rupiah(totalPOAktif));
  setEl('bw-anggaran-lain',  rupiah(totalAnggaranLain));
  setEl('bw-saldo',          rupiah(saldo));
  const bwPerlu = document.getElementById('bw-perlu');
  if (bwPerlu) {
    bwPerlu.textContent = rupiah(perluDisiapkan);
    bwPerlu.className = 'budget-widget-value ' + (perluDisiapkan > 0 ? 'text-red' : 'text-green');
  }

  // Saldo per rekening
  const tbodySaldo = document.getElementById('tbody-saldo-rek');
  if (tbodySaldo) {
    tbodySaldo.innerHTML = '';
    const saldoTunai = hitungSaldoTunai();
    renderCekTunai();
    const tunaiTr = document.createElement('tr');
    tunaiTr.innerHTML = `<td><strong>Tunai</strong></td><td>—</td><td class="${saldoTunai >= 0 ? 'text-green' : 'text-red'}"><strong>${rupiah(saldoTunai)}</strong></td>`;
    tbodySaldo.appendChild(tunaiTr);
    rekening.forEach(r => {
      const mutMasuk  = mutasiData.filter(m => m.ke   === r.id).reduce((a, m) => a + Number(m.jumlah || 0), 0);
      const mutKeluar = mutasiData.filter(m => m.dari === r.id).reduce((a, m) => a + Number(m.jumlah || 0), 0);
      const s = Number(r.saldoAwal || 0)
        + kasirData.filter(k => k.rekeningId === r.id)
            .reduce((a, k) => a + (k.jenis === 'pemasukan' ? 1 : -1) * Number(k.jumlah || 0), 0)
        + mutMasuk - mutKeluar;
      const tr = document.createElement('tr');
      tr.innerHTML = `<td><strong>${esc(r.nama)}</strong></td><td>${esc(r.bank)}${r.noRek ? ' · ' + esc(r.noRek) : ''}</td><td class="${s >= 0 ? 'text-green' : 'text-red'}"><strong>${rupiah(s)}</strong></td>`;
      tbodySaldo.appendChild(tr);
    });
    if (tkData.length) {
      const laci = tkSaldoLaci();
      const trL = document.createElement('tr');
      trL.innerHTML = `<td><strong>Laci Kasir</strong></td><td>Sisa uang di laci toko</td><td class="${laci >= 0 ? 'text-green' : 'text-red'}"><strong>${rupiah(laci)}</strong></td>`;
      tbodySaldo.appendChild(trL);
      const transit = tkSetoranTransit();
      if (transit) {
        const trT = document.createElement('tr');
        trT.innerHTML = `<td><strong>Setoran Kasir</strong></td><td>Belum diterima pengurus (Tutup Kasir)</td><td class="text-orange"><strong>${rupiah(transit)}</strong></td>`;
        tbodySaldo.appendChild(trT);
      }
    }
  }

  const tbody = document.getElementById('tbody-hutang-summary');
  if (!tbody) return;
  if (!suppliers.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-note">Belum ada data supplier</td></tr>';
    return;
  }
  tbody.innerHTML = '';
  suppliers.forEach(s => {
    const st = supplierStats(s.id);
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${esc(s.nama)}</strong></td>
      <td>${esc(s.asal)}</td>
      <td>${rupiah(st.totalBeli)}</td>
      <td>${rupiah(st.totalBayar)}</td>
      <td class="${st.hutang > 0 ? 'text-red' : 'text-green'}">${rupiah(st.hutang)}</td>
      <td>${st.hutang <= 0 ? '<span class="badge badge-lunas">Lunas</span>' : '<span class="badge badge-hutang">Ada Hutang</span>'}</td>
    `;
    tbody.appendChild(tr);
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
// SUPPLIER page
// ═══════════════════════════════════════════════════════════════════════════════
function resetSupForm() {
  editingSupId = null;
  ['sup-nama', 'sup-jenis', 'sup-hp', 'sup-ket'].forEach(id => { document.getElementById(id).value = ''; });
  document.getElementById('sup-asal').value = 'Jawa';
  document.getElementById('sup-form-title').textContent = 'Tambah Supplier';
  document.getElementById('btn-simpan-sup').textContent = 'Simpan Supplier';
  document.getElementById('btn-batal-sup').style.display = 'none';
}

// Pilihan filter supplier diingat per perangkat
(() => {
  try { const v = JSON.parse(localStorage.getItem('lk_sup_filter') || '{}');
    if (v.fAsal) document.getElementById('sup-f-asal').value = v.fAsal; if (v.fSt) document.getElementById('sup-f-status').value = v.fSt;
    if (v.urut) document.getElementById('sup-f-urut').value = v.urut; if (v.grup === false) document.getElementById('sup-f-grup').checked = false; } catch {}
  ['sup-f-cari', 'sup-f-asal', 'sup-f-status', 'sup-f-urut', 'sup-f-grup'].forEach(id => document.getElementById(id)?.addEventListener(id === 'sup-f-cari' ? 'input' : 'change', () => renderSupplier()));
})();
function renderSupplier() {
  const tbody = document.getElementById('tbody-supplier');
  if (!tbody) return;
  if (!suppliers.length) {
    tbody.innerHTML = `<tr><td colspan="10" class="empty-note">Belum ada supplier</td></tr>`;
    return;
  }
  tbody.innerHTML = '';
  const isReadOnly = currentRole === 'pemilik';
  // Filter & urutan (halaman Supplier hanya untuk Owner & pengurus)
  const f = id => document.getElementById(id);
  const cari = (f('sup-f-cari')?.value || '').toLowerCase().trim(), fAsal = f('sup-f-asal')?.value || '', fSt = f('sup-f-status')?.value || ''
  const urut = f('sup-f-urut')?.value || 'nama', grup = f('sup-f-grup')?.checked !== false;
  try { localStorage.setItem('lk_sup_filter', JSON.stringify({ fAsal, fSt, urut, grup })); } catch {}
  const DAERAH = ['Jawa', 'Lokal', 'Lainnya'];
  // Data lama berisi nama kota: kota di Jawa → Jawa, "Lainnya" tetap, selain itu (Makassar, Gowa, …) → Lokal
  const KOTA_JAWA = /jawa|jakarta|bandung|surabaya|solo|surakarta|semarang|yogya|jogja|tangerang|bekasi|bogor|depok|pekalongan|malang|sidoarjo|kudus|cirebon|tasik|garut|klaten|tegal/i;
  const daerah = s => s.asal === 'Lainnya' ? 'Lainnya' : KOTA_JAWA.test(s.asal || '') ? 'Jawa' : 'Lokal';
  let list = suppliers.map(s => ({ s, st: supplierStats(s.id) }))
    .filter(({ s, st }) => (!cari || `${s.nama} ${s.jenis || ''}`.toLowerCase().includes(cari))
      && (!fAsal || daerah(s) === fAsal) && (!fSt || (fSt === 'hutang' ? st.hutang > 0 : st.hutang <= 0)));
  const cmp = { nama: (a, b) => String(a.s.nama).localeCompare(String(b.s.nama), 'id'), hutang: (a, b) => b.st.hutang - a.st.hutang, beli: (a, b) => b.st.totalBeli - a.st.totalBeli }[urut];
  list.sort((a, b) => (grup ? DAERAH.indexOf(daerah(a.s)) - DAERAH.indexOf(daerah(b.s)) : 0) || cmp(a, b));
  const jml = (l, k) => l.reduce((t, x) => t + x.st[k], 0);
  const ring = document.getElementById('sup-ringkas');
  if (ring) ring.innerHTML = `${list.length} supplier · total hutang <b class="text-red">${rupiah(jml(list, 'hutang'))}</b>` + (grup ? ' · ' + DAERAH.map(d => { const l = list.filter(x => daerah(x.s) === d); return l.length ? `${d}: ${l.length} (hutang ${rupiah(jml(l, 'hutang'))})` : '' }).filter(Boolean).join(' · ') : '');
  if (!list.length) { tbody.innerHTML = `<tr><td colspan="10" class="empty-note">Tidak ada supplier untuk filter ini</td></tr>`; return; }
  let dSebelum = null;
  list.forEach(({ s, st }) => {
    if (grup && daerah(s) !== dSebelum) {
      dSebelum = daerah(s);
      const l = list.filter(x => daerah(x.s) === dSebelum);
      const h = document.createElement('tr');
      h.innerHTML = `<td colspan="10" style="background:#f1f5f9;font-weight:800;color:#0f172a">${dSebelum === 'Jawa' ? '🚚' : dSebelum === 'Lokal' ? '🏪' : '📦'} ${esc(dSebelum)} — ${l.length} supplier · pembelian ${rupiah(jml(l, 'totalBeli'))} · sisa hutang <span class="text-red">${rupiah(jml(l, 'hutang'))}</span></td>`;
      tbody.appendChild(h);
    }
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${esc(s.nama)}</strong></td>
      <td>${esc(s.asal)}</td>
      <td>${esc(s.jenis || '-')}</td>
      <td>${esc(s.hp || '-')}</td>
      <td>${rupiah(st.totalBeli)}</td>
      <td>${rupiah(st.totalBayar)}</td>
      <td class="${st.hutang > 0 ? 'text-red' : 'text-green'}">${rupiah(st.hutang)}</td>
      <td>${st.hutang <= 0 ? '<span class="badge badge-lunas">Lunas</span>' : '<span class="badge badge-hutang">Ada Hutang</span>'}</td>
      <td>${inputByBadge(s)}</td>
      <td style="${isReadOnly ? 'display:none' : ''}">
        <div style="display:flex;gap:4px">
          <button class="btn-sm btn-sm-blue" data-edit-sup="${esc(s.id)}">✏️ Edit</button>
          <button class="btn-sm btn-sm-red"  data-del-sup="${esc(s.id)}">Hapus</button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

document.getElementById('btn-simpan-sup').addEventListener('click', async () => {
  const nama = document.getElementById('sup-nama').value.trim();
  if (!nama) { toast('Nama supplier wajib diisi', 'error'); return; }
  const data = {
    nama,
    asal:  document.getElementById('sup-asal').value,
    jenis: document.getElementById('sup-jenis').value.trim() || '-',
    hp:    document.getElementById('sup-hp').value.trim(),
    ket:   document.getElementById('sup-ket').value.trim(),
  };
  try {
    if (editingSupId) {
      // Mode edit — update dokumen yang ada
      await updateDoc(doc(db, 'lk_suppliers', editingSupId), data);
      toast('Supplier berhasil diperbarui ✓');
    } else {
      // Mode tambah baru
      await addDoc(collection(db, 'lk_suppliers'), { ...data, ...inputByFields(), createdAt: serverTimestamp() });
      toast('Supplier berhasil ditambahkan');
    }
    resetSupForm();
  } catch (e) {
    toast('Gagal menyimpan: ' + e.message, 'error');
  }
});

document.getElementById('btn-batal-sup').addEventListener('click', () => resetSupForm());

document.getElementById('tbody-supplier').addEventListener('click', e => {
  // Edit supplier
  const editId = e.target.dataset.editSup;
  if (editId) {
    const s = suppliers.find(x => x.id === editId);
    if (!s) return;
    editingSupId = editId;
    document.getElementById('sup-nama').value  = s.nama  || '';
    document.getElementById('sup-asal').value  = s.asal  || 'Jawa';
    document.getElementById('sup-jenis').value = s.jenis !== '-' ? (s.jenis || '') : '';
    document.getElementById('sup-hp').value    = s.hp    || '';
    document.getElementById('sup-ket').value   = s.ket   || '';
    document.getElementById('sup-form-title').textContent    = `Edit Supplier: ${s.nama}`;
    document.getElementById('btn-simpan-sup').textContent    = 'Update Supplier';
    document.getElementById('btn-batal-sup').style.display   = '';
    // Scroll ke form
    document.getElementById('form-supplier-wrap').scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }

  // Hapus supplier
  const delId = e.target.dataset.delSup;
  if (!delId) return;
  const s = suppliers.find(x => x.id === delId);
  confirmDelete(`Hapus supplier <strong>${esc(s?.nama || '')}</strong>?`, async () => {
    try {
      await deleteDoc(doc(db, 'lk_suppliers', delId));
      toast('Supplier dihapus');
    } catch (err) {
      toast('Gagal menghapus: ' + err.message, 'error');
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// TRANSFER INTERNAL (MUTASI)
// ═══════════════════════════════════════════════════════════════════════════════
document.getElementById('btn-simpan-mutasi').addEventListener('click', async () => {
  const dari   = document.getElementById('mut-dari').value;
  const ke     = document.getElementById('mut-ke').value;
  const jumlah = parseRibuan(document.getElementById('mut-jumlah').value) || 0;
  const tgl    = document.getElementById('mut-tgl').value;
  if (dari === ke)  { toast('Dari dan Ke tidak boleh sama', 'error'); return; }
  if (!jumlah)      { toast('Jumlah wajib diisi', 'error'); return; }
  if (!tgl)         { toast('Tanggal wajib diisi', 'error'); return; }
  const dariLabel = dari === 'tunai' ? 'Tunai' : (rekening.find(r => r.id === dari)?.nama || dari);
  const keLabel   = ke   === 'tunai' ? 'Tunai' : (rekening.find(r => r.id === ke)?.nama   || ke);
  const ket = document.getElementById('mut-ket').value.trim() || `Transfer ${dariLabel} → ${keLabel}`;
  const ajukan = isTransferPerluApproval();
  try {
    if (ajukan) {
      await addDoc(collection(db, 'lk_pengajuan_transfer'), {
        dari, ke, jumlah, tgl, dariLabel, keLabel, ket,
        status: 'menunggu',
        ...inputByFields(),
        pengajuId:   currentUser.uid,
        pengajuNama: currentUserData?.nama || '',
        pengajuRole: currentRole || '',
        createdAt:   serverTimestamp(),
      });
    } else {
      await addDoc(collection(db, 'lk_mutasi'), {
        dari, ke, jumlah, tgl, dariLabel, keLabel, ket,
        ...inputByFields(),
        createdAt: serverTimestamp(),
      });
    }
    ['mut-jumlah', 'mut-ket'].forEach(id => { document.getElementById(id).value = ''; });
    document.getElementById('mut-tgl').value = today();
    if (ajukan) {
      toast('Pengajuan transfer terkirim, menunggu persetujuan');
      tawarkanWA('Pengajuan transfer terkirim. Kabari Adi lewat WhatsApp?',
        pesanTransfer({ dariLabel, keLabel, jumlah, tgl, ket, pengajuNama: currentUserData?.nama || '' },
          '🔄 Pengajuan transfer baru, mohon disetujui'));
    } else {
      toast(`✓ Transfer ${dariLabel} → ${keLabel} berhasil dicatat`);
    }
  } catch (e) { toast('Gagal: ' + e.message, 'error'); }
});

// ── Pengajuan transfer: pengurus mengajukan, Owner menyetujui (baru tercatat di lk_mutasi) ──
const isTransferPerluApproval = () => currentRole !== 'developer';

function pesanTransfer(t, judul, tambahan = []) {
  return [
    judul, '',
    `Dari: ${t.pengajuNama || '-'}`,
    `Tanggal: ${t.tgl}`,
    `Transfer: ${t.dariLabel} → ${t.keLabel}`,
    `Jumlah: ${rupiah(t.jumlah)}`,
    t.ket ? `Keterangan: ${t.ket}` : null,
    ...tambahan, '',
    'https://adhiitmuh.github.io/laporan-keuangan/#transfer',
  ].filter(v => v !== null).join('\n');
}

function renderPengajuanTransfer() {
  const wrap  = document.getElementById('pengajuan-transfer-wrap');
  const tbody = document.getElementById('tbody-pengajuan-transfer');
  if (!wrap || !tbody) return;
  const menunggu = pengajuanTransfer.filter(t => t.status === 'menunggu');
  const selesai  = pengajuanTransfer.filter(t => t.status !== 'menunggu').slice(0, 15);
  const list = [...menunggu, ...selesai];
  wrap.style.display = list.length ? '' : 'none';
  updateTransferBadge();
  if (!list.length) return;

  tbody.innerHTML = list.map(t => {
    const milikSaya = t.pengajuId === currentUser?.uid;
    const status = t.status === 'menunggu'
      ? '<span class="badge badge-po-pending">Menunggu Adi</span>'
      : t.status === 'disetujui'
        ? `<span class="badge badge-lunas">✓ Disetujui</span>${t.approvalNama ? `<br><small style="color:#9ca3af">${esc(nm(t.approvalNama))}</small>` : ''}`
        : t.status === 'dibatalkan'
          ? `<span class="badge badge-hutang">↩ Dibatalkan</span><br><small style="color:#9ca3af">${esc(nm(t.dibatalkanNama || ''))}${t.alasanBatal ? ' · ' + esc(t.alasanBatal) : ''}</small>`
          : `<span class="badge badge-hutang">Ditolak</span>${t.rejectReason ? `<br><small style="color:#9ca3af">${esc(t.rejectReason)}</small>` : ''}`;
    const tombol = t.status === 'disetujui' ? [
      currentRole === 'developer' ? `<button class="btn-sm btn-sm-red" data-batal-setuju-tf="${esc(t.id)}" title="Batalkan transfer yang sudah disetujui — saldo kedua akun kembali">↩ Batalkan</button>` : '',
      currentRole !== 'developer' && milikSaya ? `<button class="btn-sm btn-sm-gray" data-minta-batal-tf="${esc(t.id)}" title="Minta Adi membatalkan lewat WhatsApp">📲 Minta batal</button>` : '',
    ].join(' ') : t.status !== 'menunggu' ? '' : [
      currentRole === 'developer' ? `<button class="btn-sm btn-sm-green" data-setujui-tf="${esc(t.id)}">✓ Setujui</button>` : '',
      currentRole === 'developer' ? `<button class="btn-sm btn-sm-red" data-tolak-tf="${esc(t.id)}">Tolak</button>` : '',
      milikSaya ? `<button class="btn-sm btn-sm-green" data-ingatkan-tf="${esc(t.id)}">📲 Ingatkan</button>` : '',
      milikSaya ? `<button class="btn-sm btn-sm-gray" data-batal-tf="${esc(t.id)}">Batalkan</button>` : '',
    ].join(' ');
    return `<tr>
      <td>${esc(t.tgl)}</td>
      <td><strong>${esc(t.dariLabel || t.dari)}</strong></td>
      <td><strong>${esc(t.keLabel || t.ke)}</strong></td>
      <td><strong>${rupiah(t.jumlah)}</strong></td>
      <td>${esc(t.ket || '–')}</td>
      <td><span style="font-size:12px;font-weight:600">${esc(nm(t.pengajuNama) || '–')}</span></td>
      <td>${status}</td>
      <td><div style="display:flex;gap:4px;flex-wrap:wrap">${tombol || '<span class="text-muted-sm">–</span>'}</div></td>
    </tr>`;
  }).join('');
}

// Batalkan transfer yang sudah disetujui (Owner): hapus catatan transfer (lk_mutasi) → saldo kedua akun kembali,
// pengajuan tetap tersimpan dengan status 'dibatalkan' + alasan. Pengurus hanya bisa minta batal lewat WhatsApp.
function batalkanTransferDisetujui(t, minta) {
  const ringkas = `${t.dariLabel || t.dari} → ${t.keLabel || t.ke} ${rupiah(t.jumlah)} (${t.tgl})`;
  if (minta) {
    const alasan = prompt(`Minta Adi membatalkan transfer ${ringkas}.\nAlasannya:`, '');
    if (alasan === null) return;
    window.open('https://api.whatsapp.com/send?text=' + encodeURIComponent(pesanTransfer(t, '↩ Mohon dibatalkan: transfer yang sudah disetujui', [alasan.trim() ? `Alasan: ${alasan.trim()}` : null].filter(Boolean))), '_blank');
    return;
  }
  if (currentRole !== 'developer') return;
  const alasan = prompt(`Batalkan transfer ${ringkas}?\nSaldo ${t.dariLabel || t.dari} & ${t.keLabel || t.ke} kembali seperti sebelum transfer.\n\nAlasan pembatalan (wajib):`, '');
  if (alasan === null) return;
  if (!alasan.trim()) { toast('Isi alasan pembatalan', 'error'); return; }
  (async () => {
    try {
      const batch = writeBatch(db);
      const terkait = mutasiData.filter(m => m.id === t.mutasiDocId || m.sumberPengajuanTransferId === t.id);
      terkait.forEach(m => batch.delete(doc(db, 'lk_mutasi', m.id)));
      batch.update(doc(db, 'lk_pengajuan_transfer', t.id), { status: 'dibatalkan', alasanBatal: alasan.trim(),
        dibatalkanId: currentUser.uid, dibatalkanNama: currentUserData?.nama || '', dibatalkanAt: serverTimestamp() });
      await batch.commit();
      toast(terkait.length ? 'Transfer dibatalkan — saldo kembali' : 'Pengajuan dibatalkan (catatan transfer sudah tidak ada)');
      tawarkanWA(`Transfer dibatalkan. Kabari ${esc(nm(t.pengajuNama) || 'pengaju')} lewat WhatsApp?`,
        pesanTransfer(t, '↩ Transfer DIBATALKAN', [`Dibatalkan: ${currentUserData?.nama || 'Adi'}`, `Alasan: ${alasan.trim()}`]));
    } catch (err) { toast('Gagal: ' + err.message, 'error'); }
  })();
}

function updateTransferBadge() {
  const nav = document.querySelector('.nav-btn[data-page="transfer"]');
  if (!nav) return;
  const count = currentRole === 'developer' ? pengajuanTransfer.filter(t => t.status === 'menunggu').length : 0;
  const original = nav.dataset.originalText || nav.textContent.replace(/\s*\(\d+\)\s*$/, '').trim();
  nav.dataset.originalText = original;
  nav.textContent = count > 0 ? `${original} (${count})` : original;
}

document.getElementById('tbody-pengajuan-transfer')?.addEventListener('click', async e => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const { setujuiTf, tolakTf, ingatkanTf, batalTf, batalSetujuTf, mintaBatalTf } = btn.dataset;
  const id = setujuiTf || tolakTf || ingatkanTf || batalTf || batalSetujuTf || mintaBatalTf;
  const t = pengajuanTransfer.find(x => x.id === id);
  if (t && t.status === 'disetujui' && (batalSetujuTf || mintaBatalTf)) return batalkanTransferDisetujui(t, !!mintaBatalTf);
  if (!t || t.status !== 'menunggu') return;
  const saya = { id: currentUser.uid, nama: currentUserData?.nama || '' };
  const ringkas = `<strong>${esc(t.dariLabel)} → ${esc(t.keLabel)}</strong> sebesar <strong>${rupiah(t.jumlah)}</strong> dari ${esc(nm(t.pengajuNama) || '-')}`;

  if (setujuiTf && currentRole === 'developer') {
    confirmDelete(`Setujui transfer ${ringkas}?<br>Saldo kedua akun langsung berubah.`, async () => {
      try {
        const tfRef  = doc(db, 'lk_pengajuan_transfer', t.id);
        const mutRef = doc(collection(db, 'lk_mutasi'));
        await runTransaction(db, async tx => {
          const cur = await tx.get(tfRef);
          if (cur.data()?.status !== 'menunggu') throw new Error('Pengajuan ini sudah diproses');
          tx.set(mutRef, {
            dari: t.dari, ke: t.ke, jumlah: t.jumlah, tgl: t.tgl,
            dariLabel: t.dariLabel, keLabel: t.keLabel, ket: t.ket || '',
            ...inputByFields(),
            diajukanOleh: t.pengajuNama || '',
            sumberPengajuanTransferId: t.id,
            createdAt: serverTimestamp(),
          });
          tx.update(tfRef, {
            status: 'disetujui', mutasiDocId: mutRef.id,
            approvalId: saya.id, approvalNama: saya.nama, approvalAt: serverTimestamp(),
          });
        });
        toast('Transfer disetujui & tercatat');
        tawarkanWA(`Transfer disetujui. Kabari ${esc(nm(t.pengajuNama) || 'pengaju')} lewat WhatsApp?`,
          pesanTransfer(t, '✅ Pengajuan transfer DISETUJUI', [`Disetujui: ${saya.nama}`, 'Sudah tercatat, silakan lakukan transfernya.']));
      } catch (err) { toast('Gagal: ' + err.message, 'error'); }
    }, 'Setujui');
  } else if (tolakTf && currentRole === 'developer') {
    const reason = prompt('Alasan penolakan (opsional):');
    if (reason === null) return;
    try {
      await updateDoc(doc(db, 'lk_pengajuan_transfer', t.id), {
        status: 'ditolak', rejectReason: reason.trim(),
        ditolakId: saya.id, ditolakNama: saya.nama, ditolakAt: serverTimestamp(),
      });
      toast('Pengajuan transfer ditolak');
      tawarkanWA(`Pengajuan transfer ditolak. Kabari ${esc(nm(t.pengajuNama) || 'pengaju')} lewat WhatsApp?`,
        pesanTransfer(t, '❌ Pengajuan transfer DITOLAK', [`Ditolak: ${saya.nama}`, reason.trim() ? `Alasan: ${reason.trim()}` : null].filter(Boolean)));
    } catch (err) { toast('Gagal: ' + err.message, 'error'); }
  } else if (ingatkanTf && t.pengajuId === saya.id) {
    window.open('https://api.whatsapp.com/send?text=' + encodeURIComponent(pesanTransfer(t, '⏰ Pengingat: pengajuan transfer menunggu persetujuan')), '_blank');
  } else if (batalTf && t.pengajuId === saya.id) {
    confirmDelete(`Batalkan pengajuan transfer ${ringkas}?`, async () => {
      try {
        await deleteDoc(doc(db, 'lk_pengajuan_transfer', t.id));
        toast('Pengajuan transfer dibatalkan');
      } catch (err) { toast('Gagal: ' + err.message, 'error'); }
    }, 'Batalkan');
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// PEMBELIAN page
// ═══════════════════════════════════════════════════════════════════════════════
function calcBeliTotal() {
  const qty   = parseRibuan(document.getElementById('beli-qty').value) || 0;
  const harga = parseRibuan(document.getElementById('beli-harga').value) || 0;
  if (qty && harga) {
    document.getElementById('beli-total').value = formatRibuan(qty * harga);
  }
}
document.getElementById('beli-qty').addEventListener('input', calcBeliTotal);
document.getElementById('beli-harga').addEventListener('input', calcBeliTotal);

// Filter tabel disimpan supaya tidak ter-reset saat data realtime masuk
let pembelianFilter = {};
let kasirFilter     = {};
let poFilter        = {};

function renderPembelian(filter = pembelianFilter) {
  const tbody = document.getElementById('tbody-pembelian');
  if (!tbody) return;
  let data = [...pembelian];
  if (filter.bulan)      data = data.filter(p => monthOf(p.tgl) === filter.bulan);
  if (filter.supplierId) data = data.filter(p => p.supplierId === filter.supplierId);
  data.sort((a, b) => String(b.tgl).localeCompare(String(a.tgl)));

  if (!data.length) {
    tbody.innerHTML = `<tr><td colspan="12" class="empty-note">Belum ada data pembelian</td></tr>`;
    setEl('tfoot-pembelian-total', rupiah(0));
    return;
  }

  const isReadOnly   = currentRole === 'pemilik';
  const approvePerms = canApprove();
  tbody.innerHTML = '';
  let totalSum = 0;

  data.forEach(p => {
    totalSum += Number(p.total || 0);

    // Badge cara bayar
    const lunasKas = kasirData.some(k => k.autoFromBeli === p.id);
    const bayarBadge = lunasKas
      ? `<span class="badge badge-lunas">✓ Lunas</span><br><small style="color:#9ca3af">${p.caraBayar === 'transfer' ? 'Transfer' : p.caraBayar === 'tunai' ? 'Tunai' : 'Dibayar'}</small>`
      : p.caraBayar === 'hutang' || !p.caraBayar
      ? '<span class="badge badge-hutang">Hutang</span>'
      : p.caraBayar === 'tunai'
      ? '<span class="badge badge-tunai">Tunai</span>'
      : '<span class="badge badge-transfer">Transfer</span>';

    // Badge status approval
    const status = p.statusApproval || 'menunggu';
    const statusBadge = status === 'disetujui'
      ? '<span class="badge badge-approval-ok">✓ Disetujui</span>'
      : status === 'ditolak'
      ? '<span class="badge badge-approval-no">✗ Ditolak</span>'
      : '<span class="badge badge-approval-wait">⏳ Menunggu</span>';

    // Nota (foto / link)
    const notaLinks = [];
    if (p.fotoNota)  notaLinks.push(`<a href="${safeUrl(p.fotoNota)}"  target="_blank" class="link-bukti">📷 Foto</a>`);
    if (p.linkNota)  notaLinks.push(`<a href="${safeUrl(p.linkNota)}"  target="_blank" class="link-bukti">🔗 Link</a>`);
    const notaHtml = notaLinks.length ? notaLinks.join(' ') : '<span class="text-muted-sm">–</span>';

    // Bukti transfer cell
    const buktiHtml = p.buktiTransfer
      ? `<a href="${safeUrl(p.buktiTransfer)}" target="_blank" class="link-bukti">📎 Lihat</a>`
      : '<span class="text-muted-sm">–</span>';

    // Tombol aksi approval (hanya pengurus/admin)
    let approvalBtns = '';
    if (approvePerms) {
      if (status === 'menunggu') {
        approvalBtns = `
          <button class="btn-sm btn-sm-green" data-approve-beli="${esc(p.id)}">✓ Setujui</button>
          <button class="btn-sm btn-sm-red"   data-reject-beli="${esc(p.id)}">✗ Tolak</button>`;
      }
      approvalBtns += kasirData.some(k => k.autoFromBeli === p.id)
        ? `<button class="btn-sm btn-sm-blue" data-upload-bukti="${esc(p.id)}" title="Upload bukti transfer">📎 Bukti</button>`
        : `<button class="btn-sm btn-sm-blue" data-upload-bukti="${esc(p.id)}" title="Catat pembayaran ke supplier">💸 Bayar</button>`;
    }

    // Badge siapa yang input
    const inputBadge = inputByBadge(p);

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${esc(p.tgl)}</td>
      <td>${esc(supplierName(p.supplierId))}</td>
      <td>${esc(p.jenis)}</td>
      <td>${esc(p.qty || '–')}</td>
      <td>${p.harga ? rupiah(p.harga) : '–'}</td>
      <td><strong>${rupiah(p.total)}</strong></td>
      <td>${notaHtml}</td>
      <td>${bayarBadge}</td>
      <td>${esc(p.ket || '–')}</td>
      <td>${inputBadge}</td>
      <td>${statusBadge}</td>
      <td>${buktiHtml}</td>
      <td class="col-aksi" style="${isReadOnly ? 'display:none' : ''}">
        <div style="display:flex;gap:4px;flex-wrap:wrap">
          ${approvalBtns}
          ${canEditBeli(p) ? `<button class="btn-sm btn-sm-blue" data-edit-beli="${esc(p.id)}">✏️ Edit</button>` : ''}
          ${canRemove(p) ? `<button class="btn-sm btn-sm-red" data-del-beli="${esc(p.id)}">🗑</button>` : ''}
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });

  setEl('tfoot-pembelian-total', rupiah(totalSum));
}

// Pembelian yang sudah disetujui/ditolak hanya bisa diedit Admin
function canEditBeli(p) {
  return canModify(p) && (currentRole === 'developer' || (p.statusApproval || 'menunggu') === 'menunggu');
}

let editingBeliId = null;
const BELI_FORM_IDS = ['beli-jenis', 'beli-qty', 'beli-harga', 'beli-total', 'beli-ket', 'beli-link'];

function resetBeliForm() {
  editingBeliId = null;
  BELI_FORM_IDS.forEach(id => { document.getElementById(id).value = ''; });
  document.getElementById('beli-foto').value     = '';
  document.getElementById('beli-supplier').value = '';
  document.getElementById('beli-carabayar').value = 'hutang';
  document.getElementById('beli-tgl').value      = today();
  document.getElementById('beli-sumber').value = ''; aturSumberBeli();
  setEl('beli-form-title', 'Tambah Pembelian');
  document.getElementById('btn-simpan-beli').textContent = 'Simpan Pembelian';
  document.getElementById('btn-batal-beli')?.style.setProperty('display', 'none');
}
document.getElementById('btn-batal-beli')?.addEventListener('click', resetBeliForm);

function aturSumberBeli() {
  const cara = document.getElementById('beli-carabayar').value, sel = document.getElementById('beli-sumber')
  document.getElementById('beli-sumber-wrap').style.display = cara === 'hutang' ? 'none' : ''
  if (cara === 'tunai' && currentRole === 'kasir') { toast('Kasir tidak bisa membayar dari kas Tunai. Uang dari laci → catat di Tutup Kasir; kalau belum dibayar pilih Hutang.', 'error'); document.getElementById('beli-carabayar').value = 'hutang'; document.getElementById('beli-sumber-wrap').style.display = 'none'; return }
  if (cara === 'tunai' && !sel.value) sel.value = 'tunai'
  if (cara === 'transfer' && sel.value === 'tunai') sel.value = ''
}
document.getElementById('beli-carabayar').addEventListener('change', aturSumberBeli);
// Data kas otomatis untuk pembelian yang langsung dibayar (sama dengan tombol Bayar)
function kasBayarBeli(beliId, p, sumber) {
  const via = sumber === 'tunai' ? 'tunai' : 'transfer';
  return { tgl: p.tgl, jenis: 'pengeluaran', kategori: 'bayar-supplier', supplierId: p.supplierId || null,
    jumlah: Number(p.total || 0), via, rekeningId: via === 'transfer' ? sumber : null,
    ket: `Auto — bayar pembelian ${p.jenis || ''} (${p.tgl})`, autoFromBeli: beliId, ...inputByFields(), createdAt: serverTimestamp() };
}
document.getElementById('btn-simpan-beli').addEventListener('click', async () => {
  const tgl   = document.getElementById('beli-tgl').value;
  const supId = document.getElementById('beli-supplier').value;
  const jenis = document.getElementById('beli-jenis').value.trim();
  const total = parseRibuan(document.getElementById('beli-total').value);
  const qty   = parseRibuan(document.getElementById('beli-qty').value) || null;
  const harga = parseRibuan(document.getElementById('beli-harga').value) || null;
  const link  = document.getElementById('beli-link').value.trim();
  const file  = document.getElementById('beli-foto').files[0];

  if (!tgl || !supId || !jenis || !total) { toast('Tanggal, supplier, jenis, dan total wajib diisi', 'error'); return; }
  if (link && !/^https?:\/\/.+/.test(link)) { toast('Link nota harus diawali https:// atau http://', 'error'); return; }
  const caraBayar = document.getElementById('beli-carabayar').value;
  const sumber    = caraBayar === 'hutang' ? '' : document.getElementById('beli-sumber').value;
  const sudahBayar = editingBeliId ? kasirData.find(k => k.autoFromBeli === editingBeliId) : null;
  if (caraBayar !== 'hutang' && !sudahBayar && !sumber) { toast('Pilih "Dibayar dari" (tunai / rekening) — atau pilih Hutang kalau belum dibayar', 'error'); return; }
  if (currentRole === 'kasir' && !editingBeliId && !file) { toast('Foto nota wajib diupload — foto notanya dulu', 'error'); document.getElementById('beli-foto').focus(); return; }
  if (currentRole === 'kasir' && sumber === 'tunai') { toast('Kasir tidak bisa membayar dari kas Tunai — pilih Hutang (dibayar pengurus) atau rekening', 'error'); return; }
  if (caraBayar === 'transfer' && sumber === 'tunai') { toast('Transfer harus dari rekening', 'error'); return; }

  // Kasir tidak bisa membuka/mengedit nota setelah disimpan → cek ulang dulu sebelum menyimpan
  if (currentRole === 'kasir' && !editingBeliId) {
    const via = caraBayar === 'hutang' ? 'Hutang (dibayar pengurus)' : rekeningName(sumber);
    confirmDelete(`<b>Sudah yakin dengan nota ini?</b><br><small>Setelah disimpan, nota tidak bisa Anda lihat atau ubah lagi.</small>
      <table style="margin-top:10px;font-size:13px;border-collapse:collapse;width:100%">
        <tr><td style="padding:3px 8px 3px 0;color:#6b7280">Tanggal</td><td><b>${esc(tgl)}</b></td></tr>
        <tr><td style="padding:3px 8px 3px 0;color:#6b7280">Supplier</td><td><b>${esc(supplierName(supId))}</b></td></tr>
        <tr><td style="padding:3px 8px 3px 0;color:#6b7280">Jenis barang</td><td><b>${esc(jenis)}</b></td></tr>
        <tr><td style="padding:3px 8px 3px 0;color:#6b7280">Total nota</td><td><b style="font-size:15px">${rupiah(total)}</b></td></tr>
        <tr><td style="padding:3px 8px 3px 0;color:#6b7280">Cara bayar</td><td><b>${esc(via)}</b></td></tr>
        <tr><td style="padding:3px 8px 3px 0;color:#6b7280">Foto nota</td><td>✅ ${esc(file.name)}</td></tr>
      </table>`, () => simpanBeli(), '✓ Ya, Simpan');
    document.getElementById('btn-modal-confirm').className = 'btn-primary';
    return;
  }
  simpanBeli();

  async function simpanBeli() {
  const btn = document.getElementById('btn-simpan-beli');
  btn.disabled = true; btn.textContent = '⏳ Menyimpan…';

  try {
    let fotoNota = null;
    if (file) {
      toast('Mengupload foto nota…');
      const ref = storageRef(storage, `nota-pembelian/${Date.now()}_${file.name}`);
      await uploadBytes(ref, file);
      fotoNota = await getDownloadURL(ref);
    }

    const data = {
      tgl, supplierId: supId, jenis, qty, harga, total,
      linkNota: link || null,
      caraBayar,
      ket: document.getElementById('beli-ket').value.trim(),
    };
    if (editingBeliId) {
      if (fotoNota) data.fotoNota = fotoNota;
      await updateDoc(doc(db, 'lk_pembelian', editingBeliId), {
        ...data, editedByNama: currentUserData?.nama || '', editedAt: serverTimestamp(),
      });
      if (caraBayar !== 'hutang' && !sudahBayar) {
        await addDoc(collection(db, 'lk_kasir'), kasBayarBeli(editingBeliId, data, sumber));
        toast('Pembelian diperbarui ✓ — pembayaran tercatat, hutang lunas');
      } else if (sudahBayar && (Number(sudahBayar.jumlah) !== Number(total) || caraBayar === 'hutang')) {
        toast(`Pembelian diperbarui. Perhatian: pembayaran ${rupiah(sudahBayar.jumlah)} sudah tercatat di Kasir — sesuaikan/hapus di Kasir bila perlu`, 'error');
      } else toast('Pembelian diperbarui ✓');
    } else {
      const beliRef = doc(collection(db, 'lk_pembelian'));
      const batch = writeBatch(db);
      batch.set(beliRef, {
        ...data, fotoNota,
        statusApproval: 'menunggu',
        buktiTransfer: null,
        ...inputByFields(),
        createdAt: serverTimestamp(),
      });
      if (caraBayar !== 'hutang') batch.set(doc(collection(db, 'lk_kasir')), kasBayarBeli(beliRef.id, data, sumber));
      await batch.commit();
      toast(caraBayar === 'hutang' ? 'Pembelian disimpan sebagai hutang, menunggu approval pengurus' : 'Pembelian disimpan & langsung lunas (kas tercatat), menunggu approval pengurus');
    }
    resetBeliForm();
  } catch (e) {
    toast('Gagal menyimpan: ' + e.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = editingBeliId ? 'Update Pembelian' : 'Simpan Pembelian';
  }
  }
});

document.getElementById('btn-filter-beli').addEventListener('click', () => {
  renderPembelian(pembelianFilter = {
    bulan:      document.getElementById('filter-beli-bulan').value,
    supplierId: document.getElementById('filter-beli-supplier').value,
  });
});

document.getElementById('tbody-pembelian').addEventListener('click', async e => {
  // Edit — isi ulang form di atas
  const editId = e.target.dataset.editBeli;
  if (editId) {
    const p = pembelian.find(x => x.id === editId);
    if (!p || !canEditBeli(p)) return;
    editingBeliId = editId;
    document.getElementById('beli-tgl').value       = p.tgl || today();
    document.getElementById('beli-supplier').value  = p.supplierId || '';
    document.getElementById('beli-jenis').value     = p.jenis || '';
    document.getElementById('beli-total').value     = p.total ? formatRibuan(p.total) : '';
    document.getElementById('beli-qty').value       = p.qty ? formatRibuan(p.qty) : '';
    document.getElementById('beli-harga').value     = p.harga ? formatRibuan(p.harga) : '';
    document.getElementById('beli-carabayar').value = p.caraBayar || 'hutang';
    { const kb = kasirData.find(k => k.autoFromBeli === editId); document.getElementById('beli-sumber').value = kb ? (kb.via === 'tunai' ? 'tunai' : (kb.rekeningId || '')) : ''; aturSumberBeli() }
    document.getElementById('beli-ket').value       = p.ket || '';
    document.getElementById('beli-link').value      = p.linkNota || '';
    document.getElementById('beli-foto').value      = '';
    setEl('beli-form-title', 'Edit Pembelian');
    document.getElementById('btn-simpan-beli').textContent = 'Update Pembelian';
    document.getElementById('btn-batal-beli')?.style.setProperty('display', '');
    document.getElementById('form-pembelian-wrap').scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }

  // Hapus
  const delId = e.target.dataset.delBeli;
  if (delId) {
    const kbDel = kasirData.filter(k => k.autoFromBeli === delId);
    confirmDelete(kbDel.length ? `Hapus data pembelian ini?<br><small>Pembayaran otomatis ${rupiah(kbDel.reduce((t, k) => t + Number(k.jumlah || 0), 0))} di Kasir ikut dihapus.</small>` : 'Hapus data pembelian ini?', async () => {
      try {
        if (kbDel.length) { const b = writeBatch(db); kbDel.forEach(k => b.delete(doc(db, 'lk_kasir', k.id))); b.delete(doc(db, 'lk_pembelian', delId)); await b.commit(); toast('Pembelian & pembayarannya dihapus'); return }
        await deleteDoc(doc(db, 'lk_pembelian', delId));
        toast('Data pembelian dihapus');
      } catch (err) {
        toast('Gagal menghapus: ' + err.message, 'error');
      }
    });
    return;
  }

  // Setujui
  const approveId = e.target.dataset.approveBeli;
  if (approveId && canApprove()) {
    try {
      await updateDoc(doc(db, 'lk_pembelian', approveId), {
        statusApproval: 'disetujui',
        approvedBy:   currentUser?.uid || '',
        approvedNama: currentUserData?.nama || '',
        approvedAt:   serverTimestamp(),
      });
      toast('Pembelian disetujui');
    } catch (err) {
      toast('Gagal: ' + err.message, 'error');
    }
    return;
  }

  // Tolak
  const rejectId = e.target.dataset.rejectBeli;
  if (rejectId && canApprove()) {
    try {
      await updateDoc(doc(db, 'lk_pembelian', rejectId), {
        statusApproval: 'ditolak',
        approvedBy:   currentUser?.uid || '',
        approvedNama: currentUserData?.nama || '',
        approvedAt:   serverTimestamp(),
      });
      toast('Pembelian ditolak');
    } catch (err) {
      toast('Gagal: ' + err.message, 'error');
    }
    return;
  }

  // Upload bukti transfer → buka modal konfirmasi bayar
  const uploadId = e.target.dataset.uploadBukti;
  if (uploadId && canApprove()) {
    const p = pembelian.find(x => x.id === uploadId);
    if (!p) return;
    bayarPembelianId = uploadId;
    document.getElementById('bayar-info-supplier').textContent = supplierName(p.supplierId);
    document.getElementById('bayar-info-total').textContent    = rupiah(p.total);
    document.getElementById('bayar-sup-tgl').value             = today();
    document.getElementById('bayar-bukti-file').value          = '';
    document.getElementById('bayar-bukti-link').value          = '';
    document.getElementById('modal-bayar').classList.remove('hidden');
    return;
  }
});

// ─── Modal Konfirmasi Bayar Supplier ────────────────────────────────────────
function closeBayarModal() {
  document.getElementById('modal-bayar').classList.add('hidden');
  bayarPembelianId = null;
}
['btn-bayar-close', 'btn-bayar-cancel'].forEach(id =>
  document.getElementById(id).addEventListener('click', closeBayarModal)
);

document.getElementById('btn-bayar-konfirm').addEventListener('click', async () => {
  if (!bayarPembelianId) return;
  const tgl        = document.getElementById('bayar-sup-tgl').value;
  const rekeningId = document.getElementById('bayar-rekening').value;
  const file       = document.getElementById('bayar-bukti-file').files[0];
  const linkInput  = document.getElementById('bayar-bukti-link').value.trim();

  if (!tgl)       { toast('Tanggal bayar wajib diisi', 'error'); return; }
  if (!rekeningId){ toast('Pilih sumber dana (rekening / tunai)', 'error'); return; }
  if (linkInput && !/^https?:\/\/.+/.test(linkInput)) {
    toast('Link bukti harus diawali https:// atau http://', 'error'); return;
  }

  const p = pembelian.find(x => x.id === bayarPembelianId);
  if (!p) { closeBayarModal(); return; }

  const btn = document.getElementById('btn-bayar-konfirm');
  btn.disabled = true;
  btn.textContent = '⏳ Menyimpan…';

  try {
    // 1. Upload bukti (jika ada file), atau gunakan link yang diinput
    let buktiUrl = p.buktiTransfer || null;
    if (file) {
      toast('Mengupload bukti…');
      const ref = storageRef(storage, `bukti-transfer/${bayarPembelianId}_${Date.now()}_${file.name}`);
      await uploadBytes(ref, file);
      buktiUrl = await getDownloadURL(ref);
    } else if (linkInput) {
      buktiUrl = linkInput;
    }

    // Pembelian yang sudah pernah dibayar cukup diperbarui buktinya —
    // jangan buat entri kas kedua (pembayaran dobel)
    const sudahDibayar = kasirData.some(k => k.autoFromBeli === bayarPembelianId);
    const batch = writeBatch(db);

    // 2. Update pembelian: bukti + auto-approve
    batch.update(doc(db, 'lk_pembelian', bayarPembelianId), {
      buktiTransfer:   buktiUrl,
      statusApproval:  'disetujui',
      approvedBy:      currentUser?.uid || '',
      approvedNama:    currentUserData?.nama || '',
      approvedAt:      serverTimestamp(),
    });

    if (sudahDibayar) {
      await batch.commit();
      toast('Bukti diperbarui (pembayaran sudah tercatat sebelumnya)');
      closeBayarModal();
      return;
    }

    // 3. Buat entri kasir otomatis
    const via = rekeningId === 'tunai' ? 'tunai' : 'transfer';
    batch.set(doc(collection(db, 'lk_kasir')), {
      tgl,
      jenis:       'pengeluaran',
      kategori:    'bayar-supplier',
      supplierId:  p.supplierId || null,
      jumlah:      Number(p.total || 0),
      via,
      rekeningId:  via === 'transfer' ? rekeningId : null,
      ket:         `Auto — bayar pembelian ${p.jenis || ''} (${p.tgl})`,
      autoFromBeli: bayarPembelianId,
      ...inputByFields(),
      createdAt:   serverTimestamp(),
    });
    await batch.commit();

    toast('Pembayaran dikonfirmasi, saldo diperbarui ✓');
    closeBayarModal();
  } catch (err) {
    toast('Gagal: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '💾 Konfirmasi Bayar';
  }
});

function renderMutasi() {
  const tbody = document.getElementById('tbody-mutasi');
  if (!tbody) return;
  const data = [...mutasiData].sort((a, b) => String(b.tgl).localeCompare(String(a.tgl)));
  if (!data.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-note">Belum ada riwayat transfer</td></tr>';
    return;
  }

  tbody.innerHTML = '';
  data.forEach(m => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${esc(m.tgl)}</td>
      <td><strong>${esc(m.dariLabel || m.dari)}</strong></td>
      <td><strong>${esc(m.keLabel || m.ke)}</strong></td>
      <td class="text-green"><strong>${rupiah(m.jumlah)}</strong></td>
      <td>${esc(m.ket || '–')}</td>
      <td>${inputByBadge(m)}${m.diajukanOleh ? `<br><small style="color:#9ca3af">diajukan ${esc(m.diajukanOleh)}</small>` : ''}</td>
      <td>${currentRole === 'developer' ? `<button class="btn-sm btn-sm-red" data-del-mutasi="${esc(m.id)}">Hapus</button>` : ''}</td>
    `;
    tbody.appendChild(tr);
  });
}

document.getElementById('tbody-mutasi').addEventListener('click', e => {
  const id = e.target.dataset.delMutasi;
  if (!id) return;
  const m = mutasiData.find(x => x.id === id);
  confirmDelete(`Hapus transfer <strong>${esc(m?.dariLabel || '')} → ${esc(m?.keLabel || '')}</strong> sebesar <strong>${rupiah(m?.jumlah)}</strong>?<br><small style="color:var(--text-muted)">Saldo kedua akun kembali seperti sebelum transfer.</small>`, async () => {
    try {
      const tf = m?.sumberPengajuanTransferId && pengajuanTransfer.find(x => x.id === m.sumberPengajuanTransferId);
      if (tf && tf.status === 'disetujui') {
        const batch = writeBatch(db);
        batch.delete(doc(db, 'lk_mutasi', id));
        batch.update(doc(db, 'lk_pengajuan_transfer', tf.id), { status: 'dibatalkan', alasanBatal: 'Dihapus dari riwayat transfer',
          dibatalkanId: currentUser.uid, dibatalkanNama: currentUserData?.nama || '', dibatalkanAt: serverTimestamp() });
        await batch.commit();
      } else await deleteDoc(doc(db, 'lk_mutasi', id));
      toast('Transfer dihapus');
    } catch (err) {
      toast('Gagal menghapus: ' + err.message, 'error');
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// KASIR page
// ═══════════════════════════════════════════════════════════════════════════════
document.getElementById('kas-kategori').addEventListener('change', function () {
  document.getElementById('kas-supplier-wrap').style.display =
    this.value === 'bayar-supplier' ? '' : 'none';
  document.getElementById('kas-piutang-wrap').style.display =
    this.value === 'piutang' ? '' : 'none';
});

document.getElementById('kas-via').addEventListener('change', function () {
  document.getElementById('kas-rekening-wrap').style.display =
    this.value !== 'tunai' ? '' : 'none';
});

function renderKasir(filter = kasirFilter) {
  const tbody = document.getElementById('tbody-kasir');
  if (!tbody) return;
  const data = dataKasTersaring(filter);
  const info = document.getElementById('kas-filter-info');
  if (info) info.textContent = Object.values(filter).some(Boolean) ? `${data.length} transaksi sesuai filter` : '';

  let masuk = 0, keluar = 0;

  if (!data.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-note">Belum ada transaksi kas</td></tr>`;
  } else {
    tbody.innerHTML = '';
    data.forEach(k => {
      if (k.jenis === 'pemasukan') masuk  += Number(k.jumlah || 0);
      else                         keluar += Number(k.jumlah || 0);
      const jenisBadge = k.jenis === 'pemasukan'
        ? '<span class="badge badge-pemasukan">Pemasukan</span>'
        : '<span class="badge badge-pengeluaran">Pengeluaran</span>';
      const isNonBisnis = isKategoriNonBisnis(k.kategori);
      const katLabel    = getKategoriLabel(k.kategori);
      const nbTag       = isNonBisnis ? ' <span class="badge badge-non-bisnis">Non-Bisnis</span>' : '';
      const tr = document.createElement('tr');
      if (isNonBisnis) tr.classList.add('row-non-bisnis');
      tr.innerHTML = `
        <td>${esc(k.tgl)}</td>
        <td>${jenisBadge}</td>
        <td>${esc(katLabel)}${nbTag}</td>
        <td>${k.supplierId ? esc(supplierName(k.supplierId)) : '-'}</td>
        <td class="${k.jenis === 'pemasukan' ? 'text-green' : 'text-red'}"><strong>${rupiah(k.jumlah)}</strong></td>
        <td>${esc(labelVia(k))}</td>
        <td>${esc(k.ket || '-')}</td>
        <td>${inputByBadge(k)}</td>
        <td style="${isKasirLihatSaja() ? 'display:none' : ''}">
          <div style="display:flex;gap:4px">
            ${canModify(k) && !isKasOtomatis(k) ? `<button class="btn-sm btn-sm-blue" data-edit-kas="${esc(k.id)}">✏️ Edit</button>` : ''}
            ${currentRole === 'developer' && k.sumberPengajuanId && !k.sumberPiutangId && pengajuanData.some(p => p.id === k.sumberPengajuanId && bisaEditPgjOwner(p)) ? `<button class="btn-sm btn-sm-blue" data-edit-pgj-owner="${esc(k.sumberPengajuanId)}" title="Edit pengajuan (khusus Owner)">✏️ Edit</button>` : ''}
            ${canRemove(k) && !(k.sumberPiutangId && !k.sumberPiutangBayarId) && !k.sumberTutupKasir
              ? `<button class="btn-sm btn-sm-red" data-del-kas="${esc(k.id)}">Hapus</button>` : ''}
            ${k.sumberTutupKasir ? `<span class="text-muted-sm" title="Ubah lewat halaman Tutup Kasir">🧾 Tutup Kasir</span>` : ''}
            ${bisaGantiSumber(k) ? `<button class="btn-sm btn-sm-blue" data-sumber-kas="${esc(k.id)}" title="Ganti sumber dana (tunai/rekening)">🔁 Sumber</button>` : ''}
          </div>
        </td>
      `;
      tbody.appendChild(tr);
    });
  }

  setEl('tfoot-kas-masuk', rupiah(masuk));
  setEl('tfoot-kas-keluar', rupiah(keluar));
  const saldo    = masuk - keluar;
  const saldoEl  = document.getElementById('tfoot-kas-saldo');
  if (saldoEl) {
    saldoEl.textContent = rupiah(saldo);
    saldoEl.className   = 'tfoot-value ' + (saldo >= 0 ? 'text-green' : 'text-red');
  }
}

// Tambahkan satu transaksi kas ke batch. Kategori piutang sekaligus membuat
// catatan piutang, dan entri kas ditautkan (sumberPiutangId) supaya ikut terhapus
// bersama piutangnya.
function tambahKasKeBatch(batch, d) {
  const kasRef = doc(collection(db, 'lk_kasir'));
  let piuRef = null;
  if (d.kategori === 'piutang') {
    piuRef = doc(collection(db, 'lk_piutang'));
    batch.set(piuRef, {
      nama: d.piuNama, jumlah: d.jumlah, tgl: d.tgl,
      cicilan: d.cicilan, tglCicilan: d.tglCicilan,
      ket: d.ket || `Dicatat dari kasir ${d.tgl}`,
      status: 'aktif',
      ...inputByFields(),
      createdAt: serverTimestamp(),
    });
  }
  batch.set(kasRef, {
    tgl: d.tgl, jenis: d.jenis, kategori: d.kategori, jumlah: d.jumlah,
    supplierId: d.supplierId || null,
    via:        d.via,
    rekeningId: d.rekeningId || null,
    ket:        d.ket,
    sumberPiutangId: piuRef?.id || null,
    ...inputByFields(),
    createdAt: serverTimestamp(),
  });
}

// Transaksi otomatis (dari pembelian, pengajuan, piutang) tidak bisa diedit — hanya dihapus
const isKasOtomatis = k => !!(k.autoFromBeli || k.sumberPengajuanId || k.sumberPiutangId || k.sumberTutupKasir || k.kategori === 'piutang');

let editingKasId = null;

function resetKasForm() {
  editingKasId = null;
  ['kas-jumlah', 'kas-ket', 'kas-piu-nama', 'kas-piu-cicilan', 'kas-piu-tgl-cicilan']
    .forEach(id => { document.getElementById(id).value = ''; });
  document.getElementById('kas-supplier').value  = '';
  document.getElementById('kas-rekening').value  = '';
  document.getElementById('kas-supplier-wrap').style.display  = 'none';
  document.getElementById('kas-rekening-wrap').style.display  = 'none';
  document.getElementById('kas-piutang-wrap').style.display   = 'none';
  document.getElementById('kas-via').value       = 'tunai';
  document.getElementById('kas-tgl').value       = today();
  setEl('kas-form-title', 'Tambah Transaksi');
  document.getElementById('btn-simpan-kas').textContent = 'Simpan Langsung';
  document.getElementById('btn-antri-kas').style.display = '';
  document.getElementById('btn-batal-kas')?.style.setProperty('display', 'none');
}
document.getElementById('btn-batal-kas')?.addEventListener('click', resetKasForm);

document.getElementById('btn-simpan-kas').addEventListener('click', async () => {
  const d = getKasirFormData();
  if (!validateKasirData(d)) return;

  try {
    if (editingKasId) {
      if (d.kategori === 'piutang') { toast('Transaksi piutang dicatat dari halaman Piutang, tidak lewat edit', 'error'); return; }
      await updateDoc(doc(db, 'lk_kasir', editingKasId), {
        tgl: d.tgl, jenis: d.jenis, kategori: d.kategori, jumlah: d.jumlah,
        supplierId: d.supplierId || null,
        via:        d.via,
        rekeningId: d.rekeningId || null,
        ket:        d.ket,
        editedByNama: currentUserData?.nama || '',
        editedAt:     serverTimestamp(),
      });
      toast('Transaksi diperbarui ✓');
    } else {
      const batch = writeBatch(db);
      tambahKasKeBatch(batch, d);
      await batch.commit();
      toast(d.kategori === 'piutang' ? 'Transaksi & piutang berhasil disimpan ✓' : 'Transaksi berhasil disimpan');
    }
    resetKasForm();
  } catch (e) {
    toast('Gagal menyimpan: ' + e.message, 'error');
  }
});

// ── Antrian (batch input kasir) ──────────────────────────────────────────────
let kasirAntrian = [];

function getKasirFormData() {
  const tgl      = document.getElementById('kas-tgl').value;
  const jenis    = document.getElementById('kas-jenis').value;
  const kategori = document.getElementById('kas-kategori').value;
  const jumlah   = parseRibuan(document.getElementById('kas-jumlah').value);
  const supplierId = kategori === 'bayar-supplier' ? document.getElementById('kas-supplier').value : null;
  const via        = document.getElementById('kas-via').value;
  const rekeningId = via !== 'tunai' ? document.getElementById('kas-rekening').value : null;   // transfer & QRIS masuk ke rekening
  const ket        = document.getElementById('kas-ket').value.trim();
  const piuNama    = kategori === 'piutang' ? document.getElementById('kas-piu-nama').value.trim() : '';
  const cicilan    = kategori === 'piutang' ? (parseRibuan(document.getElementById('kas-piu-cicilan').value) || 0) : 0;
  const tglCicilan = kategori === 'piutang' ? document.getElementById('kas-piu-tgl-cicilan').value : '';
  return { tgl, jenis, kategori, jumlah, supplierId, via, rekeningId, ket, piuNama, cicilan, tglCicilan };
}

function validateKasirData(d) {
  if (!d.tgl || !d.jumlah) { toast('Tanggal dan jumlah wajib diisi', 'error'); return false; }
  if (d.kategori === 'bayar-supplier' && !d.supplierId) { toast('Pilih supplier untuk pembayaran hutang', 'error'); return false; }
  if (d.kategori === 'piutang' && !d.piuNama) { toast('Nama peminjam wajib diisi', 'error'); return false; }
  // Kasir tidak boleh mengeluarkan uang dari kas Tunai: uang keluar dari laci dicatat di Tutup Kasir, selain itu lewat Pengajuan
  if (currentRole === 'kasir' && d.jenis === 'pengeluaran' && d.via === 'tunai') { toast('Kasir tidak bisa mencatat pengeluaran dari kas Tunai. Uang keluar dari laci → catat di 🧾 Tutup Kasir; selain itu → 📝 Pengajuan.', 'error'); return false; }
  if (d.via !== 'tunai' && !d.rekeningId) { toast(d.via === 'qris' ? 'Pilih rekening penampung QRIS' : 'Pilih rekening untuk transfer', 'error'); return false; }
  return true;
}

function resetKasirSoftFields() {
  ['kas-jumlah', 'kas-ket', 'kas-piu-nama', 'kas-piu-cicilan', 'kas-piu-tgl-cicilan']
    .forEach(id => { document.getElementById(id).value = ''; });
}

function renderKasirAntrian() {
  const wrap  = document.getElementById('kasir-antrian-wrap');
  const tbody = document.getElementById('tbody-kasir-antrian');
  const count = document.getElementById('kasir-antrian-count');
  const total = document.getElementById('tfoot-antrian-total');
  if (!kasirAntrian.length) { wrap.style.display = 'none'; return; }
  wrap.style.display = '';
  count.textContent  = kasirAntrian.length;
  const grand = kasirAntrian.reduce((a, d) => a + d.jumlah, 0);
  total.textContent  = rupiah(grand);
  tbody.innerHTML    = '';
  kasirAntrian.forEach((d, i) => {
    const jenisBadge = d.jenis === 'pemasukan'
      ? '<span class="badge badge-pemasukan">Pemasukan</span>'
      : '<span class="badge badge-pengeluaran">Pengeluaran</span>';
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${esc(d.tgl)}</td>
      <td>${jenisBadge}</td>
      <td>${esc(getKategoriLabel(d.kategori))}${d.piuNama ? ' — ' + esc(d.piuNama) : ''}</td>
      <td class="${d.jenis === 'pemasukan' ? 'text-green' : 'text-red'}"><strong>${rupiah(d.jumlah)}</strong></td>
      <td>${d.via === 'tunai' ? 'Tunai' : esc(rekeningName(d.rekeningId))}</td>
      <td>${esc(d.ket || '-')}</td>
      <td><button class="btn-sm btn-sm-red" data-del-antrian="${i}">✕</button></td>
    `;
    tbody.appendChild(tr);
  });
}

document.getElementById('btn-antri-kas').addEventListener('click', () => {
  const d = getKasirFormData();
  if (!validateKasirData(d)) return;
  kasirAntrian.push(d);
  renderKasirAntrian();
  resetKasirSoftFields();
  toast(`Ditambahkan ke daftar (${kasirAntrian.length} item)`);
});

document.getElementById('tbody-kasir-antrian').addEventListener('click', e => {
  const idx = e.target.dataset.delAntrian;
  if (idx !== undefined) {
    kasirAntrian.splice(Number(idx), 1);
    renderKasirAntrian();
  }
});

document.getElementById('btn-hapus-antrian-kas').addEventListener('click', () => {
  kasirAntrian = [];
  renderKasirAntrian();
});

document.getElementById('btn-simpan-semua-kas').addEventListener('click', async () => {
  if (!kasirAntrian.length) return;
  const btn = document.getElementById('btn-simpan-semua-kas');
  btn.disabled = true;
  btn.textContent = 'Menyimpan…';
  try {
    // Satu batch: semua tersimpan atau tidak sama sekali (tidak setengah jalan)
    const batch = writeBatch(db);
    kasirAntrian.forEach(d => tambahKasKeBatch(batch, d));
    await batch.commit();
    const n = kasirAntrian.length;
    kasirAntrian = [];
    renderKasirAntrian();
    toast(`${n} transaksi berhasil disimpan ✓`);
  } catch (e) {
    toast('Gagal menyimpan: ' + e.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '💾 Simpan Semua';
  }
});

// Data riwayat kas sesuai semua filter (dipakai tabel & export Excel)
const asalKas = k => k.sumberTutupKasir ? 'tutup' : k.autoFromBeli ? 'beli' : k.sumberPengajuanId ? 'pengajuan'
  : (k.sumberPiutangId || k.kategori === 'piutang') ? 'piutang' : 'manual';
const namaPenginput = k => nm(k.inputByNama || k.inputBy || '') || '-';
function dataKasTersaring(f = kasirFilter) {
  let data = [...kasirData];
  if (f.tgl && f.sampai) {
    const [a, b] = f.tgl <= f.sampai ? [f.tgl, f.sampai] : [f.sampai, f.tgl];
    data = data.filter(k => k.tgl >= a && k.tgl <= b);
  } else if (f.tgl) data = data.filter(k => k.tgl === f.tgl);
  else if (f.bulan) data = data.filter(k => monthOf(k.tgl) === f.bulan);
  if (f.jenis)    data = data.filter(k => k.jenis === f.jenis);
  if (f.sumber)   data = data.filter(k => cocokSumberKas(k, f.sumber));
  if (f.kategori) data = data.filter(k => k.kategori === f.kategori);
  if (f.oleh)     data = data.filter(k => namaPenginput(k) === f.oleh);
  if (f.asal)     data = data.filter(k => asalKas(k) === f.asal);
  if (f.cari) {
    const q = f.cari.toLowerCase().trim();
    const qAngka = q.replace(/[^0-9]/g, '');
    data = data.filter(k => [k.ket, k.supplierId ? supplierName(k.supplierId) : '', getKategoriLabel(k.kategori), namaPenginput(k), labelVia(k)]
      .some(t => String(t || '').toLowerCase().includes(q)) || (qAngka.length >= 3 && String(k.jumlah || '').includes(qAngka)));
  }
  return data.sort((a, b) => String(b.tgl).localeCompare(String(a.tgl)));
}
function isiFilterKasLain() {
  const kat = document.getElementById('filter-kas-kategori');
  if (kat) {
    const v = kat.value;
    const dipakai = new Set(kasirData.map(k => k.kategori));
    const list = [...new Map([...approvedKategori().map(k => [k.key, k.label]), ...[...dipakai].map(k => [k, getKategoriLabel(k)])]).entries()]
      .sort((a, b) => a[1].localeCompare(b[1]));
    kat.innerHTML = '<option value="">Semua Kategori</option>' + list.map(([k, l]) => `<option value="${esc(k)}">${esc(l)}</option>`).join('');
    kat.value = [...kat.options].some(o => o.value === v) ? v : '';
  }
  const oleh = document.getElementById('filter-kas-oleh');
  if (oleh) {
    const v = oleh.value;
    const nama = [...new Set(kasirData.map(namaPenginput))].filter(n => n !== '-').sort();
    oleh.innerHTML = '<option value="">Semua Penginput</option>' + nama.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    oleh.value = [...oleh.options].some(o => o.value === v) ? v : '';
  }
}

// Filter sumber dana: tunai, laci kasir, semua transfer, semua QRIS, atau satu rekening
function cocokSumberKas(k, f) {
  if (f === 'tunai')    return isTunai(k);
  if (f === 'laci')     return k.via === 'laci';
  if (f === 'transfer') return k.via === 'transfer';
  if (f === 'qris')     return k.via === 'qris';
  if (f.startsWith('rek:')) return k.rekeningId === f.slice(4) && !isTunai(k) && k.via !== 'laci';
  return true;
}
function isiFilterSumberKas() {
  const sel = document.getElementById('filter-kas-sumber');
  if (!sel) return;
  const v = sel.value;
  sel.innerHTML = '<option value="">Semua Sumber</option><option value="tunai">Tunai</option><option value="laci">Laci Kasir</option>'
    + '<option value="transfer">Semua Transfer</option><option value="qris">Semua QRIS</option>'
    + (rekening.length ? '<optgroup label="Per rekening">' + rekening.map(r => `<option value="rek:${esc(r.id)}">${esc(r.nama)} (${esc(r.bank)})</option>`).join('') + '</optgroup>' : '');
  sel.value = [...sel.options].some(o => o.value === v) ? v : '';
}
isiFilterSumberKas();
document.getElementById('filter-kas-sumber').addEventListener('change', () => terapkanFilterKas());

// Filter riwayat kas: per hari (tanggal) atau per bulan — tanggal diutamakan bila diisi
function terapkanFilterKas() {
  renderKasir(kasirFilter = {
    sumber: document.getElementById('filter-kas-sumber').value,
    sampai: document.getElementById('filter-kas-sampai').value,
    kategori: document.getElementById('filter-kas-kategori').value,
    oleh: document.getElementById('filter-kas-oleh').value,
    asal: document.getElementById('filter-kas-asal').value,
    cari: document.getElementById('filter-kas-cari').value,
    tgl:   document.getElementById('filter-kas-tgl').value,
    bulan: document.getElementById('filter-kas-bulan').value,
    jenis: document.getElementById('filter-kas-jenis').value,
  });
}
document.getElementById('btn-filter-kas').addEventListener('click', terapkanFilterKas);
document.getElementById('filter-kas-tgl').addEventListener('change', e => {
  if (e.target.value) document.getElementById('filter-kas-bulan').value = e.target.value.slice(0, 7);
  terapkanFilterKas();
});
document.getElementById('filter-kas-bulan').addEventListener('change', () => {
  document.getElementById('filter-kas-tgl').value = '';
  document.getElementById('filter-kas-sampai').value = '';
  terapkanFilterKas();
});
document.getElementById('filter-kas-jenis').addEventListener('change', terapkanFilterKas);
['filter-kas-sampai', 'filter-kas-kategori', 'filter-kas-oleh', 'filter-kas-asal'].forEach(id =>
  document.getElementById(id).addEventListener('change', terapkanFilterKas));
let _cariKasT = null;
document.getElementById('filter-kas-cari').addEventListener('input', () => { clearTimeout(_cariKasT); _cariKasT = setTimeout(terapkanFilterKas, 200); });
document.getElementById('btn-export-kas').addEventListener('click', () => {
  if (typeof XLSX === 'undefined') { toast('Library Excel belum termuat, coba muat ulang halaman', 'error'); return; }
  const data = dataKasTersaring();
  if (!data.length) { toast('Tidak ada transaksi sesuai filter', 'error'); return; }
  const asalLabel = { manual: 'Manual', tutup: 'Tutup Kasir', beli: 'Bayar pembelian', pengajuan: 'Pengajuan', piutang: 'Piutang' };
  const rows = data.map(k => ({ Tanggal: k.tgl, Jenis: k.jenis === 'pemasukan' ? 'Pemasukan' : 'Pengeluaran',
    Kategori: getKategoriLabel(k.kategori), Supplier: k.supplierId ? supplierName(k.supplierId) : '',
    Masuk: k.jenis === 'pemasukan' ? Number(k.jumlah || 0) : '', Keluar: k.jenis === 'pengeluaran' ? Number(k.jumlah || 0) : '',
    Sumber: labelVia(k), Keterangan: k.ket || '', 'Diinput Oleh': namaPenginput(k), 'Waktu Input': k.createdAt?.toDate ? k.createdAt.toDate().toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '', Asal: asalLabel[asalKas(k)] }));
  const masuk = data.filter(k => k.jenis === 'pemasukan').reduce((a, k) => a + Number(k.jumlah || 0), 0);
  const keluar = data.filter(k => k.jenis === 'pengeluaran').reduce((a, k) => a + Number(k.jumlah || 0), 0);
  rows.push({}, { Tanggal: 'TOTAL', Masuk: masuk, Keluar: keluar }, { Tanggal: 'SALDO', Masuk: masuk - keluar });
  const f = kasirFilter;
  const periode = f.tgl && f.sampai ? `${f.tgl}_sd_${f.sampai}` : f.tgl || f.bulan || 'semua';
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Transaksi Kas');
  XLSX.writeFile(wb, `Transaksi_Kas_${periode}.xlsx`);
});
document.getElementById('btn-kas-hari-ini').addEventListener('click', () => {
  const t = tglLokal();
  document.getElementById('filter-kas-tgl').value = t;
  document.getElementById('filter-kas-bulan').value = t.slice(0, 7);
  document.getElementById('filter-kas-sampai').value = '';
  terapkanFilterKas();
});
document.getElementById('btn-reset-kas').addEventListener('click', () => {
  ['filter-kas-tgl', 'filter-kas-sampai', 'filter-kas-bulan', 'filter-kas-jenis', 'filter-kas-sumber', 'filter-kas-kategori', 'filter-kas-oleh', 'filter-kas-asal', 'filter-kas-cari'].forEach(id => { document.getElementById(id).value = ''; });
  terapkanFilterKas();
});

// Entri otomatis (bayar supplier, pengajuan) tidak bisa diedit penuh supaya tetap sesuai sumbernya,
// tapi Owner bisa membetulkan sumber dananya bila salah pilih rekening.
const bisaGantiSumber = k => currentRole === 'developer' && !!(k.autoFromBeli || k.sumberPengajuanId)
  && !k.sumberPiutangId && !k.sumberTutupKasir;
document.getElementById('tbody-kasir').addEventListener('click', e => {
  const sumberId = e.target.closest?.('[data-sumber-kas]')?.dataset.sumberKas;
  if (sumberId) {
    const k = kasirData.find(x => x.id === sumberId);
    if (!k || !bisaGantiSumber(k)) return;
    const sekarang = isTunai(k) ? 'tunai' : k.rekeningId;
    const opsi = [['tunai', 'Tunai'], ...rekening.map(r => [r.id, `${r.nama} (${r.bank})`])]
      .map(([v, l]) => `<option value="${esc(v)}" ${v === sekarang ? 'selected' : ''}>${esc(l)}</option>`).join('');
    confirmDelete(`<b>Ganti sumber dana</b><br><small style="color:var(--text-muted)">${esc(k.tgl)} · ${esc(getKategoriLabel(k.kategori))} · ${rupiah(k.jumlah)}${k.supplierId ? ' · ' + esc(supplierName(k.supplierId)) : ''}<br>Sekarang: ${esc(labelVia(k))}</small>
      <div style="margin-top:10px"><select id="ganti-sumber-sel" style="width:100%;padding:9px;border-radius:8px;border:1.5px solid #e5e7eb;font:inherit">${opsi}</select></div>`, async () => {
      const v = document.getElementById('ganti-sumber-sel')?.value;
      if (!v || v === sekarang) return;
      const viaBaru = v === 'tunai' ? 'tunai' : (k.via === 'qris' ? 'qris' : 'transfer');
      try {
        await updateDoc(doc(db, 'lk_kasir', k.id), {
          via: viaBaru, rekeningId: v === 'tunai' ? null : v,
          sumberDiubahDari: labelVia(k), sumberDiubahOleh: currentUserData?.nama || currentUser?.email || '', sumberDiubahAt: serverTimestamp(),
        });
        toast(`Sumber dana diganti ke ${v === 'tunai' ? 'Tunai' : rekeningName(v)}`);
      } catch (err) { toast('Gagal: ' + err.message, 'error'); }
    }, 'Simpan');
    return;
  }
  const pgjOwnerId = e.target.closest?.('[data-edit-pgj-owner]')?.dataset.editPgjOwner;
  if (pgjOwnerId) { const p = pengajuanData.find(x => x.id === pgjOwnerId); if (p) bukaEditPgjOwner(p); return; }
  if (isKasirLihatSaja()) return;
  const editId = e.target.dataset.editKas;
  if (editId) {
    const k = kasirData.find(x => x.id === editId);
    if (!k || !canModify(k) || isKasOtomatis(k)) return;
    editingKasId = editId;
    document.getElementById('kas-tgl').value   = k.tgl || today();
    document.getElementById('kas-jenis').value = k.jenis || 'pemasukan';
    populateKategoriSelect();
    document.getElementById('kas-kategori').value = k.kategori || '';
    document.getElementById('kas-supplier-wrap').style.display = k.kategori === 'bayar-supplier' ? '' : 'none';
    document.getElementById('kas-piutang-wrap').style.display  = 'none';
    document.getElementById('kas-supplier').value = k.supplierId || '';
    document.getElementById('kas-jumlah').value   = formatRibuan(k.jumlah);
    document.getElementById('kas-via').value      = ['transfer', 'qris'].includes(k.via) ? k.via : 'tunai';
    document.getElementById('kas-rekening-wrap').style.display = isTunai(k) ? 'none' : '';
    document.getElementById('kas-rekening').value = k.rekeningId || '';
    document.getElementById('kas-ket').value      = k.ket || '';
    setEl('kas-form-title', 'Edit Transaksi');
    document.getElementById('btn-simpan-kas').textContent = 'Update Transaksi';
    document.getElementById('btn-antri-kas').style.display = 'none';
    document.getElementById('btn-batal-kas')?.style.setProperty('display', '');
    document.getElementById('form-kasir-wrap').scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }

  const id = e.target.dataset.delKas;
  if (!id) return;
  const k = kasirData.find(x => x.id === id);
  const dariPiutang = !!k?.sumberPiutangBayarId;
  confirmDelete(dariPiutang
    ? 'Hapus transaksi ini?<br><small style="color:var(--text-muted)">Catatan cicilan/ambil di halaman Piutang ikut terhapus.</small>'
    : 'Hapus transaksi ini?', async () => {
    try {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'lk_kasir', id));
      if (dariPiutang) {
        batch.delete(doc(db, 'lk_piutang_bayar', k.sumberPiutangBayarId));
        // Cicilan dihapus → piutang yang tadinya lunas bisa aktif lagi
        if (piutangData.find(p => p.id === k.sumberPiutangId)?.status === 'lunas') {
          batch.update(doc(db, 'lk_piutang', k.sumberPiutangId), { status: 'aktif' });
        }
      }
      await batch.commit();
      toast('Transaksi dihapus');
    } catch (err) {
      toast('Gagal menghapus: ' + err.message, 'error');
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// LAPORAN page
// ═══════════════════════════════════════════════════════════════════════════════
let laporanMode = 'bulanan';

function setLaporanMode(mode) {
  laporanMode = mode;
  document.getElementById('btn-mode-bulanan').classList.toggle('active', mode === 'bulanan');
  document.getElementById('btn-mode-tahunan').classList.toggle('active', mode === 'tahunan');
  document.getElementById('filter-laporan-bulanan').style.display = mode === 'bulanan' ? 'flex' : 'none';
  document.getElementById('filter-laporan-tahunan').style.display = mode === 'tahunan' ? 'flex' : 'none';
  if (mode === 'tahunan') populateLaporanTahunSelect();
  document.getElementById('laporan-output').innerHTML = '<p class="empty-note">Pilih periode dan klik "Tampilkan Laporan"</p>';
}

function populateLaporanTahunSelect() {
  const sel = document.getElementById('filter-laporan-tahun');
  const currentYear = new Date().getFullYear();
  const years = new Set([String(currentYear)]);
  kasirData.forEach(k => { if (k.tgl) years.add(String(k.tgl).slice(0, 4)); });
  pembelian.forEach(p => { if (p.tgl) years.add(String(p.tgl).slice(0, 4)); });
  const sorted = [...years].sort((a, b) => b.localeCompare(a));
  const prev = sel.value;
  sel.innerHTML = sorted.map(y => `<option value="${y}">${y}</option>`).join('');
  if (prev && sorted.includes(prev)) sel.value = prev;
}

function renderLaporan() {
  const output = document.getElementById('laporan-output');
  if (laporanMode === 'tahunan') { renderLaporanTahunan(output); return; }

  const bulan  = document.getElementById('filter-laporan-bulan').value;
  if (!bulan) { output.innerHTML = '<p class="empty-note">Pilih bulan dan klik "Tampilkan Laporan"</p>'; return; }

  const beliBulan  = pembelianAktif().filter(p => monthOf(p.tgl) === bulan);
  const kasirBulan = kasirData.filter(k => monthOf(k.tgl) === bulan);

  const totalBeli     = beliBulan.reduce((a, p) => a + Number(p.total || 0), 0);
  const totalMasuk    = kasirBulan.filter(k => k.jenis === 'pemasukan').reduce((a, k) => a + Number(k.jumlah || 0), 0);
  const keluarSemua   = kasirBulan.filter(k => k.jenis === 'pengeluaran');
  const keluarBisnis  = keluarSemua.filter(k => !isKategoriNonBisnis(k.kategori));
  const keluarNonBisnis = keluarSemua.filter(k => isKategoriNonBisnis(k.kategori));
  const totalKeluar         = keluarSemua.reduce((a, k) => a + Number(k.jumlah || 0), 0);
  const totalKeluarBisnis   = keluarBisnis.reduce((a, k) => a + Number(k.jumlah || 0), 0);
  const totalKeluarNonBisnis= keluarNonBisnis.reduce((a, k) => a + Number(k.jumlah || 0), 0);
  const totalBayarSup = kasirBulan.filter(k => k.kategori === 'bayar-supplier').reduce((a, k) => a + Number(k.jumlah || 0), 0);

  // Pemasukan & pengeluaran per kategori
  const masukKat = {};
  kasirBulan.filter(k => k.jenis === 'pemasukan').forEach(k => { masukKat[k.kategori] = (masukKat[k.kategori] || 0) + Number(k.jumlah || 0); });
  const keluarBisnisKat = {};
  keluarBisnis.forEach(k => { keluarBisnisKat[k.kategori] = (keluarBisnisKat[k.kategori] || 0) + Number(k.jumlah || 0); });
  const keluarNonBisnisKat = {};
  keluarNonBisnis.forEach(k => { keluarNonBisnisKat[k.kategori] = (keluarNonBisnisKat[k.kategori] || 0) + Number(k.jumlah || 0); });

  // Hutang kumulatif per supplier s/d bulan ini
  const allBeliUntil  = pembelianAktif().filter(p => monthOf(p.tgl) <= bulan);
  const allBayarUntil = kasirData.filter(k => k.kategori === 'bayar-supplier' && monthOf(k.tgl) <= bulan);
  const hutangRows = suppliers.map(s => {
    const beli  = allBeliUntil.filter(p => p.supplierId === s.id).reduce((a, p) => a + Number(p.total || 0), 0);
    const bayar = allBayarUntil.filter(k => k.supplierId === s.id).reduce((a, k) => a + Number(k.jumlah || 0), 0);
    return { nama: s.nama, asal: s.asal, beli, bayar, hutang: Math.max(0, beli - bayar) };
  });

  const [y, m]    = bulan.split('-');
  const namaBulan = new Date(Number(y), Number(m) - 1).toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });

  let html = `<h2 style="margin-bottom:20px;font-size:17px;font-weight:700">Laporan Keuangan — ${namaBulan}</h2>`;
  html += `<div class="laporan-section" id="rekap-harian"></div>`;

  // 1. Arus Kas
  html += `<div class="laporan-section"><h3>1. Arus Kas</h3>`;
  html += `<div class="laporan-row"><span><strong>Pemasukan</strong></span></div>`;
  if (Object.keys(masukKat).length) {
    Object.entries(masukKat).forEach(([kat, val]) => {
      html += `<div class="laporan-row" style="padding-left:16px"><span>${esc(getKategoriLabel(kat))}</span><span class="text-green">${rupiah(val)}</span></div>`;
    });
  } else {
    html += `<div class="laporan-row" style="padding-left:16px"><span>Tidak ada pemasukan</span><span>Rp 0</span></div>`;
  }
  html += `<div class="laporan-row"><span><em>Total Pemasukan</em></span><span class="text-green"><strong>${rupiah(totalMasuk)}</strong></span></div>`;
  html += `<div class="laporan-row"><span><strong>Pengeluaran Bisnis</strong></span></div>`;
  if (Object.keys(keluarBisnisKat).length) {
    Object.entries(keluarBisnisKat).forEach(([kat, val]) => {
      html += `<div class="laporan-row" style="padding-left:16px"><span>${esc(getKategoriLabel(kat))}</span><span class="text-red">${rupiah(val)}</span></div>`;
    });
  } else {
    html += `<div class="laporan-row" style="padding-left:16px"><span>Tidak ada pengeluaran bisnis</span><span>Rp 0</span></div>`;
  }
  html += `<div class="laporan-row"><span><em>Total Pengeluaran Bisnis</em></span><span class="text-red"><strong>${rupiah(totalKeluarBisnis)}</strong></span></div>`;
  html += `<div class="laporan-row" style="margin-top:8px"><span><strong>Pengeluaran Non-Bisnis</strong></span></div>`;
  if (Object.keys(keluarNonBisnisKat).length) {
    Object.entries(keluarNonBisnisKat).forEach(([kat, val]) => {
      html += `<div class="laporan-row" style="padding-left:16px;background:#fffbeb"><span>👤 ${esc(getKategoriLabel(kat))}</span><span class="text-amber">${rupiah(val)}</span></div>`;
    });
  } else {
    html += `<div class="laporan-row" style="padding-left:16px"><span>Tidak ada pengeluaran non-bisnis</span><span>Rp 0</span></div>`;
  }
  html += `<div class="laporan-row"><span><em>Total Non-Bisnis</em></span><span class="text-amber"><strong>${rupiah(totalKeluarNonBisnis)}</strong></span></div>`;
  html += `<div class="laporan-row" style="border-top:1px dashed #d1d5db;margin-top:4px;padding-top:8px"><span><em>Total Semua Pengeluaran</em></span><span class="text-red"><strong>${rupiah(totalKeluar)}</strong></span></div>`;
  const saldoBulan       = totalMasuk - totalKeluar;
  const saldoBisnisOnly  = totalMasuk - totalKeluarBisnis;
  html += `<div class="laporan-total"><span>Saldo Bersih (semua)</span><span class="${saldoBulan >= 0 ? 'text-green' : 'text-red'}">${rupiah(saldoBulan)}</span></div>`;
  html += `<div class="laporan-row text-muted-sm" style="padding:4px 8px;font-size:12px">💡 Saldo bisnis murni (tanpa non-bisnis): <strong class="${saldoBisnisOnly >= 0 ? 'text-green' : 'text-red'}">${rupiah(saldoBisnisOnly)}</strong></div>`;
  html += `</div>`;

  // 2. Pembelian Barang
  html += `<div class="laporan-section"><h3>2. Pembelian Barang Bulan Ini</h3>`;
  if (beliBulan.length) {
    [...beliBulan].sort((a, b) => String(b.tgl).localeCompare(String(a.tgl))).forEach(p => {
      html += `<div class="laporan-row"><span>${esc(p.tgl)} — ${esc(supplierName(p.supplierId))} — ${esc(p.jenis)}${p.qty ? ` (${esc(p.qty)} pcs)` : ''}</span><span>${rupiah(p.total)}</span></div>`;
    });
  } else {
    html += `<div class="laporan-row"><span>Tidak ada pembelian</span><span>Rp 0</span></div>`;
  }
  html += `<div class="laporan-total"><span>Total Pembelian</span><span>${rupiah(totalBeli)}</span></div>`;
  html += `</div>`;

  // 3. Posisi Hutang Kumulatif
  html += `<div class="laporan-section"><h3>3. Posisi Hutang Supplier (s/d ${namaBulan})</h3>`;
  if (hutangRows.length) {
    hutangRows.forEach(r => {
      html += `<div class="laporan-row">
        <span>${esc(r.nama)} (${esc(r.asal)})</span>
        <span>Beli: ${rupiah(r.beli)} | Bayar: ${rupiah(r.bayar)} | <strong class="${r.hutang > 0 ? 'text-red' : 'text-green'}">Hutang: ${rupiah(r.hutang)}</strong></span>
      </div>`;
    });
    const totalHutang = hutangRows.reduce((a, r) => a + r.hutang, 0);
    html += `<div class="laporan-total"><span>Total Hutang</span><span class="${totalHutang > 0 ? 'text-red' : 'text-green'}">${rupiah(totalHutang)}</span></div>`;
  } else {
    html += `<div class="laporan-row"><span>Belum ada supplier</span><span>-</span></div>`;
  }
  html += `</div>`;

  // 4. Pembayaran ke Supplier bulan ini
  html += `<div class="laporan-section"><h3>4. Pembayaran ke Supplier Bulan Ini</h3>`;
  const bayarBulan = kasirBulan.filter(k => k.kategori === 'bayar-supplier');
  if (bayarBulan.length) {
    bayarBulan.forEach(k => {
      html += `<div class="laporan-row"><span>${esc(k.tgl)} — ${esc(supplierName(k.supplierId))}</span><span>${rupiah(k.jumlah)}</span></div>`;
    });
  } else {
    html += `<div class="laporan-row"><span>Tidak ada pembayaran</span><span>Rp 0</span></div>`;
  }
  html += `<div class="laporan-total"><span>Total Bayar Supplier</span><span>${rupiah(totalBayarSup)}</span></div>`;
  html += `</div>`;

  // 5. Piutang
  const piutangBulan     = piutangData.filter(p => monthOf(p.tgl) === bulan);
  const bayarPiuBulan    = piutangBayar.filter(b => b.type !== 'ambil' && monthOf(b.tgl) === bulan);
  const totalPiuBaru     = piutangBulan.reduce((a, p) => a + Number(p.jumlah || 0), 0);
  const totalBayarPiu    = bayarPiuBulan.reduce((a, b) => a + Number(b.jumlah || 0), 0);
  const piutangAktif     = piutangData.filter(p => {
    const { dibayar, diambil } = piutangStats(p.id);
    return dibayar < (Number(p.jumlah || 0) + diambil);
  });
  const totalPiuAktif    = piutangAktif.reduce((a, p) => {
    const { dibayar, diambil } = piutangStats(p.id);
    return a + Math.max(0, Number(p.jumlah || 0) + diambil - dibayar);
  }, 0);
  html += `<div class="laporan-section"><h3>5. Piutang (s/d ${namaBulan})</h3>`;
  html += `<div class="laporan-row"><span>Piutang baru bulan ini</span><span>${rupiah(totalPiuBaru)}</span></div>`;
  html += `<div class="laporan-row"><span>Pembayaran diterima bulan ini</span><span class="text-green">${rupiah(totalBayarPiu)}</span></div>`;
  if (piutangAktif.length) {
    html += `<div class="laporan-row" style="margin-top:4px"><span><strong>Piutang Masih Aktif</strong></span></div>`;
    piutangAktif.forEach(p => {
      const { dibayar, diambil } = piutangStats(p.id);
      const sisa = Math.max(0, Number(p.jumlah || 0) + diambil - dibayar);
      html += `<div class="laporan-row" style="padding-left:16px"><span>${esc(p.nama)}</span><span class="text-red">${rupiah(sisa)}</span></div>`;
    });
  }
  html += `<div class="laporan-total"><span>Total Piutang Belum Lunas</span><span class="text-red">${rupiah(totalPiuAktif)}</span></div>`;
  html += `</div>`;

  output.innerHTML = html;
  renderRekapHarian(bulan);
}

// ═══════════════════════════════════════════════════════════════════════════════
// Rekap Harian — ringkasan kas per tanggal dalam satu bulan (hanya tampilan)
// ═══════════════════════════════════════════════════════════════════════════════
let rekapHanyaPenjualan = false;
const rekapTerbuka = new Set();   // tanggal yang rinciannya sedang dibuka

// Tanggal lokal (WITA), bukan UTC seperti today()
const tglLokal = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const isTunai = k => !k.via || k.via === 'tunai';
const isQris  = k => k.via === 'qris';
const labelVia = k => k.via === 'laci' ? 'Laci Kasir' : isTunai(k) ? 'Tunai' : (isQris(k) ? 'QRIS · ' : '') + rekeningName(k.rekeningId);
// Uang laci kasir (dari Tutup Kasir) dihitung sebagai tunai di Rekap Harian
const isTunaiAtauLaci = k => isTunai(k) || k.via === 'laci';

function hitungRekapHarian(bulan) {
  const [y, m] = bulan.split('-').map(Number);
  const hariIni = tglLokal();
  const jumlahHari = new Date(y, m, 0).getDate();

  let trxBulan = kasirData.filter(k => monthOf(k.tgl) === bulan);
  if (rekapHanyaPenjualan) trxBulan = trxBulan.filter(k => k.jenis === 'pemasukan' && k.kategori === 'penjualan');

  const hari = [];
  let akumulasi = 0;
  for (let d = 1; d <= jumlahHari; d++) {
    const tgl = `${bulan}-${String(d).padStart(2, '0')}`;
    if (tgl > hariIni) break;   // jangan tampilkan hari yang belum terjadi
    const trx = trxBulan.filter(k => k.tgl === tgl);
    const masuk = trx.filter(k => k.jenis === 'pemasukan');
    const masukTunai    = masuk.filter(isTunaiAtauLaci).reduce((a, k) => a + Number(k.jumlah || 0), 0);
    const masukTransfer = masuk.filter(k => !isTunaiAtauLaci(k) && !isQris(k)).reduce((a, k) => a + Number(k.jumlah || 0), 0);
    const masukQris     = masuk.filter(isQris).reduce((a, k) => a + Number(k.jumlah || 0), 0);
    const keluar = trx.filter(k => k.jenis === 'pengeluaran').reduce((a, k) => a + Number(k.jumlah || 0), 0);
    const totalMasuk = masukTunai + masukTransfer + masukQris;
    const bersih = totalMasuk - keluar;
    akumulasi += bersih;
    hari.push({ tgl, d, trx, masukTunai, masukTransfer, masukQris, totalMasuk, keluar, bersih, akumulasi });
  }

  const sum = key => hari.reduce((a, h) => a + h[key], 0);
  const total = {
    masukTunai: sum('masukTunai'), masukTransfer: sum('masukTransfer'), masukQris: sum('masukQris'),
    totalMasuk: sum('totalMasuk'), keluar: sum('keluar'), bersih: sum('bersih'),
  };
  const hariAda = hari.filter(h => h.trx.length);
  const tertinggi = hari.reduce((best, h) => (!best || h.totalMasuk > best.totalMasuk ? h : best), null);
  return {
    y, m, hari, total, trxBulan,
    rataRata: hari.length ? Math.round(total.totalMasuk / hari.length) : 0,
    hariKosong: hari.length - hariAda.length,
    tertinggi: tertinggi && tertinggi.totalMasuk > 0 ? tertinggi : null,
  };
}

function labelTanggal(y, m, d, opts = { weekday: 'short', day: 'numeric', month: 'short' }) {
  return new Date(y, m - 1, d).toLocaleDateString('id-ID', opts);
}

function renderRekapHarian(bulan) {
  const wrap = document.getElementById('rekap-harian');
  if (!wrap) return;
  const r = hitungRekapHarian(bulan);
  const jual = rekapHanyaPenjualan;
  const angka = (n, cls = '') => n ? `<span class="${cls}">${rupiah(n)}</span>` : '<span class="rekap-nol">–</span>';
  const bertanda = n => n === 0 ? '<span class="rekap-nol">–</span>'
    : `<span class="${n > 0 ? 'text-green' : 'text-red'}">${n > 0 ? '+' : '−'}${rupiah(Math.abs(n))}</span>`;
  const kolom = jual ? 7 : 9;

  let html = `
    <div class="rekap-head">
      <h3>Rekap Harian</h3>
      <div class="rekap-actions">
        <div class="toggle-group">
          <button type="button" class="toggle-btn ${jual ? '' : 'active'}" data-rekap-mode="semua">Semua Kas</button>
          <button type="button" class="toggle-btn ${jual ? 'active' : ''}" data-rekap-mode="penjualan">Hanya Penjualan</button>
        </div>
        <button type="button" class="btn-outline" id="btn-rekap-export">⬇️ Export Excel</button>
      </div>
    </div>`;

  if (!r.hari.length) {
    wrap.innerHTML = html + '<p class="empty-note">Bulan ini belum dimulai.</p>';
    pasangEventRekap(wrap, bulan);
    return;
  }

  html += `
    <div class="rekap-ringkas">
      <div><span>${jual ? 'Total penjualan' : 'Total pemasukan'}</span><strong class="text-green">${rupiah(r.total.totalMasuk)}</strong></div>
      <div><span>Rata-rata per hari</span><strong>${rupiah(r.rataRata)}</strong></div>
      <div><span>Hari tertinggi</span><strong>${r.tertinggi ? `${labelTanggal(r.y, r.m, r.tertinggi.d, { day: 'numeric', month: 'short' })} · ${rupiah(r.tertinggi.totalMasuk)}` : '–'}</strong></div>
      <div><span>Hari tanpa transaksi</span><strong class="${r.hariKosong ? 'text-amber' : ''}">${r.hariKosong} hari</strong></div>
    </div>
    <div class="table-wrap">
      <table class="rekap-tbl">
        <thead><tr>
          <th>Tanggal</th>
          <th class="num">Tunai</th>
          <th class="num">Transfer</th>
          <th class="num">QRIS</th>
          <th class="num">${jual ? 'Total Penjualan' : 'Total Masuk'}</th>
          ${jual ? '' : '<th class="num">Keluar</th><th class="num">Bersih</th>'}
          <th class="num">Akumulasi</th>
          <th></th>
        </tr></thead>
        <tbody>`;

  r.hari.forEach(h => {
    const ada = h.trx.length > 0;
    const buka = ada && rekapTerbuka.has(h.tgl);
    const minggu = new Date(r.y, r.m - 1, h.d).getDay() === 0;
    html += `
      <tr class="rekap-row ${ada ? 'rekap-klik' : 'rekap-kosong'} ${minggu ? 'rekap-minggu' : ''}" ${ada ? `data-rekap-tgl="${h.tgl}"` : ''}>
        <td>${esc(labelTanggal(r.y, r.m, h.d))}</td>
        <td class="num">${angka(h.masukTunai)}</td>
        <td class="num">${angka(h.masukTransfer)}</td>
        <td class="num">${angka(h.masukQris)}</td>
        <td class="num"><strong>${angka(h.totalMasuk, 'text-green')}</strong></td>
        ${jual ? '' : `<td class="num">${angka(h.keluar, 'text-red')}</td><td class="num">${bertanda(h.bersih)}</td>`}
        <td class="num rekap-akum">${rupiah(h.akumulasi)}</td>
        <td class="rekap-chev">${ada ? `<span class="${buka ? 'buka' : ''}">▸</span>` : ''}</td>
      </tr>`;
    if (buka) {
      const rincian = [...h.trx].sort((a, b) =>
        (a.jenis === b.jenis ? 0 : a.jenis === 'pemasukan' ? -1 : 1) || Number(b.jumlah || 0) - Number(a.jumlah || 0));
      html += `<tr class="rekap-detail"><td colspan="${kolom}"><div class="rekap-detail-list">` +
        rincian.map(k => `
          <div class="rekap-detail-item">
            <span class="badge ${k.jenis === 'pemasukan' ? 'badge-pemasukan' : 'badge-pengeluaran'}">${k.jenis === 'pemasukan' ? 'Masuk' : 'Keluar'}</span>
            <span class="rekap-detail-kat">${esc(getKategoriLabel(k.kategori))}</span>
            <span class="badge ${isTunaiAtauLaci(k) ? 'badge-tunai' : 'badge-transfer'}">${esc(labelVia(k))}</span>
            <span class="rekap-detail-ket">${esc(k.ket || '')}${k.inputByNama ? ` <em>· ${esc(nm(k.inputByNama))}</em>` : ''}</span>
            <strong class="${k.jenis === 'pemasukan' ? 'text-green' : 'text-red'}">${rupiah(k.jumlah)}</strong>
          </div>`).join('') +
        `</div></td></tr>`;
    }
  });

  html += `
        </tbody>
        <tfoot><tr>
          <td class="tfoot-label" style="text-align:left">Total ${esc(labelTanggal(r.y, r.m, 1, { month: 'short' }))}</td>
          <td class="tfoot-value num">${rupiah(r.total.masukTunai)}</td>
          <td class="tfoot-value num">${rupiah(r.total.masukTransfer)}</td>
          <td class="tfoot-value num">${rupiah(r.total.masukQris)}</td>
          <td class="tfoot-value num text-green">${rupiah(r.total.totalMasuk)}</td>
          ${jual ? '' : `<td class="tfoot-value num text-red">${rupiah(r.total.keluar)}</td><td class="tfoot-value num">${bertanda(r.total.bersih)}</td>`}
          <td class="tfoot-value"></td><td class="tfoot-value"></td>
        </tr></tfoot>
      </table>
    </div>
    <p class="rekap-catatan">Ketuk tanggal untuk melihat rincian. Akumulasi = jumlah bersih sejak tanggal 1 bulan ini (bukan saldo kas keseluruhan).${jual ? '' : ' Pengeluaran termasuk non-bisnis.'}</p>`;

  wrap.innerHTML = html;
  pasangEventRekap(wrap, bulan);
}

function pasangEventRekap(wrap, bulan) {
  wrap.onclick = e => {
    const mode = e.target.closest('[data-rekap-mode]')?.dataset.rekapMode;
    if (mode) {
      rekapHanyaPenjualan = mode === 'penjualan';
      renderRekapHarian(bulan);
      return;
    }
    if (e.target.closest('#btn-rekap-export')) {
      exportRekapHarian(bulan);
      return;
    }
    const tgl = e.target.closest('[data-rekap-tgl]')?.dataset.rekapTgl;
    if (tgl) {
      if (rekapTerbuka.has(tgl)) rekapTerbuka.delete(tgl); else rekapTerbuka.add(tgl);
      renderRekapHarian(bulan);
    }
  };
}

function exportRekapHarian(bulan) {
  if (typeof XLSX === 'undefined') { toast('Library Excel belum termuat, coba muat ulang halaman', 'error'); return; }
  const r = hitungRekapHarian(bulan);
  const jual = rekapHanyaPenjualan;
  const kolomTotal = jual ? 'Total Penjualan' : 'Total Masuk';
  const wb = XLSX.utils.book_new();

  const rows = r.hari.map(h => {
    const row = {
      Tanggal: labelTanggal(r.y, r.m, h.d, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
      Tunai: h.masukTunai,
      Transfer: h.masukTransfer,
      QRIS: h.masukQris,
      [kolomTotal]: h.totalMasuk,
    };
    if (!jual) { row.Keluar = h.keluar; row.Bersih = h.bersih; }
    row.Akumulasi = h.akumulasi;
    row['Jumlah Transaksi'] = h.trx.length;
    return row;
  });
  const totalRow = { Tanggal: 'TOTAL', Tunai: r.total.masukTunai, Transfer: r.total.masukTransfer, QRIS: r.total.masukQris, [kolomTotal]: r.total.totalMasuk };
  if (!jual) { totalRow.Keluar = r.total.keluar; totalRow.Bersih = r.total.bersih; }
  rows.push({}, totalRow, { Tanggal: 'Rata-rata per hari', [kolomTotal]: r.rataRata });
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Rekap Harian');

  const rincian = [...r.trxBulan].sort((a, b) => String(a.tgl).localeCompare(String(b.tgl))).map(k => ({
    Tanggal: k.tgl,
    Jenis: k.jenis === 'pemasukan' ? 'Pemasukan' : 'Pengeluaran',
    Kategori: getKategoriLabel(k.kategori),
    Via: labelVia(k),
    Jumlah: Number(k.jumlah || 0),
    Keterangan: k.ket || '',
    'Diinput Oleh': k.inputByNama || '',
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rincian), 'Rincian Transaksi');

  XLSX.writeFile(wb, `Rekap_Harian_${bulan}${jual ? '_penjualan' : ''}.xlsx`);
}

function renderLaporanTahunan(output) {
  const tahun = document.getElementById('filter-laporan-tahun').value;
  if (!tahun) { output.innerHTML = '<p class="empty-note">Pilih tahun dan klik "Tampilkan Laporan"</p>'; return; }

  const beliTahun  = pembelianAktif().filter(p => String(p.tgl || '').startsWith(tahun + '-'));
  const kasirTahun = kasirData.filter(k => String(k.tgl || '').startsWith(tahun + '-'));

  const totalBeli            = beliTahun.reduce((a, p) => a + Number(p.total || 0), 0);
  const totalMasuk           = kasirTahun.filter(k => k.jenis === 'pemasukan').reduce((a, k) => a + Number(k.jumlah || 0), 0);
  const keluarSemua          = kasirTahun.filter(k => k.jenis === 'pengeluaran');
  const keluarBisnis         = keluarSemua.filter(k => !isKategoriNonBisnis(k.kategori));
  const keluarNonBisnis      = keluarSemua.filter(k => isKategoriNonBisnis(k.kategori));
  const totalKeluar          = keluarSemua.reduce((a, k) => a + Number(k.jumlah || 0), 0);
  const totalKeluarBisnis    = keluarBisnis.reduce((a, k) => a + Number(k.jumlah || 0), 0);
  const totalKeluarNonBisnis = keluarNonBisnis.reduce((a, k) => a + Number(k.jumlah || 0), 0);
  const saldoBersih          = totalMasuk - totalKeluar;

  const keluarBisnisKat = {};
  keluarBisnis.forEach(k => { keluarBisnisKat[k.kategori] = (keluarBisnisKat[k.kategori] || 0) + Number(k.jumlah || 0); });
  const keluarNonBisnisKat = {};
  keluarNonBisnis.forEach(k => { keluarNonBisnisKat[k.kategori] = (keluarNonBisnisKat[k.kategori] || 0) + Number(k.jumlah || 0); });

  const MONTHS     = ['01','02','03','04','05','06','07','08','09','10','11','12'];
  const MONTH_NAMES = ['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'];

  const monthlyData = MONTHS.map((m, i) => {
    const key    = `${tahun}-${m}`;
    const kasirM = kasirTahun.filter(k => monthOf(k.tgl) === key);
    const masuk  = kasirM.filter(k => k.jenis === 'pemasukan').reduce((a, k) => a + Number(k.jumlah || 0), 0);
    const keluarB  = kasirM.filter(k => k.jenis === 'pengeluaran' && !isKategoriNonBisnis(k.kategori)).reduce((a, k) => a + Number(k.jumlah || 0), 0);
    const keluarNB = kasirM.filter(k => k.jenis === 'pengeluaran' && isKategoriNonBisnis(k.kategori)).reduce((a, k) => a + Number(k.jumlah || 0), 0);
    const beli   = beliTahun.filter(p => monthOf(p.tgl) === key).reduce((a, p) => a + Number(p.total || 0), 0);
    return { name: MONTH_NAMES[i], masuk, keluarB, keluarNB, keluar: keluarB + keluarNB, beli, saldo: masuk - (keluarB + keluarNB) };
  });

  const endOfYear    = `${tahun}-12`;
  const allBeliUntil  = pembelianAktif().filter(p => monthOf(p.tgl) <= endOfYear);
  const allBayarUntil = kasirData.filter(k => k.kategori === 'bayar-supplier' && monthOf(k.tgl) <= endOfYear);
  const hutangRows = suppliers.map(s => {
    const beli  = allBeliUntil.filter(p => p.supplierId === s.id).reduce((a, p) => a + Number(p.total || 0), 0);
    const bayar = allBayarUntil.filter(k => k.supplierId === s.id).reduce((a, k) => a + Number(k.jumlah || 0), 0);
    return { nama: s.nama, asal: s.asal, beli, bayar, hutang: Math.max(0, beli - bayar) };
  });

  let html = `<h2 style="margin-bottom:20px;font-size:17px;font-weight:700">Laporan Keuangan Tahunan — ${tahun}</h2>`;

  // 1. Ringkasan Tahunan
  html += `<div class="laporan-section"><h3>1. Ringkasan Tahunan ${tahun}</h3>`;
  html += `<div class="laporan-row"><span>Total Pemasukan</span><span class="text-green"><strong>${rupiah(totalMasuk)}</strong></span></div>`;
  html += `<div class="laporan-row"><span>Total Pengeluaran Bisnis</span><span class="text-red"><strong>${rupiah(totalKeluarBisnis)}</strong></span></div>`;
  html += `<div class="laporan-row"><span>Total Pengeluaran Non-Bisnis</span><span class="text-amber"><strong>${rupiah(totalKeluarNonBisnis)}</strong></span></div>`;
  html += `<div class="laporan-row"><span>Total Pembelian Barang</span><span><strong>${rupiah(totalBeli)}</strong></span></div>`;
  html += `<div class="laporan-total"><span>Saldo Bersih</span><span class="${saldoBersih >= 0 ? 'text-green' : 'text-red'}">${rupiah(saldoBersih)}</span></div>`;
  html += `</div>`;

  // 2. Total Pengeluaran per Kategori
  html += `<div class="laporan-section"><h3>2. Total Pengeluaran per Kategori</h3>`;
  html += `<div class="laporan-row"><span><strong>Pengeluaran Bisnis</strong></span></div>`;
  if (Object.keys(keluarBisnisKat).length) {
    Object.entries(keluarBisnisKat).sort((a, b) => b[1] - a[1]).forEach(([kat, val]) => {
      const pct = totalKeluarBisnis > 0 ? ((val / totalKeluarBisnis) * 100).toFixed(1) : '0.0';
      html += `<div class="laporan-row" style="padding-left:16px"><span>${esc(getKategoriLabel(kat))}</span><span class="text-red">${rupiah(val)} <small style="color:#9ca3af">(${pct}%)</small></span></div>`;
    });
  } else {
    html += `<div class="laporan-row" style="padding-left:16px"><span>Tidak ada pengeluaran bisnis</span><span>Rp 0</span></div>`;
  }
  html += `<div class="laporan-row"><span><em>Total Bisnis</em></span><span class="text-red"><strong>${rupiah(totalKeluarBisnis)}</strong></span></div>`;
  if (Object.keys(keluarNonBisnisKat).length) {
    html += `<div class="laporan-row" style="margin-top:8px"><span><strong>Pengeluaran Non-Bisnis</strong></span></div>`;
    Object.entries(keluarNonBisnisKat).sort((a, b) => b[1] - a[1]).forEach(([kat, val]) => {
      html += `<div class="laporan-row" style="padding-left:16px;background:#fffbeb"><span>👤 ${esc(getKategoriLabel(kat))}</span><span class="text-amber">${rupiah(val)}</span></div>`;
    });
    html += `<div class="laporan-row"><span><em>Total Non-Bisnis</em></span><span class="text-amber"><strong>${rupiah(totalKeluarNonBisnis)}</strong></span></div>`;
  }
  html += `</div>`;

  // 3. Rekap per Bulan
  html += `<div class="laporan-section"><h3>3. Rekap per Bulan</h3>`;
  html += `<div style="overflow-x:auto"><table class="tbl" style="width:100%;font-size:13px"><thead><tr>
    <th>Bulan</th><th>Pemasukan</th><th>Keluar Bisnis</th><th>Keluar Non-Bisnis</th><th>Pembelian</th><th>Saldo</th>
  </tr></thead><tbody>`;
  let hasAny = false;
  monthlyData.forEach(md => {
    if (md.masuk === 0 && md.keluar === 0 && md.beli === 0) return;
    hasAny = true;
    html += `<tr>
      <td>${md.name}</td>
      <td class="text-green">${rupiah(md.masuk)}</td>
      <td class="text-red">${rupiah(md.keluarB)}</td>
      <td class="text-amber">${rupiah(md.keluarNB)}</td>
      <td>${rupiah(md.beli)}</td>
      <td class="${md.saldo >= 0 ? 'text-green' : 'text-red'}"><strong>${rupiah(md.saldo)}</strong></td>
    </tr>`;
  });
  if (!hasAny) {
    html += `<tr><td colspan="6" style="text-align:center;color:#9ca3af">Tidak ada data di tahun ${tahun}</td></tr>`;
  }
  html += `<tr style="font-weight:700;border-top:2px solid #d1d5db">
    <td>TOTAL</td>
    <td class="text-green">${rupiah(totalMasuk)}</td>
    <td class="text-red">${rupiah(totalKeluarBisnis)}</td>
    <td class="text-amber">${rupiah(totalKeluarNonBisnis)}</td>
    <td>${rupiah(totalBeli)}</td>
    <td class="${saldoBersih >= 0 ? 'text-green' : 'text-red'}">${rupiah(saldoBersih)}</td>
  </tr></tbody></table></div></div>`;

  // 4. Posisi Hutang Supplier
  html += `<div class="laporan-section"><h3>4. Posisi Hutang Supplier (s/d Akhir ${tahun})</h3>`;
  if (hutangRows.length) {
    hutangRows.forEach(r => {
      html += `<div class="laporan-row"><span>${esc(r.nama)} (${esc(r.asal)})</span>
        <span>Beli: ${rupiah(r.beli)} | Bayar: ${rupiah(r.bayar)} | <strong class="${r.hutang > 0 ? 'text-red' : 'text-green'}">Hutang: ${rupiah(r.hutang)}</strong></span></div>`;
    });
    const totalHutang = hutangRows.reduce((a, r) => a + r.hutang, 0);
    html += `<div class="laporan-total"><span>Total Hutang</span><span class="${totalHutang > 0 ? 'text-red' : 'text-green'}">${rupiah(totalHutang)}</span></div>`;
  } else {
    html += `<div class="laporan-row"><span>Belum ada supplier</span><span>-</span></div>`;
  }
  html += `</div>`;

  // 5. Piutang Tahunan
  const piutangTahun  = piutangData.filter(p => String(p.tgl || '').startsWith(tahun + '-'));
  const totalPiuBaru  = piutangTahun.reduce((a, p) => a + Number(p.jumlah || 0), 0);
  const bayarPiuTahun = piutangBayar.filter(b => b.type !== 'ambil' && String(b.tgl || '').startsWith(tahun + '-'));
  const totalBayarPiu = bayarPiuTahun.reduce((a, b) => a + Number(b.jumlah || 0), 0);
  const piutangAktif  = piutangData.filter(p => {
    const { dibayar, diambil } = piutangStats(p.id);
    return dibayar < (Number(p.jumlah || 0) + diambil);
  });
  const totalPiuAktif = piutangAktif.reduce((a, p) => {
    const { dibayar, diambil } = piutangStats(p.id);
    return a + Math.max(0, Number(p.jumlah || 0) + diambil - dibayar);
  }, 0);
  html += `<div class="laporan-section"><h3>5. Piutang Tahun ${tahun}</h3>`;
  html += `<div class="laporan-row"><span>Piutang baru tahun ini</span><span>${rupiah(totalPiuBaru)}</span></div>`;
  html += `<div class="laporan-row"><span>Pembayaran diterima tahun ini</span><span class="text-green">${rupiah(totalBayarPiu)}</span></div>`;
  if (piutangAktif.length) {
    html += `<div class="laporan-row" style="margin-top:4px"><span><strong>Piutang Masih Aktif (semua)</strong></span></div>`;
    piutangAktif.forEach(p => {
      const { dibayar, diambil } = piutangStats(p.id);
      const sisa = Math.max(0, Number(p.jumlah || 0) + diambil - dibayar);
      html += `<div class="laporan-row" style="padding-left:16px"><span>${esc(p.nama)}</span><span class="text-red">${rupiah(sisa)}</span></div>`;
    });
  }
  html += `<div class="laporan-total"><span>Total Piutang Belum Lunas</span><span class="text-red">${rupiah(totalPiuAktif)}</span></div>`;
  html += `</div>`;

  output.innerHTML = html;
}

document.getElementById('btn-generate-laporan').addEventListener('click', renderLaporan);
document.getElementById('btn-mode-bulanan').addEventListener('click', () => setLaporanMode('bulanan'));
document.getElementById('btn-mode-tahunan').addEventListener('click', () => setLaporanMode('tahunan'));

// ═══════════════════════════════════════════════════════════════════════════════
// ADMIN — akses user Harmoni ke Laporan Keuangan
// Akun dibuat di portal Harmoni; di sini hanya atur apps.laporan_keuangan
// ═══════════════════════════════════════════════════════════════════════════════
// 'developer' (akses penuh) tidak bisa diberikan — hanya untuk akun Owner portal
const LK_ROLES = ['kasir', 'pengurus', 'pemilik'];

function renderUsers() {
  const tbody = document.getElementById('tbody-users');
  if (!tbody) return;
  if (!currentUserData?.isOwner) {
    tbody.innerHTML = `<tr><td colspan="5" class="empty-note">Hanya owner Harmoni yang bisa mengatur akses pengguna</td></tr>`;
    return;
  }
  if (!harmoniUsers.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="empty-note">Belum ada data pengguna</td></tr>`;
    return;
  }
  tbody.innerHTML = '';
  harmoniUsers.forEach(u => {
    const isOwner = u.role === 'owner';
    const lk      = u.apps?.laporan_keuangan || {};
    const akses   = isOwner || lk.akses === true;
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${esc(u.nama || '-')}</strong>${u.id === currentUser?.uid ? ' <em style="color:var(--text-muted);font-size:12px">(Anda)</em>' : ''}</td>
      <td>${esc(u.email || '-')}</td>
      <td>${u.aktif
        ? '<span class="badge badge-aktif">Aktif</span>'
        : '<span class="badge badge-nonaktif">Nonaktif</span>'}</td>
      <td>${isOwner
        ? '<span class="role-badge role-developer">owner</span>'
        : `<select data-lk-role="${esc(u.id)}" ${akses ? '' : 'disabled'}>
            ${LK_ROLES.map(r => `<option value="${r}" ${((lk.role === 'developer' ? 'pengurus' : lk.role) || 'kasir') === r ? 'selected' : ''}>${r}</option>`).join('')}
          </select>`}
        <label style="display:flex;align-items:center;gap:6px;margin-top:6px;font-size:12px;cursor:pointer">
          <input type="checkbox" data-lk-approver="${esc(u.id)}" ${lk.approver ? 'checked' : ''} ${akses ? '' : 'disabled'}>
          Approver pengajuan
        </label></td>
      <td>${isOwner
        ? '<em style="color:var(--text-muted);font-size:12px">Selalu punya akses</em>'
        : `<button class="btn-sm ${akses ? 'btn-sm-orange' : 'btn-sm-blue'}" data-lk-akses="${esc(u.id)}" data-akses="${akses}">
            ${akses ? 'Cabut Akses' : 'Beri Akses'}
          </button>`}</td>
    `;
    tbody.appendChild(tr);
  });
}

document.getElementById('tbody-users').addEventListener('change', async e => {
  const approverId = e.target.dataset.lkApprover;
  if (approverId && currentUserData?.isOwner) {
    const u = harmoniUsers.find(x => x.id === approverId);
    try {
      await updateDoc(doc(authDb, 'users', approverId), { 'apps.laporan_keuangan.approver': e.target.checked });
      toast(`${u?.nama || ''} ${e.target.checked ? 'kini approver' : 'bukan lagi approver'} pengajuan`);
    } catch (err) {
      toast('Gagal memperbarui: ' + err.message, 'error');
      renderUsers();
    }
    return;
  }
  const id = e.target.dataset.lkRole;
  if (!id || !currentUserData?.isOwner) return;
  const u = harmoniUsers.find(x => x.id === id);
  try {
    await updateDoc(doc(authDb, 'users', id), { 'apps.laporan_keuangan.role': e.target.value });
    toast(`Role ${u?.nama || ''} diubah ke ${e.target.value}`);
  } catch (err) {
    toast('Gagal memperbarui: ' + err.message, 'error');
    renderUsers();
  }
});

document.getElementById('tbody-users').addEventListener('click', async e => {
  const id = e.target.dataset.lkAkses;
  if (!id || !currentUserData?.isOwner) return;
  const punyaAkses = e.target.dataset.akses === 'true';
  const u      = harmoniUsers.find(x => x.id === id);
  const action = punyaAkses ? 'Cabut akses' : 'Beri akses';
  confirmDelete(`${action} Laporan Keuangan untuk <strong>${esc(u?.nama || u?.email || '')}</strong>?`, async () => {
    const patch = { 'apps.laporan_keuangan.akses': !punyaAkses };
    if (!punyaAkses && !u?.apps?.laporan_keuangan?.role) patch['apps.laporan_keuangan.role'] = 'kasir';
    try {
      await updateDoc(doc(authDb, 'users', id), patch);
      toast(`${action} berhasil`);
    } catch (err) {
      toast('Gagal memperbarui: ' + err.message, 'error');
    }
  }, action);
});

// ═══════════════════════════════════════════════════════════════════════════════
// KATEGORI — populate select kas, ajukan, approve, render daftar
// ═══════════════════════════════════════════════════════════════════════════════

// Populate dropdown kas-kategori dengan kategori approved sesuai jenis
function populateKategoriSelect() {
  const sel = document.getElementById('kas-kategori');
  if (!sel) return;
  const currentJenis = document.getElementById('kas-jenis')?.value || 'pemasukan';
  const list = approvedKategori().filter(k => k.jenis === currentJenis || k.jenis === 'both');

  // Group: bisnis dulu, lalu non-bisnis
  const bisnis    = list.filter(k => k.tipe !== 'non-bisnis');
  const nonBisnis = list.filter(k => k.tipe === 'non-bisnis');

  const prevValue = sel.value;
  sel.innerHTML = '';
  if (bisnis.length) {
    const og = document.createElement('optgroup');
    og.label = '── Bisnis ──';
    bisnis.forEach(k => {
      const o = document.createElement('option');
      o.value = k.key; o.textContent = k.label;
      og.appendChild(o);
    });
    sel.appendChild(og);
  }
  if (nonBisnis.length) {
    const og = document.createElement('optgroup');
    og.label = '── Non-Bisnis ──';
    nonBisnis.forEach(k => {
      const o = document.createElement('option');
      o.value = k.key; o.textContent = '👤 ' + k.label;
      og.appendChild(o);
    });
    sel.appendChild(og);
  }
  // Restore previous value kalau masih ada
  if (prevValue && list.some(k => k.key === prevValue)) sel.value = prevValue;
  // Trigger supplier-wrap toggle
  document.getElementById('kas-supplier-wrap').style.display =
    sel.value === 'bayar-supplier' ? '' : 'none';
}

// Helper: re-render laporan kalau halaman laporan sedang aktif
function renderLaporanIfActive() {
  if (document.getElementById('page-laporan')?.classList.contains('active')) {
    try { renderLaporan(); } catch {}
  }
}

// ── Tombol "Ajukan Kategori Baru" (form Kasir & form Pengajuan) ──
function bukaModalKategori(jenis = 'pengeluaran') {
  if (!['developer', 'pengurus', 'kasir'].includes(currentRole)) return;
  ['kat-label', 'kat-ket'].forEach(id => { document.getElementById(id).value = ''; });
  document.getElementById('kat-jenis').value = jenis;
  document.getElementById('kat-tipe').value  = 'bisnis';
  document.getElementById('kat-error').classList.add('hidden');
  document.getElementById('modal-kategori').classList.remove('hidden');
}
document.getElementById('btn-ajukan-kategori')?.addEventListener('click', () => bukaModalKategori());
document.getElementById('btn-ajukan-kategori-pgj')?.addEventListener('click', () => bukaModalKategori('pengeluaran'));

['btn-kat-close', 'btn-kat-cancel'].forEach(id => {
  document.getElementById(id)?.addEventListener('click', () => {
    document.getElementById('modal-kategori').classList.add('hidden');
  });
});

document.getElementById('btn-kat-submit')?.addEventListener('click', async () => {
  const label = document.getElementById('kat-label').value.trim();
  const jenis = document.getElementById('kat-jenis').value;
  const tipe  = document.getElementById('kat-tipe').value;
  const ket   = document.getElementById('kat-ket').value.trim();
  const errEl = document.getElementById('kat-error');
  errEl.classList.add('hidden');

  if (!label) { errEl.textContent = 'Nama kategori wajib diisi.'; errEl.classList.remove('hidden'); return; }

  // Generate key dari label (lowercase, alphanumeric+dash)
  const key = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!key) { errEl.textContent = 'Nama kategori tidak valid.'; errEl.classList.remove('hidden'); return; }
  if (kategoriData.some(k => k.key === key)) { errEl.textContent = 'Kategori dengan nama serupa sudah ada.'; errEl.classList.remove('hidden'); return; }

  // Admin auto-approve, lainnya pending
  const status = currentRole === 'developer' ? 'approved' : 'pending';

  try {
    await setDoc(doc(db, 'lk_kategori', key), {
      key, label, jenis, tipe, ket,
      status,
      isSystem: false,
      pengajuId:   currentUser?.uid || '',
      pengajuNama: currentUserData?.nama || '',
      pengajuRole: currentRole || '',
      createdAt: serverTimestamp(),
    });
    document.getElementById('modal-kategori').classList.add('hidden');
    toast(status === 'approved'
      ? `Kategori "${label}" berhasil dibuat`
      : `Pengajuan "${label}" terkirim, menunggu approval Admin`);
  } catch (e) {
    errEl.textContent = 'Gagal menyimpan: ' + (e.message || e.code);
    errEl.classList.remove('hidden');
  }
});

// ── Render tabel pending kategori (Admin) ──
function renderPendingKategori() {
  const tbody = document.getElementById('tbody-pending-kategori');
  if (!tbody) return;
  const list = pendingKategori();
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-note">Tidak ada pengajuan</td></tr>`;
    return;
  }
  tbody.innerHTML = '';
  list.forEach(k => {
    const tgl = k.createdAt?.toDate ? k.createdAt.toDate().toLocaleDateString('id-ID') : '–';
    const jenisLabel = k.jenis === 'pemasukan' ? 'Pemasukan' : k.jenis === 'pengeluaran' ? 'Pengeluaran' : 'Keduanya';
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${tgl}</td>
      <td><strong>${esc(k.label)}</strong>${k.tipe === 'non-bisnis' ? ' <span class="badge badge-non-bisnis">Non-Bisnis</span>' : ''}</td>
      <td>${jenisLabel}</td>
      <td><span style="font-size:12px;font-weight:600">${esc(nm(k.pengajuNama) || '–')}</span><br><span style="font-size:10px;color:#9ca3af">${esc(k.pengajuRole || '')}</span></td>
      <td>${k.ket ? esc(k.ket) : '<span class="text-muted-sm">–</span>'}</td>
      <td>
        <button class="btn-sm btn-sm-green" data-approve-kat="${esc(k.key)}">Approve</button>
        <button class="btn-sm btn-sm-red" data-reject-kat="${esc(k.key)}">Tolak</button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

// ── Render tabel kategori aktif (Admin) ──
function renderKategoriAktif() {
  const tbody = document.getElementById('tbody-kategori-aktif');
  if (!tbody) return;
  const list = approvedKategori();
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="empty-note">Belum ada kategori aktif</td></tr>`;
    return;
  }
  tbody.innerHTML = '';
  list.forEach(k => {
    const jenisLabel = k.jenis === 'pemasukan' ? 'Pemasukan' : k.jenis === 'pengeluaran' ? 'Pengeluaran' : 'Keduanya';
    const tipeBadge = k.tipe === 'non-bisnis'
      ? '<span class="badge badge-non-bisnis">Non-Bisnis</span>'
      : '<span class="badge badge-lunas">Bisnis</span>';
    const sumber = k.isSystem ? '<span class="text-muted-sm">🔒 Sistem</span>' : `<span style="font-size:12px">👤 ${esc(nm(k.pengajuNama) || '–')}</span>`;
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${esc(k.label)}</strong></td>
      <td>${jenisLabel}</td>
      <td>${tipeBadge}</td>
      <td>${sumber}</td>
      <td>${k.isSystem
        ? '<em style="color:var(--text-muted);font-size:12px">Terkunci</em>'
        : `<button class="btn-sm btn-sm-red" data-del-kat="${esc(k.key)}">Hapus</button>`}</td>
    `;
    tbody.appendChild(tr);
  });
}

// ── Handler Approve / Tolak / Hapus kategori ──
document.getElementById('tbody-pending-kategori')?.addEventListener('click', async e => {
  const approveKey = e.target.dataset.approveKat;
  const rejectKey  = e.target.dataset.rejectKat;
  if (!approveKey && !rejectKey) return;
  if (currentRole !== 'developer') { toast('Hanya Admin yang bisa approval', 'error'); return; }
  const key = approveKey || rejectKey;
  const k = kategoriData.find(x => x.key === key);
  if (!k) return;
  try {
    if (approveKey) {
      await updateDoc(doc(db, 'lk_kategori', key), {
        status: 'approved',
        approverId:   currentUser.uid,
        approverNama: currentUserData?.nama || '',
        approvedAt:   serverTimestamp(),
      });
      toast(`Kategori "${k.label}" disetujui`);
    } else {
      // Tolak → hapus saja agar key bisa diajukan ulang
      await deleteDoc(doc(db, 'lk_kategori', key));
      toast(`Pengajuan "${k.label}" ditolak`);
    }
  } catch (err) {
    toast('Gagal: ' + err.message, 'error');
  }
});

document.getElementById('tbody-kategori-aktif')?.addEventListener('click', async e => {
  const key = e.target.dataset.delKat;
  if (!key) return;
  if (currentRole !== 'developer') return;
  const k = kategoriData.find(x => x.key === key);
  if (!k || k.isSystem) { toast('Kategori sistem tidak bisa dihapus', 'error'); return; }
  // Cek apakah kategori dipakai
  const dipakai = kasirData.some(r => r.kategori === key);
  if (dipakai) {
    toast('Kategori sedang dipakai transaksi, tidak bisa dihapus', 'error');
    return;
  }
  confirmDelete(`Hapus kategori <strong>${esc(k.label)}</strong>?`, async () => {
    try {
      await deleteDoc(doc(db, 'lk_kategori', key));
      toast('Kategori dihapus');
    } catch (err) {
      toast('Gagal: ' + err.message, 'error');
    }
  }, 'Hapus');
});

// Update badge pending kategori di nav Admin
function updatePendingKategoriBadge() {
  const count = pendingKategori().length;
  const badge = document.getElementById('badge-pending-kategori');
  if (badge) {
    if (count > 0) {
      badge.textContent = count;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }
  // Nav button badge
  const navAdmin = document.querySelector('.nav-btn[data-page="admin"]');
  if (navAdmin) {
    const original = navAdmin.dataset.originalText || navAdmin.textContent.replace(/\s*\(\d+\)\s*$/, '').trim();
    navAdmin.dataset.originalText = original;
    navAdmin.textContent = count > 0 ? `${original} (${count})` : original;
  }
}

// Re-populate dropdown kas-kategori ketika jenis berubah
document.getElementById('kas-jenis')?.addEventListener('change', populateKategoriSelect);

// ═══════════════════════════════════════════════════════════════════════════════
// PENGAJUAN PENGELUARAN — Pengurus ajukan → Kasir konfirmasi → masuk kas
// ═══════════════════════════════════════════════════════════════════════════════

// Populate dropdown kategori di form pengajuan (hanya pengeluaran)
function populatePengajuanKategoriSelect() {
  const sel = document.getElementById('pgj-kategori');
  if (!sel) return;
  const list = approvedKategori().filter(k => k.jenis === 'pengeluaran' || k.jenis === 'both');
  const bisnis    = list.filter(k => k.tipe !== 'non-bisnis');
  const nonBisnis = list.filter(k => k.tipe === 'non-bisnis');

  const prev = sel.value;
  sel.innerHTML = '';
  if (bisnis.length) {
    const og = document.createElement('optgroup');
    og.label = '── Bisnis ──';
    bisnis.forEach(k => {
      const o = document.createElement('option');
      o.value = k.key; o.textContent = k.label;
      og.appendChild(o);
    });
    sel.appendChild(og);
  }
  if (nonBisnis.length) {
    const og = document.createElement('optgroup');
    og.label = '── Non-Bisnis ──';
    nonBisnis.forEach(k => {
      const o = document.createElement('option');
      o.value = k.key; o.textContent = '👤 ' + k.label;
      og.appendChild(o);
    });
    sel.appendChild(og);
  }
  if (!list.length) sel.innerHTML = '<option value="">Belum ada kategori — klik "+ Ajukan Baru"</option>';
  if (prev && list.some(k => k.key === prev)) sel.value = prev;
  togglePgjSupplierWrap();
}

function togglePgjSupplierWrap() {
  const sel = document.getElementById('pgj-kategori');
  const wrap = document.getElementById('pgj-supplier-wrap');
  if (sel && wrap) wrap.style.display = sel.value === 'bayar-supplier' ? '' : 'none';
  const piuWrap = document.getElementById('pgj-piutang-wrap');
  if (sel && piuWrap) piuWrap.style.display = sel.value === 'piutang' ? '' : 'none';
}

document.getElementById('pgj-kategori')?.addEventListener('change', togglePgjSupplierWrap);
document.getElementById('pgj-via')?.addEventListener('change', function () {
  document.getElementById('pgj-rekening-wrap').style.display =
    this.value === 'transfer' ? '' : 'none';
});

// Submit pengajuan
document.getElementById('btn-simpan-pengajuan')?.addEventListener('click', async () => {
  if (!(currentRole === 'developer' || (currentRole === 'pengurus' && !isApproverPengajuan()))) { toast('Tidak ada akses', 'error'); return; }
  const tgl       = document.getElementById('pgj-tgl').value;
  const kategori  = document.getElementById('pgj-kategori').value;
  const jumlah    = parseRibuan(document.getElementById('pgj-jumlah').value);
  const supplierId  = kategori === 'bayar-supplier' ? document.getElementById('pgj-supplier').value : null;
  const via         = document.getElementById('pgj-via').value;
  const rekeningId  = via === 'transfer' ? document.getElementById('pgj-rekening').value : null;
  const ket         = document.getElementById('pgj-ket').value.trim();
  const piuNama     = kategori === 'piutang' ? document.getElementById('pgj-piu-nama').value.trim() : '';

  if (!tgl || !kategori || !jumlah) { toast('Tanggal, kategori, dan jumlah wajib', 'error'); return; }
  if (kategori === 'piutang' && !piuNama) { toast('Nama peminjam wajib diisi', 'error'); return; }
  if (kategori !== 'piutang' && /pinjam|piutang|kasbon|utang/i.test(ket) && !confirm('Keterangan menyebut pinjaman/piutang.\n\nKalau uang ini dipinjamkan dan nanti harus kembali, pilih kategori "Piutang / Pinjaman" — setelah disetujui otomatis masuk menu Piutang.\n\nOK = tetap ajukan dengan kategori sekarang\nBatal = ganti kategori')) { document.getElementById('pgj-kategori').focus(); return; }
  if (kategori === 'bayar-supplier' && !supplierId) { toast('Pilih supplier', 'error'); return; }
  if (via === 'transfer' && !rekeningId) { toast('Pilih rekening', 'error'); return; }

  // Owner adalah checker — pengajuan Owner langsung ke tahap approval
  const olehOwner = currentRole === 'developer';
  const dataPgj = { tgl, kategori, jumlah, supplierId, via, rekeningId, ket, piuNama, pengajuNama: currentUserData?.nama || '' };
  try {
    await addDoc(collection(db, 'lk_pengajuan_kas'), {
      tgl, kategori, jumlah,
      supplierId:  supplierId  || null,
      via,
      rekeningId:  rekeningId  || null,
      ket,
      piuNama:     piuNama || null,
      status: olehOwner ? 'approval' : 'cek',
      ...(olehOwner ? { cekId: currentUser.uid, cekNama: currentUserData?.nama || '', cekAt: serverTimestamp() } : {}),
      ...inputByFields(),
      pengajuId:   currentUser.uid,
      pengajuNama: currentUserData?.nama || '',
      pengajuRole: currentRole || '',
      createdAt:   serverTimestamp(),
    });
    // Clear form
    ['pgj-jumlah', 'pgj-ket', 'pgj-piu-nama'].forEach(id => { document.getElementById(id).value = ''; });
    document.getElementById('pgj-supplier').value = '';
    document.getElementById('pgj-rekening').value = '';
    document.getElementById('pgj-via').value = 'tunai';
    document.getElementById('pgj-supplier-wrap').style.display = 'none';
    document.getElementById('pgj-rekening-wrap').style.display = 'none';
    document.getElementById('pgj-tgl').value = today();
    toast(olehOwner ? 'Pengajuan terkirim, menunggu approval' : 'Pengajuan terkirim ke Checker');
    tawarkanWA(
      olehOwner ? 'Pengajuan terkirim ke Approval. Kabari Approver lewat WhatsApp?'
                : 'Pengajuan terkirim ke Checker. Kabari Checker lewat WhatsApp?',
      pesanPengajuan(dataPgj, olehOwner ? '📝 Pengajuan pengeluaran menunggu approval' : '📝 Pengajuan pengeluaran baru, mohon dicek'));
  } catch (e) {
    toast('Gagal: ' + e.message, 'error');
  }
});

// Render: pengajuan yang masih berjalan (cek Owner / approval / alur lama Kasir)
const PGJ_TAHAP_LABEL = {
  cek:      '<span class="badge badge-po-pending">Di Checker</span>',
  approval: '<span class="badge badge-transfer">Di Approval</span>',
  pending:  '<span class="badge badge-tunai">Menunggu Kasir</span>',
};

function renderPengajuanPending() {
  const tbody = document.getElementById('tbody-pengajuan-pending');
  if (!tbody) return;
  const list = pengajuanData.filter(p => PGJ_DALAM_PROSES.includes(p.status));

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="9" class="empty-note">Tidak ada pengajuan yang sedang diproses</td></tr>`;
    return;
  }
  tbody.innerHTML = '';
  list.forEach(p => {
    const katLabel = getKategoriLabel(p.kategori);
    const isNonBisnis = isKategoriNonBisnis(p.kategori);
    const viaLabel = p.via === 'transfer' ? rekeningName(p.rekeningId) : 'Tunai';
    const supLabel = p.supplierId ? supplierName(p.supplierId) : p.piuNama ? `Peminjam: ${p.piuNama}` : '–';
    const a = aksiPengajuan(p);
    const tombol = [
      a.cek        ? `<button class="btn-sm btn-sm-green" data-cek-pgj="${esc(p.id)}">✓ Teruskan ke Approval</button>` : '',
      a.setujui    ? `<button class="btn-sm btn-sm-green" data-setujui-pgj="${esc(p.id)}">✓ Setujui</button>` : '',
      a.konfirmasi ? `<button class="btn-sm btn-sm-green" data-konfirmasi-pgj="${esc(p.id)}">✓ Konfirmasi</button>` : '',
      a.tolak      ? `<button class="btn-sm btn-sm-red" data-tolak-pgj="${esc(p.id)}">Tolak</button>` : '',
      a.ingatkan   ? `<button class="btn-sm btn-sm-green" data-ingatkan-pgj="${esc(p.id)}" title="Kirim pengingat lewat WhatsApp">📲 Ingatkan</button>` : '',
      a.batal      ? `<button class="btn-sm btn-sm-gray" data-batal-pgj="${esc(p.id)}">Batalkan</button>` : '',
    ].join(' ');
    const dicek = p.cekNama ? `<br><span style="font-size:10px;color:#9ca3af">dicek ${esc(nm(p.cekNama))}</span>` : '';
    const tr = document.createElement('tr');
    if (isNonBisnis) tr.classList.add('row-non-bisnis');
    tr.innerHTML = `
      <td>${esc(p.tgl)}</td>
      <td>${esc(katLabel)}${isNonBisnis ? ' <span class="badge badge-non-bisnis">Non-Bisnis</span>' : ''}</td>
      <td>${esc(supLabel)}</td>
      <td class="text-red"><strong>${rupiah(p.jumlah)}</strong></td>
      <td>${esc(viaLabel)}</td>
      <td>${esc(p.ket || '–')}</td>
      <td><span style="font-size:12px;font-weight:600">${esc(nm(p.pengajuNama) || '–')}</span><br><span style="font-size:10px;color:#9ca3af">${esc(p.pengajuRole || '')}</span></td>
      <td>${PGJ_TAHAP_LABEL[p.status] || ''}${dicek}</td>
      <td class="col-pengajuan-aksi"><div style="display:flex;gap:4px;flex-wrap:wrap">${tombol || '<span class="text-muted-sm">–</span>'}</div></td>
    `;
    tbody.appendChild(tr);
  });
}

// Render: riwayat semua pengajuan
function renderPengajuanRiwayat() {
  const tbody = document.getElementById('tbody-pengajuan-riwayat');
  if (!tbody) return;
  if (!pengajuanData.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-note">Belum ada pengajuan</td></tr>`;
    return;
  }
  tbody.innerHTML = '';
  pengajuanData.forEach(p => {
    const katLabel = getKategoriLabel(p.kategori);
    const viaLabel = p.via === 'transfer' ? rekeningName(p.rekeningId) : 'Tunai';
    let statusBadge = PGJ_TAHAP_LABEL[p.status] || '';
    if (p.status === 'done')     statusBadge = '<span class="badge badge-lunas">✓ Disetujui & masuk kas</span>';
    if (p.status === 'rejected') statusBadge = `<span class="badge badge-hutang">Ditolak</span>${p.rejectReason ? `<br><small style="color:#9ca3af">${esc(p.rejectReason)}</small>` : ''}`;
    const jejak = [
      p.cekNama      ? `Cek: ${esc(nm(p.cekNama))}` : '',
      p.approvalNama ? `Setuju: ${esc(nm(p.approvalNama))}` : '',
      p.konfirmasiNama && !p.ditolakNama ? `Kasir: ${esc(nm(p.konfirmasiNama))}` : '',
      p.ditolakNama  ? `Ditolak: ${esc(nm(p.ditolakNama))}` : '',
    ].filter(Boolean).join('<br>');
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${esc(p.tgl)}</td>
      <td>${esc(katLabel)}</td>
      <td><strong>${rupiah(p.jumlah)}</strong></td>
      <td>${esc(viaLabel)}</td>
      <td><span style="font-size:12px">${esc(nm(p.pengajuNama) || '–')}</span></td>
      <td>${statusBadge}</td>
      <td><span style="font-size:12px">${jejak || '<span class="text-muted-sm">–</span>'}</span></td>
      <td class="col-pgj-edit-owner" style="${currentRole === 'developer' ? '' : 'display:none'}">${bisaEditPgjOwner(p) ? `<button class="btn-sm btn-sm-blue" data-edit-pgj-owner="${esc(p.id)}">✏️ Edit</button>` : ''}${p.riwayatEdit?.length ? `<br><small style="color:#9ca3af" title="${esc(p.riwayatEdit.map(r => `${r.at} · ${r.oleh}: ${r.ringkas}`).join('\n'))}">diedit ${p.riwayatEdit.length}×</small>` : ''}</td>
    `;
    tbody.appendChild(tr);
  });
  document.querySelectorAll('#tbl-pengajuan-riwayat th.col-pgj-edit-owner').forEach(th => { th.style.display = currentRole === 'developer' ? '' : 'none'; });
}

// ── Edit pengajuan yang sudah masuk kas — KHUSUS OWNER ───────────────────────
// Mengubah pengajuan + transaksi kas hasilnya sekaligus, dan mencatat riwayat perubahannya.
function bisaEditPgjOwner(p) {
  return currentRole === 'developer' && p.status === 'done' && p.kategori !== 'piutang' && !!p.kasirDocId;
}
function bukaEditPgjOwner(p) {
  if (!bisaEditPgjOwner(p)) return;
  const k = kasirData.find(x => x.id === p.kasirDocId) || {};
  const katList = approvedKategori().filter(x => (x.jenis === 'pengeluaran' || x.jenis === 'both') && x.key !== 'piutang');
  const katOpsi = katList.map(x => `<option value="${esc(x.key)}" ${x.key === p.kategori ? 'selected' : ''}>${esc(x.label)}</option>`).join('');
  const sekarang = (k.via || p.via) === 'tunai' ? 'tunai' : (k.rekeningId || p.rekeningId || '');
  const sumOpsi = [['tunai', 'Tunai'], ...rekening.map(r => [r.id, `${r.nama} (${r.bank})`])]
    .map(([v, l]) => `<option value="${esc(v)}" ${v === sekarang ? 'selected' : ''}>${esc(l)}</option>`).join('');
  const gaya = 'width:100%;padding:9px;border-radius:8px;border:1.5px solid #e5e7eb;font:inherit;box-sizing:border-box';
  confirmDelete(`<b>✏️ Edit pengajuan (khusus Owner)</b><br><small style="color:var(--text-muted)">Diajukan ${esc(nm(p.pengajuNama) || '–')} · perubahan ikut ke transaksi kas & tercatat di riwayat</small>
    <div style="display:grid;gap:8px;margin-top:10px;text-align:left">
      <label style="font-size:12px">Tanggal<input type="date" id="epo-tgl" value="${esc(p.tgl || '')}" style="${gaya}"></label>
      <label style="font-size:12px">Kategori<select id="epo-kat" style="${gaya}">${katOpsi}</select></label>
      <label style="font-size:12px">Jumlah (Rp)<input type="text" inputmode="numeric" id="epo-jml" value="${esc(formatRibuan(p.jumlah))}" style="${gaya}"></label>
      <label style="font-size:12px">Sumber dana<select id="epo-sum" style="${gaya}">${sumOpsi}</select></label>
      <label style="font-size:12px">Keterangan<input type="text" id="epo-ket" value="${esc(p.ket || '')}" style="${gaya}"></label>
    </div>`, () => simpanEditPgjOwner(p, k), 'Simpan Perubahan');
  const jml = document.getElementById('epo-jml');
  jml?.addEventListener('input', () => { const n = parseRibuan(jml.value); jml.value = n ? formatRibuan(n) : ''; });
}
async function simpanEditPgjOwner(p, k) {
  const tgl = document.getElementById('epo-tgl')?.value;
  const kategori = document.getElementById('epo-kat')?.value || p.kategori;
  const jumlah = parseRibuan(document.getElementById('epo-jml')?.value || '');
  const sum = document.getElementById('epo-sum')?.value;
  const ket = (document.getElementById('epo-ket')?.value || '').trim();
  if (!tgl || !jumlah) { toast('Tanggal dan jumlah wajib diisi', 'error'); return; }
  const via = sum === 'tunai' ? 'tunai' : ((k.via || p.via) === 'qris' ? 'qris' : 'transfer');
  const rekeningId = sum === 'tunai' ? null : sum;
  const lama = { tgl: p.tgl, kategori: p.kategori, jumlah: p.jumlah, via: k.via || p.via, rekeningId: k.rekeningId ?? p.rekeningId ?? null, ket: p.ket || '' };
  const baru = { tgl, kategori, jumlah, via, rekeningId, ket };
  const beda = [];
  if (lama.tgl !== baru.tgl) beda.push(`tanggal ${lama.tgl} → ${baru.tgl}`);
  if (lama.kategori !== baru.kategori) beda.push(`kategori ${getKategoriLabel(lama.kategori)} → ${getKategoriLabel(baru.kategori)}`);
  if (Number(lama.jumlah) !== baru.jumlah) beda.push(`jumlah ${rupiah(lama.jumlah)} → ${rupiah(baru.jumlah)}`);
  if ((lama.via === 'tunai' ? 'tunai' : lama.rekeningId) !== (via === 'tunai' ? 'tunai' : rekeningId))
    beda.push(`sumber ${lama.via === 'tunai' ? 'Tunai' : rekeningName(lama.rekeningId)} → ${via === 'tunai' ? 'Tunai' : rekeningName(rekeningId)}`);
  if (lama.ket !== baru.ket) beda.push('keterangan diubah');
  if (!beda.length) { toast('Tidak ada perubahan'); return; }
  const oleh = currentUserData?.nama || currentUser?.email || 'Owner';
  const catatan = { at: new Date().toISOString().slice(0, 16).replace('T', ' '), oleh, ringkas: beda.join('; '), lama };
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'lk_pengajuan_kas', p.id), { ...baru, riwayatEdit: [...(p.riwayatEdit || []), catatan], editedByNama: oleh, editedAt: serverTimestamp() });
    if (kasirData.some(x => x.id === p.kasirDocId)) {
      batch.update(doc(db, 'lk_kasir', p.kasirDocId), { ...baru, editedByNama: oleh, editedAt: serverTimestamp(), editDariPengajuan: catatan.ringkas });
    }
    await batch.commit();
    toast('Pengajuan & transaksi kas diperbarui ✓');
  } catch (err) { toast('Gagal menyimpan: ' + err.message, 'error'); }
}
document.getElementById('tbody-pengajuan-riwayat')?.addEventListener('click', e => {
  const id = e.target.closest?.('[data-edit-pgj-owner]')?.dataset.editPgjOwner;
  if (!id) return;
  const p = pengajuanData.find(x => x.id === id);
  if (p) bukaEditPgjOwner(p);
});

// Catat pengajuan sebagai pengeluaran kas (+ piutang bila kategori piutang) dan tandai selesai.
// Dipakai untuk approval (status 'approval') dan konfirmasi Kasir alur lama (status 'pending').
async function catatPengajuanKeKas(p, statusAwal, tandaSelesai) {
  const pgjRef   = doc(db, 'lk_pengajuan_kas', p.id);
  const kasirRef = doc(collection(db, 'lk_kasir'));
  const piuRef   = p.kategori === 'piutang' ? doc(collection(db, 'lk_piutang')) : null;
  await runTransaction(db, async tx => {
    // Cegah diproses dobel kalau dua orang menekan bersamaan
    const cur = await tx.get(pgjRef);
    if (cur.data()?.status !== statusAwal) throw new Error('Pengajuan ini sudah diproses');
    tx.set(kasirRef, {
      tgl: p.tgl,
      jenis: 'pengeluaran',
      kategori: p.kategori,
      jumlah: p.jumlah,
      supplierId: p.supplierId || null,
      via: p.via,
      rekeningId: p.rekeningId || null,
      ket: p.ket || '',
      ...inputByFields(),
      sumberPengajuanId: p.id,
      sumberPengajuanOleh: p.pengajuNama || '',
      sumberPiutangId: piuRef?.id || null,
      createdAt: serverTimestamp(),
    });
    if (piuRef) {
      tx.set(piuRef, {
        nama: p.piuNama || '(tanpa nama)', jumlah: p.jumlah, tgl: p.tgl,
        cicilan: 0, tglCicilan: '',
        ket: p.ket || `Dari pengajuan ${p.pengajuNama || ''}`,
        status: 'aktif',
        ...inputByFields(),
        createdAt: serverTimestamp(),
      });
    }
    tx.update(pgjRef, { status: 'done', kasirDocId: kasirRef.id, doneAt: serverTimestamp(), ...tandaSelesai });
  });
}

// Handler aksi pengajuan
document.getElementById('tbody-pengajuan-pending')?.addEventListener('click', async e => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const { cekPgj, setujuiPgj, konfirmasiPgj, tolakPgj, batalPgj, ingatkanPgj } = btn.dataset;
  const id = cekPgj || setujuiPgj || konfirmasiPgj || tolakPgj || batalPgj || ingatkanPgj;
  if (!id) return;
  const p = pengajuanData.find(x => x.id === id);
  if (!p) return;
  const a = aksiPengajuan(p);
  const saya = { id: currentUser.uid, nama: currentUserData?.nama || '' };
  const ringkas = `<strong>${esc(getKategoriLabel(p.kategori))}</strong> sebesar <strong>${rupiah(p.jumlah)}</strong> dari ${esc(nm(p.pengajuNama) || '-')}`;

  if (cekPgj && a.cek) {
    confirmDelete(`Pengajuan ${ringkas} sudah dicek? Teruskan ke Approval.`, async () => {
      try {
        await updateDoc(doc(db, 'lk_pengajuan_kas', p.id), {
          status: 'approval', cekId: saya.id, cekNama: saya.nama, cekAt: serverTimestamp(),
        });
        toast('Diteruskan ke Approval');
        tawarkanWA('Diteruskan ke Approval. Kabari Approver lewat WhatsApp?',
          pesanPengajuan(p, '📝 Pengajuan pengeluaran menunggu approval', [`Sudah dicek: ${saya.nama}`]));
      } catch (err) { toast('Gagal: ' + err.message, 'error'); }
    }, 'Teruskan ke Approval');
  } else if (setujuiPgj && a.setujui) {
    confirmDelete(`Setujui pengajuan ${ringkas}?<br>Pengajuan langsung tercatat sebagai pengeluaran kas.`, async () => {
      try {
        await catatPengajuanKeKas(p, 'approval', {
          approvalId: saya.id, approvalNama: saya.nama, approvalAt: serverTimestamp(),
        });
        toast('Pengajuan disetujui & tercatat di kas');
        tawarkanWA(`Disetujui & tercatat di kas. Kabari ${esc(nm(p.pengajuNama) || 'pengaju')} lewat WhatsApp?`,
          pesanPengajuan(p, '✅ Pengajuan pengeluaran DISETUJUI', [
            p.cekNama ? `Dicek: ${nm(p.cekNama)}` : null, `Disetujui: ${saya.nama}`,
            'Sudah tercatat sebagai pengeluaran kas, silakan dicairkan.',
          ].filter(Boolean)));
      } catch (err) { toast('Gagal: ' + err.message, 'error'); }
    }, 'Setujui');
  } else if (konfirmasiPgj && a.konfirmasi) {
    confirmDelete(`Konfirmasi pengajuan ${ringkas}?<br>Ini akan masuk sebagai pengeluaran kas.`, async () => {
      try {
        await catatPengajuanKeKas(p, 'pending', { konfirmasiId: saya.id, konfirmasiNama: saya.nama });
        toast('Pengajuan dikonfirmasi & masuk ke kas');
      } catch (err) { toast('Gagal: ' + err.message, 'error'); }
    }, 'Konfirmasi');
  } else if (tolakPgj && a.tolak) {
    const reason = prompt('Alasan penolakan (opsional):');
    if (reason === null) return;
    try {
      await updateDoc(doc(db, 'lk_pengajuan_kas', p.id), {
        status: 'rejected', rejectReason: reason.trim(), ditolakTahap: p.status,
        ditolakId: saya.id, ditolakNama: saya.nama, doneAt: serverTimestamp(),
      });
      toast('Pengajuan ditolak');
      tawarkanWA(`Pengajuan ditolak. Kabari ${esc(nm(p.pengajuNama) || 'pengaju')} lewat WhatsApp?`,
        pesanPengajuan(p, '❌ Pengajuan pengeluaran DITOLAK', [
          `Ditolak: ${saya.nama} (tahap ${p.status === 'cek' ? 'Checker' : p.status === 'approval' ? 'Approval' : 'Kasir'})`,
          reason.trim() ? `Alasan: ${reason.trim()}` : null,
        ].filter(Boolean)));
    } catch (err) { toast('Gagal: ' + err.message, 'error'); }
  } else if (ingatkanPgj && a.ingatkan) {
    const tahap = p.status === 'cek' ? 'Checker' : 'Approval';
    window.open('https://api.whatsapp.com/send?text=' + encodeURIComponent(
      pesanPengajuan(p, `⏰ Pengingat: pengajuan pengeluaran menunggu ${tahap}`,
        p.cekNama ? [`Sudah dicek: ${nm(p.cekNama)}`] : [])), '_blank');
  } else if (batalPgj && a.batal) {
    confirmDelete(`Batalkan pengajuan ${ringkas}?`, async () => {
      try {
        await deleteDoc(doc(db, 'lk_pengajuan_kas', p.id));
        toast('Pengajuan dibatalkan');
      } catch (err) { toast('Gagal: ' + err.message, 'error'); }
    }, 'Batalkan');
  }
});

// Badge angka: pengajuan yang menunggu tindakan user ini
function updatePendingPengajuanBadge() {
  const count = pengajuanData.filter(p => {
    const a = aksiPengajuan(p);
    return a.cek || a.setujui || a.konfirmasi;
  }).length;
  const badge = document.getElementById('badge-pending-pengajuan');
  if (badge) {
    if (count > 0) { badge.textContent = count; badge.classList.remove('hidden'); }
    else badge.classList.add('hidden');
  }
  const navPgj = document.querySelector('.nav-btn[data-page="pengajuan"]');
  if (navPgj) {
    const original = navPgj.dataset.originalText || navPgj.textContent.replace(/\s*\(\d+\)\s*$/, '').trim();
    navPgj.dataset.originalText = original;
    navPgj.textContent = count > 0 ? `${original} (${count})` : original;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// GANTI PASSWORD (reauthenticate + updatePassword)
// ═══════════════════════════════════════════════════════════════════════════════
document.getElementById('btn-ganti-password').addEventListener('click', () => {
  document.getElementById('pw-lama').value = '';
  document.getElementById('pw-baru').value = '';
  document.getElementById('pw-konfirmasi').value = '';
  document.getElementById('pw-error').classList.add('hidden');
  document.getElementById('modal-password').classList.remove('hidden');
});

['btn-pw-close', 'btn-pw-cancel'].forEach(id => {
  document.getElementById(id).addEventListener('click', () => {
    document.getElementById('modal-password').classList.add('hidden');
  });
});

document.getElementById('btn-pw-simpan').addEventListener('click', async () => {
  const lama      = document.getElementById('pw-lama').value;
  const baru      = document.getElementById('pw-baru').value;
  const konfirmasi = document.getElementById('pw-konfirmasi').value;
  const errEl     = document.getElementById('pw-error');

  errEl.classList.add('hidden');
  if (!lama || !baru || !konfirmasi) { errEl.textContent = 'Semua field wajib diisi.'; errEl.classList.remove('hidden'); return; }
  if (baru.length < 6) { errEl.textContent = 'Password baru minimal 6 karakter.'; errEl.classList.remove('hidden'); return; }
  if (baru !== konfirmasi) { errEl.textContent = 'Konfirmasi password tidak cocok.'; errEl.classList.remove('hidden'); return; }

  try {
    const credential = EmailAuthProvider.credential(currentUser.email, lama);
    await reauthenticateWithCredential(currentUser, credential);
    await updatePassword(currentUser, baru);
    document.getElementById('modal-password').classList.add('hidden');
    toast('Password berhasil diubah');
  } catch (e) {
    errEl.textContent = friendlyError(e.code);
    errEl.classList.remove('hidden');
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// MODAL KONFIRMASI (multi-purpose: hapus / toggle)
// ═══════════════════════════════════════════════════════════════════════════════
let _confirmCb = null;

function confirmDelete(msg, cb, confirmLabel = 'Hapus') {
  document.getElementById('btn-modal-confirm').className = 'btn-danger';
  document.getElementById('modal-body').innerHTML = msg;
  document.getElementById('btn-modal-confirm').textContent = confirmLabel;
  document.getElementById('modal-overlay').classList.remove('hidden');
  _confirmCb = cb;
}

document.getElementById('btn-modal-confirm').addEventListener('click', () => {
  if (_confirmCb) _confirmCb();
  document.getElementById('modal-overlay').classList.add('hidden');
  _confirmCb = null;
});

['btn-modal-cancel', 'btn-modal-close'].forEach(id => {
  document.getElementById(id).addEventListener('click', () => {
    document.getElementById('modal-overlay').classList.add('hidden');
    _confirmCb = null;
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// Friendly error messages
// ═══════════════════════════════════════════════════════════════════════════════
function friendlyError(code) {
  const map = {
    'auth/invalid-email':             'Format email tidak valid.',
    'auth/user-not-found':            'Email tidak terdaftar.',
    'auth/wrong-password':            'Password salah.',
    'auth/invalid-credential':        'Email atau password salah.',
    'auth/email-already-in-use':      'Email sudah digunakan.',
    'auth/weak-password':             'Password terlalu lemah. Minimal 6 karakter.',
    'auth/too-many-requests':         'Terlalu banyak percobaan. Coba lagi nanti.',
    'auth/network-request-failed':    'Koneksi gagal. Periksa internet Anda.',
    'auth/requires-recent-login':     'Sesi expired. Silakan login ulang.',
  };
  return map[code] || `Terjadi kesalahan (${code || 'unknown'}). Silakan coba lagi.`;
}

// ═══════════════════════════════════════════════════════════════════════════════
// PO & BUDGETING
// ═══════════════════════════════════════════════════════════════════════════════
async function generatePONumber() {
  const year  = new Date().getFullYear();
  const month = String(new Date().getMonth() + 1).padStart(2, '0');
  // Pakai nomor terbesar + 1 (bukan jumlah PO) supaya tidak dobel setelah ada PO dihapus
  const seq   = poData
    .filter(p => String(p.noPO || '').startsWith(`PO-${year}`))
    .reduce((max, p) => Math.max(max, Number(String(p.noPO).split('-').pop()) || 0), 0) + 1;
  return `PO-${year}${month}-${String(seq).padStart(3, '0')}`;
}

function addItemRow(nama = '', qty = '', harga = '') {
  const tbody = document.getElementById('tbody-po-items');
  const tr = document.createElement('tr');
  tr.innerHTML = `
    <td><input type="text" class="po-item-nama" placeholder="Nama barang" value="${esc(nama)}" /></td>
    <td><input type="number" class="po-item-qty" placeholder="0" min="0" value="${qty}" /></td>
    <td><input type="number" class="po-item-harga" placeholder="0" min="0" value="${harga}" /></td>
    <td><input type="text" class="po-item-total" readonly placeholder="Rp 0" /></td>
    <td><button type="button" class="btn-sm btn-sm-red btn-del-po-item">✕</button></td>
  `;
  tbody.appendChild(tr);
  const qtyEl   = tr.querySelector('.po-item-qty');
  const hargaEl = tr.querySelector('.po-item-harga');
  const totalEl = tr.querySelector('.po-item-total');
  const calc = () => {
    totalEl.value = rupiah((Number(qtyEl.value) || 0) * (Number(hargaEl.value) || 0));
    calcPOTotal();
  };
  qtyEl.addEventListener('input', calc);
  hargaEl.addEventListener('input', calc);
  if (nama && qty && harga) calc();
}

function calcPOTotal() {
  let total = 0;
  document.querySelectorAll('#tbody-po-items tr').forEach(tr => {
    total += (Number(tr.querySelector('.po-item-qty')?.value) || 0)
           * (Number(tr.querySelector('.po-item-harga')?.value) || 0);
  });
  setEl('tfoot-po-total', rupiah(total));
}

document.getElementById('tbody-po-items').addEventListener('click', e => {
  if (e.target.classList.contains('btn-del-po-item')) {
    e.target.closest('tr').remove();
    calcPOTotal();
  }
});

document.getElementById('btn-add-po-item').addEventListener('click', () => addItemRow());

document.getElementById('btn-simpan-po').addEventListener('click', async () => {
  const tgl    = document.getElementById('po-tgl').value;
  const supId  = document.getElementById('po-supplier').value;
  const caraBayar = document.getElementById('po-carabayar').value;
  const ket    = document.getElementById('po-ket').value.trim();
  const fotoFile = document.getElementById('po-foto').files[0];

  const items = [];
  let totalNilai = 0;
  document.querySelectorAll('#tbody-po-items tr').forEach(tr => {
    const nama  = tr.querySelector('.po-item-nama')?.value.trim();
    const qty   = Number(tr.querySelector('.po-item-qty')?.value) || 0;
    const harga = Number(tr.querySelector('.po-item-harga')?.value) || 0;
    if (nama && qty && harga) { items.push({ nama, qty, harga, total: qty * harga }); totalNilai += qty * harga; }
  });

  if (!tgl)         { toast('Tanggal wajib diisi', 'error'); return; }
  if (!supId)       { toast('Pilih supplier', 'error'); return; }
  if (!items.length){ toast('Tambahkan minimal 1 item', 'error'); return; }

  const noPO = await generatePONumber();
  let fotoUrl = null;

  if (fotoFile) {
    try {
      const snap = await uploadBytes(storageRef(storage, `po-photos/${Date.now()}_${fotoFile.name}`), fotoFile);
      fotoUrl = await getDownloadURL(snap.ref);
    } catch {
      toast('Foto gagal diupload — aktifkan Firebase Storage dulu. PO disimpan tanpa foto.', 'error');
    }
  }

  try {
    await addDoc(collection(db, 'lk_po'), {
      noPO, tgl, supplierId: supId, items, totalNilai, caraBayar,
      status: 'pending', fotoUrl, ket, ...inputByFields(), createdAt: serverTimestamp(),
    });
    document.getElementById('po-tgl').value    = today();
    document.getElementById('po-supplier').value = '';
    document.getElementById('po-ket').value    = '';
    document.getElementById('po-foto').value   = '';
    document.getElementById('tbody-po-items').innerHTML = '';
    setEl('tfoot-po-total', rupiah(0));
    addItemRow();
    generatePONumber().then(n => { document.getElementById('po-nomor').value = n; });
    toast(`PO ${noPO} berhasil dibuat`);
  } catch (e) {
    toast('Gagal menyimpan PO: ' + e.message, 'error');
  }
});

function renderPO(filter = poFilter) {
  const tbody = document.getElementById('tbody-po');
  if (!tbody) return;
  let data = [...poData];
  if (filter.status)     data = data.filter(p => p.status === filter.status);
  if (filter.bulan)      data = data.filter(p => monthOf(p.tgl) === filter.bulan);
  if (filter.supplierId) data = data.filter(p => p.supplierId === filter.supplierId);

  if (!data.length) { tbody.innerHTML = '<tr><td colspan="9" class="empty-note">Belum ada Purchase Order</td></tr>'; return; }

  const isReadOnly = currentRole === 'pemilik';
  const statusBadge = {
    pending:    '<span class="badge badge-po-pending">Pending</span>',
    dikirim:    '<span class="badge badge-po-dikirim">Dikirim</span>',
    selesai:    '<span class="badge badge-po-selesai">Selesai</span>',
    dibatalkan: '<span class="badge badge-po-dibatalkan">Dibatalkan</span>',
  };

  tbody.innerHTML = '';
  data.forEach(po => {
    const itemSummary = (po.items || []).map(i => `${i.nama} (${i.qty}x)`).join(', ');
    const fotoCell    = po.fotoUrl ? `<a href="${safeUrl(po.fotoUrl)}" target="_blank" class="btn-sm btn-sm-blue">Lihat</a>` : '-';
    let aksi = '';
    if (!isReadOnly) {
      if (po.status === 'pending') {
        aksi += `<button class="btn-sm btn-sm-blue" data-po-status="${esc(po.id)}" data-new-status="dikirim" style="margin:1px">Kirim</button>`;
        aksi += `<button class="btn-sm btn-sm-red"  data-po-status="${esc(po.id)}" data-new-status="dibatalkan" style="margin:1px">Batal</button>`;
      } else if (po.status === 'dikirim') {
        aksi += `<button class="btn-sm btn-sm-green" data-po-selesai="${esc(po.id)}" style="margin:1px">Selesai</button>`;
        aksi += `<button class="btn-sm btn-sm-red"   data-po-status="${esc(po.id)}" data-new-status="dibatalkan" style="margin:1px">Batal</button>`;
      }
      if ((po.status === 'pending' || po.status === 'dikirim') && canRemove(po)) {
        aksi += `<button class="btn-sm btn-sm-red" data-del-po="${esc(po.id)}" style="margin:1px">Hapus</button>`;
      }
    }
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${esc(po.noPO)}</strong></td>
      <td>${esc(po.tgl)}</td>
      <td>${esc(supplierName(po.supplierId))}</td>
      <td style="max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(itemSummary)}">${esc(itemSummary)}</td>
      <td><strong>${rupiah(po.totalNilai)}</strong></td>
      <td>${statusBadge[po.status] || po.status}</td>
      <td>${fotoCell}</td>
      <td>${inputByBadge(po)}</td>
      <td style="white-space:nowrap">${aksi}</td>
    `;
    tbody.appendChild(tr);
  });
}

document.getElementById('tbody-po').addEventListener('click', async e => {
  const statusId = e.target.dataset.poStatus;
  if (statusId) {
    const newStatus = e.target.dataset.newStatus;
    const po = poData.find(p => p.id === statusId);
    const label = newStatus === 'dikirim' ? 'Tandai Terkirim' : 'Batalkan PO';
    confirmDelete(`${label} PO <strong>${esc(po?.noPO || '')}</strong>?`, async () => {
      try { await updateDoc(doc(db, 'lk_po', statusId), { status: newStatus }); toast('PO diperbarui'); }
      catch (err) { toast('Gagal: ' + err.message, 'error'); }
    }, label);
    return;
  }

  const selesaiId = e.target.dataset.poSelesai;
  if (selesaiId) {
    const po = poData.find(p => p.id === selesaiId);
    confirmDelete(
      `Selesaikan PO <strong>${esc(po?.noPO || '')}</strong>?<br><small style="color:var(--text-muted)">${(po?.items||[]).length} item akan masuk ke data Pembelian.</small>`,
      async () => {
        try {
          // Transaksi: item masuk Pembelian sekali saja, walau tombol ditekan dua kali
          const poRef = doc(db, 'lk_po', selesaiId);
          await runTransaction(db, async tx => {
            const cur = await tx.get(poRef);
            if (cur.data()?.status !== 'dikirim') throw new Error('PO ini sudah diproses');
            (po.items || []).forEach(item => tx.set(doc(collection(db, 'lk_pembelian')), {
              tgl: po.tgl, supplierId: po.supplierId,
              jenis: item.nama, qty: item.qty, harga: item.harga, total: item.total,
              caraBayar: po.caraBayar || 'hutang',
              ket: `Dari PO ${po.noPO}`,
              statusApproval: 'menunggu',
              createdAt: serverTimestamp(),
              ...inputByFields(),
            }));
            tx.update(poRef, { status: 'selesai' });
          });
          toast(`PO ${po.noPO} selesai — ${po.items.length} item masuk ke Pembelian`);
        } catch (err) { toast('Gagal: ' + err.message, 'error'); }
      }, 'Selesaikan'
    );
    return;
  }

  const delId = e.target.dataset.delPo;
  if (delId) {
    const po = poData.find(p => p.id === delId);
    confirmDelete(`Hapus PO <strong>${esc(po?.noPO || '')}</strong>?`, async () => {
      try { await deleteDoc(doc(db, 'lk_po', delId)); toast('PO dihapus'); }
      catch (err) { toast('Gagal menghapus: ' + err.message, 'error'); }
    });
  }
});

document.getElementById('btn-filter-po').addEventListener('click', () => {
  renderPO(poFilter = {
    status:     document.getElementById('filter-po-status').value,
    bulan:      document.getElementById('filter-po-bulan').value,
    supplierId: document.getElementById('filter-po-supplier').value,
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// ANGGARAN LAINNYA
// ═══════════════════════════════════════════════════════════════════════════════
const ANGGARAN_STATUS = {
  rencana:    { label: '📝 Rencana',    badge: 'badge-approval-wait' },
  disetujui:  { label: '✓ Disetujui',  badge: 'badge-approval-ok'   },
  selesai:    { label: '✔ Selesai',    badge: 'badge-lunas'          },
  dibatalkan: { label: '✗ Dibatalkan', badge: 'badge-po-dibatalkan'  },
};

function renderAnggaran() {
  const tbody = document.getElementById('tbody-anggaran');
  if (!tbody) return;
  if (!anggaranData.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="empty-note">Belum ada rencana anggaran</td></tr>';
    return;
  }
  const isReadOnly = currentRole === 'pemilik' || currentRole === 'kasir';
  tbody.innerHTML = '';
  anggaranData.forEach(a => {
    const st  = ANGGARAN_STATUS[a.status] || ANGGARAN_STATUS.rencana;
    const tr  = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${esc(a.nama)}</strong></td>
      <td>${esc(a.kategori || '–')}</td>
      <td><strong>${rupiah(a.target || 0)}</strong></td>
      <td>${esc(a.tgl || '–')}</td>
      <td><span class="badge ${st.badge}">${st.label}</span></td>
      <td>${esc(a.ket || '–')}</td>
      <td>${inputByBadge(a)}</td>
      <td style="${isReadOnly ? 'display:none' : ''}">
        <div style="display:flex;gap:4px;flex-wrap:wrap">
          ${a.status !== 'selesai' && a.status !== 'dibatalkan' ? `
            <select class="ang-status-select" data-ang-id="${esc(a.id)}" style="border:1.5px solid var(--gray-border);border-radius:6px;padding:3px 6px;font-size:12px;background:var(--gray-light)">
              <option value="rencana"    ${a.status === 'rencana'   ? 'selected' : ''}>Rencana</option>
              <option value="disetujui"  ${a.status === 'disetujui' ? 'selected' : ''}>Disetujui</option>
              <option value="selesai"    >Selesai</option>
              <option value="dibatalkan" >Batalkan</option>
            </select>` : ''}
          ${canRemove(a) ? `<button class="btn-sm btn-sm-red" data-del-ang="${esc(a.id)}">Hapus</button>` : ''}
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });

  // Event: ubah status langsung dari dropdown
  tbody.querySelectorAll('.ang-status-select').forEach(sel => {
    sel.addEventListener('change', async function () {
      try {
        await updateDoc(doc(db, 'lk_anggaran', this.dataset.angId), { status: this.value });
        toast('Status anggaran diperbarui ✓');
      } catch (e) { toast('Gagal: ' + e.message, 'error'); }
    });
  });
}

document.getElementById('btn-simpan-ang').addEventListener('click', async () => {
  const nama   = document.getElementById('ang-nama').value.trim();
  const target = parseRibuan(document.getElementById('ang-target').value) || 0;
  if (!nama)   { toast('Nama anggaran wajib diisi', 'error'); return; }
  if (!target) { toast('Target dana wajib diisi', 'error'); return; }
  try {
    await addDoc(collection(db, 'lk_anggaran'), {
      nama,
      kategori: document.getElementById('ang-kategori').value,
      target,
      tgl:    document.getElementById('ang-tgl').value,
      ket:    document.getElementById('ang-ket').value.trim(),
      status: 'rencana',
      ...inputByFields(),
      createdAt: serverTimestamp(),
    });
    ['ang-nama', 'ang-target', 'ang-tgl', 'ang-ket'].forEach(id => { document.getElementById(id).value = ''; });
    toast('Rencana anggaran disimpan ✓');
  } catch (e) {
    toast('Gagal menyimpan: ' + e.message, 'error');
  }
});

document.getElementById('tbody-anggaran').addEventListener('click', e => {
  const delId = e.target.dataset.delAng;
  if (!delId) return;
  confirmDelete('Hapus rencana anggaran ini?', async () => {
    try {
      await deleteDoc(doc(db, 'lk_anggaran', delId));
      toast('Anggaran dihapus');
    } catch (err) {
      toast('Gagal: ' + err.message, 'error');
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// PIUTANG
// ═══════════════════════════════════════════════════════════════════════════════
function piutangStats(id) {
  const records  = piutangBayar.filter(b => b.piutangId === id);
  const dibayar  = records.filter(b => !b.type || b.type === 'bayar').reduce((a, b) => a + Number(b.jumlah || 0), 0);
  const diambil  = records.filter(b => b.type === 'ambil').reduce((a, b) => a + Number(b.jumlah || 0), 0);
  return { dibayar, diambil };
}

function nextCicilanDate(tglMulai, cicilanPerBulan, dibayar, total) {
  if (!tglMulai || !cicilanPerBulan) return '–';
  const sisa = total - dibayar;
  if (sisa <= 0) return '–';
  const start = new Date(tglMulai);
  const bulanSudah = Math.floor(dibayar / cicilanPerBulan);
  const next = new Date(start);
  next.setMonth(next.getMonth() + bulanSudah);
  return next.toISOString().slice(0, 10);
}

// Hapus piutang ikut menghapus cicilan & entri kasnya — semuanya harus boleh dihapus
function canRemovePiutang(p) {
  return canRemove(p)
    && piutangBayar.filter(b => b.piutangId === p.id).every(canRemove)
    && kasirData.filter(k => k.sumberPiutangId === p.id).every(canRemove);
}

function renderPiutang() {
  const tbody = document.getElementById('tbody-piutang');
  if (!tbody) return;
  if (!piutangData.length) {
    tbody.innerHTML = '<tr><td colspan="10" class="empty-note">Belum ada data piutang</td></tr>';
    ['tfoot-piu-pinjaman','tfoot-piu-bayar','tfoot-piu-sisa'].forEach(id => setEl(id, rupiah(0)));
    return;
  }
  const isReadOnly = currentRole === 'pemilik';
  tbody.innerHTML = '';
  let totPinjaman = 0, totBayar = 0, totSisa = 0;

  piutangData.forEach(p => {
    const { dibayar, diambil } = piutangStats(p.id);
    const totalPinjaman = Number(p.jumlah || 0) + diambil;
    const sisa    = Math.max(0, totalPinjaman - dibayar);
    const lunas   = sisa <= 0 || p.status === 'lunas';
    const nextTgl = nextCicilanDate(p.tglCicilan, Number(p.cicilan || 0), dibayar, totalPinjaman);

    if (!lunas) { totPinjaman += totalPinjaman; totBayar += dibayar; totSisa += sisa; }

    const pct = totalPinjaman > 0 ? Math.min(100, Math.round(dibayar / totalPinjaman * 100)) : 0;
    const tr  = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${esc(p.nama)}</strong>${p.ket ? `<br><small style="color:var(--text-muted)">${esc(p.ket)}</small>` : ''}</td>
      <td>${esc(p.tgl || '–')}</td>
      <td>${rupiah(totalPinjaman)}${diambil > 0 ? `<br><small style="color:#0891b2">+${rupiah(diambil)} ambil lagi</small>` : ''}</td>
      <td>
        ${rupiah(dibayar)}
        <div style="height:4px;background:#e2e8f0;border-radius:2px;margin-top:4px;width:80px">
          <div style="height:4px;background:${lunas?'#16a34a':'#0891b2'};border-radius:2px;width:${pct}%"></div>
        </div>
      </td>
      <td class="${sisa > 0 ? 'text-red' : 'text-green'}"><strong>${rupiah(sisa)}</strong></td>
      <td>${p.cicilan ? rupiah(p.cicilan) + '/bln' : '–'}</td>
      <td>${nextTgl !== '–' ? `<span style="font-weight:600">${nextTgl}</span>` : '–'}</td>
      <td>${lunas ? '<span class="badge badge-lunas">✓ Lunas</span>' : '<span class="badge badge-hutang">Aktif</span>'}</td>
      <td>${inputByBadge(p)}${p.createdAt?.toDate ? `<br><small style="color:#9ca3af">input ${esc(p.createdAt.toDate().toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }))}</small>` : ''}</td>
      <td>
        <div style="display:flex;gap:4px;flex-wrap:wrap">
          <button class="btn-sm btn-sm-gray" data-riwayat-piu="${esc(p.id)}">📋 Riwayat</button>
          ${!isReadOnly && !lunas ? `<button class="btn-sm btn-sm-blue" data-catat-bayar="${esc(p.id)}" data-nama="${esc(p.nama)}" data-cicilan="${p.cicilan||0}">💰 Catat Bayar</button>` : ''}
          ${!isReadOnly && !lunas ? `<button class="btn-sm btn-sm-orange" data-ambil-lagi="${esc(p.id)}" data-nama="${esc(p.nama)}">💸 Ambil Lagi</button>` : ''}
          ${currentRole === 'developer' ? `<button class="btn-sm btn-sm-blue" data-edit-piutang="${esc(p.id)}">✏️ Edit</button>` : ''}
          ${canRemovePiutang(p) ? `<button class="btn-sm btn-sm-red" data-del-piutang="${esc(p.id)}">Hapus</button>` : ''}
        </div>
      </td>
    `;
    tbody.appendChild(tr);

    // Baris detail riwayat (tersembunyi)
    const trDetail = document.createElement('tr');
    trDetail.id = `riwayat-row-${p.id}`;
    trDetail.style.display = 'none';
    trDetail.innerHTML = `<td colspan="10" style="padding:0;background:#f8fafc">
      <div style="padding:12px 16px">
        <strong style="font-size:13px;color:#0891b2">📋 Riwayat Pembayaran — ${esc(p.nama)}</strong>
        <table style="width:100%;margin-top:8px;font-size:12px;border-collapse:collapse">
          <thead>
            <tr style="background:#e0f2fe;color:#075985">
              <th style="padding:6px 8px;text-align:left;border-radius:4px 0 0 4px">Tanggal</th>
              <th style="padding:6px 8px;text-align:right">Jumlah</th>
              <th style="padding:6px 8px;text-align:left">Keterangan</th>
              <th style="padding:6px 8px;text-align:left;border-radius:0 4px 4px 0">Diinput Oleh</th>
            </tr>
          </thead>
          <tbody id="riwayat-piu-${esc(p.id)}">
            <tr><td colspan="4" style="padding:8px;color:#9ca3af;text-align:center">Memuat…</td></tr>
          </tbody>
        </table>
      </div>
    </td>`;
    tbody.appendChild(trDetail);
  });

  setEl('tfoot-piu-pinjaman', rupiah(totPinjaman));
  setEl('tfoot-piu-bayar',    rupiah(totBayar));
  setEl('tfoot-piu-sisa',     rupiah(totSisa));
}

// ── Edit piutang: form yang sama dipakai untuk tambah & edit ──
let editingPiuId = null;

// Entri kas "pinjaman awal" milik piutang (bukan entri cicilan / ambil lagi)
const kasAwalPiutang = piuId => kasirData.find(k => k.sumberPiutangId === piuId && !k.sumberPiutangBayarId);
const sumberDariKas  = k => !k ? 'none' : (!k.via || k.via === 'tunai') ? 'tunai' : (k.rekeningId || 'tunai');

function resetFormPiutang() {
  editingPiuId = null;
  ['piu-nama','piu-jumlah','piu-tgl','piu-cicilan','piu-tgl-cicilan','piu-ket'].forEach(id => { document.getElementById(id).value = ''; });
  document.getElementById('piu-tgl').value    = today();
  document.getElementById('piu-sumber').value = ''; updatePiuSumberHint();
  document.getElementById('piu-form-title').textContent = 'Tambah Piutang';
  document.getElementById('btn-simpan-piutang').textContent = 'Simpan Piutang';
  document.getElementById('btn-batal-edit-piutang').style.display = 'none';
  updatePiuSumberHint();
}

function mulaiEditPiutang(p) {
  editingPiuId = p.id;
  document.getElementById('piu-nama').value        = p.nama || '';
  document.getElementById('piu-jumlah').value      = formatRibuan(p.jumlah || 0);
  document.getElementById('piu-tgl').value         = p.tgl || today();
  document.getElementById('piu-cicilan').value     = p.cicilan ? formatRibuan(p.cicilan) : '';
  document.getElementById('piu-tgl-cicilan').value = p.tglCicilan || '';
  document.getElementById('piu-ket').value         = p.ket || '';
  document.getElementById('piu-sumber').value      = sumberDariKas(kasAwalPiutang(p.id));
  document.getElementById('piu-form-title').textContent = `Edit Piutang — ${p.nama || ''}`;
  document.getElementById('btn-simpan-piutang').textContent = '💾 Simpan Perubahan';
  document.getElementById('btn-batal-edit-piutang').style.display = '';
  updatePiuSumberHint();
  document.getElementById('form-piutang-wrap').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

document.getElementById('btn-batal-edit-piutang')?.addEventListener('click', resetFormPiutang);

async function simpanEditPiutang({ nama, jumlah, tgl, sumber, ket }) {
  const p = piutangData.find(x => x.id === editingPiuId);
  if (!p) { resetFormPiutang(); return; }
  const kasLama = kasAwalPiutang(p.id);
  const sumberLama = sumberDariKas(kasLama);
  // Entri kas hanya diganti bila sumber, jumlah, atau tanggal berubah
  const kasBerubah = sumber !== sumberLama
    || (kasLama && (Number(kasLama.jumlah || 0) !== jumlah || kasLama.tgl !== tgl));
  if (kasBerubah && kasLama && !canRemove(kasLama)) {
    toast('Sumber uang piutang ini hanya bisa diubah oleh pencatatnya atau Owner', 'error');
    return;
  }
  const batch = writeBatch(db);
  batch.update(doc(db, 'lk_piutang', p.id), {
    nama, jumlah, tgl, ket,
    cicilan:    parseRibuan(document.getElementById('piu-cicilan').value) || 0,
    tglCicilan: document.getElementById('piu-tgl-cicilan').value,
  });
  if (kasBerubah) {
    // Hapus lalu buat ulang (bukan update) — pengurus tidak boleh mengubah entri kas,
    // tapi boleh menghapus/membuat entri kas yang tertaut ke piutang
    if (kasLama) batch.delete(doc(db, 'lk_kasir', kasLama.id));
    if (sumber !== 'none') {
      batch.set(doc(collection(db, 'lk_kasir')), {
        tgl, jumlah,
        jenis: 'pengeluaran', kategori: 'piutang', supplierId: null,
        via:        sumber === 'tunai' ? 'tunai' : 'transfer',
        rekeningId: sumber === 'tunai' ? null : sumber,
        ket:        `Auto — pinjaman ke ${nama}${ket ? ` (${ket})` : ''}`,
        sumberPiutangId: p.id,
        ...(kasLama?.sumberPengajuanId ? { sumberPengajuanId: kasLama.sumberPengajuanId, sumberPengajuanOleh: kasLama.sumberPengajuanOleh || '' } : {}),
        ...inputByFields(),
        createdAt: serverTimestamp(),
      });
    }
  }
  await batch.commit();
  resetFormPiutang();
  toast(kasBerubah ? 'Piutang diperbarui & saldo kas disesuaikan ✓' : 'Piutang diperbarui ✓');
}

// Tambah piutang baru (atau simpan perubahan bila sedang edit)
document.getElementById('btn-simpan-piutang').addEventListener('click', async () => {
  const nama   = document.getElementById('piu-nama').value.trim();
  const jumlah = parseRibuan(document.getElementById('piu-jumlah').value) || 0;
  const tgl    = document.getElementById('piu-tgl').value;
  if (!nama || !jumlah || !tgl) { toast('Nama, jumlah, dan tanggal wajib diisi', 'error'); return; }
  const sumber = document.getElementById('piu-sumber').value;
  if (!sumber) { toast('Pilih "Uang diserahkan dari mana": Tunai / rekening, atau "Tidak dicatat ke kas" untuk piutang lama / barang dibawa dulu', 'error'); document.getElementById('piu-sumber').focus(); return; }
  const ket    = document.getElementById('piu-ket').value.trim();
  // Pinjaman yang uangnya sudah keluar lewat Pengajuan/Kasir jangan dipotong dari kas lagi
  if (sumber !== 'none') {
    const hari = t => new Date(t + 'T00:00:00').getTime() / 864e5;
    const mirip = kasirData.filter(k => k.jenis === 'pengeluaran' && Number(k.jumlah) === jumlah && k.tgl && Math.abs(hari(k.tgl) - hari(tgl)) <= 7
      && !(editingPiuId && k.sumberPiutangId === editingPiuId));
    if (mirip.length && !confirm(`Sudah ada pengeluaran kas ${rupiah(jumlah)} di sekitar tanggal ini:\n` + mirip.slice(0, 3).map(k => `• ${k.tgl} — ${k.ket || getKategoriLabel(k.kategori)}${k.sumberPengajuanOleh ? ' (pengajuan ' + k.sumberPengajuanOleh + ')' : ''}`).join('\n')
      + `\n\nKalau itu uang pinjaman yang sama, pilih sumber "— Tidak dicatat ke kas" supaya kas tidak terpotong dua kali.\n\nOK = tetap potong kas\nBatal = kembali`)) { document.getElementById('piu-sumber').focus(); return; }
  }
  if (editingPiuId && currentRole === 'developer') {
    try { await simpanEditPiutang({ nama, jumlah, tgl, sumber, ket }); }
    catch (e) { toast('Gagal: ' + e.message, 'error'); }
    return;
  }
  try {
    // Uang yang dipinjamkan keluar dari kas (kecuali "tidak dicatat ke kas")
    const batch  = writeBatch(db);
    const piuRef = doc(collection(db, 'lk_piutang'));
    batch.set(piuRef, {
      nama, jumlah, tgl,
      cicilan:    parseRibuan(document.getElementById('piu-cicilan').value) || 0,
      tglCicilan: document.getElementById('piu-tgl-cicilan').value,
      ket,
      status:     'aktif',
      ...inputByFields(),
      createdAt:  serverTimestamp(),
    });
    if (sumber !== 'none') {
      batch.set(doc(collection(db, 'lk_kasir')), {
        tgl, jumlah,
        jenis: 'pengeluaran', kategori: 'piutang', supplierId: null,
        via:        sumber === 'tunai' ? 'tunai' : 'transfer',
        rekeningId: sumber === 'tunai' ? null : sumber,
        ket:        `Auto — pinjaman ke ${nama}${ket ? ` (${ket})` : ''}`,
        sumberPiutangId: piuRef.id,
        ...inputByFields(),
        createdAt: serverTimestamp(),
      });
    }
    await batch.commit();
    resetFormPiutang();
    toast('Piutang berhasil disimpan ✓');
  } catch (e) { toast('Gagal: ' + e.message, 'error'); }
});

// Klik tabel piutang: riwayat, catat bayar, atau hapus
document.getElementById('tbody-piutang').addEventListener('click', e => {
  const riwId = e.target.dataset.riwayatPiu;
  if (riwId) {
    const row = document.getElementById(`riwayat-row-${riwId}`);
    if (!row) return;
    const isOpen = row.style.display !== 'none';
    row.style.display = isOpen ? 'none' : '';
    if (!isOpen) {
      const tbody = document.getElementById(`riwayat-piu-${riwId}`);
      const bayar = piutangBayar.filter(b => b.piutangId === riwId)
        .sort((a, b) => (a.tgl || '') < (b.tgl || '') ? -1 : 1);
      if (!bayar.length) {
        tbody.innerHTML = '<tr><td colspan="4" style="padding:8px;color:#9ca3af;text-align:center">Belum ada riwayat</td></tr>';
      } else {
        tbody.innerHTML = bayar.map(b => {
          const isAmbil = b.type === 'ambil';
          return `
          <tr style="border-top:1px solid #e2e8f0;background:${isAmbil ? '#fff7ed' : 'transparent'}">
            <td style="padding:6px 8px">${esc(b.tgl || '–')}</td>
            <td style="padding:6px 8px;text-align:right;font-weight:600;color:${isAmbil ? '#d97706' : '#16a34a'}">
              ${isAmbil ? '−' : '+'}${rupiah(b.jumlah)}
            </td>
            <td style="padding:6px 8px">
              ${isAmbil
                ? '<span style="background:#fef3c7;color:#92400e;font-size:11px;padding:2px 6px;border-radius:4px">💸 Ambil</span>'
                : '<span style="background:#dcfce7;color:#166534;font-size:11px;padding:2px 6px;border-radius:4px">✓ Bayar</span>'}
              ${b.ket ? `<span style="color:#6b7280;margin-left:4px">${esc(b.ket)}</span>` : ''}
            </td>
            <td style="padding:6px 8px;color:#6b7280">${esc(nm(b.inputByNama) || b.inputBy || '–')}</td>
          </tr>`;
        }).join('');
      }
    }
    return;
  }

  const ambilId = e.target.dataset.ambilLagi;
  if (ambilId) {
    const nama = e.target.dataset.nama;
    ambilLagiId = ambilId;
    document.getElementById('ambil-piutang-id').value = ambilId;
    document.getElementById('panel-ambil-title').textContent = `Catat Pengambilan Uang — ${nama}`;
    document.getElementById('ambil-tgl').value    = today();
    document.getElementById('ambil-jumlah').value = '';
    document.getElementById('ambil-ket').value    = '';
    document.getElementById('ambil-sumber').value = 'tunai';
    document.getElementById('panel-catat-bayar').style.display = 'none';
    const panel = document.getElementById('panel-ambil-lagi');
    panel.style.display = '';
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }

  const catId = e.target.dataset.catatBayar;
  if (catId) {
    const nama    = e.target.dataset.nama;
    const cicilan = e.target.dataset.cicilan;
    document.getElementById('bayar-piutang-id').value = catId;
    document.getElementById('panel-bayar-title').textContent = `Catat Pembayaran — ${nama}`;
    document.getElementById('bayar-tgl').value    = today();
    document.getElementById('bayar-jumlah').value = cicilan > 0 ? formatRibuan(cicilan) : '';
    document.getElementById('bayar-ket').value    = '';
    document.getElementById('bayar-piu-sumber').value = 'tunai';
    document.getElementById('panel-ambil-lagi').style.display = 'none';
    const panel = document.getElementById('panel-catat-bayar');
    panel.style.display = '';
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  const editId = e.target.dataset.editPiutang;
  if (editId) {
    const p = piutangData.find(x => x.id === editId);
    if (p && currentRole === 'developer') mulaiEditPiutang(p);   // edit piutang khusus Owner
    return;
  }
  const delId = e.target.dataset.delPiutang;
  if (!delId) return;
  const p = piutangData.find(x => x.id === delId);
  confirmDelete(`Hapus piutang <strong>${esc(p?.nama || '')}</strong>? Riwayat bayar beserta entri kas cicilannya ikut terhapus.`, async () => {
    try {
      // Satu batch: piutang + semua cicilan + entri kas terkait terhapus bersamaan
      const batch = writeBatch(db);
      batch.delete(doc(db, 'lk_piutang', delId));
      piutangBayar.filter(b => b.piutangId === delId).forEach(b => batch.delete(doc(db, 'lk_piutang_bayar', b.id)));
      kasirData.filter(k => k.sumberPiutangId === delId).forEach(k => batch.delete(doc(db, 'lk_kasir', k.id)));
      await batch.commit();
      toast('Piutang dihapus');
    } catch (err) { toast('Gagal: ' + err.message, 'error'); }
  });
});

// Catat cicilan (type 'bayar') atau pengambilan tambahan (type 'ambil') piutang,
// sekaligus entri kas: cicilan = pemasukan, ambil lagi = pengeluaran.
// sumber 'none' = hanya catat di piutang, saldo kas tidak berubah.
async function simpanPiutangBayar({ piuId, jumlah, tgl, type, ket, sumber, nama }) {
  const batch    = writeBatch(db);
  const bayarRef = doc(collection(db, 'lk_piutang_bayar'));
  const kasirRef = sumber !== 'none' ? doc(collection(db, 'lk_kasir')) : null;
  batch.set(bayarRef, {
    piutangId: piuId, jumlah, tgl, type, ket,
    kasirDocId: kasirRef?.id || null,
    ...inputByFields(),
    createdAt: serverTimestamp(),
  });
  if (kasirRef) {
    const isBayar = type === 'bayar';
    batch.set(kasirRef, {
      tgl, jumlah,
      jenis:      isBayar ? 'pemasukan' : 'pengeluaran',
      kategori:   isBayar ? 'terima-piutang' : 'piutang',
      supplierId: null,
      via:        sumber === 'tunai' ? 'tunai' : 'transfer',
      rekeningId: sumber === 'tunai' ? null : sumber,
      ket:        `Auto — ${isBayar ? 'cicilan' : 'ambil lagi'} piutang ${nama}${ket ? ` (${ket})` : ''}`,
      sumberPiutangId:      piuId,
      sumberPiutangBayarId: bayarRef.id,
      ...inputByFields(),
      createdAt: serverTimestamp(),
    });
  }
  await batch.commit();
}

// Simpan pembayaran
document.getElementById('btn-simpan-bayar-piutang').addEventListener('click', async () => {
  const piuId  = document.getElementById('bayar-piutang-id').value;
  const jumlah = parseRibuan(document.getElementById('bayar-jumlah').value) || 0;
  const tgl    = document.getElementById('bayar-tgl').value;
  if (!jumlah || !tgl) { toast('Tanggal dan jumlah wajib diisi', 'error'); return; }
  try {
    const p = piutangData.find(x => x.id === piuId);
    await simpanPiutangBayar({
      piuId, jumlah, tgl, type: 'bayar',
      ket:    document.getElementById('bayar-ket').value.trim(),
      sumber: document.getElementById('bayar-piu-sumber').value,
      nama:   p?.nama || '',
    });
    // Cek apakah sudah lunas
    if (p) {
      const { dibayar, diambil } = piutangStats(piuId);
      const totalBayarBaru = dibayar + jumlah;
      const totalPinjaman  = Number(p.jumlah || 0) + diambil;
      if (totalBayarBaru >= totalPinjaman) {
        await updateDoc(doc(db, 'lk_piutang', piuId), { status: 'lunas' });
        toast('Pembayaran dicatat — Piutang LUNAS! 🎉');
      } else {
        toast('Pembayaran berhasil dicatat ✓');
      }
    }
    document.getElementById('panel-catat-bayar').style.display = 'none';
  } catch (e) { toast('Gagal: ' + e.message, 'error'); }
});

// Simpan pengambilan tambahan (ambil lagi)
let ambilLagiId = null;

document.getElementById('panel-catat-bayar').insertAdjacentHTML('afterend', `
  <div id="panel-ambil-lagi" class="form-card" style="display:none;margin-top:16px;border-top-color:#f59e0b">
    <h3 id="panel-ambil-title">Catat Pengambilan Uang</h3>
    <input type="hidden" id="ambil-piutang-id" />
    <div class="form-grid">
      <div class="form-group">
        <label>Tanggal Ambil</label>
        <input type="date" id="ambil-tgl" />
      </div>
      <div class="form-group">
        <label>Jumlah Diambil (Rp)</label>
        <input type="text" inputmode="numeric" autocomplete="off" id="ambil-jumlah" placeholder="0" />
      </div>
      <div class="form-group">
        <label>Diambil dari</label>
        <select id="ambil-sumber"></select>
      </div>
      <div class="form-group">
        <label>Keterangan</label>
        <input type="text" id="ambil-ket" placeholder="Opsional" />
      </div>
    </div>
    <button class="btn-primary" id="btn-simpan-ambil">Simpan Pengambilan</button>
    <button class="btn-outline" id="btn-batal-ambil" style="margin-left:8px">Batal</button>
  </div>
`);

// Daftarkan field ambil-jumlah ke auto-format
(function() {
  const el = document.getElementById('ambil-jumlah');
  el.addEventListener('input', () => {
    const raw = el.value.replace(/\./g, '').replace(/[^0-9]/g, '');
    el.value = raw ? Number(raw).toLocaleString('id-ID') : '';
  });
})();

document.getElementById('btn-batal-ambil').addEventListener('click', () => {
  document.getElementById('panel-ambil-lagi').style.display = 'none';
  ambilLagiId = null;
});

document.getElementById('btn-simpan-ambil').addEventListener('click', async () => {
  const piuId  = document.getElementById('ambil-piutang-id').value;
  const jumlah = parseRibuan(document.getElementById('ambil-jumlah').value) || 0;
  const tgl    = document.getElementById('ambil-tgl').value;
  if (!jumlah || !tgl) { toast('Tanggal dan jumlah wajib diisi', 'error'); return; }
  try {
    await simpanPiutangBayar({
      piuId, jumlah, tgl, type: 'ambil',
      ket:    document.getElementById('ambil-ket').value.trim(),
      sumber: document.getElementById('ambil-sumber').value,
      nama:   piutangData.find(x => x.id === piuId)?.nama || '',
    });
    toast('Pengambilan berhasil dicatat ✓');
    document.getElementById('panel-ambil-lagi').style.display = 'none';
    ambilLagiId = null;
  } catch (e) { toast('Gagal: ' + e.message, 'error'); }
});

document.getElementById('btn-batal-bayar-piutang').addEventListener('click', () => {
  document.getElementById('panel-catat-bayar').style.display = 'none';
});

// ═══════════════════════════════════════════════════════════════════════════════
// REKENING
// ═══════════════════════════════════════════════════════════════════════════════
function renderRekening() {
  const tbody = document.getElementById('tbody-rekening');
  if (!tbody) return;
  if (!rekening.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-note">Belum ada rekening</td></tr>';
    return;
  }
  tbody.innerHTML = '';
  const bolehUbahRek = ['developer', 'pengurus'].includes(currentRole);   // sama dengan form saldo/rekening
  const bolehUbahSaldo = currentRole === 'developer';                       // koreksi saldo hanya Owner
  rekening.forEach(r => {
    const saldoAwal   = Number(r.saldoAwal || 0);
    const mutMasuk    = mutasiData.filter(m => m.ke   === r.id).reduce((a, m) => a + Number(m.jumlah || 0), 0);
    const mutKeluar   = mutasiData.filter(m => m.dari === r.id).reduce((a, m) => a + Number(m.jumlah || 0), 0);
    const saldoSkrng  = saldoAwal
      + kasirData.filter(k => k.rekeningId === r.id)
          .reduce((a, k) => a + (k.jenis === 'pemasukan' ? 1 : -1) * Number(k.jumlah || 0), 0)
      + mutMasuk - mutKeluar;
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${esc(r.nama)}</strong></td>
      <td>${esc(r.bank)}</td>
      <td>${esc(r.noRek || '–')}</td>
      <td class="cell-saldo-awal" data-rek-id="${esc(r.id)}">
        <div class="saldo-awal-display" style="display:flex;align-items:center;gap:6px">
          <span>${rupiah(saldoAwal)}</span>
          ${bolehUbahSaldo ? `<button class="btn-sm btn-sm-blue" data-edit-saldo-rek="${esc(r.id)}" data-current="${saldoAwal}" data-sekarang="${saldoSkrng}" title="Koreksi saldo (hanya Owner)">✏️</button>` : ''}
        </div>
      </td>
      <td class="${saldoSkrng >= 0 ? 'text-green' : 'text-red'}"><strong>${rupiah(saldoSkrng)}</strong></td>
      <td>
        ${bolehUbahRek ? `<button class="btn-sm btn-sm-red" data-del-rek="${esc(r.id)}">Hapus</button>` : ''}
      </td>
    `;
    tbody.appendChild(tr);
  });
}

document.getElementById('btn-simpan-saldo-tunai').addEventListener('click', async () => {
  const val = parseRibuan(document.getElementById('saldo-awal-tunai').value) || 0;
  try {
    const lama = saldoAwalTunai;
    await setDoc(doc(db, 'lk_settings', 'saldo-awal'), { tunai: val }, { merge: true });
    if (val !== lama) addDoc(collection(db, 'lk_log_privat'), { jenis: 'koreksi-saldo', rekeningId: 'tunai', rekeningNama: 'Tunai (saldo awal)', saldoAwalLama: lama, saldoAwalBaru: val,
      saldoLama: lama, saldoBaru: val, selisih: val - lama, catatan: '', oleh: currentUserData?.nama || 'Owner', at: serverTimestamp() }).catch(() => {});
    toast('Saldo awal tunai disimpan ✓');
  } catch (e) {
    toast('Gagal: ' + e.message, 'error');
  }
});

document.getElementById('btn-simpan-rek').addEventListener('click', async () => {
  const nama      = document.getElementById('rek-nama').value.trim();
  const bank      = document.getElementById('rek-bank').value.trim();
  const noRek     = document.getElementById('rek-norek').value.trim();
  const saldoAwal = parseRibuan(document.getElementById('rek-saldo-awal').value) || 0;
  if (!nama || !bank) { toast('Nama dan bank wajib diisi', 'error'); return; }
  try {
    await addDoc(collection(db, 'lk_rekening'), { nama, bank, noRek, saldoAwal, createdAt: serverTimestamp(), ...inputByFields() });
    ['rek-nama', 'rek-bank', 'rek-norek', 'rek-saldo-awal'].forEach(id => { document.getElementById(id).value = ''; });
    toast('Rekening berhasil ditambahkan');
  } catch (e) {
    toast('Gagal menyimpan: ' + e.message, 'error');
  }
});

document.getElementById('tbody-rekening').addEventListener('click', async e => {
  // Hapus rekening
  const delId = e.target.dataset.delRek;
  if (delId) {
    const r = rekening.find(x => x.id === delId);
    confirmDelete(`Hapus rekening <strong>${esc(r?.nama || '')}</strong>?<br><small style="color:var(--text-muted)">Riwayat transaksi tidak ikut terhapus.</small>`, async () => {
      try { await deleteDoc(doc(db, 'lk_rekening', delId)); toast('Rekening dihapus'); }
      catch (err) { toast('Gagal menghapus: ' + err.message, 'error'); }
    });
    return;
  }

  // Edit saldo awal rekening — inline di sel tabel
  const editId = e.target.dataset.editSaldoRek;
  if (editId) {
    const cell    = document.querySelector(`.cell-saldo-awal[data-rek-id="${editId}"]`);
    if (!cell || cell.querySelector('.inline-saldo-input')) return; // sudah terbuka
    const current = Number(e.target.dataset.current) || 0, sekarang = Number(e.target.dataset.sekarang) || 0;
    cell.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:4px;min-width:220px" data-awal="${current}" data-sekarang="${sekarang}">
        <select class="inline-saldo-mode" style="font-size:12px;padding:3px 6px">
          <option value="sekarang">Saldo sekarang (sesuai bank)</option>
          <option value="awal">Saldo awal</option>
        </select>
        <input class="inline-saldo-input" type="text" inputmode="numeric" value="${formatRibuan(sekarang)}"
          style="width:150px;border:1.5px solid #16a34a;border-radius:6px;padding:4px 8px;font-size:13px;outline:none" />
        <input class="inline-saldo-cat" type="text" placeholder="Catatan pribadi (opsional)" style="width:180px;font-size:12px;padding:3px 6px" />
        <div style="display:flex;gap:4px"><button class="btn-sm btn-sm-green" data-save-saldo-rek="${editId}">✓ Simpan</button>
        <button class="btn-sm btn-sm-red"   data-cancel-saldo-rek="${editId}">✗</button></div>
        <small style="color:#64748b">Tidak muncul di riwayat transaksi. Catatan hanya terlihat oleh Anda.</small>
      </div>`;
    const box = cell.firstElementChild, inp = box.querySelector('.inline-saldo-input');
    box.querySelector('.inline-saldo-mode').addEventListener('change', ev => { inp.value = formatRibuan(ev.target.value === 'awal' ? current : sekarang); });
    inp.addEventListener('input', () => { const n = parseRibuan(inp.value) || 0; inp.value = n ? formatRibuan(n) : ''; });
    cell.querySelector('.inline-saldo-input').focus();
    return;
  }

  // Simpan inline saldo awal
  const saveId = e.target.dataset.saveSaldoRek;
  if (saveId) {
    const cell  = document.querySelector(`.cell-saldo-awal[data-rek-id="${saveId}"]`);
    const box = cell?.firstElementChild, mode = box?.querySelector('.inline-saldo-mode')?.value || 'awal';
    const nilai = parseRibuan(box?.querySelector('.inline-saldo-input')?.value) || 0;
    const awalLama = Number(box?.dataset.awal) || 0, sekarangLama = Number(box?.dataset.sekarang) || 0;
    // "Saldo sekarang": geser saldo awal sebesar selisihnya, transaksi tidak berubah
    const newVal = mode === 'sekarang' ? awalLama + (nilai - sekarangLama) : nilai;
    try {
      await updateDoc(doc(db, 'lk_rekening', saveId), { saldoAwal: newVal });
      if (newVal !== awalLama) await addDoc(collection(db, 'lk_log_privat'), { jenis: 'koreksi-saldo', rekeningId: saveId, rekeningNama: rekeningName(saveId),
        saldoAwalLama: awalLama, saldoAwalBaru: newVal, saldoLama: sekarangLama, saldoBaru: sekarangLama + (newVal - awalLama), selisih: newVal - awalLama,
        catatan: box?.querySelector('.inline-saldo-cat')?.value.trim() || '', oleh: currentUserData?.nama || 'Owner', at: serverTimestamp() }).catch(() => {});
      toast('Saldo diperbarui ✓');
    } catch (err) {
      toast('Gagal: ' + err.message, 'error');
    }
    return;
  }

  // Batal edit inline
  const cancelId = e.target.dataset.cancelSaldoRek;
  if (cancelId) {
    renderRekening(); // re-render untuk kembali ke tampilan normal
    return;
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// BACKUP & EXPORT
// ═══════════════════════════════════════════════════════════════════════════════
const BACKUP_INTERVAL_HARI = 7;
const BACKUP_ROLES         = ['developer', 'pengurus'];  // restore tetap hanya developer

// Semua koleksi data app (tanpa prefix lk_) — dipakai backup, restore & migrasi
const LK_KOLEKSI = [
  'suppliers', 'pembelian', 'kasir', 'users', 'rekening', 'po', 'anggaran', 'mutasi',
  'piutang', 'piutang_bayar', 'pengajuan_kas', 'kategori', 'settings', 'tutup_kasir',
];

// Timestamp Firestore tidak bisa langsung jadi JSON — simpan sebagai { __ts: millis }
const encodeBackup = v =>
  v instanceof Timestamp ? { __ts: v.toMillis() }
  : Array.isArray(v) ? v.map(encodeBackup)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encodeBackup(x)]))
  : v;
const decodeBackup = v =>
  Array.isArray(v) ? v.map(decodeBackup)
  : v && typeof v === 'object'
    ? ('__ts' in v ? Timestamp.fromMillis(v.__ts) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decodeBackup(x)])))
  : v;

window.exportBackupJSON = async function() {
  if (!BACKUP_ROLES.includes(currentRole)) { toast('Anda tidak punya akses backup', 'error'); return; }
  try {
    toast('Menyiapkan backup...');
    const collections = {};
    let total = 0;
    for (const name of LK_KOLEKSI) {
      const snap = await getDocs(collection(db, 'lk_' + name));
      collections[name] = Object.fromEntries(snap.docs.map(d => [d.id, encodeBackup(d.data())]));
      total += snap.size;
    }
    const backup = { app: 'laporan-keuangan', version: 2, exportDate: new Date().toISOString(), collections };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `LapKeu_backup_${today()}.json`;
    a.click();
    await setDoc(doc(db, 'lk_settings', 'backup'), {
      lastAt: serverTimestamp(), byNama: currentUserData?.nama || currentUser?.email || '',
    });
    toast(`Backup berhasil diunduh (${total} data)`);
  } catch (e) {
    toast('Backup gagal: ' + e.message, 'error');
  }
};

document.getElementById('restore-file')?.addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (currentRole !== 'developer') { toast('Hanya Admin', 'error'); return; }
  let backup;
  try {
    backup = JSON.parse(await file.text());
  } catch {
    toast('File bukan backup yang valid', 'error');
    return;
  }
  if (backup?.app !== 'laporan-keuangan' || backup.version !== 2) {
    toast('Format backup tidak dikenali (hanya backup versi baru yang bisa di-restore)', 'error');
    return;
  }
  const total = Object.values(backup.collections).reduce((a, c) => a + Object.keys(c).length, 0);
  const tgl   = new Date(backup.exportDate).toLocaleString('id-ID');
  confirmDelete(`Restore <strong>${total}</strong> data dari backup tanggal <strong>${tgl}</strong>?<br><br>Data dengan ID yang sama akan dikembalikan ke isi saat backup. Data yang dibuat setelah backup tidak dihapus.`, async () => {
    try {
      toast('Restore berjalan, jangan tutup halaman...');
      for (const [name, docs] of Object.entries(backup.collections)) {
        if (!LK_KOLEKSI.includes(name)) continue;
        for (const [id, data] of Object.entries(docs)) {
          await setDoc(doc(db, 'lk_' + name, id), decodeBackup(data));
        }
      }
      toast(`Restore selesai — ${total} data dikembalikan`);
    } catch (err) {
      toast('Restore gagal: ' + err.message, 'error');
    }
  }, 'Restore');
});

window.exportExcelFinansial = function() {
  if (typeof XLSX === 'undefined') { toast('Library Excel belum dimuat, coba lagi', 'error'); return; }
  const wb = XLSX.utils.book_new();

  const sheetKasir = XLSX.utils.json_to_sheet(kasirData.map(k => ({
    Tanggal: k.tgl, Jenis: k.jenis, Kategori: getKategoriLabel(k.kategori),
    'Jumlah (Rp)': k.jumlah, Keterangan: k.ket || '', 'Input Oleh': k.inputByNama || '',
  })));
  XLSX.utils.book_append_sheet(wb, sheetKasir, 'Transaksi Kas');

  const sheetBeli = XLSX.utils.json_to_sheet(pembelian.map(p => ({
    Tanggal: p.tgl, Supplier: supplierName(p.supplierId), Jenis: p.jenis,
    Qty: p.qty, 'Harga (Rp)': p.harga, 'Total (Rp)': p.total,
    'Cara Bayar': p.caraBayar, 'Input Oleh': p.inputByNama || '',
  })));
  XLSX.utils.book_append_sheet(wb, sheetBeli, 'Pembelian');

  const sheetPiutang = XLSX.utils.json_to_sheet(piutangData.map(p => {
    const { dibayar, diambil } = piutangStats(p.id);
    return {
      Tanggal: p.tgl, Nama: p.nama, 'Jumlah (Rp)': p.jumlah,
      'Tambahan (Rp)': diambil, 'Dibayar (Rp)': dibayar,
      'Sisa (Rp)': Math.max(0, Number(p.jumlah || 0) + diambil - dibayar),
      Status: p.status || 'aktif', 'Input Oleh': p.inputByNama || '',
    };
  }));
  XLSX.utils.book_append_sheet(wb, sheetPiutang, 'Piutang');

  [sheetKasir, sheetBeli, sheetPiutang].forEach(ws => {
    const ref = XLSX.utils.decode_range(ws['!ref'] || 'A1');
    const cols = [];
    for (let C = ref.s.c; C <= ref.e.c; C++) {
      let max = 10;
      for (let R = ref.s.r; R <= ref.e.r; R++) {
        const cell = ws[XLSX.utils.encode_cell({r: R, c: C})];
        if (cell?.v != null) max = Math.min(40, Math.max(max, String(cell.v).length + 2));
      }
      cols.push({wch: max});
    }
    ws['!cols'] = cols;
  });

  XLSX.writeFile(wb, `LapKeu_export_${today()}.xlsx`);
  toast('Export Excel berhasil diunduh');
};

// ═══════════════════════════════════════════════════════════════════════════════
// Init default dates
// ═══════════════════════════════════════════════════════════════════════════════
document.getElementById('beli-tgl').value = today();
document.getElementById('kas-tgl').value  = today();
document.getElementById('po-tgl').value   = today();
document.getElementById('mut-tgl').value  = today();
document.getElementById('piu-tgl').value  = today();

// ═══════════════════════════════════════════════════════════════════════════════
// MIGRASI DATA — salin koleksi dari laporan-keuangan-hs ke harmoni-indonesia (lk_*)
// ═══════════════════════════════════════════════════════════════════════════════

document.getElementById('btn-migrasi')?.addEventListener('click', async () => {
  if (currentRole !== 'developer') { toast('Hanya Admin', 'error'); return; }
  const email    = document.getElementById('migrasi-email').value.trim();
  const password = document.getElementById('migrasi-password').value;
  const logEl    = document.getElementById('migrasi-log');
  const btn      = document.getElementById('btn-migrasi');
  if (!email || !password) { toast('Isi email & password akun lama', 'error'); return; }
  if (!confirm('Salin semua data dari project lama ke project baru? Dokumen dengan ID sama akan ditimpa.')) return;

  const log = msg => { logEl.textContent += msg + '\n'; };
  logEl.textContent = '';
  btn.disabled = true;
  try {
    log('Login ke project lama...');
    await signInWithEmailAndPassword(oldAuth, email, password);
    let total = 0;
    for (const name of LK_KOLEKSI) {
      const snap = await getDocs(collection(oldDb, name));
      for (const d of snap.docs) {
        await setDoc(doc(db, 'lk_' + name, d.id), d.data());
      }
      total += snap.size;
      log(`✓ ${name}: ${snap.size} dokumen`);
    }
    log(`Selesai — ${total} dokumen disalin.`);
    toast('Migrasi selesai');
  } catch (e) {
    console.error('Migrasi gagal:', e);
    log('✗ Gagal: ' + e.message);
    toast('Migrasi gagal: ' + e.message, 'error');
  } finally {
    await signOut(oldAuth).catch(() => {});
    btn.disabled = false;
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// TUTUP KASIR HARIAN — kasir menyalin struk "Penutupan Penjualan" mesin kasir.
// Dokumen lk_tutup_kasir/{tgl}. Saat disimpan, entri kas otomatis dibuat (sumberTutupKasir):
//   • penjualan tunai → via 'laci' (uang di laci kasir, belum di tangan pengurus)
//   • QRIS / transfer → langsung ke rekeningnya
//   • rincian kas keluar/masuk laci → pengeluaran/pemasukan via 'laci'
//   • selisih hitung laci → 'lainnya' via 'laci'
// Setoran (UL) memindahkan uang laci → tunai pengurus setelah pengurus/Owner menekan Terima.
// Status: 'menunggu' → 'diterima' | 'dikembalikan' (kasir perbaiki → 'menunggu').
// ═══════════════════════════════════════════════════════════════════════════════
let tkData = [];
let tkEditTgl = null;               // tanggal yang sedang diedit
let tkFormSiap = false;
const tkTerbuka = new Set();
const TK_MODAL = '__modal';         // kas masuk = tambahan modal dari pengurus (bukan pemasukan)
const isLaci = k => k?.via === 'laci';
const tkSetoranBersih = t => Number(t.setoran || 0) - tkTambahanModal(t);
const tkTambahanModal = t => (t.rincian || []).filter(r => r.kategori === TK_MODAL).reduce((a, r) => a + Number(r.jumlah || 0), 0);
const tkTerurut = () => [...tkData].sort((a, b) => String(a.tgl).localeCompare(String(b.tgl)));
const tkBisaInput  = () => ['developer', 'kasir'].includes(currentRole);
const tkBisaTerima = () => ['developer', 'pengurus'].includes(currentRole);
const tkBisaEdit = t => currentRole === 'developer' || (currentRole === 'kasir' && ['menunggu', 'dikembalikan'].includes(t.status));
const rpTanda = n => (n > 0 ? '+' : n < 0 ? '−' : '') + rupiah(Math.abs(n)).replace('Rp ', 'Rp ');

// Saldo laci untuk Dashboard
function tkSaldoAwalLaci() { return Number(tkTerurut()[0]?.modalAwal || 0); }
function tkSetoranDiterima() { return tkData.filter(t => t.status === 'diterima').reduce((a, t) => a + tkSetoranBersih(t), 0); }
function tkSetoranTransit()  { return tkData.filter(t => t.status !== 'diterima').reduce((a, t) => a + tkSetoranBersih(t), 0); }
function tkSaldoLaci() {
  return tkSaldoAwalLaci()
    + kasirData.filter(isLaci).reduce((a, k) => a + (k.jenis === 'pemasukan' ? 1 : -1) * Number(k.jumlah || 0), 0)
    - tkData.reduce((a, t) => a + tkSetoranBersih(t), 0);
}

// Angka bertanda (Kas Masuk-Keluar di struk bisa minus)
function parseTanda(s) {
  const str = String(s || '').trim();
  const neg = /^[-−–]/.test(str);
  const n = parseRibuan(str.replace(/[^0-9.,]/g, ''));
  return neg ? -n : n;
}
function formatInputRibuan(el) {
  const raw = el.value.replace(/[^0-9]/g, '');
  el.value = raw ? Number(raw).toLocaleString('id-ID') : '';
}
document.addEventListener('input', e => {
  const el = e.target;
  if (!el.closest?.('#page-tutupkasir')) return;
  if (el.classList.contains('tk-angka')) formatInputRibuan(el);
  if (el.id === 'tk-kmk') {
    const neg = /^\s*[-−–]/.test(el.value);
    const raw = el.value.replace(/[^0-9]/g, '');
    el.value = (neg ? '-' : '') + (raw ? Number(raw).toLocaleString('id-ID') : '');
  }
  if (el.id === 'tk-resi') el.value = el.value.replace(/[^0-9]/g, '');
  hitungTk();
});
document.addEventListener('change', e => {
  if (e.target.closest?.('#page-tutupkasir')) hitungTk();
});

const tkVal = id => document.getElementById(id)?.value || '';
const tkNum = id => parseRibuan(tkVal(id));

// ── Baris QRIS / Transfer ──
function opsiRekening(pilih) {
  return '<option value="">-- Rekening --</option>' + rekening.map(r =>
    `<option value="${esc(r.id)}" ${r.id === pilih ? 'selected' : ''}>${esc(r.nama)} (${esc(r.bank)})</option>`).join('');
}
function tambahBarisNonTunai(m = {}) {
  const wrap = document.getElementById('tk-nontunai');
  const row = document.createElement('div');
  row.className = 'tk-baris tk-baris-nt';
  row.innerHTML = `
    <input type="text" class="tk-nt-label" placeholder="cth: QRIS / TRANSFER BRI" value="${esc(m.label || '')}">
    <select class="tk-nt-rek">${opsiRekening(m.rekeningId)}</select>
    <input type="text" inputmode="numeric" autocomplete="off" class="tk-nt-jumlah tk-angka" placeholder="0" value="${m.jumlah ? formatRibuan(m.jumlah) : ''}">
    <button type="button" class="tk-hapus-baris" title="Hapus baris">✕</button>`;
  row.querySelector('.tk-hapus-baris').onclick = () => { row.remove(); hitungTk(); };
  wrap.appendChild(row);
}
function metodeDefault() {
  const terakhir = [...tkTerurut()].reverse().find(t => (t.nonTunai || []).length);
  if (terakhir) return terakhir.nonTunai.map(m => ({ label: m.label, rekeningId: m.rekeningId }));
  const rekQris = kasirData.find(k => k.via === 'qris' && k.rekeningId)?.rekeningId
    || rekening.find(r => /qris/i.test(`${r.nama} ${r.bank}`))?.id || '';
  // Rekening transfer: utamakan yang bukan penampung QRIS
  const cari = re => (rekening.find(r => r.id !== rekQris && re.test(`${r.nama} ${r.bank}`) && !/qris/i.test(r.nama))
    || rekening.find(r => re.test(`${r.nama} ${r.bank}`)))?.id || '';
  return [
    { label: 'QRIS', rekeningId: rekQris },
    { label: 'TRANSFER BRI', rekeningId: cari(/\bBRI\b/i) },
    { label: 'TRANSFER BNI', rekeningId: cari(/\bBNI\b/i) },
  ];
}
function bacaNonTunai() {
  return [...document.querySelectorAll('#tk-nontunai .tk-baris')].map(row => {
    const label = row.querySelector('.tk-nt-label').value.trim();
    return {
      label, rekeningId: row.querySelector('.tk-nt-rek').value || null,
      via: /qris/i.test(label) ? 'qris' : 'transfer',
      jumlah: parseRibuan(row.querySelector('.tk-nt-jumlah').value),
    };
  });
}

// ── Baris rincian Kas Masuk-Keluar ──
function opsiKategoriTk(arah, pilih) {
  const jenis = arah === 'masuk' ? 'pemasukan' : 'pengeluaran';
  const kecuali = ['piutang', 'bayar-supplier', 'terima-piutang', 'penjualan'];
  const list = approvedKategori().filter(k => (k.jenis === jenis || k.jenis === 'both') && !kecuali.includes(k.key));
  const opsi = list.map(k => `<option value="${esc(k.key)}" ${k.key === pilih ? 'selected' : ''}>${esc(k.label)}</option>`);
  if (arah === 'masuk') opsi.unshift(`<option value="${TK_MODAL}" ${pilih === TK_MODAL ? 'selected' : ''}>Tambahan modal dari pengurus</option>`);
  return '<option value="">-- Kategori --</option>' + opsi.join('');
}
function riwayatRincian() {
  // keterangan → {arah, kategori} terakhir dipakai, untuk isi otomatis
  const peta = new Map();
  tkTerurut().forEach(t => (t.rincian || []).forEach(r => { if (r.ket) peta.set(r.ket.trim().toLowerCase(), { ket: r.ket.trim(), arah: r.arah, kategori: r.kategori }); }));
  return peta;
}
function isiDatalistKet() {
  const dl = document.getElementById('tk-ket-list');
  if (dl) dl.innerHTML = [...riwayatRincian().values()].map(r => `<option value="${esc(r.ket)}">`).join('');
}
function tambahBarisRincian(r = {}) {
  const wrap = document.getElementById('tk-rincian');
  const row = document.createElement('div');
  row.className = 'tk-baris tk-baris-rc';
  const arah = r.arah || 'keluar';
  row.innerHTML = `
    <select class="tk-rc-arah"><option value="keluar" ${arah === 'keluar' ? 'selected' : ''}>Keluar</option><option value="masuk" ${arah === 'masuk' ? 'selected' : ''}>Masuk</option></select>
    <input type="text" class="tk-rc-ket" list="tk-ket-list" placeholder="cth: Bayar ekspedisi" value="${esc(r.ket || '')}">
    <select class="tk-rc-kat">${opsiKategoriTk(arah, r.kategori || (arah === 'keluar' ? 'operasional' : ''))}</select>
    <input type="text" inputmode="numeric" autocomplete="off" class="tk-rc-jumlah tk-angka" placeholder="0" value="${r.jumlah ? formatRibuan(r.jumlah) : ''}">
    <button type="button" class="tk-hapus-baris" title="Hapus baris">✕</button>`;
  const selArah = row.querySelector('.tk-rc-arah'), selKat = row.querySelector('.tk-rc-kat');
  selArah.onchange = () => { selKat.innerHTML = opsiKategoriTk(selArah.value, selArah.value === 'keluar' ? 'operasional' : ''); hitungTk(); };
  row.querySelector('.tk-rc-ket').addEventListener('change', e => {
    const lama = riwayatRincian().get(e.target.value.trim().toLowerCase());
    if (!lama) return;
    selArah.value = lama.arah || 'keluar';
    selKat.innerHTML = opsiKategoriTk(selArah.value, lama.kategori);
    hitungTk();
  });
  row.querySelector('.tk-hapus-baris').onclick = () => { row.remove(); hitungTk(); };
  wrap.appendChild(row);
}
function bacaRincian() {
  return [...document.querySelectorAll('#tk-rincian .tk-baris')].map(row => ({
    arah: row.querySelector('.tk-rc-arah').value,
    ket: row.querySelector('.tk-rc-ket').value.trim(),
    kategori: row.querySelector('.tk-rc-kat').value,
    jumlah: parseRibuan(row.querySelector('.tk-rc-jumlah').value),
  })).filter(r => r.ket || r.jumlah);
}

// ── Hitung & cek otomatis ──
// Alasan selisih/beda struk: pilihan cepat + catatan. Selisih di bawah Rp1.000 (uang receh) tidak wajib dijelaskan.
const BATAS_ALASAN = 1000;
const PIL_ALASAN = {
  kmk: ['Pengeluaran belum diinput di mesin kasir', 'Salah ketik angka struk', 'Kas masuk (tambahan modal) belum dirinci', 'Lainnya'],
  selisih: ['Kembalian kurang/lebih', 'Salah hitung uang', 'Ada transaksi belum dicatat di mesin', 'Uang dipakai belum dicatat', 'Lainnya'],
};
function isiPilihanAlasan() {
  [['tk-alasan-kmk-pil', PIL_ALASAN.kmk], ['tk-alasan-selisih-pil', PIL_ALASAN.selisih]].forEach(([id, list]) => {
    const sel = document.getElementById(id);
    if (sel && !sel.options.length) sel.innerHTML = '<option value="">— Pilih alasan —</option>' + list.map(x => `<option>${x}</option>`).join('');
  });
}
const gabungAlasan = (pil, cat) => !pil ? cat : pil === 'Lainnya' ? cat : (cat ? `${pil} — ${cat}` : pil);
function aturAlasan(idPil, idCat, tersimpan, list) {
  const sel = document.getElementById(idPil), cat = document.getElementById(idCat);
  const t = String(tersimpan || '');
  const cocok = list.find(x => x !== 'Lainnya' && t.startsWith(x));
  sel.value = cocok || (t ? 'Lainnya' : '');
  cat.value = cocok ? t.slice(cocok.length).replace(/^ — /, '') : t;
}
// Catatan "Lainnya" harus berisi penjelasan: minimal 2 kata & 8 huruf/angka (tidak boleh "-" saja)
const catatanBerarti = c => (String(c).match(/[\p{L}\p{N}]/gu) || []).length >= 8 && String(c).trim().split(/\s+/).length >= 2;
function cekAlasan(pil, cat, nama) {
  if (!pil) return `Pilih alasan ${nama}`;
  if (pil === 'Lainnya' && !catatanBerarti(cat)) return `Tulis penjelasan ${nama} (minimal 2 kata)`;
  return '';
}

function bacaFormTk() {
  const nonTunai = bacaNonTunai().filter(m => m.label || m.jumlah);
  const rincian = bacaRincian();
  const d = {
    tgl: tkVal('tk-tgl'),
    jamTutup: document.getElementById('tk-jam').dataset.otomatis === '1' ? (() => { const n = new Date(); return `${String(n.getHours()).padStart(2, '0')}:${String(n.getMinutes()).padStart(2, '0')}`; })() : tkVal('tk-jam'),
    modalAwal: tkNum('tk-modal'),
    resi: Number(tkVal('tk-resi') || 0),
    totalPenjualan: tkNum('tk-total'),
    diskon: tkNum('tk-diskon'),
    penjualanTunai: tkNum('tk-tunai'),
    returTunai: tkNum('tk-retur'),
    nonTunai, rincian,
    kmkStruk: parseTanda(tkVal('tk-kmk')),
    alasanKmkPil: tkVal('tk-alasan-kmk-pil'), alasanKmkCat: tkVal('tk-alasan-kmk').trim(),
    alasanBedaStruk: gabungAlasan(tkVal('tk-alasan-kmk-pil'), tkVal('tk-alasan-kmk').trim()),
    setoran: tkNum('tk-setoran'),
    uangFisikDiisi: tkVal('tk-fisik').trim() !== '',
    uangFisik: tkNum('tk-fisik'),
    alasanSelPil: tkVal('tk-alasan-selisih-pil'), alasanSelCat: tkVal('tk-alasan-selisih').trim(),
    alasanSelisih: gabungAlasan(tkVal('tk-alasan-selisih-pil'), tkVal('tk-alasan-selisih').trim()),
  };
  d.tunaiBersih = d.penjualanTunai - d.returTunai;
  d.nonTunaiTotal = nonTunai.reduce((a, m) => a + m.jumlah, 0);
  d.rincianNet = rincian.reduce((a, r) => a + (r.arah === 'masuk' ? 1 : -1) * r.jumlah, 0);
  d.seharusnya = d.modalAwal + d.tunaiBersih + d.rincianNet - d.setoran;
  d.selisih = d.uangFisikDiisi ? d.uangFisik - d.seharusnya : 0;
  return d;
}
function hitungTk() {
  const box = document.getElementById('tk-hitung');
  if (!box) return;
  const d = bacaFormTk();
  // Total penjualan struk = tunai + QRIS/transfer
  const cekTotal = document.getElementById('tk-cek-total');
  const jumlahMetode = d.tunaiBersih + d.nonTunaiTotal;
  if (!d.totalPenjualan) cekTotal.innerHTML = '';
  else if (jumlahMetode === d.totalPenjualan) { cekTotal.className = 'tk-cek tk-ok'; cekTotal.textContent = `✅ Tunai + QRIS/Transfer = ${rupiah(jumlahMetode)}, cocok dengan Total Penjualan`; }
  else { cekTotal.className = 'tk-cek tk-beda'; cekTotal.textContent = `⚠️ Tunai + QRIS/Transfer = ${rupiah(jumlahMetode)}, Total Penjualan di struk ${rupiah(d.totalPenjualan)} (beda ${rupiah(Math.abs(d.totalPenjualan - jumlahMetode))}) — cek lagi angkanya`; }
  // Rincian vs Kas Masuk-Keluar
  const cekKmk = document.getElementById('tk-cek-kmk');
  const adaKmk = tkVal('tk-kmk').trim() !== '' || d.rincian.length;
  const cocok = d.rincianNet === d.kmkStruk;
  if (!adaKmk) cekKmk.innerHTML = '';
  else if (cocok) { cekKmk.className = 'tk-cek tk-ok'; cekKmk.textContent = `✅ Rincian ${rpTanda(d.rincianNet)} = Kas Masuk-Keluar di struk`; }
  else {
    const kurang = d.kmkStruk - d.rincianNet;
    cekKmk.className = 'tk-cek tk-beda';
    cekKmk.textContent = `⚠️ Rincian ${rpTanda(d.rincianNet)}, struk ${rpTanda(d.kmkStruk)} — ${kurang < 0 ? `masih ada kas keluar ${rupiah(-kurang)} yang belum dicatat` : `rincian kelebihan ${rupiah(kurang)}`}`;
  }
  isiPilihanAlasan();
  document.getElementById('tk-alasan-kmk-wrap').style.display = adaKmk && Math.abs(d.rincianNet - d.kmkStruk) >= BATAS_ALASAN ? '' : 'none';

  const baris = [
    ['Modal awal laci', d.modalAwal],
    ['+ Penjualan tunai', d.penjualanTunai],
    ...(d.returTunai ? [['− Pengembalian/pembatalan tunai', -d.returTunai]] : []),
    ...(d.rincianNet ? [[`${d.rincianNet < 0 ? '−' : '+'} Kas masuk-keluar (rincian)`, d.rincianNet]] : []),
    ['− Setoran ke pengurus', -d.setoran],
  ];
  let html = '<table>' + baris.map(([l, v]) => `<tr><td>${l}</td><td>${rupiah(Math.abs(v))}</td></tr>`).join('');
  html += `<tr class="tk-garis"><td>= Seharusnya ada di laci</td><td>${rupiah(d.seharusnya)}</td></tr>`;
  if (d.uangFisikDiisi) {
    html += `<tr><td>Uang fisik dihitung</td><td>${rupiah(d.uangFisik)}</td></tr>`;
    const warna = d.selisih === 0 ? 'var(--green)' : '#c2410c';
    const ket = d.selisih === 0 ? 'pas ✅' : d.selisih > 0 ? 'lebih' : 'kurang';
    html += `<tr class="tk-garis" style="color:${warna}"><td>Selisih (${ket})</td><td>${d.selisih === 0 ? 'Rp 0' : rpTanda(d.selisih)}</td></tr>`;
  }
  html += '</table>';
  // Setoran normal = uang tunai hasil hari ini (sama dengan baris "Tunai" di struk); modal tetap di laci.
  // Setor lebih → kelebihannya diambil dari modal laci; setor kurang → sisanya menambah modal laci.
  const tunaiHariIni = d.tunaiBersih + d.rincianNet;
  if (d.setoran && d.setoran !== tunaiHariIni) {
    const beda = d.setoran - tunaiHariIni;
    html += `<div class="tk-cek tk-beda" style="margin-top:8px">ℹ️ Tunai hari ini (baris "Tunai" di struk): ${rupiah(tunaiHariIni)}. Disetor ${beda > 0 ? 'lebih' : 'kurang'} ${rupiah(Math.abs(beda))} → ${beda > 0 ? 'diambil dari' : 'menambah'} modal laci (${rupiah(d.modalAwal)} → ${rupiah(d.seharusnya)}).</div>`;
  } else if (d.setoran) {
    html += `<div class="tk-cek tk-ok" style="margin-top:8px">✅ Setoran = tunai hari ini (${rupiah(tunaiHariIni)}), modal laci tetap ${rupiah(d.modalAwal)}.</div>`;
  }
  box.innerHTML = html;
  document.getElementById('tk-alasan-selisih-wrap').style.display = d.uangFisikDiisi && Math.abs(d.selisih) >= BATAS_ALASAN ? '' : 'none';
}

// Modal awal = sisa laci tutup kasir sebelumnya
function tkSebelum(tgl) { return [...tkTerurut()].reverse().find(t => t.tgl < tgl); }
function isiModalAwal(paksa = false) {
  const tgl = tkVal('tk-tgl');
  const info = document.getElementById('tk-modal-info');
  const prev = tgl ? tkSebelum(tgl) : null;
  if (prev && (paksa || !tkVal('tk-modal'))) document.getElementById('tk-modal').value = formatRibuan(prev.uangFisik);
  info.textContent = prev ? `Sisa laci ${labelTglTk(prev.tgl)}: ${rupiah(prev.uangFisik)}` : 'Belum ada tutup kasir sebelumnya — isi modal awal laci.';
}
const labelTglTk = tgl => tgl ? new Date(tgl + 'T00:00:00').toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '-';

function resetTkForm() {
  tkEditTgl = null;
  tkNtDisentuh = false;
  const tglEl = document.getElementById('tk-tgl');
  tglEl.value = tglLokal(); tglEl.disabled = false;
  { const n = new Date(), el = document.getElementById('tk-jam'); el.value = `${String(n.getHours()).padStart(2, '0')}:${String(n.getMinutes()).padStart(2, '0')}`; el.dataset.otomatis = '1'; }   // otomatis; dipakai jam saat Simpan kecuali diubah kasir
  isiPilihanAlasan();
  ['tk-modal', 'tk-resi', 'tk-total', 'tk-diskon', 'tk-tunai', 'tk-retur', 'tk-kmk', 'tk-alasan-kmk', 'tk-setoran', 'tk-fisik', 'tk-alasan-selisih', 'tk-foto', 'tk-alasan-kmk-pil', 'tk-alasan-selisih-pil']
    .forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  document.getElementById('tk-nontunai').innerHTML = '';
  metodeDefault().forEach(tambahBarisNonTunai);
  document.getElementById('tk-rincian').innerHTML = '';
  tambahBarisRincian();
  document.getElementById('tk-foto-lama').innerHTML = '';
  document.getElementById('tk-dikembalikan-note').innerHTML = '';
  setEl('tk-form-title', 'Tutup Kasir');
  document.getElementById('btn-simpan-tk').textContent = '💾 Simpan Tutup Kasir';
  document.getElementById('btn-batal-tk').style.display = 'none';
  isiDatalistKet();
  isiModalAwal(true);
  hitungTk();
  tkFormSiap = true;
}

function isiFormTk(t) {
  tkEditTgl = t.tgl;
  const tglEl = document.getElementById('tk-tgl');
  tglEl.value = t.tgl; tglEl.disabled = true;
  document.getElementById('tk-jam').value = t.jamTutup || ''; document.getElementById('tk-jam').dataset.otomatis = '';
  const set = (id, v) => { document.getElementById(id).value = v ? formatRibuan(v) : ''; };
  set('tk-modal', t.modalAwal); set('tk-total', t.totalPenjualan); set('tk-diskon', t.diskon);
  set('tk-tunai', t.penjualanTunai); set('tk-retur', t.returTunai); set('tk-setoran', t.setoran);
  document.getElementById('tk-modal').value = formatRibuan(t.modalAwal || 0);
  document.getElementById('tk-fisik').value = formatRibuan(t.uangFisik || 0);
  document.getElementById('tk-resi').value = t.resi || '';
  document.getElementById('tk-kmk').value = t.kmkStruk ? (t.kmkStruk < 0 ? '-' : '') + formatRibuan(Math.abs(t.kmkStruk)) : '';
  isiPilihanAlasan();
  aturAlasan('tk-alasan-kmk-pil', 'tk-alasan-kmk', t.alasanBedaStruk, PIL_ALASAN.kmk);
  aturAlasan('tk-alasan-selisih-pil', 'tk-alasan-selisih', t.alasanSelisih, PIL_ALASAN.selisih);
  document.getElementById('tk-nontunai').innerHTML = '';
  (t.nonTunai || []).forEach(tambahBarisNonTunai);
  document.getElementById('tk-rincian').innerHTML = '';
  (t.rincian || []).forEach(tambahBarisRincian);
  if (!(t.rincian || []).length) tambahBarisRincian();
  document.getElementById('tk-foto').value = '';
  document.getElementById('tk-foto-lama').innerHTML = t.fotoStruk ? `Foto tersimpan: <a href="${safeUrl(t.fotoStruk)}" target="_blank" rel="noopener">lihat</a> (pilih file baru untuk mengganti)` : '';
  document.getElementById('tk-dikembalikan-note').innerHTML = t.status === 'dikembalikan'
    ? `<div class="tk-cek tk-beda" style="margin-bottom:12px">↩️ Dikembalikan oleh ${esc(t.dikembalikanNama || 'pengurus')}: ${esc(t.catatanKembali || '-')}</div>` : '';
  setEl('tk-form-title', `Edit Tutup Kasir · ${labelTglTk(t.tgl)}`);
  document.getElementById('btn-simpan-tk').textContent = '💾 Simpan Perubahan';
  document.getElementById('btn-batal-tk').style.display = '';
  document.getElementById('tk-modal-info').textContent = (() => { const p = tkSebelum(t.tgl); return p ? `Sisa laci ${labelTglTk(p.tgl)}: ${rupiah(p.uangFisik)}` : ''; })();
  isiDatalistKet();
  hitungTk();
  document.getElementById('form-tk-wrap').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

document.getElementById('tk-tgl').addEventListener('change', () => {
  const tgl = tkVal('tk-tgl');
  const ada = tkData.find(t => t.tgl === tgl);
  if (ada && !tkEditTgl) {
    toast(`Tutup kasir ${labelTglTk(tgl)} sudah ada${tkBisaEdit(ada) ? ' — dibuka untuk diedit' : ''}`, 'error');
    if (tkBisaEdit(ada)) isiFormTk(ada);
    return;
  }
  isiModalAwal(true);
});
document.getElementById('btn-tk-tambah-nontunai').onclick = () => tambahBarisNonTunai();
document.getElementById('btn-tk-tambah-rincian').onclick = () => { tambahBarisRincian(); document.querySelector('#tk-rincian .tk-baris:last-child .tk-rc-ket')?.focus(); };
document.getElementById('btn-batal-tk').onclick = () => resetTkForm();
document.getElementById('tk-jam')?.addEventListener('input', e => { e.target.dataset.otomatis = ''; });

// ── Simpan ──
function entriKasTutup(d, tgl) {
  const base = { tgl, supplierId: null, sumberPiutangId: null, sumberTutupKasir: tgl, ...inputByFields(), createdAt: serverTimestamp() };
  const list = [];
  if (d.tunaiBersih > 0) list.push({ ...base, jenis: 'pemasukan', kategori: 'penjualan', jumlah: d.tunaiBersih, via: 'laci', rekeningId: null,
    ket: `Penjualan tunai${d.resi ? ` · ${d.resi} resi` : ''} (Tutup Kasir)` });
  d.nonTunai.filter(m => m.jumlah > 0).forEach(m => list.push({ ...base, jenis: 'pemasukan', kategori: 'penjualan', jumlah: m.jumlah,
    via: m.via, rekeningId: m.rekeningId, ket: `Penjualan ${m.label || m.via.toUpperCase()} (Tutup Kasir)` }));
  d.rincian.filter(r => r.jumlah > 0 && r.kategori !== TK_MODAL).forEach(r => list.push({ ...base,
    jenis: r.arah === 'masuk' ? 'pemasukan' : 'pengeluaran', kategori: r.kategori, jumlah: r.jumlah, via: 'laci', rekeningId: null,
    ket: `${r.ket} (laci kasir)` }));
  if (d.selisih) list.push({ ...base, jenis: d.selisih > 0 ? 'pemasukan' : 'pengeluaran', kategori: 'lainnya', jumlah: Math.abs(d.selisih),
    via: 'laci', rekeningId: null, ket: `Selisih kas kasir ${d.selisih > 0 ? 'lebih' : 'kurang'}${d.alasanSelisih ? ': ' + d.alasanSelisih : ' (receh)'}` });
  return list;
}

document.getElementById('btn-simpan-tk').addEventListener('click', async () => {
  if (!tkBisaInput()) return;
  const d = bacaFormTk();
  const err = m => { toast(m, 'error'); return null; };
  if (!d.tgl) return err('Isi tanggal jual');
  if (d.tgl > tglLokal()) return err('Tanggal belum terjadi');
  const lama = tkData.find(t => t.tgl === d.tgl);
  if (lama && !tkEditTgl) return err('Tutup kasir tanggal ini sudah ada — edit dari Laporan Kasir');
  if (lama && !tkBisaEdit(lama)) return err('Tutup kasir ini sudah diterima — tidak bisa diubah');
  if (!d.uangFisikDiisi) return err('Isi uang fisik yang tersisa di laci (hitung uangnya)');
  if (d.nonTunai.some(m => m.jumlah > 0 && !m.rekeningId)) return err('Pilih rekening untuk setiap QRIS/Transfer');
  if (d.nonTunai.some(m => m.jumlah > 0 && !m.label)) return err('Isi nama metode (cth: QRIS, TRANSFER BRI)');
  if (d.rincian.some(r => !r.ket || !r.jumlah)) return err('Lengkapi keterangan & jumlah setiap rincian (atau hapus barisnya)');
  if (d.rincian.some(r => !r.kategori)) return err('Pilih kategori setiap rincian');
  if (Math.abs(d.rincianNet - d.kmkStruk) >= BATAS_ALASAN) {
    const m = cekAlasan(d.alasanKmkPil, d.alasanKmkCat, 'beda dengan struk');
    if (m) return err('Rincian belum cocok dengan Kas Masuk-Keluar di struk — ' + m);
  }
  if (Math.abs(d.selisih) >= BATAS_ALASAN) {
    const m = cekAlasan(d.alasanSelPil, d.alasanSelCat, 'selisih uang laci');
    if (m) return err('Ada selisih uang laci ' + rupiah(Math.abs(d.selisih)) + ' — ' + m);
  }

  const btn = document.getElementById('btn-simpan-tk');
  btn.disabled = true; btn.textContent = 'Menyimpan…';
  try {
    let fotoStruk = lama?.fotoStruk || null;
    const file = document.getElementById('tk-foto').files[0];
    if (file) {
      const r = storageRef(storage, `bukti-transfer/tutup-kasir_${d.tgl}_${Date.now()}_${file.name}`);
      await uploadBytes(r, file);
      fotoStruk = await getDownloadURL(r);
    }
    const isi = {
      tgl: d.tgl, jamTutup: d.jamTutup || '', modalAwal: d.modalAwal, resi: d.resi, totalPenjualan: d.totalPenjualan, diskon: d.diskon,
      penjualanTunai: d.penjualanTunai, returTunai: d.returTunai, nonTunai: d.nonTunai, rincian: d.rincian,
      kmkStruk: d.kmkStruk, alasanBedaStruk: d.rincianNet !== d.kmkStruk ? d.alasanBedaStruk : '',
      setoran: d.setoran, uangFisik: d.uangFisik, seharusnya: d.seharusnya, selisih: d.selisih,
      alasanSelisih: d.selisih ? d.alasanSelisih : '', fotoStruk,
      updatedAt: serverTimestamp(), updatedByNama: currentUserData?.nama || currentUser?.email || '',
    };
    const batch = writeBatch(db);
    const ref = doc(db, 'lk_tutup_kasir', d.tgl);
    if (lama) {
      kasirData.filter(k => k.sumberTutupKasir === d.tgl).forEach(k => batch.delete(doc(db, 'lk_kasir', k.id)));
      batch.update(ref, { ...isi, status: lama.status === 'diterima' ? 'diterima' : 'menunggu' });
    } else {
      batch.set(ref, { ...isi, status: 'menunggu', ...inputByFields(), createdAt: serverTimestamp() });
    }
    entriKasTutup(d, d.tgl).forEach(e => batch.set(doc(collection(db, 'lk_kasir')), e));
    await batch.commit();
    // Koreksi Owner pada tutup kasir yang sudah diterima → riwayat privat Owner
    if (lama && lama.status === 'diterima' && currentRole === 'developer' && (Number(lama.setoran || 0) !== d.setoran || Number(lama.uangFisik || 0) !== d.uangFisik)) {
      addDoc(collection(db, 'lk_log_privat'), { jenis: 'koreksi-setoran-kasir', rekeningId: 'laci', rekeningNama: `Tutup kasir ${d.tgl}`,
        saldoLama: Number(lama.setoran || 0), saldoBaru: d.setoran, selisih: d.setoran - Number(lama.setoran || 0),
        catatan: `setoran ${rupiah(Number(lama.setoran || 0))} → ${rupiah(d.setoran)}; selisih laci ${rpTanda(Number(lama.selisih || 0))} → ${d.selisih ? rpTanda(d.selisih) : 'pas'}`,
        oleh: currentUserData?.nama || 'Owner', at: serverTimestamp() }).catch(() => {});
    }
    toast(lama ? 'Tutup kasir diperbarui' : 'Tutup kasir tersimpan — menunggu setoran diterima pengurus');
    resetTkForm();
  } catch (e) {
    toast('Gagal menyimpan: ' + e.message, 'error');
  } finally {
    btn.disabled = false;
    if (!tkEditTgl) btn.textContent = '💾 Simpan Tutup Kasir';
  }
});

// ── Terima / kembalikan / hapus ──
function tkTerima(t) {
  const catat = tkSetoranBersih(t);
  confirmDelete(`Terima setoran tunai dari kasir (${esc(labelTglTk(t.tgl))})<br>Catatan kasir: <b>${rupiah(catat)}</b>
    <div style="margin-top:10px"><label style="font-size:13px;font-weight:600">Uang yang Anda hitung (Rp)</label>
    <input type="text" inputmode="numeric" id="tk-terima-jml" value="${formatRibuan(catat)}" oninput="this.value=this.value.replace(/[^0-9]/g,'')?Number(this.value.replace(/[^0-9]/g,'')).toLocaleString('id-ID'):''" style="width:100%;font-size:16px;font-weight:700;margin-top:4px"></div>
    <small style="color:var(--text-muted)">Hitung uangnya dulu. Kalau beda dengan catatan kasir, setoran otomatis dikembalikan ke kasir untuk diperbaiki (angka setoran & hitung laci). Setelah diterima, uang masuk ke saldo Tunai dan tutup kasir hari ini terkunci.</small>`, async () => {
    const hitung = parseRibuan(document.getElementById('tk-terima-jml')?.value || '');
    if (hitung !== catat) {
      const beda = hitung - catat;
      const catatan = `Uang setoran yang dihitung pengurus ${rupiah(hitung)}, di catatan ${rupiah(catat)} (${beda > 0 ? 'lebih' : 'kurang'} ${rupiah(Math.abs(beda))}). Perbaiki angka setoran sesuai uang yang diserahkan, lalu hitung ulang laci.`;
      try {
        await updateDoc(doc(db, 'lk_tutup_kasir', t.tgl), { status: 'dikembalikan', catatanKembali: catatan, dikembalikanId: currentUser.uid,
          dikembalikanNama: currentUserData?.nama || currentUser?.email || '', dikembalikanAt: serverTimestamp() });
        toast(`Setoran ${beda > 0 ? 'lebih' : 'kurang'} ${rupiah(Math.abs(beda))} — dikembalikan ke kasir untuk diperbaiki`);
      } catch (e) { toast('Gagal: ' + e.message, 'error'); }
      return;
    }
    try {
      await updateDoc(doc(db, 'lk_tutup_kasir', t.tgl), {
        status: 'diterima', diterimaId: currentUser.uid,
        diterimaNama: currentUserData?.nama || currentUser?.email || '', diterimaAt: serverTimestamp(),
      });
      toast('Setoran diterima');
    } catch (e) { toast('Gagal: ' + e.message, 'error'); }
  }, '✅ Terima');
}
function tkKembalikan(t) {
  const catatan = prompt('Kembalikan ke kasir untuk diperbaiki. Apa yang perlu dicek?', '');
  if (catatan === null) return;
  if (!catatan.trim()) { toast('Isi catatan untuk kasir', 'error'); return; }
  updateDoc(doc(db, 'lk_tutup_kasir', t.tgl), {
    status: 'dikembalikan', catatanKembali: catatan.trim(), dikembalikanId: currentUser.uid,
    dikembalikanNama: currentUserData?.nama || currentUser?.email || '', dikembalikanAt: serverTimestamp(),
  }).then(() => toast('Dikembalikan ke kasir')).catch(e => toast('Gagal: ' + e.message, 'error'));
}
function tkHapus(t) {
  confirmDelete(`Hapus tutup kasir ${esc(labelTglTk(t.tgl))}?<br><small style="color:var(--text-muted)">Penjualan, pengeluaran laci & selisih hari itu ikut terhapus dari buku kas.</small>`, async () => {
    try {
      const batch = writeBatch(db);
      kasirData.filter(k => k.sumberTutupKasir === t.tgl).forEach(k => batch.delete(doc(db, 'lk_kasir', k.id)));
      batch.delete(doc(db, 'lk_tutup_kasir', t.tgl));
      await batch.commit();
      if (tkEditTgl === t.tgl) resetTkForm();
      toast('Tutup kasir dihapus');
    } catch (e) { toast('Gagal menghapus: ' + e.message, 'error'); }
  });
}

// ── Tampilan ──
function badgeStatusTk(t) {
  if (t.status === 'diterima') return `<span class="badge badge-lunas" title="Diterima ${esc(t.diterimaNama || '')}">✅ Diterima</span>`;
  if (t.status === 'dikembalikan') return '<span class="badge badge-dikembalikan">↩️ Dikembalikan</span>';
  return '<span class="badge badge-menunggu">⏳ Menunggu</span>';
}
function updateBadgeTk() {
  const el = document.getElementById('badge-tk-menunggu');
  if (!el) return;
  const n = tkBisaTerima() ? tkData.filter(t => t.status === 'menunggu').length
    : currentRole === 'kasir' ? tkData.filter(t => t.status === 'dikembalikan').length : 0;
  el.textContent = n; el.classList.toggle('hidden', !n); el.style.display = n ? '' : 'none';
}
function detailTkHtml(t) {
  const baris = (l, v) => `<tr><td>${l}</td><td>${v}</td></tr>`;
  const nt = (t.nonTunai || []).filter(m => m.jumlah);
  const rc = t.rincian || [];
  return `<div class="tk-detail-grid">
    <div><h4>Struk</h4><table>
      ${baris('Resi', t.resi || 0)}${baris('Total penjualan', rupiah(t.totalPenjualan))}${t.diskon ? baris('Diskon item', rupiah(t.diskon)) : ''}
      ${baris('Penjualan tunai', rupiah(t.penjualanTunai))}${t.returTunai ? baris('Pengembalian/pembatalan', rupiah(t.returTunai)) : ''}
      ${nt.map(m => baris(`${esc(m.label)} → ${esc(rekeningName(m.rekeningId))}`, rupiah(m.jumlah))).join('')}
    </table></div>
    <div><h4>Kas masuk-keluar laci</h4><table>
      ${rc.length ? rc.map(r => baris(`${r.arah === 'masuk' ? '＋' : '－'} ${esc(r.ket)} <span class="text-muted-sm">· ${esc(r.kategori === TK_MODAL ? 'Tambahan modal' : getKategoriLabel(r.kategori))}</span>`, rupiah(r.jumlah))).join('') : baris('<span class="text-muted-sm">Tidak ada</span>', '')}
      ${baris('<b>Struk</b>', `<b>${rpTanda(Number(t.kmkStruk || 0))}</b>`)}
    </table>${t.alasanBedaStruk ? `<div class="tk-cek tk-beda">Beda dengan struk: ${esc(t.alasanBedaStruk)}</div>` : ''}</div>
    <div><h4>Laci</h4><table>
      ${baris('Modal awal', rupiah(t.modalAwal))}
      ${(() => { const jualT = Number(t.penjualanTunai || 0) - Number(t.returTunai || 0), rcNet = (t.rincian || []).reduce((a, r) => a + (r.arah === 'masuk' ? 1 : -1) * Number(r.jumlah || 0), 0), th = jualT + rcNet; const b = Number(t.setoran || 0) - th
        // Rincian supaya sama dengan Rekap Harian: kolom "Tunai" di sana = penjualan tunai (sebelum uang keluar dari laci)
        return (rcNet ? baris('Penjualan tunai', rupiah(jualT)) + baris(`${rcNet < 0 ? '− Keluar' : '+ Masuk'} dari laci`, rupiah(Math.abs(rcNet))) : '') + baris(rcNet ? 'Tunai hari ini (bersih)' : 'Tunai hari ini (struk)', rupiah(th)) + baris('Setoran (UL)', rupiah(t.setoran) + (b ? `<span class="text-muted-sm tk-ket">${b > 0 ? 'lebih' : 'kurang'} ${rupiah(Math.abs(b))}, ${b > 0 ? 'dari' : 'ke'} modal</span>` : '')); })()}
      ${baris('Seharusnya di laci', rupiah(t.seharusnya))}${baris('Uang fisik', rupiah(t.uangFisik))}
      ${baris('Selisih', t.selisih ? rpTanda(t.selisih) : 'Rp 0')}
    </table>${t.alasanSelisih ? `<div class="tk-cek tk-beda">Alasan selisih: ${esc(t.alasanSelisih)}</div>` : ''}
    <div class="text-muted-sm" style="margin-top:6px">Diinput ${esc(t.inputByNama || '-')}${t.updatedByNama && t.updatedByNama !== t.inputByNama ? ` · diubah ${esc(t.updatedByNama)}` : ''}${t.status === 'diterima' ? ` · diterima ${esc(t.diterimaNama || '-')}` : ''}</div>
    ${t.catatanKembali && t.status === 'dikembalikan' ? `<div class="tk-cek tk-beda">↩️ ${esc(t.catatanKembali)}</div>` : ''}
    ${t.fotoStruk ? `<div style="margin-top:6px"><a href="${safeUrl(t.fotoStruk)}" target="_blank" rel="noopener">📷 Lihat foto struk</a></div>` : ''}</div>
  </div>`;
}
function aksiTkHtml(t) {
  const b = [];
  b.push(`<button class="btn-sm btn-sm-gray" data-tk-detail="${esc(t.tgl)}">${tkTerbuka.has(t.tgl) ? 'Tutup' : 'Rincian'}</button>`);
  if (tkBisaTerima() && t.status === 'menunggu') {
    b.push(`<button class="btn-sm btn-sm-green" data-tk-terima="${esc(t.tgl)}">✅ Terima</button>`);
    b.push(`<button class="btn-sm btn-sm-red" data-tk-kembali="${esc(t.tgl)}">↩️</button>`);
  }
  if (tkBisaInput() && tkBisaEdit(t)) b.push(`<button class="btn-sm btn-sm-blue" data-tk-edit="${esc(t.tgl)}">✏️</button>`);
  if (tkBisaInput() && tkBisaEdit(t)) b.push(`<button class="btn-sm btn-sm-red" data-tk-hapus="${esc(t.tgl)}">🗑</button>`);
  if (currentRole === 'developer') b.push(`<button class="btn-sm btn-sm-gray" data-tk-modal="${esc(t.tgl)}" title="Koreksi modal awal (hanya Owner, tanpa mengubah data lain)">🔧 Modal</button>`);
  return `<div style="display:flex;gap:4px">${b.join('')}</div>`;
}

function renderTutupKasir() {
  updateBadgeTk();
  const page = document.getElementById('page-tutupkasir');
  if (!page) return;
  document.getElementById('form-tk-wrap').style.display = tkBisaInput() ? '' : 'none';
  if (tkBisaInput() && !tkFormSiap && page.classList.contains('active')) resetTkForm();

  // Setoran menunggu diterima
  const wrapM = document.getElementById('tk-menunggu-wrap');
  const menunggu = tkTerurut().filter(t => t.status === 'menunggu' || t.status === 'dikembalikan');
  wrapM.innerHTML = menunggu.length ? `<div class="tk-menunggu"><b>${tkBisaTerima() ? '💵 Setoran kasir menunggu diterima' : '⏳ Belum diterima pengurus'}</b>
    ${menunggu.map(t => `<div class="tk-menunggu-item"><span>${esc(labelTglTk(t.tgl))} · setoran <b>${rupiah(tkSetoranBersih(t))}</b> ${badgeStatusTk(t)}${t.status === 'dikembalikan' ? ` <span class="text-muted-sm">${esc(t.catatanKembali || '')}</span>` : ''}</span>${aksiTkHtml(t)}</div>`).join('')}</div>` : '';

  // Laporan bulan
  const bulanEl = document.getElementById('filter-tk-bulan');
  if (!bulanEl.value) bulanEl.value = tglLokal().slice(0, 7);
  const bulan = bulanEl.value;
  const list = tkTerurut().filter(t => monthOf(t.tgl) === bulan).reverse();
  const sum = f => list.reduce((a, t) => a + f(t), 0);
  const nonTunaiT = t => (t.nonTunai || []).reduce((a, m) => a + Number(m.jumlah || 0), 0);
  const keluarT = t => (t.rincian || []).filter(r => r.arah !== 'masuk').reduce((a, r) => a + Number(r.jumlah || 0), 0);
  const penjualanT = t => Number(t.penjualanTunai || 0) - Number(t.returTunai || 0) + nonTunaiT(t);
  const tot = { jual: sum(penjualanT), tunai: sum(t => t.penjualanTunai - (t.returTunai || 0)), nt: sum(nonTunaiT), keluar: sum(keluarT), setor: sum(t => t.setoran || 0), selisih: sum(t => t.selisih || 0), resi: sum(t => Number(t.resi || 0)) };
  const kartu = (cls, label, val, sub = '') => `<div class="card ${cls}"><div class="card-label">${label}</div><div class="card-value">${val}</div>${sub ? `<div class="text-muted-sm" style="margin-top:4px">${sub}</div>` : ''}</div>`;
  document.getElementById('tk-ringkasan').innerHTML = list.length ? [
    kartu('card-green', 'Penjualan', rupiah(tot.jual), `${list.length} hari · ${tot.resi} resi`),
    kartu('card-teal', 'Tunai', rupiah(tot.tunai)),
    kartu('card-blue', 'QRIS / Transfer', rupiah(tot.nt)),
    kartu('card-red', 'Keluar dari Laci', rupiah(tot.keluar)),
    kartu('card-purple', 'Setoran', rupiah(tot.setor)),
    kartu(tot.selisih < 0 ? 'card-red' : 'card-orange', 'Selisih Kas', tot.selisih ? rpTanda(tot.selisih) : 'Rp 0', `${list.filter(t => t.selisih).length} hari ada selisih`),
  ].join('') : '';

  const tbody = document.getElementById('tbody-tk');
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="11" class="empty-note">Belum ada tutup kasir di bulan ini</td></tr>';
    document.getElementById('tfoot-tk').innerHTML = '';
    return;
  }
  tbody.innerHTML = list.map(t => {
    const prev = tkSebelum(t.tgl);
    const modalBeda = prev && Number(prev.uangFisik) !== Number(t.modalAwal);
    const bedaStruk = Number(t.kmkStruk || 0) !== (t.rincian || []).reduce((a, r) => a + (r.arah === 'masuk' ? 1 : -1) * Number(r.jumlah || 0), 0);
    return `<tr>
      <td><b>${esc(labelTglTk(t.tgl))}</b>${modalBeda ? `<br><span class="text-muted-sm" style="color:#c2410c" title="Modal awal ${rupiah(t.modalAwal)}, sisa laci sebelumnya ${rupiah(prev.uangFisik)}">⚠️ modal ≠ sisa kemarin</span>` : ''}</td>
      <td>${t.resi || 0}</td>
      <td><b>${rupiah(penjualanT(t))}</b></td>
      <td>${rupiah(t.penjualanTunai - (t.returTunai || 0))}</td>
      <td>${rupiah(nonTunaiT(t))}</td>
      <td class="text-red">${rupiah(keluarT(t))}${bedaStruk ? ' <span title="Rincian beda dengan struk">⚠️</span>' : ''}</td>
      <td>${rupiah(t.setoran)}</td>
      <td>${rupiah(t.uangFisik)}</td>
      <td style="color:${t.selisih ? '#c2410c' : 'var(--green)'};font-weight:700">${t.selisih ? rpTanda(t.selisih) : '✓'}</td>
      <td>${badgeStatusTk(t)}</td>
      <td>${aksiTkHtml(t)}</td>
    </tr>${tkTerbuka.has(t.tgl) ? `<tr class="tk-detail"><td colspan="11">${detailTkHtml(t)}</td></tr>` : ''}`;
  }).join('');
  document.getElementById('tfoot-tk').innerHTML = `<tr>
    <td class="tfoot-label">Total</td><td>${tot.resi}</td><td class="tfoot-value">${rupiah(tot.jual)}</td><td>${rupiah(tot.tunai)}</td><td>${rupiah(tot.nt)}</td>
    <td class="text-red">${rupiah(tot.keluar)}</td><td>${rupiah(tot.setor)}</td><td></td><td>${tot.selisih ? rpTanda(tot.selisih) : 'Rp 0'}</td><td colspan="2"></td></tr>`;
}

document.getElementById('page-tutupkasir').addEventListener('click', e => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const cari = tgl => tkData.find(t => t.tgl === tgl);
  if (btn.dataset.tkDetail) { const g = btn.dataset.tkDetail; tkTerbuka.has(g) ? tkTerbuka.delete(g) : tkTerbuka.add(g); renderTutupKasir(); }
  else if (btn.dataset.tkTerima) { const t = cari(btn.dataset.tkTerima); if (t) tkTerima(t); }
  else if (btn.dataset.tkKembali) { const t = cari(btn.dataset.tkKembali); if (t) tkKembalikan(t); }
  else if (btn.dataset.tkEdit) { const t = cari(btn.dataset.tkEdit); if (t && tkBisaEdit(t)) isiFormTk(t); }
  else if (btn.dataset.tkHapus) { const t = cari(btn.dataset.tkHapus); if (t && tkBisaEdit(t)) tkHapus(t); }
  else if (btn.dataset.tkModal) { const t = cari(btn.dataset.tkModal); if (t && currentRole === 'developer') koreksiModalTk(t); }
});

// Koreksi modal awal laci (Owner): hanya modal awal, "seharusnya di laci" & selisih hari itu yang dihitung ulang.
// Status, penjualan, rincian kas, setoran & entri kas tidak disentuh; tidak ada notifikasi/riwayat yang terlihat staf.
async function koreksiModalTk(t) {
  const lama = Number(t.modalAwal || 0);
  const isi = prompt(`Koreksi modal awal laci ${labelTglTk(t.tgl)}\nSekarang: ${rupiah(lama)}\n\nModal awal yang benar:`, formatRibuan(lama));
  if (isi === null) return;
  const baru = parseRibuan(isi);
  if (baru === lama) return;
  const delta = baru - lama;
  const seharusnya = Number(t.seharusnya || 0) + delta, selisih = Number(t.uangFisik || 0) - seharusnya;
  if (!confirm(`Modal awal ${rupiah(lama)} → ${rupiah(baru)}\nSeharusnya di laci → ${rupiah(seharusnya)}\nSelisih → ${selisih ? rpTanda(selisih) : 'pas ✓'}\n\nData lain tidak berubah. Simpan?`)) return;
  try {
    await updateDoc(doc(db, 'lk_tutup_kasir', t.tgl), { modalAwal: baru, seharusnya, selisih });
    addDoc(collection(db, 'lk_log_privat'), { jenis: 'koreksi-modal-laci', rekeningId: 'laci', rekeningNama: `Modal awal laci ${t.tgl}`, saldoLama: lama, saldoBaru: baru, selisih: delta,
      catatan: `selisih laci ${rpTanda(Number(t.selisih || 0))} → ${selisih ? rpTanda(selisih) : 'pas'}`, oleh: currentUserData?.nama || 'Owner', at: serverTimestamp() }).catch(() => {});
    toast('Modal awal dikoreksi ✓');
  } catch (err) { toast('Gagal: ' + err.message, 'error'); }
}
document.getElementById('filter-tk-bulan').addEventListener('change', () => renderTutupKasir());

document.getElementById('btn-export-tk').addEventListener('click', () => {
  if (typeof XLSX === 'undefined') { toast('Library Excel belum termuat, coba muat ulang halaman', 'error'); return; }
  const bulan = document.getElementById('filter-tk-bulan').value;
  const list = tkTerurut().filter(t => monthOf(t.tgl) === bulan);
  if (!list.length) { toast('Belum ada data di bulan ini', 'error'); return; }
  const status = { menunggu: 'Menunggu', diterima: 'Diterima', dikembalikan: 'Dikembalikan' };
  const metode = [...new Set(list.flatMap(t => (t.nonTunai || []).map(m => m.label)))];
  const rows = list.map(t => {
    const r = { Tanggal: t.tgl, 'Jam tutup': t.jamTutup || '', Resi: t.resi || 0, 'Total Penjualan': t.totalPenjualan, Diskon: t.diskon || 0,
      'Penjualan Tunai': t.penjualanTunai, 'Pengembalian Tunai': t.returTunai || 0 };
    metode.forEach(l => { r[l] = (t.nonTunai || []).filter(m => m.label === l).reduce((a, m) => a + m.jumlah, 0); });
    Object.assign(r, { 'Kas Masuk-Keluar (struk)': t.kmkStruk || 0, 'Modal Awal': t.modalAwal, 'Setoran (UL)': t.setoran,
      'Seharusnya di Laci': t.seharusnya, 'Uang Fisik': t.uangFisik, Selisih: t.selisih || 0, 'Alasan Selisih': t.alasanSelisih || '',
      Status: status[t.status] || t.status, 'Diinput Oleh': t.inputByNama || '', 'Diterima Oleh': t.diterimaNama || '' });
    return r;
  });
  const rincian = list.flatMap(t => (t.rincian || []).map(r => ({ Tanggal: t.tgl, Arah: r.arah === 'masuk' ? 'Masuk' : 'Keluar',
    Keterangan: r.ket, Kategori: r.kategori === TK_MODAL ? 'Tambahan modal' : getKategoriLabel(r.kategori), Jumlah: r.jumlah })));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Laporan Kasir');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rincian.length ? rincian : [{ Keterangan: 'Tidak ada' }]), 'Rincian Kas Laci');
  XLSX.writeFile(wb, `Laporan_Kasir_${bulan}.xlsx`);
});

// Data (rekening, kategori, tutup kasir) bisa datang setelah form dibuka — segarkan pilihan
// tanpa menghapus isian kasir.
let tkNtDisentuh = false;
document.getElementById('tk-nontunai').addEventListener('change', () => { tkNtDisentuh = true; });
function tkSegarkanForm() {
  if (!tkFormSiap) return;
  document.querySelectorAll('#tk-nontunai .tk-nt-rek').forEach(sel => { sel.innerHTML = opsiRekening(sel.value); });
  document.querySelectorAll('#tk-rincian .tk-baris').forEach(row => {
    const arah = row.querySelector('.tk-rc-arah').value, kat = row.querySelector('.tk-rc-kat');
    kat.innerHTML = opsiKategoriTk(arah, kat.value || (arah === 'keluar' ? 'operasional' : ''));
  });
  if (!tkEditTgl) {
    if (!tkNtDisentuh && bacaNonTunai().every(m => !m.jumlah)) {
      document.getElementById('tk-nontunai').innerHTML = '';
      metodeDefault().forEach(tambahBarisNonTunai);
    }
    isiModalAwal();
    isiDatalistKet();
  }
  hitungTk();
}


// ═══════════════════════════════════════════════════════════════════════════════
// Excel per Rekening — untuk mencocokkan dengan rekening koran / mutasi bank.
// Satu file: Ringkasan, Harian (masuk/keluar per tanggal per rekening), lalu satu sheet per
// rekening berisi semua pergerakan + saldo berjalan. Saldo dihitung sama seperti Dashboard:
// kas (pemasukan/pengeluaran), transfer internal, dan setoran Tutup Kasir (laci → tunai).
// ═══════════════════════════════════════════════════════════════════════════════
function bukuPerRekening() {
  const akun = [
    { key: 'tunai', nama: 'Tunai', awal: saldoAwalTunai },
    ...rekening.map(r => ({ key: r.id, nama: `${r.nama} (${r.bank})`, awal: Number(r.saldoAwal || 0) })),
    ...(tkData.length ? [{ key: 'laci', nama: 'Laci Kasir', awal: tkSaldoAwalLaci() }] : []),
  ];
  const namaAkun = k => akun.find(a => a.key === k)?.nama || (k === 'tunai' ? 'Tunai' : rekeningName(k));
  const gerak = Object.fromEntries(akun.map(a => [a.key, []]));
  const tambah = (k, g) => { if (gerak[k]) gerak[k].push(g); };
  const urut = v => v?.toMillis ? v.toMillis() : (v instanceof Date ? v.getTime() : 0);
  kasirData.forEach(k => {
    const akunK = k.via === 'laci' ? 'laci' : isTunai(k) ? 'tunai' : k.rekeningId;
    const n = Number(k.jumlah || 0);
    const asal = { manual: 'Kas manual', tutup: 'Tutup Kasir', beli: 'Bayar pembelian', pengajuan: 'Pengajuan', piutang: 'Piutang' }[asalKas(k)];
    tambah(akunK, { tgl: k.tgl, ket: [k.ket, k.supplierId ? supplierName(k.supplierId) : ''].filter(Boolean).join(' · '),
      kategori: getKategoriLabel(k.kategori), masuk: k.jenis === 'pemasukan' ? n : 0, keluar: k.jenis === 'pemasukan' ? 0 : n,
      asal, oleh: namaPenginput(k), t: urut(k.createdAt) });
  });
  mutasiData.forEach(m => {
    const n = Number(m.jumlah || 0);
    tambah(m.dari, { tgl: m.tgl, ket: `Transfer ke ${m.keLabel || namaAkun(m.ke)}${m.ket ? ' · ' + m.ket : ''}`, kategori: 'Transfer internal', masuk: 0, keluar: n, asal: 'Transfer', oleh: nm(m.inputByNama || ''), t: urut(m.createdAt) });
    tambah(m.ke, { tgl: m.tgl, ket: `Transfer dari ${m.dariLabel || namaAkun(m.dari)}${m.ket ? ' · ' + m.ket : ''}`, kategori: 'Transfer internal', masuk: n, keluar: 0, asal: 'Transfer', oleh: nm(m.inputByNama || ''), t: urut(m.createdAt) });
  });
  tkData.forEach(t => {
    const n = tkSetoranBersih(t);
    if (!n) return;
    tambah('laci', { tgl: t.tgl, ket: `Setoran kasir (UL) tutup kasir ${t.tgl}`, kategori: 'Setoran kasir', masuk: n < 0 ? -n : 0, keluar: n > 0 ? n : 0, asal: 'Tutup Kasir', oleh: t.inputByNama || '', t: 9e15 });
    if (t.status === 'diterima') {
      const tglTerima = t.diterimaAt?.toDate ? tglLokal(t.diterimaAt.toDate()) : t.tgl;
      tambah('tunai', { tgl: tglTerima, ket: `Setoran kasir (UL) tutup kasir ${t.tgl} — diterima ${t.diterimaNama || ''}`, kategori: 'Setoran kasir', masuk: n > 0 ? n : 0, keluar: n < 0 ? -n : 0, asal: 'Tutup Kasir', oleh: t.diterimaNama || '', t: urut(t.diterimaAt) });
    }
  });
  Object.values(gerak).forEach(l => l.sort((a, b) => String(a.tgl).localeCompare(String(b.tgl)) || a.t - b.t));
  return { akun, gerak };
}

document.getElementById('btn-export-rek').addEventListener('click', () => {
  if (typeof XLSX === 'undefined') { toast('Library Excel belum termuat, coba muat ulang halaman', 'error'); return; }
  const f = kasirFilter || {};
  let dari = '', sampai = '';
  if (f.tgl && f.sampai) [dari, sampai] = f.tgl <= f.sampai ? [f.tgl, f.sampai] : [f.sampai, f.tgl];
  else if (f.tgl) dari = sampai = f.tgl;
  else if (f.bulan) { dari = f.bulan + '-01'; sampai = f.bulan + '-31'; }
  const dalam = g => (!dari || g.tgl >= dari) && (!sampai || g.tgl <= sampai);
  const { akun, gerak } = bukuPerRekening();
  const wb = XLSX.utils.book_new();
  const ringkas = [], perHari = new Map(), sheets = [];
  akun.forEach(a => {
    const semua = gerak[a.key];
    const awalPeriode = a.awal + semua.filter(g => dari && g.tgl < dari).reduce((s, g) => s + g.masuk - g.keluar, 0);
    const list = semua.filter(dalam);
    let saldo = awalPeriode;
    const rows = [{ Tanggal: dari || '', Keterangan: dari ? 'Saldo awal periode' : 'Saldo awal', Kategori: '', Masuk: '', Keluar: '', Saldo: awalPeriode }];
    list.forEach(g => {
      saldo += g.masuk - g.keluar;
      rows.push({ Tanggal: g.tgl, Keterangan: g.ket, Kategori: g.kategori, Masuk: g.masuk || '', Keluar: g.keluar || '', Saldo: saldo, Asal: g.asal, 'Diinput Oleh': g.oleh });
      const h = perHari.get(g.tgl) || {}; h[a.key] = h[a.key] || { m: 0, k: 0 }; h[a.key].m += g.masuk; h[a.key].k += g.keluar; perHari.set(g.tgl, h);
    });
    const masuk = list.reduce((s, g) => s + g.masuk, 0), keluar = list.reduce((s, g) => s + g.keluar, 0);
    rows.push({}, { Tanggal: 'TOTAL', Masuk: masuk, Keluar: keluar, Saldo: saldo });
    ringkas.push({ Rekening: a.nama, 'Saldo Awal': awalPeriode, Masuk: masuk, Keluar: keluar, 'Saldo Akhir': saldo, 'Jumlah Transaksi': list.length });
    sheets.push([a.nama, rows]);
  });
  ringkas.push({}, { Rekening: 'TOTAL', 'Saldo Awal': ringkas.reduce((s, r) => s + (r['Saldo Awal'] || 0), 0), Masuk: ringkas.reduce((s, r) => s + (r.Masuk || 0), 0),
    Keluar: ringkas.reduce((s, r) => s + (r.Keluar || 0), 0), 'Saldo Akhir': ringkas.reduce((s, r) => s + (r['Saldo Akhir'] || 0), 0) });
  const info = [{ Rekening: `Periode: ${dari ? `${dari} s/d ${sampai}` : 'semua data'} · dibuat ${new Date().toLocaleString('id-ID')}` }];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([...ringkas, {}, ...info]), 'Ringkasan');
  const harian = [...perHari.keys()].sort().map(tgl => {
    const r = { Tanggal: tgl };
    akun.forEach(a => { const v = perHari.get(tgl)[a.key]; r[`${a.nama} Masuk`] = v?.m || ''; r[`${a.nama} Keluar`] = v?.k || ''; });
    return r;
  });
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(harian.length ? harian : [{ Tanggal: 'Tidak ada transaksi' }]), 'Harian');
  const dipakai = new Set(['Ringkasan', 'Harian']);
  sheets.forEach(([nama, rows]) => {
    let n = nama.replace(/[\[\]:*?\/\\]/g, ' ').slice(0, 31).trim() || 'Rekening';
    for (let i = 2; dipakai.has(n); i++) n = n.slice(0, 28) + ' ' + i;
    dipakai.add(n);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), n);
  });
  XLSX.writeFile(wb, `Per_Rekening_${dari ? (dari === sampai ? dari : `${dari}_sd_${sampai}`) : 'semua'}.xlsx`);
});


// ═══════════════════════════════════════════════════════════════════════════════
// COCOKKAN MUTASI REKENING (PDF e-statement / CSV / Excel bank vs catatan Laporan Keuangan)
// ═══════════════════════════════════════════════════════════════════════════════
let cmBank = null, cmHasil = null, cmTab = 'bank', cmFile = null, cmDocId = null, cekMutasiData = [];
function isiPilihanRekeningMutasi() {
  const sel = document.getElementById('cm-rek');
  if (!rekening.length) { setTimeout(() => { if (document.getElementById('page-cocokmutasi')?.classList.contains('active')) isiPilihanRekeningMutasi(); }, 800); }
  const cur = sel.value;
  sel.innerHTML = rekening.map(r => `<option value="${esc(r.id)}">${esc(r.nama)} (${esc(r.bank)})${r.noRek ? ' · ' + esc(r.noRek) : ''}</option>`).join('');
  if (cur) sel.value = cur;
}
document.getElementById('cm-rek')?.addEventListener('change', () => { if (!cmBank) return; if (currentRole === 'developer' || cmDocId) cocokkanMutasi(); else { tampilkanSiapKirim(); cocokkanMutasi(); } });

// Pengurus: hasil belum diolah — hanya ringkasan file, lalu kirim ke Adi untuk disetujui
function ringkasBank(rows) {
  const dari = rows.reduce((a, m) => m.tgl < a ? m.tgl : a, '9999'), sampai = rows.reduce((a, m) => m.tgl > a ? m.tgl : a, '');
  return { n: rows.length, dari, sampai, masuk: rows.reduce((s, m) => s + (m.kredit || 0), 0), keluar: rows.reduce((s, m) => s + (m.debit || 0), 0) };
}
function tampilkanSiapKirim() {
  const r = ringkasBank(cmBank);
  document.getElementById('cm-hasil').innerHTML = '';
  document.getElementById('cm-info').innerHTML = `✓ ${r.n} transaksi terbaca (${r.dari} s.d. ${r.sampai}) · masuk ${rupiah(r.masuk)} · keluar ${rupiah(r.keluar)}. <span style="color:#64748b">Cocokkan angka ini dengan total di file bank.</span>`;
  document.getElementById('cm-aksi').innerHTML = `<button class="btn-primary" id="btn-cm-kirim">📤 Kirim ke Adi untuk disetujui</button>`;
  document.getElementById('btn-cm-kirim').onclick = kirimCekMutasi;
}
async function unggahFileCm(f) {
  try { const r = storageRef(storage, `cek-mutasi/${Date.now()}_${f.name.replace(/[^\w.-]/g, '_')}`); await uploadBytes(r, f); return await getDownloadURL(r); } catch { return ''; }
}
async function kirimCekMutasi() {
  const btn = document.getElementById('btn-cm-kirim'); btn.disabled = true; btn.textContent = 'Mengirim…';
  try {
    const rekId = document.getElementById('cm-rek').value, r = ringkasBank(cmBank);
    const fileUrl = cmFile ? await unggahFileCm(cmFile) : '';
    await addDoc(collection(db, 'lk_cek_mutasi'), { rekeningId: rekId, rekeningNama: rekeningName(rekId), dari: r.dari, sampai: r.sampai, ringkasBank: r,
      rows: cmBank.map(m => ({ tgl: m.tgl, jam: m.jam || '', ket: String(m.ket || '').slice(0, 160), kredit: m.kredit || 0, debit: m.debit || 0, saldo: m.saldo ?? null })),
      fileNama: cmFile?.name || '', fileUrl, status: 'menunggu', createdAt: serverTimestamp(), ...inputByFields() });
    document.getElementById('cm-aksi').innerHTML = `<div style="color:#15803d;font-weight:700">✓ Terkirim — menunggu persetujuan Adi.</div><button class="btn-outline" id="btn-cm-wa" style="margin-top:6px">📲 Kabari Adi lewat WA</button>`;
    document.getElementById('btn-cm-wa').onclick = () => window.open('https://api.whatsapp.com/send?text=' + encodeURIComponent(`Assalamualaikum Pak Adi, mutasi rekening *${rekeningName(rekId)}* periode ${r.dari} s.d. ${r.sampai} (${r.n} transaksi) sudah saya unggah di Laporan Keuangan → 🔎 Cocokkan Mutasi. Mohon diperiksa & disetujui. 🙏`), '_blank');
    cmBank = null; document.getElementById('cm-file').value = '';
  } catch (err) { toast('Gagal mengirim: ' + err.message, 'error'); btn.disabled = false; btn.textContent = '📤 Kirim ke Adi untuk disetujui'; }
}

// Owner: tombol setujui/tolak untuk hasil yang sedang dibuka
function tombolAksiCm() {
  const el = document.getElementById('cm-aksi');
  if (currentRole !== 'developer') { el.innerHTML = ''; return; }
  const d = cmDocId && cekMutasiData.find(x => x.id === cmDocId);
  if (d && d.status !== 'menunggu') { el.innerHTML = `<div style="font-size:13px">${d.status === 'disetujui' ? '✅ Disetujui' : '❌ Ditolak'} ${esc(d.disetujuiNama || '')}</div>`; return; }
  el.innerHTML = `<div style="display:flex;gap:8px;flex-wrap:wrap">${d ? `<span style="font-size:13px;align-self:center">Diunggah ${esc(d.inputByNama || '')}${d.fileUrl ? ` · <a href="${esc(d.fileUrl)}" target="_blank">file asli</a>` : ''}</span>` : ''}
    <button class="btn-primary" id="btn-cm-setuju">✅ Setujui & simpan hasil</button>${d ? '<button class="btn-outline" id="btn-cm-tolak">❌ Tolak</button>' : ''}</div>`;
  document.getElementById('btn-cm-setuju').onclick = setujuiCm;
  document.getElementById('btn-cm-tolak')?.addEventListener('click', tolakCm);
}
function ringkasHasil(h) {
  const jm = (l, k) => l.reduce((s, x) => s + (x[k] || 0), 0);
  return { saldoBank: h.saldoBank, saldoLk: h.saldoLk, selisih: h.saldoBank == null ? null : h.saldoLk - h.saldoBank, nCocok: h.cocok.length + h.cocokHari.length,
    nBankSaja: h.bankSaja.length, nilaiBankSaja: jm(h.bankSaja, 'kredit') - jm(h.bankSaja, 'debit'), nLkSaja: h.lkSaja.length, nilaiLkSaja: jm(h.lkSaja, 'masuk') - jm(h.lkSaja, 'keluar') };
}
async function setujuiCm() {
  if (!cmHasil) return;
  const data = { status: 'disetujui', hasil: ringkasHasil(cmHasil), rekeningId: cmHasil.rekId, rekeningNama: cmHasil.nama, disetujuiNama: currentUserData?.nama || 'Adi', disetujuiAt: serverTimestamp() };
  try {
    if (cmDocId) await updateDoc(doc(db, 'lk_cek_mutasi', cmDocId), data);
    else {
      const r = ringkasBank(cmBank);
      const fileUrl = cmFile ? await unggahFileCm(cmFile) : '';
      const ref = await addDoc(collection(db, 'lk_cek_mutasi'), { ...data, dari: r.dari, sampai: r.sampai, ringkasBank: r, fileNama: cmFile?.name || '', fileUrl,
        rows: cmBank.map(m => ({ tgl: m.tgl, jam: m.jam || '', ket: String(m.ket || '').slice(0, 160), kredit: m.kredit || 0, debit: m.debit || 0, saldo: m.saldo ?? null })), createdAt: serverTimestamp(), ...inputByFields() });
      cmDocId = ref.id;
    }
    toast('Hasil cek mutasi disetujui & disimpan'); document.getElementById('cm-aksi').innerHTML = '<div style="color:#15803d;font-weight:700">✅ Disetujui & disimpan</div>';
  } catch (err) { toast('Gagal: ' + err.message, 'error'); }
}
async function tolakCm() {
  const alasan = prompt('Alasan ditolak (mis. salah rekening / file tidak lengkap):'); if (!alasan) return;
  await updateDoc(doc(db, 'lk_cek_mutasi', cmDocId), { status: 'ditolak', alasanTolak: alasan, disetujuiNama: currentUserData?.nama || 'Adi', disetujuiAt: serverTimestamp() });
  toast('Ditolak'); document.getElementById('cm-hasil').innerHTML = ''; document.getElementById('cm-aksi').innerHTML = '';
}
window.bukaCm = id => {
  const d = cekMutasiData.find(x => x.id === id); if (!d) return;
  if (currentRole !== 'developer' && d.status !== 'disetujui') return;
  isiPilihanRekeningMutasi();
  cmBank = d.rows || []; cmDocId = id; cmFile = null;
  document.getElementById('cm-rek').value = d.rekeningId;
  cocokkanMutasi(); tombolAksiCm();
  document.getElementById('cm-info').scrollIntoView({ behavior: 'smooth', block: 'start' });
};
window.hapusCm = async id => { if (!confirm('Hapus pengajuan ini?')) return; await deleteDoc(doc(db, 'lk_cek_mutasi', id)); };
function renderDaftarCm() {
  const el = document.getElementById('cm-daftar'); if (!el) return;
  const menunggu = cekMutasiData.filter(d => d.status === 'menunggu').length;
  const b = document.getElementById('badge-cm');
  if (b) { const n = currentRole === 'developer' ? menunggu : 0; b.textContent = n; b.classList.toggle('hidden', !n); b.style.display = n ? '' : 'none'; }
  el.innerHTML = cekMutasiData.length ? `<div class="table-wrap"><table><thead><tr><th>Diunggah</th><th>Rekening</th><th>Periode</th><th>Transaksi bank</th><th>Hasil</th><th>Status</th><th></th></tr></thead><tbody>
    ${cekMutasiData.map(d => { const h = d.hasil; const tgl = d.createdAt?.toDate ? d.createdAt.toDate().toLocaleDateString('id-ID') : '';
      return `<tr><td>${esc(tgl)}<div style="font-size:11px;color:#64748b">${esc(d.inputByNama || '')}</div></td><td>${esc(d.rekeningNama || rekeningName(d.rekeningId))}</td><td>${esc(d.dari)} s.d. ${esc(d.sampai)}</td>
        <td>${d.ringkasBank?.n || 0} · masuk ${rupiah(d.ringkasBank?.masuk)}</td>
        <td style="font-size:12px">${h ? `selisih ${h.selisih == null ? '—' : (h.selisih ? `<b class="text-red">${rupiah(h.selisih)}</b>` : '<b class="text-green">✓ 0</b>')} · ❓${h.nBankSaja} · ⚠${h.nLkSaja}` : '—'}</td>
        <td>${d.status === 'menunggu' ? '<span class="badge badge-menunggu">⏳ Menunggu Adi</span>' : d.status === 'disetujui' ? `<span class="badge badge-lunas">✅ Disetujui</span>` : `<span class="badge badge-dikembalikan">❌ Ditolak</span><div style="font-size:11px">${esc(d.alasanTolak || '')}</div>`}</td>
        <td style="white-space:nowrap">${(currentRole === 'developer' || d.status === 'disetujui') ? `<button class="btn-sm btn-sm-gray" onclick="bukaCm('${d.id}')">${currentRole === 'developer' && d.status === 'menunggu' ? '🔍 Periksa' : 'Lihat'}</button>` : ''}
          ${(currentRole === 'developer' || (d.inputBy === currentUser?.uid && d.status === 'menunggu')) ? `<button class="btn-sm btn-sm-gray" onclick="hapusCm('${d.id}')">✕</button>` : ''}</td></tr>`; }).join('')}</tbody></table></div>` : '<p style="font-size:13px;color:#94a3b8">Belum ada.</p>';
}
document.getElementById('cm-file')?.addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  isiPilihanRekeningMutasi();
  const info = document.getElementById('cm-info');
  info.textContent = '⏳ Membaca file…'; document.getElementById('cm-hasil').innerHTML = '';
  try {
    if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') {
      const { bacaPdf } = await import('./mutasi.js?v=20261108a');
      cmBank = await bacaPdf(f, String(new Date().getFullYear()));
    } else cmBank = await bacaTabelMutasi(f);
    cmBank = cmBank.filter(m => m.tgl && (m.kredit || m.debit));
    if (!cmBank.length) { info.innerHTML = '⚠ Tidak ada transaksi terbaca. Pastikan PDF asli dari bank (bukan foto/scan) atau pakai CSV/Excel.'; return; }
    // Tebak rekening dari nomor rekening di nama file / isi
    const no = rekening.find(r => r.noRek && f.name.replace(/\D/g, '').includes(String(r.noRek).replace(/\D/g, '')));
    if (no) document.getElementById('cm-rek').value = no.id;
    cmFile = f; cmDocId = null;
    if (currentRole === 'developer') { cocokkanMutasi(); tombolAksiCm(); }
    else { tampilkanSiapKirim(); cocokkanMutasi(); }   // pengurus langsung lihat daftar selisih (tanpa saldo), lalu kirim ke Adi
  } catch (err) { info.textContent = '⚠ Gagal membaca file: ' + err.message; }
});

async function bacaTabelMutasi(f) {
  const csv = /\.csv$/i.test(f.name);
  const wb = XLSX.read(await f.arrayBuffer(), csv ? { type: 'array', raw: true } : { type: 'array', cellDates: true });
  const grid = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '', raw: true });
  let h = grid.findIndex(r => /tanggal|tgl|date/i.test(r.join(' ')) && /kredit|credit|mutasi|amount|jumlah|debet|debit/i.test(r.join(' ')));
  if (h < 0) throw new Error('baris judul kolom (Tanggal, Kredit/Debet/Mutasi) tidak ditemukan');
  const j = grid[h].map(c => String(c));
  const cari = re => j.findIndex(t => re.test(t));
  const iT = cari(/tanggal|tgl|date/i), iK = cari(/keterangan|uraian|description|deskripsi|remark/i);
  const iCr = cari(/kredit|credit/i), iDb = cari(/debet|debit/i), iMut = cari(/mutasi|amount|jumlah|nominal/i), iSaldo = cari(/saldo|balance/i), iJam = cari(/^\s*(jam|waktu|time)\s*$/i);
  const { angkaNominal } = await import('./mutasi.js?v=20261108a');
  const tgl = v => {
    if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
    const m = String(v).match(/(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})/); if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    const n = String(v).match(/(\d{4})-(\d{2})-(\d{2})/); return n ? n[0] : '';
  };
  const ang = v => typeof v === 'number' ? v : angkaNominal(String(v).replace(/[^\d.,]/g, ''));
  return grid.slice(h + 1).map(r => {
    let kredit = 0, debit = 0;
    if (iCr >= 0 || iDb >= 0) { kredit = iCr >= 0 ? ang(r[iCr]) : 0; debit = iDb >= 0 ? ang(r[iDb]) : 0; }
    else if (iMut >= 0) { const s = String(r[iMut]); const v = ang(s); if (/\b(DB|D)\b/i.test(s) || /^-/.test(s.trim())) debit = v; else kredit = v; }
    const jm = (r[iT] instanceof Date && (r[iT].getHours() || r[iT].getMinutes())) ? `${String(r[iT].getHours()).padStart(2, '0')}:${String(r[iT].getMinutes()).padStart(2, '0')}`
      : (String(iJam >= 0 ? r[iJam] : r[iT]).match(/\b(\d{1,2})[:.](\d{2})(?:[:.]\d{2})?\b/) || []).slice(1, 3).map(x => x.padStart(2, '0')).join(':');
    return { tgl: tgl(r[iT]), ket: String(r[iK] ?? ''), kredit, debit, saldo: iSaldo >= 0 && String(r[iSaldo]).trim() ? ang(r[iSaldo]) : null, ...(/^\d{2}:\d{2}$/.test(jm) ? { jam: jm } : {}) };
  });
}

function cocokkanMutasi() {
  const rekId = document.getElementById('cm-rek').value;
  const bank = cmBank.map((m, i) => ({ ...m, i }));
  const dari = bank.reduce((a, m) => m.tgl < a ? m.tgl : a, '9999'), sampai = bank.reduce((a, m) => m.tgl > a ? m.tgl : a, '');
  const { akun, gerak } = bukuPerRekening();
  const a = akun.find(x => x.key === rekId);
  const semua = (gerak[rekId] || []);
  const lk = semua.filter(g => g.tgl >= dari && g.tgl <= sampai).map((g, i) => ({ ...g, i }));
  const saldoLk = (a?.awal || 0) + semua.filter(g => g.tgl <= sampai).reduce((s, g) => s + g.masuk - g.keluar, 0);
  const hari = (x, y) => Math.abs((new Date(x + 'T00:00:00') - new Date(y + 'T00:00:00')) / 864e5);
  const pakaiB = new Set(), pakaiL = new Set(), cocok = [], cocokHari = [];
  // 1) Per transaksi: arah sama, jumlah sama, tanggal terdekat (≤3 hari)
  for (const arah of ['masuk', 'keluar']) {
    lk.filter(g => g[arah] > 0).forEach(g => {
      const v = g[arah];
      const kand = bank.filter(b => !pakaiB.has(b.i) && Math.round(arah === 'masuk' ? b.kredit : b.debit) === Math.round(v) && hari(b.tgl, g.tgl) <= 3)
        .sort((x, y) => hari(x.tgl, g.tgl) - hari(y.tgl, g.tgl));
      if (kand.length) { pakaiB.add(kand[0].i); pakaiL.add(g.i); cocok.push({ g, b: kand[0], arah }); }
    });
  }
  // 2) Per hari: sisa total bank harian = sisa total catatan harian (QRIS/setoran dicatat gabungan)
  const tanggal = [...new Set([...bank.map(b => b.tgl), ...lk.map(g => g.tgl)])].sort();
  tanggal.forEach(t => {
    for (const arah of ['masuk', 'keluar']) {
      const bs = bank.filter(b => !pakaiB.has(b.i) && b.tgl === t && (arah === 'masuk' ? b.kredit : b.debit) > 0);
      const ls = lk.filter(g => !pakaiL.has(g.i) && g.tgl === t && g[arah] > 0);
      if (!bs.length || !ls.length) continue;
      const tb = bs.reduce((s, b) => s + (arah === 'masuk' ? b.kredit : b.debit), 0), tl = ls.reduce((s, g) => s + g[arah], 0);
      if (Math.abs(tb - tl) < 1) { bs.forEach(b => pakaiB.add(b.i)); ls.forEach(g => pakaiL.add(g.i)); cocokHari.push({ t, arah, n: bs.length, m: ls.length, jumlah: tb }); }
    }
  });
  const saldoBank = [...bank].reverse().find(b => b.saldo != null)?.saldo ?? null;
  const kasir = cocokPerLaporanKasir(rekId, bank, cocok, dari, sampai);
  // Hari kasir yang cocok → transaksi bank & catatan Tutup Kasir hari itu dianggap cocok (tidak muncul lagi di daftar selisih)
  (kasir?.hari || []).filter(x => x.ada && Math.abs(x.selisih) < 1 && x.isi.length).forEach(x => {
    const ls = lk.filter(g => !pakaiL.has(g.i) && g.tgl === x.tgl && g.masuk > 0 && g.asal === 'Tutup Kasir');
    x.isi.forEach(b => pakaiB.add(b.i)); ls.forEach(g => pakaiL.add(g.i));
    cocokHari.push({ t: x.tgl, arah: 'masuk (laporan kasir)', n: x.isi.length, m: ls.length, jumlah: x.bank });
  });
  cmHasil = { rekId, nama: a?.nama || rekeningName(rekId), dari, sampai, bank, lk, cocok, cocokHari, kasir,
    bankSaja: bank.filter(b => !pakaiB.has(b.i)), lkSaja: lk.filter(g => !pakaiL.has(g.i)), saldoBank, saldoLk };
  renderCocokMutasi();
}

// ── Per laporan kasir: QRIS/transfer di laporan Tutup Kasir vs uang masuk bank dalam rentang jam kerja kasir ──
// Rentang hari D = (jam tutup kasir hari sebelumnya, jam tutup kasir hari D]. Tanpa jam di mutasi bank → pakai tanggal saja.
// Uang masuk yang sudah cocok per transaksi dengan catatan lain (transfer internal, piutang, dll.) tidak dihitung.
function cocokPerLaporanKasir(rekId, bank, cocok, dari, sampai) {
  const tk = tkData.filter(t => (t.nonTunai || []).some(m => m.rekeningId === rekId && Number(m.jumlah) > 0)).sort((a, b) => String(a.tgl).localeCompare(String(b.tgl)));
  if (!tk.length) return null;
  const lain = new Set(cocok.filter(c => c.arah === 'masuk' && c.g.asal !== 'Tutup Kasir').map(c => c.b.i));
  const pakaiJam = bank.some(b => b.jam);
  const masuk = bank.filter(b => b.kredit > 0 && !lain.has(b.i));
  const waktu = (tgl, jam) => `${tgl} ${jam || '23:59'}`;
  // Jam tutup: isian kasir; kalau kosong pakai jam tutup kasir disimpan (bila disimpan di hari yang sama)
  const jamDari = t => { if (!t) return ''; if (t.jamTutup) return t.jamTutup; const c = t.createdAt?.toDate ? t.createdAt.toDate() : null;
    return c && tglLokal(c) === t.tgl ? `${String(c.getHours()).padStart(2, '0')}:${String(c.getMinutes()).padStart(2, '0')}` : ''; };
  const hariSebelum = t => { const d = new Date(t + 'T00:00:00'); d.setDate(d.getDate() - 1); return tglLokal(d); };
  const tkMap = Object.fromEntries(tkData.map(t => [t.tgl, t]));
  const hari = [], dipakai = new Set();
  // tanggal yang dicek: semua tanggal di rentang mutasi bank
  for (let d = new Date(dari + 'T00:00:00'); tglLokal(d) <= sampai; d.setDate(d.getDate() + 1)) {
    const tgl = tglLokal(d), t = tkMap[tgl];
    const lap = t ? (t.nonTunai || []).filter(m => m.rekeningId === rekId).reduce((s, m) => s + (Number(m.jumlah) || 0), 0) : null;
    let awal, akhir;
    if (pakaiJam) { const prev = tkMap[hariSebelum(tgl)]; awal = waktu(hariSebelum(tgl), jamDari(prev)); akhir = waktu(tgl, jamDari(t)); }
    const isi = masuk.filter(b => !dipakai.has(b.i) && (pakaiJam ? (waktu(b.tgl, b.jam) > awal && waktu(b.tgl, b.jam) <= akhir) : b.tgl === tgl));
    isi.forEach(b => dipakai.add(b.i));
    const bankJml = isi.reduce((s, b) => s + b.kredit, 0);
    if (!t && !isi.length) continue;
    hari.push({ tgl, jamTutup: jamDari(t), ada: !!t, laporan: lap || 0, bank: bankJml, selisih: bankJml - (lap || 0), isi, awal, akhir });
  }
  return { pakaiJam, hari, adaJam: tk.some(t => t.jamTutup || t.createdAt) };
}

window.cmPilihTab = t => { cmTab = t; renderCocokMutasi(); };
function renderCocokMutasi() {
  const h = cmHasil; if (!h) return;
  const jm = (l, k) => l.reduce((s, x) => s + (x[k] || 0), 0);
  const tb = (rows, kol) => `<div class="table-wrap"><table><thead><tr>${kol.map(k => `<th>${k}</th>`).join('')}</tr></thead><tbody>${rows || '<tr><td colspan="9" style="color:#94a3b8">—</td></tr>'}</tbody></table></div>`;
  const owner = currentRole === 'developer';
  document.getElementById('cm-info').innerHTML = `✓ ${h.bank.length} transaksi bank terbaca (${h.dari} s.d. ${h.sampai}) · masuk ${rupiah(jm(h.bank, 'kredit'))} · keluar ${rupiah(jm(h.bank, 'debit'))}`;
  const selisih = h.saldoBank == null ? null : h.saldoLk - h.saldoBank;
  const tabel = {
    bank: tb(h.bankSaja.map(b => `<tr><td>${esc(b.tgl)}</td><td style="font-size:12px">${esc(b.ket)}</td><td class="text-green">${b.kredit ? rupiah(b.kredit) : ''}</td><td class="text-red">${b.debit ? rupiah(b.debit) : ''}</td></tr>`).join(''), ['Tanggal', 'Keterangan bank', 'Masuk', 'Keluar']),
    lk: tb(h.lkSaja.map(g => `<tr><td>${esc(g.tgl)}</td><td style="font-size:12px">${esc(g.ket)}</td><td>${esc(g.kategori || '')}</td><td class="text-green">${g.masuk ? rupiah(g.masuk) : ''}</td><td class="text-red">${g.keluar ? rupiah(g.keluar) : ''}</td><td style="font-size:12px">${esc(g.oleh || '')}</td></tr>`).join(''), ['Tanggal', 'Keterangan catatan', 'Kategori', 'Masuk', 'Keluar', 'Diinput']),
    kasir: !h.kasir ? '<p style="font-size:13px;color:#64748b">Rekening ini tidak menerima QRIS/transfer dari laporan Tutup Kasir.</p>'
      : tb(h.kasir.hari.map(x => { const beda = Math.abs(x.selisih) >= 1, kecil = beda && x.laporan > 0 && x.selisih < 0 && -x.selisih <= x.laporan * 0.01
        return `<tr style="${beda ? 'background:#fff7ed' : ''}"><td><b>${esc(x.tgl)}</b>${x.jamTutup ? `<div style="font-size:11px;color:#64748b">tutup ${esc(x.jamTutup)}</div>` : ''}</td>
          <td>${x.ada ? rupiah(x.laporan) : '<span class="text-red" style="font-size:12px">belum ada tutup kasir</span>'}</td><td>${rupiah(x.bank)}<div style="font-size:11px;color:#64748b">${x.isi.length} transaksi</div></td>
          <td class="${beda ? 'text-red' : 'text-green'}"><b>${beda ? (x.selisih > 0 ? '+' : '−') + rupiah(Math.abs(x.selisih)) : '✓ cocok'}</b>${beda ? `<div style="font-size:11px">${x.selisih > 0 ? 'bank lebih → ada QRIS/TF belum masuk laporan' : kecil ? 'bank kurang ≤1% → kemungkinan potongan MDR QRIS' : 'bank kurang → laporan lebih / belum masuk bank'}</div>` : ''}</td>
          <td style="font-size:11px">${beda ? x.isi.map(b => { const tanda = x.selisih > 0 && Math.round(b.kredit) === Math.round(x.selisih), sesudah = x.jamTutup && b.jam && b.tgl === x.tgl && b.jam > x.jamTutup
            return `<span style="${tanda ? 'color:#b91c1c;font-weight:700' : ''}">${b.jam ? esc(b.jam) + ' · ' : ''}${rupiah(b.kredit)} <span style="color:#64748b;font-weight:400">${esc(String(b.ket || '').slice(0, 40))}</span>${tanda ? ' ← kemungkinan ini' : ''}${b.tgl !== x.tgl ? ' <span style="color:#64748b;font-weight:400">(' + esc(b.tgl) + ', setelah tutup kemarin)</span>' : ''}</span>` }).join('<br>') || '—' : ''}</td></tr>` }).join(''), ['Hari kasir', 'Laporan kasir (QRIS/TF)', 'Masuk bank', 'Selisih', 'Transaksi bank di hari itu']),
    cocok: tb(h.cocok.map(({ g, b, arah }) => `<tr><td>${esc(g.tgl)}</td><td>${esc(b.tgl)}</td><td style="font-size:12px">${esc(g.ket)}</td><td style="font-size:12px">${esc(b.ket)}</td><td>${rupiah(g[arah])}</td></tr>`).join('')
      + h.cocokHari.map(c => `<tr><td>${esc(c.t)}</td><td>${esc(c.t)}</td><td colspan="2" style="font-size:12px">Total harian ${c.arah}: ${c.m} catatan = ${c.n} transaksi bank</td><td>${rupiah(c.jumlah)}</td></tr>`).join(''), ['Tgl catat', 'Tgl bank', 'Catatan', 'Bank', 'Jumlah']),
  };
  const ket = { kasir: !h.kasir ? '' : (h.kasir.pakaiJam ? `Per hari kasir: uang masuk bank dari jam tutup kasir hari sebelumnya s.d. jam tutup hari itu${h.kasir.adaJam ? '' : ' (jam tutup belum diisi di Tutup Kasir → dianggap 23:59)'}.` : 'Mutasi bank ini tidak punya jam transaksi → dibandingkan per tanggal kalender (QRIS setelah tutup kasir bisa terlihat selisih).') + ' QRIS bisa masuk H+1 & dipotong MDR.', bank: 'Ada di bank tapi tidak ada di catatan Laporan Keuangan — kemungkinan lupa dicatat, salah pilih rekening, atau biaya admin/bunga.', lk: 'Ada di catatan tapi tidak ada di mutasi bank — cek: salah pilih rekening (mis. BNI dicatat BRI), salah nominal, atau dobel input.', cocok: 'Catatan yang cocok dengan mutasi bank.' };
  document.getElementById('cm-hasil').innerHTML = `
    ${owner ? '' : `<div style="font-size:12px;background:#eff6ff;border:1px solid #bfdbfe;color:#1e40af;border-radius:10px;padding:8px 12px;margin-top:12px">🔎 Daftar di bawah langsung bisa dipakai: input yang belum tercatat / perbaiki yang salah rekening, lalu upload ulang untuk cek lagi. Jangan lupa <b>Kirim ke Adi</b>. Saldo rekening hanya terlihat oleh Adi.</div>`}
    <div class="card-grid" style="margin:14px 0">
      ${owner ? `<div class="card"><div class="card-label">Saldo akhir bank (${esc(h.sampai)})</div><div class="card-value">${h.saldoBank == null ? '—' : rupiah(h.saldoBank)}</div></div>
      <div class="card"><div class="card-label">Saldo di Laporan Keuangan</div><div class="card-value">${rupiah(h.saldoLk)}</div></div>
      <div class="card"><div class="card-label">Selisih (catatan − bank)</div><div class="card-value ${selisih ? 'text-red' : 'text-green'}">${selisih == null ? '—' : (selisih ? rupiah(selisih) : '✓ sama')}</div></div>` : ''}
      <div class="card"><div class="card-label">✅ Cocok</div><div class="card-value text-green">${h.cocok.length + h.cocokHari.length}</div></div>
      <div class="card"><div class="card-label">❓ Di bank, tidak dicatat</div><div class="card-value text-red">${h.bankSaja.length} · ${rupiah(jm(h.bankSaja, 'kredit') - jm(h.bankSaja, 'debit'))}</div></div>
      <div class="card"><div class="card-label">⚠ Dicatat, tidak di bank</div><div class="card-value text-red">${h.lkSaja.length} · ${rupiah(jm(h.lkSaja, 'masuk') - jm(h.lkSaja, 'keluar'))}</div></div>
    </div>
    <div class="form-card">
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">
        ${[...(h.kasir ? [['kasir', `🧾 Per laporan kasir (${h.kasir.hari.filter(x => Math.abs(x.selisih) >= 1).length} selisih)`]] : []), ['bank', `❓ Di bank, tidak dicatat (${h.bankSaja.length})`], ['lk', `⚠ Dicatat, tidak di bank (${h.lkSaja.length})`], ['cocok', `✅ Cocok (${h.cocok.length + h.cocokHari.length})`]].map(([k, l]) => `<button class="${cmTab === k ? 'btn-primary' : 'btn-outline'}" style="padding:6px 12px;font-size:12px" onclick="cmPilihTab('${k}')">${l}</button>`).join('')}
        <button class="btn-outline" style="padding:6px 12px;font-size:12px" onclick="cmUnduh()">⬇ Excel</button>
      </div>
      <p style="font-size:12px;color:#64748b;margin:0 0 8px">${ket[cmTab]}</p>
      ${tabel[cmTab]}
    </div>`;
}
window.cmUnduh = () => {
  const h = cmHasil; if (!h) return;
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([currentRole === 'developer' ? { Rekening: h.nama, Periode: `${h.dari} s.d. ${h.sampai}`, 'Saldo akhir bank': h.saldoBank, 'Saldo Laporan Keuangan': h.saldoLk, Selisih: h.saldoBank == null ? '' : h.saldoLk - h.saldoBank } : { Rekening: h.nama, Periode: `${h.dari} s.d. ${h.sampai}` }]), 'Ringkasan');
  if (h.kasir) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(h.kasir.hari.map(x => ({ 'Hari kasir': x.tgl, 'Jam tutup': x.jamTutup, 'Laporan kasir QRIS/TF': x.ada ? x.laporan : 'belum ada', 'Masuk bank': x.bank, Selisih: x.selisih, 'Transaksi bank': x.isi.map(b => `${b.jam || ''} ${b.kredit} ${String(b.ket || '').slice(0, 40)}`.trim()).join(' | ') }))), 'Per laporan kasir');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(h.bankSaja.map(b => ({ Tanggal: b.tgl, Jam: b.jam || '', Keterangan: b.ket, Masuk: b.kredit || 0, Keluar: b.debit || 0 }))), 'Di bank tdk dicatat');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(h.lkSaja.map(g => ({ Tanggal: g.tgl, Keterangan: g.ket, Kategori: g.kategori, Masuk: g.masuk || 0, Keluar: g.keluar || 0, Diinput: g.oleh }))), 'Dicatat tdk di bank');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(h.bank.map(b => ({ Tanggal: b.tgl, Jam: b.jam || '', Keterangan: b.ket, Masuk: b.kredit || 0, Keluar: b.debit || 0, ...(currentRole === 'developer' ? { Saldo: b.saldo ?? '' } : {}) }))), 'Mutasi bank');
  XLSX.writeFile(wb, `Cocok_Mutasi_${h.nama.replace(/[^\w]+/g, '_')}_${h.dari}_${h.sampai}.xlsx`);
};

// Pengganti <input type="month"> untuk browser yang tidak mendukungnya (Safari Mac):
// input asli disembunyikan, diganti ‹ [bulan] [tahun] ›. Nilai tetap "yyyy-MM" (atau kosong)
// di input asli, jadi app.js tetap membaca .value dan menerima event change seperti biasa.
(function () {
  var uji = document.createElement('input');
  uji.setAttribute('type', 'month');
  if (uji.type === 'month') return;

  var NAMA = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  var asli = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  var thIni = new Date().getFullYear();

  function opsi(sel, nilai, teks) {
    var o = document.createElement('option');
    o.value = nilai; o.textContent = teks; sel.appendChild(o);
  }
  function tombol(teks, judul) {
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'month-pick-btn'; b.textContent = teks; b.title = judul;
    return b;
  }

  document.querySelectorAll('input[type="month"]').forEach(function (inp) {
    var wrap = document.createElement('span');
    wrap.className = 'month-pick';
    var prev = tombol('‹', 'Bulan sebelumnya');
    var next = tombol('›', 'Bulan berikutnya');
    var selB = document.createElement('select');
    var selT = document.createElement('select');
    opsi(selB, '', '— Bulan —');
    NAMA.forEach(function (n, i) { opsi(selB, String(i + 1).padStart(2, '0'), n); });
    for (var y = thIni + 1; y >= 2023; y--) opsi(selT, String(y), String(y));
    selT.value = String(thIni);

    function pastikanTahun(y) {
      if ([].some.call(selT.options, function (o) { return o.value === y; })) return;
      opsi(selT, y, y);
      [].slice.call(selT.options).sort(function (a, b) { return b.value - a.value; })
        .forEach(function (o) { selT.appendChild(o); });
    }
    function sinkron() {
      var m = /^(\d{4})-(\d{2})$/.exec(asli.get.call(inp) || '');
      if (m) { pastikanTahun(m[1]); selT.value = m[1]; selB.value = m[2]; }
      else selB.value = '';
    }
    function simpan(v) {
      asli.set.call(inp, v);
      sinkron();
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    }
    function geser(d) {
      var v = asli.get.call(inp);
      var t = /^\d{4}-\d{2}$/.test(v) ? new Date(+v.slice(0, 4), +v.slice(5, 7) - 1 + d, 1)
        : new Date(thIni, new Date().getMonth(), 1);
      simpan(t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0'));
    }

    // app.js kadang mengisi .value langsung (default bulan ini, reset filter) → pilihan ikut berubah
    Object.defineProperty(inp, 'value', {
      configurable: true,
      get: function () { return asli.get.call(inp); },
      set: function (v) { asli.set.call(inp, v); sinkron(); },
    });

    selB.addEventListener('change', function () { simpan(selB.value ? selT.value + '-' + selB.value : ''); });
    selT.addEventListener('change', function () { if (selB.value) simpan(selT.value + '-' + selB.value); });
    prev.addEventListener('click', function () { geser(-1); });
    next.addEventListener('click', function () { geser(1); });

    inp.style.display = 'none';
    wrap.append(prev, selB, selT, next);
    inp.parentNode.insertBefore(wrap, inp.nextSibling);
    sinkron();
  });
})();

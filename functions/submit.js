// Logika murni untuk fungsi submitReservation (validasi, nomor HP, hitung kapasitas).
// Dipisah dari index.js supaya bisa dites tanpa Firebase (lihat test/submit.test.js).

const STATUS_BATAL = ["batal", "dibatalkan", "cancel", "cancelled", "canceled", "ditolak", "rejected", "kedaluwarsa"];

const LIMITS = {
  maxJumlah: 500,
  maxMenuItems: 50,
  maxMenuQty: 999,
  maxHariKeDepan: 366,
  maxPendingPerNomor: 3,
  maxPerJamPerIp: 10,
  pendingTtlJam: 48
};

function isIsoDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

function todayWIB(now = Date.now()) {
  return new Date(now + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

function addDays(iso, n) {
  return new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
}

// Sama dengan normalizePhone di reservasimandiri.html: 08xx -> 628xx.
function normalizePhone(phone) {
  let p = String(phone || "").replace(/\D/g, "");
  if (p.startsWith("0")) p = "62" + p.slice(1);
  if (p && !p.startsWith("62")) p = "62" + p;
  return p;
}

function isValidPhone(p) {
  const rest = p.startsWith("62") ? p.slice(2) : p;
  return /^\d{8,12}$/.test(rest);
}

function isCancelled(doc) {
  return STATUS_BATAL.includes(String(doc && doc.status != null ? doc.status : "").trim().toLowerCase());
}

// Total tamu pada satu tempat, mengabaikan yang batal/ditolak/kedaluwarsa.
function usedCapacity(docs, tempat) {
  let used = 0;
  for (const d of docs) {
    if (isCancelled(d) || d.tempat !== tempat) continue;
    used += Math.max(0, parseInt(d.jumlah, 10) || 0);
  }
  return used;
}

// Lapisan kedua melawan XSS tersimpan: data tamu tampil di dasbor admin. Halaman sudah meng-escape, tapi tag HTML
// juga dibuang di sumbernya. Nama orang/catatan tidak butuh < > atau karakter kontrol.
const KARAKTER_BERBAHAYA = /[<>\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
function bersihkanTeks(v, maks) {
  return String(v == null ? "" : v).replace(KARAKTER_BERBAHAYA, "").replace(/\s+/g, " ").trim().slice(0, maks);
}

// ---------- Kapasitas tempat ----------
// Keputusan pemilik (2026-10-31): kapasitas dinilai per JENDELA WAKTU, bukan jumlah seharian. Tiap reservasi berlangsung
// 2,5 jam dan di tempat yang sama diberi jeda 2 jam sebelum reservasi berikutnya, jadi dua reservasi saling bentrok bila
// jam mulainya berbeda < 2,5 + 2 = 4,5 jam (270 menit); hanya yang bentrok yang dijumlahkan terhadap kapasitas.
// Data historis (1638 reservasi): aturan seharian menolak 18,7%, jendela 270 menit 14,8%, jendela 150 menit 10,4%.
// SALINAN fungsi yang sama ada di dolansawahhomepage/assets/reservasi-core.js (tampilan sisa kapasitas di form tamu);
// test/parity-core.test.js memastikan keduanya sama bila kedua repo berdampingan.
const DURASI_RESERVASI_MENIT = 150;
const JEDA_ANTAR_RESERVASI_MENIT = 120;
const JENDELA_BENTROK_MENIT = DURASI_RESERVASI_MENIT + JEDA_ANTAR_RESERVASI_MENIT;

function menitDariJam(t) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ""));
  return m ? (+m[1]) * 60 + (+m[2]) : NaN;
}

// items: [{tempat, jumlah, jam, status}] pada tanggal yang sama. Yang batal/ditolak/kedaluwarsa diabaikan; yang tanpa jam
// (data lama) dihitung penuh (hati-hati). Mengembalikan {terpakai, sisa}.
function sisaKapasitas(items, tempat, jam, kapasitas, jendela) {
  const w = jendela == null ? JENDELA_BENTROK_MENIT : jendela;
  const dasar = menitDariJam(jam);
  let terpakai = 0;
  for (const it of items || []) {
    if (!it || it.tempat !== tempat || isCancelled(it)) continue;
    const j = menitDariJam(it.jam);
    if (isNaN(j) || isNaN(dasar) || Math.abs(j - dasar) < w) terpakai += Math.max(0, parseInt(it.jumlah, 10) || 0);
  }
  return { terpakai, sisa: kapasitas - terpakai };
}

// Aturan khusus Lantai 1 (dulu hanya di form tamu, kini juga di server): "Full Blok" wajib minimal 200 orang, dan bila
// Full Blok sudah dipesan pada tanggal itu, Lantai 1 depan/tengah/belakang tidak tersedia (dihitung seharian, seperti sebelumnya).
function cekAturanTempat(items, tempat, jumlah) {
  const t = String(tempat || "").toLowerCase();
  if (t.includes("full blok") && jumlah < 200) {
    return { code: "min_200", message: "Lantai 1 Full Blok hanya untuk minimal 200 orang." };
  }
  const bagianLantai1 = t.includes("lantai 1 depan") || t.includes("lantai 1 tengah") || t.includes("lantai 1 belakang");
  if (bagianLantai1 && (items || []).some((i) => i && !isCancelled(i) && String(i.tempat || "").toLowerCase().includes("lantai 1 full blok"))) {
    return { code: "full_blok_terisi", message: "Lantai 1 pada tanggal ini sudah dipesan Full Blok. Silakan pilih tempat lain." };
  }
  return null;
}

function fail(code, message) {
  return { ok: false, code, message };
}

// Memeriksa dan membersihkan isi permintaan. Mengembalikan {ok:true, data} atau {ok:false, code, message}.
function validateRequest(body, now = Date.now()) {
  const b = body && typeof body === "object" ? body : {};
  // Kolom jebakan "website" SENGAJA diabaikan (2026-12-27): isi-otomatis Chrome mengisinya dan tamu asli ikut ditolak.
  // Jangan dihidupkan lagi; spam sudah dibatasi per IP, per nomor, kapasitas, dan persetujuan admin.

  const date = String(b.date || "");
  if (!isIsoDate(date)) return fail("tanggal", "Tanggal tidak valid.");
  const today = todayWIB(now);
  if (date < today) return fail("tanggal", "Tanggal sudah lewat.");
  if (date > addDays(today, LIMITS.maxHariKeDepan)) return fail("tanggal", "Tanggal terlalu jauh ke depan.");

  const jam = String(b.jam || "");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(jam)) return fail("jam", "Jam tidak valid.");

  if (date === today) {
    const nowWib = new Date(now + 7 * 3600 * 1000).toISOString().slice(11, 16);
    if (jam < nowWib) return fail("jam", "Jam tersebut sudah lewat.");
  }

  const jumlah = Number(b.jumlah);
  if (!Number.isInteger(jumlah) || jumlah < 1 || jumlah > LIMITS.maxJumlah) return fail("jumlah", "Jumlah orang tidak valid.");

  const tempat = String(b.tempat || "").trim();
  if (!tempat || tempat.length > 100) return fail("tempat", "Tempat tidak valid.");

  if (String(b.nama || "").trim().length > 80) return fail("nama", "Nama wajib diisi (maksimal 80 karakter).");
  const nama = bersihkanTeks(b.nama, 80);
  if (!nama) return fail("nama", "Nama wajib diisi (maksimal 80 karakter).");

  const nomorHp = normalizePhone(b.nomorHp);
  if (!isValidPhone(nomorHp)) return fail("nomorHp", "Nomor HP tidak valid.");

  const tambahan = String(b.tambahan == null ? "" : b.tambahan).replace(KARAKTER_BERBAHAYA, "").trim().slice(0, 500); // baris baru tetap boleh

  const rawMenus = Array.isArray(b.menus) ? b.menus : [];
  if (rawMenus.length > LIMITS.maxMenuItems) return fail("menus", "Terlalu banyak item menu.");
  const menus = [];
  for (const m of rawMenus) {
    const name = String((m && m.name) || "").trim();
    const quantity = Number(m && m.quantity);
    if (!name || name.length > 100 || !Number.isInteger(quantity) || quantity < 1 || quantity > LIMITS.maxMenuQty) {
      return fail("menus", "Item menu tidak valid.");
    }
    menus.push({ name, quantity });
  }

  return { ok: true, data: { date, jam, jumlah, tempat, nama, nomorHp, tambahan, menus } };
}

module.exports = { DURASI_RESERVASI_MENIT, JEDA_ANTAR_RESERVASI_MENIT, JENDELA_BENTROK_MENIT, menitDariJam, sisaKapasitas, cekAturanTempat, bersihkanTeks, STATUS_BATAL, LIMITS, isIsoDate, todayWIB, addDays, normalizePhone, isValidPhone, isCancelled, usedCapacity, validateRequest };

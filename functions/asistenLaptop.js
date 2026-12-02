// Asisten catatan di laptop (Claude Code) -- dipakai checkReservationCompleteness.
//
// Laptop tidak bisa dipanggil langsung dari internet, jadi Firestore jadi kotak pesan:
//   1. Fungsi menulis pekerjaan ke `asistenJobs/{id}` (status "baru").
//   2. Program asisten-laptop/asisten.cjs memantau koleksi itu, menyuruh Claude memeriksa,
//      lalu menulis hasil (status "selesai"/"gagal").
//   3. Fungsi menunggu jawaban itu; kalau laptop mati/lambat, jalur Gemini/z.ai yang lama dipakai.
// Laptop mengirim detak `asistenLaptop/status.lastSeen` tiap 20 dtk; tanpa detak segar laptop dilewati.
// Yang dikirim ke laptop HANYA teks catatan + nama menu (tanpa nama/nomor HP tamu).

const PROMPT_LAPTOP = `Kamu asisten admin tempat makan & reservasi Dolan Sawah. Baca catatan "Request Tambahan"
(teks bebas, sering singkat/typo/bahasa Jawa) dan temukan SEMUA makanan, minuman, atau barang yang diminta tamu
dan kemungkinan berbayar, tapi BELUM ada di pesanan. Contoh yang termasuk: lauk/sate/snack/kue/minuman/tumpeng/
kerupuk/buah/air mineral/sewa alat/dekorasi/kue ulang tahun -- walaupun TIDAK ada di daftar menu sistem.

Aturan:
- Satu objek per barang. Angka di dekat barang = jumlahnya ("sate ayam 30" -> 30, "30 tusuk sate" -> 30, "es teh x5" -> 5).
- possibleMatch HANYA diisi nama persis dari daftar menu sistem bila jelas barang yang sama; selain itu null.
- Lewati barang yang sudah ada di pesanan sekarang (nama sama/mirip).
- BUKAN barang: jumlah orang/pax, jam, tanggal, uang/DP, nomor HP, posisi tempat duduk, permintaan rasa ("tidak pedas").
- note maksimal 6 kata.

Contoh:
Catatan: "sate ayam 30, tolong tidak pedas" -> {"items":[{"mentionedText":"sate ayam 30","possibleMatch":null,"suggestedQuantity":30,"note":"Lauk tambahan di luar paket"}]}
Catatan: "40 orang datang jam 10, dekat kolam" -> {"items":[]}
Catatan: "tambah tumpeng 1 sama kerupuk" -> {"items":[{"mentionedText":"tumpeng 1","possibleMatch":"Sego Tumpeng","suggestedQuantity":1,"note":"Ada di menu"},{"mentionedText":"kerupuk","possibleMatch":null,"suggestedQuantity":null,"note":"Snack tambahan, jumlah belum disebut"}]}

Balas HANYA JSON valid tanpa markdown: {"items":[{"mentionedText":"...","possibleMatch":null,"suggestedQuantity":null,"note":"..."}]}`;

function pesanLaptop({ tambahan, knownMenuNames, pesananSekarang }) {
  return `Daftar menu sistem: ${JSON.stringify(knownMenuNames || [])}\nPesanan sekarang: ${JSON.stringify(pesananSekarang || [])}\nCatatan Request Tambahan: "${tambahan}"`;
}

const STATUS_MAKS_UMUR_MS = 45000;
let statusCache = { at: 0, online: false };

async function laptopOnline(db, { statusDoc = "asistenLaptop/status" } = {}) {
  if (Date.now() - statusCache.at < 8000) return statusCache.online;
  let online = false;
  try {
    const s = await db.doc(statusDoc).get();
    const t = s.exists && s.get("lastSeen");
    online = !!(t && t.toMillis && Date.now() - t.toMillis() < STATUS_MAKS_UMUR_MS && s.get("aktif") !== false);
  } catch (e) { online = false; }
  statusCache = { at: Date.now(), online };
  return online;
}

// Kirim satu pekerjaan ke laptop dan tunggu jawabannya. Hasil: {items:[...]} atau lempar error.
function tanyaLaptop(db, { tambahan, knownMenuNames, pesananSekarang }, { waitMs = 10000, koleksi = "asistenJobs" } = {}) {
  return new Promise((resolve, reject) => {
    const ref = db.collection(koleksi).doc();
    let selesai = false, unsub = null;
    const tutup = (fn, v) => {
      if (selesai) return; selesai = true; clearTimeout(timer);
      if (unsub) unsub();
      ref.delete().catch(() => {});
      fn(v);
    };
    const timer = setTimeout(() => { statusCache.at = 0; tutup(reject, new Error("laptop timeout")); }, waitMs);
    ref.set({ status: "baru", system: PROMPT_LAPTOP, user: pesanLaptop({ tambahan, knownMenuNames, pesananSekarang }), dibuat: Date.now() })
      .then(() => {
        if (selesai) return;
        unsub = ref.onSnapshot((snap) => {
          const d = snap.data();
          if (!d) return;
          if (d.status === "selesai" && d.hasil && Array.isArray(d.hasil.items)) tutup(resolve, { items: d.hasil.items });
          else if (d.status === "gagal") tutup(reject, new Error("laptop gagal: " + (d.galat || "?")));
        }, (err) => tutup(reject, err));
      }, (err) => tutup(reject, err));
  });
}

module.exports = { PROMPT_LAPTOP, pesanLaptop, laptopOnline, tanyaLaptop, _resetStatusCache: () => { statusCache = { at: 0, online: false }; } };

// Uji ujung-ke-ujung di KOLEKSI UJI (asistenJobsUji / asistenLaptopUji), bukan data asli.
// Meniru persis yang dilakukan Cloud Function: cek detak laptop -> tulis pekerjaan -> tunggu jawaban.
// Jalankan dulu:  node asisten-laptop/asisten.cjs --uji   (jendela lain), lalu: node asisten-laptop/uji-kecepatan.cjs
const path = require("path"), fs = require("fs");
const admin = require(path.join(__dirname, "..", "functions", "node_modules", "firebase-admin"));
const { laptopOnline, tanyaLaptop } = require(path.join(__dirname, "..", "functions", "asistenLaptop.js"));
admin.initializeApp({ credential: admin.credential.cert(require(path.join(__dirname, "kunci.json"))) });
const db = admin.firestore();
const MENU = ["Sego Tumpeng", "Sate Ayam", "Es Teh Manis", "Kerupuk", "Paket Nasi Liwet", "Wedang Jahe", "Ayam Bakar"];
const KASUS = [
  ["tambah sate ayam 30 sama kerupuk", (it) => it.length >= 2],
  ["40 orang datang jam 10, dekat kolam", (it) => it.length === 0],
  ["tumpeng 1, es teh 20, tolong tidak pedas", (it) => it.some((x) => x.possibleMatch === "Sego Tumpeng")],
  ["kue ulang tahun + balon dekorasi", (it) => it.length >= 1],
  ["minta wedang jahe 15 gelas", (it) => it.some((x) => x.possibleMatch === "Wedang Jahe" && x.suggestedQuantity === 15)],
  ["dp 500rb via transfer, no hp 0812xxx", (it) => it.length === 0],
  ["sego liwet nggo 25 wong, karo jajan pasar 2 tampah", (it) => it.length >= 1],
  ["air mineral 2 dus dan sewa sound system", (it) => it.length >= 2],
];
(async () => {
  const on = await laptopOnline(db, { statusDoc: "asistenLaptopUji/status" });
  console.log("laptop terdeteksi hidup:", on);
  if (!on) { console.log("Jalankan dulu: node asisten-laptop/asisten.cjs --uji"); process.exit(1); }
  const hasil = [];
  for (const [catatan, cek] of KASUS) {
    const t0 = Date.now();
    try {
      const r = await tanyaLaptop(db, { tambahan: catatan, knownMenuNames: MENU, pesananSekarang: [] }, { waitMs: 10000, koleksi: "asistenJobsUji" });
      const ms = Date.now() - t0, benar = cek(r.items);
      hasil.push({ ms, benar }); console.log(`${String(ms).padStart(5)} ms ${benar ? "✓" : "✗"}  "${catatan}" -> ${r.items.map((i) => `${i.mentionedText}${i.possibleMatch ? "=" + i.possibleMatch : ""}${i.suggestedQuantity ? " x" + i.suggestedQuantity : ""}`).join(" | ") || "(tidak ada)"}`);
    } catch (e) { hasil.push({ ms: Date.now() - t0, benar: false, gagal: true }); console.log(`GAGAL "${catatan}": ${e.message}`); }
    await new Promise((r) => setTimeout(r, 800));
  }
  const ms = hasil.filter((h) => !h.gagal).map((h) => h.ms).sort((a, b) => a - b);
  console.log(`\nselesai ${ms.length}/${hasil.length} · benar ${hasil.filter((h) => h.benar).length}/${hasil.length} · median ${ms[Math.floor(ms.length / 2)]} ms · terlama ${ms[ms.length - 1]} ms`);
  process.exit(0);
})();

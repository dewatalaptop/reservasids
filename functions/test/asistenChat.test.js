const assert = require("assert");
const crypto = require("crypto");
const { buatHandler, buatSystemPrompt, bacaBalasanLaptop, pesanLaptopChat, PROMPT_LAPTOP_CHAT, dalamJamKerja, alatCekKetersediaan } = require("../asistenChat");

// ---- Firestore palsu: koleksi bernama + dokumen by id (rate_limits, asisten_sesi) ----
function fakeDb(data) {
  const writes = [];
  const store = {}; // "koleksi/id" -> objek
  const doc = (name, id) => ({
    set: async (o, opt) => { const k = name + "/" + id; const lama = store[k] || {}; const baru = { ...(opt && opt.merge ? lama : {}) };
      for (const [f, v] of Object.entries(o)) baru[f] = (v && v.__inc) ? (lama[f] || 0) + v.__inc : v; store[k] = baru; },
    get: async () => { const v = store[name + "/" + id]; return { exists: !!v, data: () => v, get: (f) => v && v[f] }; }
  });
  const col = (name) => ({
    get: async () => ({ docs: (data[name] || []).map((d) => ({ id: d.id, data: () => d })), forEach(fn) { this.docs.forEach(fn); } }),
    where: (f, op, v) => ({ get: async () => { const docs = (data[name] || []).filter((d) => d[f] === v).map((d) => ({ id: d.id, data: () => d })); return { docs, forEach(fn) { docs.forEach(fn); } }; } }),
    add: async (o) => { writes.push([name, o]); },
    doc: (id) => doc(name, id)
  });
  return { collection: col, doc: (path) => { const [n, i] = path.split("/"); return doc(n, i); }, writes, store };
}
const adm = (db) => ({ firestore: Object.assign(() => db, { FieldValue: { increment: (n) => ({ __inc: n }), serverTimestamp: () => "TS" }, Timestamp: { fromMillis: (m) => m } }) });
const logger = { warn() {}, error() {}, info() {} };
const DATA = () => ({
  menus: [{ id: "Paket A", price: "30000", details: ["Nasi", "Ayam"] }, { id: "Custom", details: ["x"] }],
  locations: [{ id: "p1", name: "Pondok 1", capacity: "30" }, { id: "p3", name: "Pondok 3", capacity: "100" }],
  reservations: [{ id: "r1", date: "2026-12-20", tempat: "Pondok 3", jumlah: 28, jam: "12:30", status: "confirmed", nama: "RAHASIA" }],
  reservation_requests: [], date_status: []
});
const res = () => { const r = { code: 200, body: null, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; } }; return r; };
const NOW = Date.parse("2026-12-16T16:30:00Z"); // 23.30 WIB
const SID_A = "aaaaaaaa-1111-4222-8333-444444444444", SID_B = "bbbbbbbb-1111-4222-8333-444444444444";
const kirim = (h, sid, message) => { const r = res(); return h({ method: "POST", headers: {}, ip: "1.1.1.1", body: { sessionId: sid, message } }, r).then(() => r); };
const gemini = (balas) => async () => ({ ok: true, data: { choices: [{ message: { content: balas } }] } });

(async () => {
  // jam kerja
  assert.strictEqual(dalamJamKerja(Date.parse("2026-12-16T02:00:00Z")), true);
  assert.strictEqual(dalamJamKerja(Date.parse("2026-12-16T09:00:00Z")), false);

  // protokol laptop
  assert.deepStrictEqual(bacaBalasanLaptop('```json\n{"balas":"halo kak"}\n```'), { balas: "halo kak" });
  assert.strictEqual(bacaBalasanLaptop("bukan json"), null);
  assert(/FORMAT BALASAN/.test(PROMPT_LAPTOP_CHAT));
  assert(!/Hari ini/.test(PROMPT_LAPTOP_CHAT), "prompt tetap tidak boleh memuat waktu (supaya proses siaga tidak basi)");

  // permintaan tidak valid
  const h0 = buatHandler({ admin: adm(fakeDb(DATA())), callAi: gemini("x"), logger, crypto, now: () => NOW, adaLaptop: async () => false });
  assert.strictEqual((await kirim(h0, "pendek", "halo")).code, 400);
  assert.strictEqual((await kirim(h0, SID_A, "   ")).code, 400);
  const rg = res(); await h0({ method: "GET", headers: {} }, rg); assert.strictEqual(rg.code, 405);

  // jalur Gemini + isolasi sesi per perangkat
  const db = fakeDb(DATA());
  const dilihat = [];
  const callAi = async (body) => { dilihat.push(body); return { ok: true, data: { choices: [{ message: { content: "jawab:" + body.messages.filter((m) => m.role === "user").map((m) => m.content).join("|") } }] } }; };
  const h = buatHandler({ admin: adm(db), callAi, logger, crypto, now: () => NOW, adaLaptop: async () => false });
  let r = await kirim(h, SID_A, "saya Budi, 28 orang");
  assert.strictEqual(r.body.lewat, "gemini");
  r = await kirim(h, SID_A, "tanggal 20 Desember");
  assert.strictEqual(r.body.reply, "jawab:saya Budi, 28 orang|tanggal 20 Desember", "sesi A mengingat riwayatnya sendiri");
  r = await kirim(h, SID_B, "halo");
  assert.strictEqual(r.body.reply, "jawab:halo", "sesi B tidak melihat riwayat sesi A");
  assert(!/Custom/.test(dilihat[0].messages[0].content.split("DAFTAR PAKET MENU")[1]));
  assert.strictEqual(db.store["asisten_sesi/" + SID_A].pesan.length, 4);
  assert.strictEqual(db.store["asisten_sesi/" + SID_B].pesan.length, 2);
  console.log("ok sesi terpisah per perangkat");

  // jalur laptop dengan alat: Claude minta cek_ketersediaan -> hasil dikirim balik -> jawaban
  const db2 = fakeDb(DATA());
  const kiriman = [];
  const kirimLaptop = async (_db, user) => {
    kiriman.push(user);
    if (!/HASIL ALAT/.test(user)) return '{"alat":"cek_ketersediaan","tanggal":"2026-12-20","jumlah":28,"jam":"12:30"}';
    assert(/Pondok 1/.test(user) && !/RAHASIA/.test(user), "hasil alat benar & tanpa data tamu");
    return '{"balas":"Bisa kak, Pondok 1 masih ada 🙏"}';
  };
  const h2 = buatHandler({ admin: adm(db2), callAi: gemini("JANGAN DIPAKAI"), logger, crypto, now: () => NOW, adaLaptop: async () => true, kirimLaptop });
  r = await kirim(h2, SID_A, "20 Desember 28 orang ada tempat?");
  assert.strictEqual(r.body.lewat, "laptop");
  assert.strictEqual(r.body.reply, "Bisa kak, Pondok 1 masih ada 🙏");
  assert.strictEqual(kiriman.length, 2);
  assert(/Pondok 1 \(kapasitas 30/.test(kiriman[0]) && /di luar jam kerja/.test(kiriman[0]));
  console.log("ok jalur laptop + alat");

  // laptop gagal/lambat -> jatuh ke Gemini, tamu tetap dilayani
  const h3 = buatHandler({ admin: adm(fakeDb(DATA())), callAi: gemini("dari gemini"), logger, crypto, now: () => NOW, adaLaptop: async () => true, kirimLaptop: async () => { throw new Error("laptop timeout"); } });
  r = await kirim(h3, SID_A, "halo");
  assert.strictEqual(r.body.lewat, "gemini"); assert.strictEqual(r.body.reply, "dari gemini");
  // laptop membalas bukan JSON -> juga jatuh ke Gemini
  const h3b = buatHandler({ admin: adm(fakeDb(DATA())), callAi: gemini("dari gemini"), logger, crypto, now: () => NOW, adaLaptop: async () => true, kirimLaptop: async () => "ngawur" });
  assert.strictEqual((await kirim(h3b, SID_A, "halo")).body.lewat, "gemini");
  console.log("ok cadangan Gemini");

  // eskalasi lewat laptop menyimpan sessionId
  const db4 = fakeDb(DATA());
  let n = 0;
  const notif = [];
  const h4 = buatHandler({ admin: adm(db4), callAi: gemini("x"), logger, crypto, now: () => NOW, adaLaptop: async () => true, notifikasi: async (d) => { notif.push(d); },
    kirimLaptop: async () => (++n === 1 ? '{"alat":"teruskan_ke_tim","ringkasan":"minta diskon rombongan","nama":"Bu Heni","nomor_wa":"0812"}' : '{"balas":"Baik kak, kami teruskan ke tim 🙏"}') });
  r = await kirim(h4, SID_B, "bisa diskon?");
  assert.strictEqual(r.body.diteruskan, true);
  assert.strictEqual(db4.writes[0][0], "asisten_eskalasi");
  assert.strictEqual(db4.writes[0][1].sessionId, SID_B);
  assert.strictEqual(db4.writes[0][1].nama, "Bu Heni");
  assert.strictEqual(notif.length, 1); assert.strictEqual(notif[0].nama, "Bu Heni");
  console.log("ok eskalasi");

  // semua jalur gagal -> jawaban cadangan, riwayat tidak tersimpan
  const db5 = fakeDb(DATA());
  const h5 = buatHandler({ admin: adm(db5), callAi: async () => ({ ok: false, status: 503 }), logger, crypto, now: () => NOW, adaLaptop: async () => false });
  r = await kirim(h5, SID_A, "halo");
  assert.strictEqual(r.code, 200); assert(r.body.galat && /reservasimandiri/.test(r.body.reply));
  assert(!db5.store["asisten_sesi/" + SID_A]);

  // alat: tanggal salah
  const kat = { tempat: [{ nama: "Pondok 1", kapasitas: 30 }] };
  assert((await alatCekKetersediaan(fakeDb(DATA()), kat, { tanggal: "2026-01-01", jumlah: 5 }, NOW)).error);
  assert((await alatCekKetersediaan(fakeDb(DATA()), kat, { tanggal: "besok", jumlah: 5 }, NOW)).error);
  console.log("semua tes asistenChat lulus");
})().catch((e) => { console.error(e); process.exit(1); });

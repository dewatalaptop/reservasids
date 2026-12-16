const assert = require("assert");
const crypto = require("crypto");
const { buatHandler, jenisGambar } = require("../unggahSitus");

const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), Buffer.alloc(50)]);
const HTML = Buffer.from("<html><script>alert(1)</script></html>");

const store = {};
let daftarAdmin = null;
const admin = { firestore: Object.assign(() => ({ doc: () => ({ get: async () => ({ exists: !!daftarAdmin, data: () => ({ emails: daftarAdmin }) }) }), collection: () => ({ doc: (id) => ({
  set: async (o) => { store[id] = (store[id] || 0) + 1; }, get: async () => ({ exists: true, data: () => ({ n: store[id] }) }) }) }) }),
  { FieldValue: { increment: (n) => n }, Timestamp: { fromMillis: (m) => m } }) };
const tersimpan = [];
const bucket = { name: "reservasi-dolan-sawah.firebasestorage.app", file: (n) => ({ save: async (buf, opt) => { tersimpan.push({ n, buf, opt }); } }) };
const logger = { info() {}, warn() {}, error() {} };
const verifikasiToken = async (t) => { if (t === "sah") return { uid: "u1", email: "admin@contoh.id", firebase: { sign_in_provider: "password" } }; if (t === "anon") return { uid: "a1", firebase: { sign_in_provider: "anonymous" } }; throw new Error("tidak sah"); };
const h = buatHandler({ admin, verifikasiToken, ambilBucket: () => bucket, logger, crypto });
const res = () => { const r = { code: 200, body: null, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; } }; return r; };
const kirim = async (opt) => { const r = res(); await h({ method: "POST", headers: opt.auth === undefined ? { authorization: "Bearer sah" } : (opt.auth ? { authorization: opt.auth } : {}), query: { tipe: opt.tipe || "resMenu" }, rawBody: opt.body }, r); return r; };

(async () => {
  assert.deepStrictEqual(jenisGambar(JPG).ext, "jpg"); assert.strictEqual(jenisGambar(PNG).ext, "png"); assert.strictEqual(jenisGambar(WEBP).ext, "webp"); assert.strictEqual(jenisGambar(HTML), null);
  let r = await kirim({ body: JPG, auth: null }); assert.strictEqual(r.code, 401, "tanpa login ditolak");
  r = await kirim({ body: JPG, auth: "Bearer palsu" }); assert.strictEqual(r.code, 401, "token palsu ditolak");
  r = await kirim({ body: JPG, auth: "Bearer anon" }); assert.strictEqual(r.code, 403, "akun anonim ditolak");
  daftarAdmin = ["orang.lain@contoh.id"]; r = await kirim({ body: JPG }); assert.strictEqual(r.code, 403, "email di luar daftar admin ditolak");
  daftarAdmin = ["ADMIN@contoh.id"]; r = await kirim({ body: HTML }); assert.strictEqual(r.code, 415, "email terdaftar (tanpa beda huruf besar) lolos ke pemeriksaan file");
  daftarAdmin = null;
  r = await kirim({ body: HTML }); assert.strictEqual(r.code, 415, "file bukan gambar ditolak walau namanya .jpg");
  r = await kirim({ body: Buffer.alloc(5 * 1024 * 1024 + 1, 0xff) }); assert.strictEqual(r.code, 413);
  r = await kirim({ body: Buffer.alloc(0) }); assert.strictEqual(r.code, 400);
  r = await kirim({ body: JPG, tipe: "../../hack" });
  assert.strictEqual(r.code, 200);
  const f = tersimpan[0];
  assert(/^situs\/lain_\d+_[0-9a-f]{8}\.jpg$/.test(f.n), "nama file aman, tidak bisa keluar folder situs/: " + f.n);
  assert.strictEqual(f.opt.contentType, "image/jpeg");
  assert(r.body.url.startsWith("https://firebasestorage.googleapis.com/v0/b/reservasi-dolan-sawah.firebasestorage.app/o/situs%2F") && /token=[0-9a-f-]{36}$/.test(r.body.url));
  assert.strictEqual(f.opt.metadata.metadata.firebaseStorageDownloadTokens, r.body.url.split("token=")[1]);
  for (let i = 0; i < 60; i++) await kirim({ body: PNG });
  r = await kirim({ body: PNG }); assert.strictEqual(r.code, 429, "lebih dari 60 per jam ditolak");
  console.log("semua tes unggahSitus lulus");
})().catch((e) => { console.error(e); process.exit(1); });

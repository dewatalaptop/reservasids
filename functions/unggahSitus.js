// Unggah gambar untuk panel admin situs utama (www.dolansawah.my.id, index.html).
//
// Keputusan pemilik 2026-12-16: Storage proyek slidemonitor TIDAK dipakai lagi (terkunci billing). Panel admin situs
// tetap login dengan akun slidemonitor (tidak berubah bagi admin), tetapi file gambarnya dikirim ke fungsi ini dan
// disimpan di Storage proyek reservasi-dolan-sawah, folder situs/. Gambar dibuka publik lewat tautan bertoken
// (firebaseStorageDownloadTokens), jadi aturan Storage yang ada tidak perlu diubah.
//
// Keamanan: wajib token login slidemonitor yang sah (diverifikasi tanda tangannya oleh Admin SDK untuk proyek itu),
// hanya JPEG/PNG/WebP (dicek dari isi file, bukan nama), maksimal 5 MB, maksimal 60 unggahan per jam per akun.

const MAKS_BYTE = 5 * 1024 * 1024;
const FOLDER = "situs/";
const TIPE_OK = new Set(["general", "menuPopup", "slide", "jeep", "resMenu", "gallery_add"]);

function jenisGambar(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: "jpg", mime: "image/jpeg" };
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { ext: "png", mime: "image/png" };
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return { ext: "webp", mime: "image/webp" };
  return null;
}

function buatHandler({ admin, verifikasiToken, ambilBucket, logger, crypto, now = () => Date.now() }) {
  return async function unggahGambarSitus(req, res) {
    if (req.method !== "POST") { res.status(405).json({ error: "Method not allowed" }); return; }
    const m = String((req.headers && req.headers.authorization) || "").match(/^Bearer (.+)$/);
    if (!m) { res.status(401).json({ error: "Silakan login ulang di panel admin." }); return; }
    let pengguna;
    try { pengguna = await verifikasiToken(m[1]); } catch (e) { res.status(401).json({ error: "Sesi login tidak sah atau kedaluwarsa. Silakan login ulang." }); return; }
    if (!pengguna.email || (pengguna.firebase && pengguna.firebase.sign_in_provider === "anonymous")) { res.status(403).json({ error: "Akun ini tidak boleh mengunggah." }); return; }
    // Daftar email admin (opsional): dokumen pengaturan/unggahSitus { emails: [...] }. Bila diisi, hanya email itu yang boleh.
    try {
      const atur = await admin.firestore().doc("pengaturan/unggahSitus").get();
      const daftar = atur.exists && Array.isArray(atur.data().emails) ? atur.data().emails.map((x) => String(x).trim().toLowerCase()).filter(Boolean) : [];
      if (daftar.length && !daftar.includes(String(pengguna.email).toLowerCase())) { res.status(403).json({ error: "Email ini tidak terdaftar sebagai admin situs." }); return; }
    } catch (e) { logger.warn("unggah: daftar admin gagal dibaca:", e && e.message); }

    const buf = req.rawBody;
    if (!buf || !buf.length) { res.status(400).json({ error: "File kosong." }); return; }
    if (buf.length > MAKS_BYTE) { res.status(413).json({ error: "Ukuran file maksimal 5 MB." }); return; }
    const jenis = jenisGambar(buf);
    if (!jenis) { res.status(415).json({ error: "Hanya gambar JPG, PNG, atau WebP." }); return; }
    const tipe = TIPE_OK.has(String(req.query && req.query.tipe)) ? String(req.query.tipe) : "lain";

    const db = admin.firestore();
    try {
      const ref = db.collection("rate_limits").doc(`unggah_${pengguna.uid}_${new Date(now()).toISOString().slice(0, 13)}`);
      await ref.set({ n: admin.firestore.FieldValue.increment(1), expireAt: admin.firestore.Timestamp.fromMillis(now() + 2 * 3600 * 1000) }, { merge: true });
      const s = await ref.get();
      if (s.exists && s.data().n > 60) { res.status(429).json({ error: "Terlalu banyak unggahan, coba lagi nanti." }); return; }
    } catch (e) { logger.warn("unggah: batas laju gagal dicek:", e && e.message); }

    const nama = `${FOLDER}${tipe}_${now()}_${crypto.randomBytes(4).toString("hex")}.${jenis.ext}`;
    const token = crypto.randomUUID();
    try {
      const bucket = ambilBucket();
      const file = bucket.file(nama);
      await file.save(buf, {
        resumable: false,
        contentType: jenis.mime,
        metadata: { cacheControl: "public, max-age=31536000, immutable", metadata: { firebaseStorageDownloadTokens: token, diunggahOleh: String(pengguna.email || pengguna.uid) } }
      });
      const url = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(nama)}?alt=media&token=${token}`;
      logger.info(`unggah: ${nama} (${buf.length} byte) oleh ${pengguna.email || pengguna.uid}`);
      res.status(200).json({ url });
    } catch (e) {
      logger.error("unggah gagal:", e);
      res.status(500).json({ error: "Gagal menyimpan gambar. Coba lagi." });
    }
  };
}

module.exports = { buatHandler, jenisGambar, FOLDER };

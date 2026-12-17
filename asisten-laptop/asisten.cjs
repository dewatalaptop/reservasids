// Asisten Catatan Reservasi di laptop -- Claude Code memeriksa catatan "Request Tambahan".
//
// Jalankan:  node asisten-laptop/asisten.cjs          (produksi: koleksi asistenJobs)
//            node asisten-laptop/asisten.cjs --uji    (koleksi uji: asistenJobsUji, status asistenLaptopUji)
// Kunci akses Firebase: asisten-laptop/kunci.json (TIDAK di-commit) atau variabel GOOGLE_APPLICATION_CREDENTIALS.
//
// Supaya cepat: Claude Code disiapkan lebih dulu sebagai proses "siaga" (stream-json) tanpa tool/MCP/pengaturan,
// dengan prompt sistem ringkas. Tiap pekerjaan memakai proses siaga yang segar (konteks bersih), lalu
// proses pengganti langsung disiapkan di belakang. Selalu ada 2 proses siaga.
const path = require("path"), fs = require("fs"), os = require("os"), { spawn } = require("child_process");
const admin = require(path.join(__dirname, "..", "functions", "node_modules", "firebase-admin"));
const { PROMPT_LAPTOP } = require(path.join(__dirname, "..", "functions", "asistenLaptop.js"));
const { PROMPT_LAPTOP_CHAT } = require(path.join(__dirname, "..", "functions", "asistenChat.js"));

const UJI = process.argv.includes("--uji");
const KOLEKSI = UJI ? "asistenJobsUji" : "asistenJobs";
const STATUS = UJI ? "asistenLaptopUji/status" : "asistenLaptop/status";
const KOLEKSI_CHAT = UJI ? "asistenChatJobsUji" : "asistenChatJobs";
const STATUS_CHAT = UJI ? "asistenLaptopUji/chat" : "asistenLaptop/chat";
const MODEL_CHAT = process.env.ASISTEN_CHAT_MODEL || "haiku";
// Server menunggu laptop 18 dtk (putaran pertama) / 17 dtk (berikutnya); sedikit di atasnya supaya jawaban yang
// hampir jadi tidak dibuang percuma.
const BATAS_CHAT_MS = 19000;
const MODEL = process.env.ASISTEN_MODEL || "haiku";
const SIAGA = 2, BATAS_JAWAB_MS = 9000, DETAK_MS = 20000;
// Salinan Claude khusus asisten (%USERPROFILE%\.claude-asisten\claude.exe), terpisah dari instalasi npm: 2026-12-17 10.09
// pembaruan otomatis Claude Code terunduh setengah (Wi-Fi lambat) sehingga bin/claude.exe tinggal stub dan asisten
// mati ("spawn UNKNOWN"). Salinan ini hanya diganti lewat perbarui-claude.cmd setelah versi baru terbukti jalan.
const CLAUDE_TETAP = path.join(process.env.USERPROFILE || "", ".claude-asisten", "claude.exe");
const CLAUDE = process.env.CLAUDE_EXE || (fs.existsSync(CLAUDE_TETAP) ? CLAUDE_TETAP
  : path.join(process.env.APPDATA || "", "npm", "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"));
const KERJA = path.join(__dirname, "kerja"); fs.mkdirSync(KERJA, { recursive: true }); // folder kosong: tidak ada CLAUDE.md yang ikut terbaca
const LOG = path.join(__dirname, "asisten.log");

const kunci = path.join(__dirname, "kunci.json");
admin.initializeApp(fs.existsSync(kunci) ? { credential: admin.credential.cert(require(kunci)) } : undefined);
const db = admin.firestore();

const jam = () => new Date().toLocaleTimeString("id-ID", { hour12: false });
function log(...a) { const s = `[${jam()}] ${a.join(" ")}`; console.log(s); try { fs.appendFileSync(LOG, s + "\n"); } catch { /* */ } }

// ---------- kunci tunggal: jangan sampai dua asisten jalan bersamaan ----------
const KUNCI_PROSES = path.join(__dirname, UJI ? ".jalan-uji" : ".jalan");
try {
  const lama = fs.existsSync(KUNCI_PROSES) && +fs.readFileSync(KUNCI_PROSES, "utf8");
  if (lama) { try { process.kill(lama, 0); console.log(`Asisten sudah berjalan (PID ${lama}). Tutup jendela lama dulu.`); process.exit(1); } catch { /* proses lama sudah mati */ } }
  fs.writeFileSync(KUNCI_PROSES, String(process.pid));
} catch { /* */ }

// ---------- kolam proses Claude siaga ----------
// Dua kolam: "catatan" (pemeriksa Request Tambahan) dan "chat" (Asisten Reservasi web). Masing-masing punya
// prompt sistem tetap sendiri, jadi proses siaga tetap segar dan tidak saling mengganggu.
const poolCatatan = { nama: "catatan", prompt: PROMPT_LAPTOP, model: MODEL, siaga: 2, kolam: [] };
const poolChat = { nama: "chat", prompt: PROMPT_LAPTOP_CHAT, model: MODEL_CHAT, siaga: 3, kolam: [] };
const semuaPool = [poolCatatan, poolChat];
function buatSiaga(pool) {
  const args = ["-p", "--model", pool.model, "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence",
    "--exclude-dynamic-system-prompt-sections", "--system-prompt", pool.prompt, "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"];
  let p;
  try { p = spawn(CLAUDE, args, { cwd: KERJA, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }); }
  catch (e) {
    // Jangan sampai seluruh asisten mati karena satu proses gagal dinyalakan (mis. claude.exe sedang diganti).
    log("Claude gagal dinyalakan:", e.message);
    if (!claudeRusak) { claudeRusak = true; detak(true).catch(() => {}); } // server langsung pakai Gemini
    const mati = { prompt: pool.prompt, lahir: Date.now(), mati: true, tunggu: null, buf: "", err: e.message,
      p: { pid: 0, kill() {}, stdin: { write() {} } } };
    return mati;
  }
  if (claudeRusak) { claudeRusak = false; log("Claude bisa dinyalakan lagi."); detak(true).catch(() => {}); }
  // Proses siaga yang sedang dinyalakan tidak boleh merebut CPU dari proses yang sedang menjawab tamu
  // (laptop i5-4210U 2 inti): prioritas rendah dulu, dinaikkan saat dipakai (lihat tanyaClaude).
  setPrioritas(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
  const s = { p, prompt: pool.prompt, lahir: Date.now(), mati: false, tunggu: null, buf: "", err: "" };
  p.stdout.on("data", (d) => {
    s.buf += d; let i;
    while ((i = s.buf.indexOf("\n")) >= 0) {
      const baris = s.buf.slice(0, i); s.buf = s.buf.slice(i + 1);
      let m; try { m = JSON.parse(baris); } catch { continue; }
      if (m.type === "result" && s.tunggu) { const t = s.tunggu; s.tunggu = null; t(m); }
    }
  });
  p.stderr.on("data", (d) => { s.err = (s.err + d).slice(-600); });
  p.on("error", (e) => { s.mati = true; log("Claude gagal dijalankan:", e.message); });
  p.on("close", () => { s.mati = true; if (s.tunggu) { const t = s.tunggu; s.tunggu = null; t({ is_error: true, result: "proses Claude berhenti: " + s.err.trim().slice(-200) }); } });
  return s;
}
let claudeRusak = false; // true bila claude.exe tidak bisa dinyalakan -> detak melapor aktif:false
function setPrioritas(pid, prio) { try { if (pid) os.setPriority(pid, prio); } catch { /* proses sudah selesai */ } }
let sedangMenjawab = 0; // jumlah proses Claude yang sedang menjawab (catatan + chat)
function isiKolam(pool) {
  const kolam = pool.kolam;
  for (let i = kolam.length - 1; i >= 0; i--) if (kolam[i].mati || kolam[i].prompt !== pool.prompt) { try { kolam[i].p.kill(); } catch { /* */ } kolam.splice(i, 1); }
  while (kolam.length < pool.siaga) kolam.push(buatSiaga(pool));
}
function ambilSiaga(pool) {
  isiKolam(pool);
  // pilih yang paling lama siaga (paling siap)
  pool.kolam.sort((a, b) => a.lahir - b.lahir);
  const s = pool.kolam.shift();
  // Pengganti disiapkan SETELAH jawaban selesai (lihat tanyaClaude), bukan saat menjawab: dulu penyalaan proses baru
  // berebut CPU dengan proses yang sedang menjawab sehingga balasan melambat sampai >13 dtk (2026-12-17 09.12).
  // Kalau kolam kosong sama sekali, isi sekarang supaya pesan berikutnya tidak menunggu proses dingin terlalu lama.
  if (!pool.kolam.length) setTimeout(() => isiKolam(pool), 50);
  return s;
}
function tanyaClaude(pool, user, batasMs = BATAS_JAWAB_MS) {
  const s = ambilSiaga(pool);
  if (s.mati) { setTimeout(() => isiKolam(pool), 3000); return Promise.reject(new Error("Claude tidak bisa dinyalakan: " + String(s.err).slice(0, 120))); }
  setPrioritas(s.p.pid, os.constants.priority.PRIORITY_HIGH);
  sedangMenjawab++;
  let beres = false;
  const selesai = () => { if (beres) return; beres = true; sedangMenjawab--; setTimeout(() => isiKolam(pool), 100); };
  return new Promise((ok, gagal) => {
    const timer = setTimeout(() => { s.tunggu = null; try { s.p.kill(); } catch { /* */ } selesai(); gagal(new Error("Claude lebih dari " + batasMs / 1000 + " dtk")); }, batasMs);
    s.tunggu = (m) => {
      clearTimeout(timer); try { s.p.kill(); } catch { /* */ } selesai();
      if (m.is_error) return gagal(new Error(String(m.result || m.subtype || "galat").slice(0, 200)));
      ok(String(m.result || ""));
    };
    s.p.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: user } }) + "\n");
  });
}
function bacaJson(teks) {
  const bersih = String(teks).replace(/```json\s*|```/g, "").trim();
  for (const c of [bersih, (bersih.match(/\{[\s\S]*\}/) || [])[0]]) { if (!c) continue; try { const j = JSON.parse(c); if (j && Array.isArray(j.items)) return j; } catch { /* */ } }
  return null;
}

// ---------- antrean Firestore ----------
const sedang = new Set();
let jumlah = 0, totalMs = 0;
async function kerjakan(doc) {
  if (sedang.has(doc.id)) return; sedang.add(doc.id);
  const d = doc.data(), t0 = Date.now();
  try {
    if (d.system && d.system !== poolCatatan.prompt) { poolCatatan.prompt = d.system; log("Prompt diperbarui dari server; menyiapkan ulang Claude."); isiKolam(poolCatatan); }
    const teks = await tanyaClaude(poolCatatan, d.user);
    const j = bacaJson(teks);
    if (!j) throw new Error("jawaban bukan JSON: " + teks.slice(0, 120));
    const items = j.items.filter((it) => it && typeof it.mentionedText === "string" && it.mentionedText.trim()).map((it) => ({
      mentionedText: String(it.mentionedText).slice(0, 200), possibleMatch: typeof it.possibleMatch === "string" ? it.possibleMatch : null,
      suggestedQuantity: Number.isFinite(+it.suggestedQuantity) && it.suggestedQuantity !== null ? +it.suggestedQuantity : null, note: String(it.note || "").slice(0, 120),
    }));
    const ms = Date.now() - t0;
    await doc.ref.update({ status: "selesai", hasil: { items }, ms, oleh: "Claude " + MODEL }).catch(() => {}); // dokumen bisa sudah dihapus kalau server menyerah
    jumlah++; totalMs += ms;
    log(`OK ${ms} ms · ${items.length} item · rata-rata ${Math.round(totalMs / jumlah)} ms`);
  } catch (e) {
    log("GAGAL", e.message);
    await doc.ref.update({ status: "gagal", galat: e.message.slice(0, 200) }).catch(() => {});
  } finally { sedang.delete(doc.id); }
}
function pantau() {
  return db.collection(KOLEKSI).where("status", "==", "baru").onSnapshot((snap) => {
    for (const ch of snap.docChanges()) {
      if (ch.type !== "added") continue;
      const umur = Date.now() - (ch.doc.get("dibuat") || 0);
      if (umur > 15000) { ch.doc.ref.delete().catch(() => {}); continue; } // sisa lama: server sudah tidak menunggu
      kerjakan(ch.doc);
    }
  }, (err) => { log("Koneksi Firestore terputus:", err.message, "-- mencoba lagi 5 dtk"); setTimeout(() => { unsub = pantau(); }, 5000); });
}

// Chat Asisten Reservasi: server menulis pekerjaan ke KOLEKSI_CHAT, kita balas teks mentah Claude (JSON) di hasil.teks.
const sedangChat = new Set();
let jumlahChat = 0, totalChatMs = 0;
// Paling banyak 4 chat dikerjakan bersamaan (RAM laptop 8 GB; tiap proses Claude ~200 MB). Lebih dari itu langsung
// ditolak "sibuk" supaya server segera memakai cadangan Gemini, bukan menunggu sampai batas waktu.
const MAKS_CHAT_SERENTAK = 4;
async function kerjakanChat(doc) {
  if (sedangChat.has(doc.id)) return;
  if (sedangChat.size >= MAKS_CHAT_SERENTAK) { log("CHAT SIBUK -> cadangan"); await doc.ref.update({ status: "gagal", galat: "laptop sibuk" }).catch(() => {}); return; }
  sedangChat.add(doc.id);
  const d = doc.data(), t0 = Date.now();
  try {
    const teks = await tanyaClaude(poolChat, String(d.user || "").slice(0, 30000), BATAS_CHAT_MS);
    const ms = Date.now() - t0;
    await doc.ref.update({ status: "selesai", hasil: { teks }, ms, oleh: "Claude " + MODEL_CHAT }).catch(() => {});
    jumlahChat++; totalChatMs += ms;
    log(`CHAT OK ${ms} ms · rata-rata ${Math.round(totalChatMs / jumlahChat)} ms`);
  } catch (e) {
    log("CHAT GAGAL", e.message);
    await doc.ref.update({ status: "gagal", galat: e.message.slice(0, 200) }).catch(() => {});
  } finally { sedangChat.delete(doc.id); }
}
function pantauChat() {
  return db.collection(KOLEKSI_CHAT).where("status", "==", "baru").onSnapshot((snap) => {
    for (const ch of snap.docChanges()) {
      if (ch.type !== "added") continue;
      const umur = Date.now() - (ch.doc.get("dibuat") || 0);
      if (umur > 25000) { ch.doc.ref.delete().catch(() => {}); continue; } // sisa lama: server sudah menyerah
      kerjakanChat(ch.doc);
    }
  }, (err) => { log("Koneksi chat terputus:", err.message, "-- mencoba lagi 5 dtk"); setTimeout(() => { unsubChat = pantauChat(); }, 5000); });
}

// ---------- detak "laptop hidup" ----------
const detak = (aktifMinta = true) => { const aktif = aktifMinta && !claudeRusak; return Promise.all([
  db.doc(STATUS).set({ lastSeen: admin.firestore.FieldValue.serverTimestamp(), aktif, model: MODEL, versi: 1 }, { merge: true }),
  db.doc(STATUS_CHAT).set({ lastSeen: admin.firestore.FieldValue.serverTimestamp(), aktif, model: MODEL_CHAT, versi: 1 }, { merge: true })
]); };
async function berhenti() {
  log("Asisten dimatikan.");
  try { await detak(false); } catch { /* */ }
  for (const pool of semuaPool) for (const s of pool.kolam) try { s.p.kill(); } catch { /* */ }
  try { fs.unlinkSync(KUNCI_PROSES); } catch { /* */ }
  process.exit(0);
}
process.on("SIGINT", berhenti); process.on("SIGTERM", berhenti); process.on("SIGHUP", berhenti);
setPrioritas(process.pid, os.constants.priority.PRIORITY_ABOVE_NORMAL);
// Catat penyebab bila asisten mati mendadak (dulu mati tanpa jejak); penjaga Task Scheduler menyalakannya lagi.
process.on("uncaughtException", (e) => { log("GALAT FATAL:", (e && e.stack) || e); try { fs.unlinkSync(KUNCI_PROSES); } catch { /* */ } process.exit(1); }); // antrean Firestore tetap sigap walau laptop dipakai kerja

let unsub, unsubChat;
(async () => {
  if (!fs.existsSync(CLAUDE)) { console.log("Claude Code tidak ditemukan di", CLAUDE); process.exit(1); }
  log(`Asisten Catatan mulai${UJI ? " (MODE UJI)" : ""} · model ${MODEL} · chat ${MODEL_CHAT} · koleksi ${KOLEKSI} + ${KOLEKSI_CHAT}`);
  semuaPool.forEach(isiKolam);
  await detak(true);
  setInterval(() => detak(true).catch((e) => log("Detak gagal:", e.message)), DETAK_MS);
  // proses siaga yang terlalu lama (>10 menit) diganti supaya tidak basi
  setInterval(() => { if (claudeRusak) { semuaPool.forEach(isiKolam); return; } if (sedangMenjawab > 0) return; for (const pool of semuaPool) { const tua = pool.kolam.find((s) => Date.now() - s.lahir > 600000); if (tua) { try { tua.p.kill(); } catch { /* */ } tua.mati = true; isiKolam(pool); } } }, 60000);
  unsub = pantau();
  unsubChat = pantauChat();
  log("Siap. Biarkan jendela ini terbuka. Tekan Ctrl+C untuk berhenti.");
})().catch((e) => { log("Gagal mulai:", e.message); process.exit(1); });

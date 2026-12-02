// Membuat akun layanan KHUSUS asisten laptop (hanya peran Firestore "datastore.user") + kuncinya,
// memakai login Firebase CLI yang sudah ada di laptop ini. Kunci ditulis ke asisten-laptop/kunci.json (di-.gitignore).
// Isi kunci tidak pernah dicetak ke layar.
const path = require("path"), fs = require("fs");
const FT = path.join(process.env.APPDATA, "npm", "node_modules", "firebase-tools", "lib");
const auth = require(path.join(FT, "auth.js"));
const PROJECT = "reservasi-dolan-sawah", SA_ID = "asisten-laptop", SA = `${SA_ID}@${PROJECT}.iam.gserviceaccount.com`;
const OUT = path.join(__dirname, "kunci.json");

(async () => {
  if (fs.existsSync(OUT)) { console.log("kunci.json sudah ada -- tidak membuat kunci baru."); return; }
  const acct = auth.getGlobalDefaultAccount();
  const { access_token: tok } = await auth.getAccessToken(acct.tokens.refresh_token, ["https://www.googleapis.com/auth/cloud-platform"]);
  const api = async (method, url, body) => {
    const r = await fetch(url, { method, headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, j };
  };
  // 1. akun layanan
  let r = await api("GET", `https://iam.googleapis.com/v1/projects/${PROJECT}/serviceAccounts/${SA}`);
  if (r.status === 404) {
    r = await api("POST", `https://iam.googleapis.com/v1/projects/${PROJECT}/serviceAccounts`, { accountId: SA_ID, serviceAccount: { displayName: "Asisten Catatan (laptop Claude)", description: "Hanya antrean asisten catatan reservasi; peran Firestore saja." } });
    console.log("buat akun layanan:", r.status, r.ok ? "OK" : JSON.stringify(r.j.error || r.j).slice(0, 300));
    if (!r.ok) process.exit(1);
    await new Promise((x) => setTimeout(x, 4000));
  } else console.log("akun layanan sudah ada:", r.status);
  // 2. peran Firestore saja (roles/datastore.user)
  r = await api("POST", `https://cloudresourcemanager.googleapis.com/v1/projects/${PROJECT}:getIamPolicy`, { options: { requestedPolicyVersion: 3 } });
  if (!r.ok) { console.log("baca kebijakan IAM gagal:", r.status, JSON.stringify(r.j.error || r.j).slice(0, 300)); process.exit(1); }
  const pol = r.j, member = `serviceAccount:${SA}`, ROLE = "roles/datastore.user";
  let b = (pol.bindings || []).find((x) => x.role === ROLE && !x.condition);
  if (!b) { b = { role: ROLE, members: [] }; (pol.bindings = pol.bindings || []).push(b); }
  if (!b.members.includes(member)) {
    b.members.push(member);
    r = await api("POST", `https://cloudresourcemanager.googleapis.com/v1/projects/${PROJECT}:setIamPolicy`, { policy: pol });
    console.log("beri peran Firestore:", r.status, r.ok ? "OK" : JSON.stringify(r.j.error || r.j).slice(0, 300));
    if (!r.ok) process.exit(1);
  } else console.log("peran Firestore sudah ada");
  // 3. kunci
  r = await api("POST", `https://iam.googleapis.com/v1/projects/${PROJECT}/serviceAccounts/${SA}/keys`, { privateKeyType: "TYPE_GOOGLE_CREDENTIALS_FILE", keyAlgorithm: "KEY_ALG_RSA_2048" });
  if (!r.ok) { console.log("buat kunci gagal:", r.status, JSON.stringify(r.j.error || r.j).slice(0, 300)); process.exit(1); }
  fs.writeFileSync(OUT, Buffer.from(r.j.privateKeyData, "base64"), { mode: 0o600 });
  const k = JSON.parse(fs.readFileSync(OUT, "utf8"));
  console.log("kunci dibuat:", path.basename(OUT), "· akun", k.client_email, "· id", r.j.name.split("/").pop().slice(0, 8) + "…");
})().catch((e) => { console.error("GAGAL:", e.message); process.exit(1); });

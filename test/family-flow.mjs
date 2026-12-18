// End-to-end check of accounts, optional family, email links, invites and personal document storage.
// Run against a throw-away server:  SEHATKATHA_DATA_DIR=/tmp/skt PORT=3055 npm start   then   node test/family-flow.mjs 3055 /tmp/skt
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const PORT = process.argv[2] || "3055", DATA = process.argv[3] || "/tmp/skt";
const BASE = `http://127.0.0.1:${PORT}`;
class Client {
  constructor() { this.cookie = ""; }
  async call(method, url, body, form) {
    const r = await fetch(BASE + url, { method, headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: form || (body ? JSON.stringify(body) : undefined) });
    const sc = r.headers.get("set-cookie"); if (sc) this.cookie = sc.split(";")[0];
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
    return { status: r.status, body: j, ok: r.ok };
  }
  get = (u) => this.call("GET", u);
  post = (u, b = {}) => this.call("POST", u, b);
  put = (u, b = {}) => this.call("PUT", u, b);
}
let n = 0; const ok = (name) => console.log(`  ✓ ${++n}. ${name}`);
const stamp = Date.now();
const email = (x) => `${x}.${stamp}@test.local`;

// 1. Register, choose "just for me", connect storage
const ritesh = new Client();
assert.equal((await ritesh.post("/api/register", { name: "Ritesh", email: email("ritesh"), password: "secret1" })).status, 200);
let me = (await ritesh.get("/api/me")).body;
assert.equal(me.family, null); ok("new account has no family yet (family is optional)");
assert.equal((await ritesh.post("/api/family", { mode: "solo" })).status, 200);
assert.equal((await ritesh.post("/api/drive/connect")).status, 200);
me = (await ritesh.get("/api/me")).body;
assert.equal(me.role, "family_admin"); assert.equal(me.members.length, 1); assert.equal(me.members[0].relation, "Self");
ok("solo space created with a Self profile, working with no family members");
const selfId = me.members[0].id;

// 2. Add a spouse by an unregistered email
let r = await ritesh.post("/api/members", { display_name: "Neha", relation: "Spouse", email: email("neha") });
assert.equal(r.body.email_state, "not_registered"); const nehaProfile = r.body.id;
assert.equal((await ritesh.get(`/api/email-status?email=${email("neha")}`)).body.registered, false);
let acc = (await ritesh.get("/api/access")).body;
assert.equal(acc.profiles.find((p) => p.id === nehaProfile).email_state, "not_registered"); ok("unregistered email is flagged 'not registered'");

// 3. Invite by email (no SMTP here, so it falls back to a link) and by link
r = await ritesh.post(`/api/members/${nehaProfile}/invite`, { send_email: true });
assert.equal(r.body.emailed, false); assert.match(r.body.email_error, /Email isn't set up/); assert.match(r.body.link, /#invite\//);
const r2 = await ritesh.post(`/api/members/${nehaProfile}/invite`, { send_email: false });
assert.equal(r2.body.link, r.body.link); ok("invite link is created (and reused); email falls back cleanly without SMTP");
const token = r.body.link.split("#invite/")[1];
const pub = await new Client().get(`/api/invite/${token}`);
assert.equal(pub.body.email, email("neha")); assert.equal(pub.body.registered, false); assert.equal(pub.body.family_name, me.family.name);
assert.equal((await new Client().get(`/api/invite/bogus`)).status, 410); ok("invite page data works; a wrong token is refused");

// 4. Neha registers with that email and is in the family
const neha = new Client();
await neha.post("/api/register", { name: "Neha", email: email("neha"), password: "secret1" });
let nme = (await neha.get("/api/me")).body;
assert.equal(nme.family.id, me.family.id); assert.equal(nme.role, "family_member"); assert.equal(nme.members.length, 2);
ok("registering with the invited email joins the family and shows the same data");
assert.equal((await neha.get(`/api/members/${selfId}`)).status, 200);
assert.equal((await neha.post("/api/members", { display_name: "X", relation: "Son" })).status, 403); ok("members can't manage the family");

// 5. A child with no email; the spouse sees them straight away (access follows the family)
r = await ritesh.post("/api/members", { display_name: "Aarav", relation: "Son" });
assert.equal(r.body.email_state, "none"); const aarav = r.body.id;
nme = (await neha.get("/api/me")).body; assert.ok(nme.members.some((m) => m.id === aarav)); ok("child without email is kept by the admin and visible to the spouse");
assert.equal((await ritesh.post("/api/members", { display_name: "Self2", relation: "Son", email: email("ritesh") })).status, 400); ok("own email is rejected");

// 6. Already-registered person who has their own family gets an invitation to accept
const meera = new Client();
await meera.post("/api/register", { name: "Meera", email: email("meera"), password: "secret1" });
await meera.post("/api/family", { mode: "solo" }); await meera.post("/api/drive/connect");
assert.equal((await ritesh.get(`/api/email-status?email=${email("meera")}`)).body.registered, true);
r = await ritesh.post("/api/members", { display_name: "Meera", relation: "Sister", email: email("meera") });
assert.equal(r.body.email_state, "pending_accept");
let mme = (await meera.get("/api/me")).body;
assert.equal(mme.invitations.length, 1); assert.notEqual(mme.family.id, me.family.id); ok("registered user with their own space gets an invitation, not a forced move");
await meera.post(`/api/invitations/${mme.invitations[0].membership_id}/accept`);
mme = (await meera.get("/api/me")).body;
assert.equal(mme.family.id, me.family.id); assert.equal(mme.families.length, 2); ok("accepting joins the family; both spaces stay available");
await meera.post("/api/switch-family", { membership_id: mme.families.find((f) => !f.current).membership_id });
assert.notEqual((await meera.get("/api/me")).body.family.id, me.family.id); ok("switching between families works");

// 7. Add an email later to the child
r = await ritesh.put(`/api/members/${aarav}`, { email: email("aarav") });
assert.equal(r.body.email_state, "not_registered");
r = await ritesh.put(`/api/members/${aarav}`, { email: "" });
acc = (await ritesh.get("/api/access")).body; assert.equal(acc.profiles.find((p) => p.id === aarav).email_state, "none"); ok("an email can be added and removed later");

// 8. Personal document storage: new files follow the choice; old files stay and stay visible
const storeRoot = path.join(DATA, "own-drive-test", "SehatKatha"); fs.mkdirSync(storeRoot, { recursive: true });
const dbFile = path.join(DATA, "app.json"); const db = JSON.parse(fs.readFileSync(dbFile, "utf8"));
const nehaUser = db.users.find((u) => u.email === email("neha"));
db.drive_stores.push({ id: "us_test", user_id: nehaUser.id, root_name: "SehatKatha Documents", drive_mode: "google", drive_connected: true, google_drive: { refresh_token: "fake", email: "neha@gmail.test" }, drive_root: storeRoot });
fs.writeFileSync(dbFile, JSON.stringify(db));
const upload = (c, id, label) => { const f = new FormData(); f.append("files", new Blob([`scan ${label}`], { type: "image/png" }), `${label}.png`); f.append("id_type", "PAN"); f.append("masked", "yes"); return c.call("POST", `/api/members/${id}/ids`, null, f); };
assert.equal((await ritesh.post("/api/storage", { pref: "own" })).status, 400); ok("the Family Admin can't pick a personal Drive (family Drive is theirs)");
assert.equal((await neha.post("/api/storage", { pref: "own" })).status, 200);
assert.equal((await neha.get("/api/me")).body.storage.pref, "own");
assert.equal((await upload(neha, aarav, "first")).status, 200);
let rec = (await neha.get(`/api/members/${aarav}`)).body;
let first = rec.record.idDocuments.at(-1).files[0];
assert.match(first, /^@us_test\/Aarav\/Insurance & IDs\/PAN/); assert.equal(rec.stores.us_test, "Neha");
assert.ok(fs.existsSync(path.join(storeRoot, "Aarav", "Insurance & IDs")), "file written to Neha's own store"); ok("with 'own Drive' chosen, new files are saved to the member's own Drive");
assert.equal((await ritesh.get(`/api/members/${aarav}/file?path=${encodeURIComponent(first)}`)).status, 200); ok("the Family Admin can open a file kept in the member's Drive");
await neha.post("/api/storage", { pref: "family" });
assert.equal((await upload(neha, aarav, "second")).status, 200);
rec = (await ritesh.get(`/api/members/${aarav}`)).body;
const files = rec.record.idDocuments.flatMap((d) => d.files);
assert.equal(files.length, 2); assert.ok(files[0].startsWith("@us_test/") && !files[1].startsWith("@"));
for (const f of files) assert.equal((await ritesh.get(`/api/members/${aarav}/file?path=${encodeURIComponent(f)}`)).status, 200);
ok("after switching back, only new files move; old and new both open from their own Drive");

// 9. File-path safety
const bad = ["@us_test/Aarav/../../../../etc/passwd", "@us_test/Nobody/Insurance & IDs/x.png", "@us_missing/Aarav/Insurance & IDs/x.png", "@us_test/Aarav", "../../app.json"];
for (const b of bad) assert.ok([400, 404].includes((await ritesh.get(`/api/members/${aarav}/file?path=${encodeURIComponent(b)}`)).status), b);
const bobProfile = (await ritesh.get("/api/access")).body.profiles.find((p) => p.id === selfId);
assert.ok([400, 404].includes((await ritesh.get(`/api/members/${selfId}/file?path=${encodeURIComponent(first)}`)).status)); ok("paths can't escape a store or read another profile's files");
// removed member's personal Drive is no longer served
const nm = (await ritesh.get("/api/access")).body.users.find((u) => u.email === email("neha"));
await ritesh.put(`/api/access/${nm.membership_id}`, { remove: true });
assert.equal((await ritesh.get(`/api/members/${aarav}/file?path=${encodeURIComponent(first)}`)).status, 404); ok("removing a person stops serving their personal Drive");
assert.equal((await neha.get("/api/me")).body.family, null); ok("a removed person loses access to the family");

// 10a. An invite with every profile ticked means the whole family, including people added later; a narrowed one doesn't
const famProfiles = () => ritesh.get("/api/access").then((x) => x.body.profiles.filter((p) => !p.archived).map((p) => p.id));
const sam = new Client(), kim = new Client();
await sam.post("/api/register", { name: "Sam", email: email("sam"), password: "secret1" });
await kim.post("/api/register", { name: "Kim", email: email("kim"), password: "secret1" });
assert.equal((await ritesh.post("/api/invite", { email: email("sam"), send_email: false, profile_ids: await famProfiles() })).status, 200);
assert.equal((await ritesh.post("/api/invite", { email: email("kim"), send_email: false, profile_ids: [selfId] })).status, 200);
const later = (await ritesh.post("/api/members", { display_name: "Dadi", relation: "Grandmother" })).body.id;
assert.equal((await sam.get(`/api/members/${later}`)).status, 200);
assert.equal((await kim.get(`/api/members/${later}`)).status, 404);
assert.equal((await sam.get("/api/access")).status, 403); ok("whole-family invites see members added later; narrowed ones don't; neither manages access");

// 10. Two families on one server never share a member's files, even with the same member name
const other = new Client();
await other.post("/api/register", { name: "Other Parent", email: email("other"), password: "secret1" });
await other.post("/api/family", { mode: "solo" }); await other.post("/api/drive/connect");
r = await other.post("/api/members", { display_name: "Aarav", relation: "Child" });
assert.equal(r.status, 200);
const otherAarav = (await other.get(`/api/members/${r.body.id}`)).body.record;
assert.equal(otherAarav.idDocuments.length, 0, "the other family's Aarav starts empty, not with the first family's records");
const fams = JSON.parse(fs.readFileSync(dbFile, "utf8")).families;
const rootOf = (c) => fams.find((f) => f.admin_user_id === c)?.drive_root;
const ids = JSON.parse(fs.readFileSync(dbFile, "utf8")).users;
const rRoot = rootOf(ids.find((u) => u.email === email("ritesh")).id), oRoot = rootOf(ids.find((u) => u.email === email("other")).id);
assert.ok(rRoot && oRoot && rRoot !== oRoot); ok("each family gets its own folder; a same-named member starts with an empty record");
// A family still on an older shared folder can't adopt another family's member folder
const db2 = JSON.parse(fs.readFileSync(dbFile, "utf8"));
db2.families.find((f) => f.drive_root === oRoot).drive_root = rRoot;
fs.writeFileSync(dbFile, JSON.stringify(db2));
assert.equal((await other.post("/api/members", { display_name: "Ritesh", relation: "Brother" })).status, 409); ok("on a shared folder, another family's member name is refused");
console.log(`\nAll ${n} checks passed.`);

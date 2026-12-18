import { PUBLIC_DEMO, HTTPS } from "./env.js";
import express from "express";
import multer from "multer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import QRCode from "qrcode";
import * as S from "./store.js";
import * as AI from "./ai.js";
import * as L from "./logic.js";
import { seedDemo, ensureDemoOwner } from "./seed.js";
import * as G from "./google.js";
import { mountAdmin } from "./admin.js";
import * as Mailer from "./mailer.js";
import { settings as platformSettings, isPlatformAdmin, plog } from "./platform.js";
S.hooks.onWrite = G.queuePush;
S.hooks.onRename = G.renameRemote;

const PORT = +process.env.PORT || 3000;
const HOST = process.env.HOST || "127.0.0.1";
const app = express();
app.use(express.json({ limit: "2mb" }));
// Browser protections (Settings → Browser security): no iframe embedding; camera and mic only for this app.
app.use((req, res, next) => {
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()");
  if (/^\/(api|brief|card|admin|mcp)/.test(req.path)) res.setHeader("X-Robots-Tag", "noindex, nofollow");
  next();
});
app.get("/robots.txt", (req, res) => res.type("text/plain").send("User-agent: *\nDisallow: /brief/\nDisallow: /card/\nDisallow: /api/\nDisallow: /admin\nDisallow: /mcp\n"));
const TMP = path.join(os.tmpdir(), "sehatkatha-uploads");
fs.mkdirSync(TMP, { recursive: true });
const upload = multer({ dest: TMP, limits: { fileSize: 20 * 1024 * 1024, files: 60 } });

// ------------------------------------------------------------------ sessions
const SESS_FILE = path.join(S.DATA_DIR, "sessions.json");
const sessions = new Map(Object.entries((() => { try { return JSON.parse(fs.readFileSync(SESS_FILE, "utf8")); } catch { return {}; } })()));
const saveSessions = () => { fs.mkdirSync(S.DATA_DIR, { recursive: true }); fs.writeFileSync(SESS_FILE, JSON.stringify(Object.fromEntries(sessions))); };
function cookie(req, name) { return (req.headers.cookie || "").split(/;\s*/).map((c) => c.split("=")).find(([k]) => k === name)?.[1]; }
function startSession(res, userId) {
  const t = crypto.randomBytes(24).toString("hex");
  sessions.set(t, userId); saveSessions();
  res.setHeader("Set-Cookie", `sk=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 30}${HTTPS ? "; Secure" : ""}`);
}
const err = (status, message) => Object.assign(new Error(message), { status });

// Context: re-read role and access on every request (R3: changes apply immediately).
function ctx(req, { needFamily = true } = {}) {
  const uid = sessions.get(cookie(req, "sk") || "");
  if (!uid) throw err(401, "Please log in.");
  const d = S.db();
  const user = d.users.find((u) => u.id === uid);
  if (!user) throw err(401, "Please log in.");
  if (user.deactivated) throw err(403, "This account has been deactivated. Contact SehatKatha support.");
  if (user.pending) throw err(403, "Your account is waiting for approval by the SehatKatha team.");
  // A person can belong to more than one family (e.g. their own and their spouse's); they pick which one is open.
  const actives = d.memberships.filter((m) => m.user_id === uid && m.status === "active" && d.families.some((f) => f.id === m.family_id));
  const membership = actives.find((m) => m.id === user.current_membership_id) || actives[0];
  const family = membership && d.families.find((f) => f.id === membership.family_id);
  if (needFamily && !family) throw err(409, "Create or join a family first.");
  const isAdmin = membership?.role === "family_admin";
  const profiles = family ? d.profiles.filter((p) => p.family_id === family.id) : [];
  const accessIds = isAdmin || membership?.access_all ? profiles.map((p) => p.id) : d.access.filter((a) => a.membership_id === membership?.id).map((a) => a.member_profile_id);
  const accessible = profiles.filter((p) => accessIds.includes(p.id) && !p.is_archived);
  return { user, membership, actives, family, isAdmin, accessible, d };
}
const EMAIL_RE = /^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/;
const appBase = (req) => (process.env.APP_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");
// Invitations waiting for this person: a family admin added their email (or invited them).
// A person with no family yet joins straight away; someone who already has their own family gets to accept or decline.
function claimInvites(d, u) {
  const pend = d.memberships.filter((m) => m.status === "invited" && m.email === u.email);
  for (const m of pend) m.user_id = u.id;
  if (pend[0] && !d.memberships.some((m) => m.user_id === u.id && m.status === "active")) { pend[0].status = "active"; u.current_membership_id = pend[0].id; }
  return pend.length;
}
const pendingFor = (d, u) => d.memberships.filter((m) => m.status === "invited" && m.email === u.email).map((m) => {
  const f = d.families.find((x) => x.id === m.family_id);
  return { membership_id: m.id, family_name: f?.name || "A family", from: d.users.find((x) => x.id === f?.admin_user_id)?.name || "" };
});
// Ticking every current profile means "the whole family", so people added later are visible too.
const coversFamily = (c, ids) => c.d.profiles.filter((p) => p.family_id === c.family.id && !p.is_archived).every((p) => ids.includes(p.id));
function requireAdmin(c) { if (!c.isAdmin) throw err(403, "Only the Family Admin can do this."); }
function requireDrive(c) { if (!c.family.drive_connected) throw err(409, "Connect your storage folder (Drive) first."); }
function memberOf(c, id) {
  const p = c.accessible.find((x) => x.id === id);
  if (!p) throw err(404, "Member not found."); // R2: never reveal profiles that aren't granted
  return p;
}
const act = (c, memberId, action, extra) => S.logActivity(c.family.id, c.user.id, memberId, action, extra);

// ------------------------------------------------------------------ auth
app.post("/api/register", (req, res) => {
  const { name, email, password } = req.body || {};
  const em = String(email || "").trim().toLowerCase();
  const ps = platformSettings();
  if (!ps.login_password) throw err(403, "Email sign-up is turned off. Use “Continue with Google”.");
  if (!name || !/^\S+@\S+\.\S+$/.test(em) || String(password || "").length < 6) throw err(400, "Enter your name, a valid email and a password of 6+ characters.");
  const user = S.mutateDb((d) => {
    if (d.users.some((u) => u.email === em)) throw err(409, "An account with this email already exists. Log in instead.");
    const { salt, hash } = S.hashPassword(password);
    const u = { id: S.id("u_"), email: em, name: String(name).trim(), salt, pass_hash: hash, created_at: S.now() };
    d.users.push(u);
    // Join any family that invited this email (invited people never wait for approval).
    if (!claimInvites(d, u) && ps.signup_mode === "approval") u.pending = true;
    return u;
  });
  plog("auth", "USER_REGISTERED", { pending: !!user.pending });
  if (user.pending) return res.json({ ok: true, pending: true });
  startSession(res, user.id);
  res.json({ ok: true });
});
app.post("/api/login", (req, res) => {
  const em = String(req.body?.email || "").trim().toLowerCase();
  const u = S.db().users.find((x) => x.email === em);
  // Failed attempts are logged so password guessing shows in the admin console; never the password itself.
  const fail = (status, reason, msg) => { plog("auth", "LOGIN_FAILED", { user: em.slice(0, 254), reason }); return err(status, msg); };
  if (u && !u.pass_hash) throw fail(401, "google_account", "This account uses Google sign-in. Tap “Continue with Google”.");
  if (!u || !S.checkPassword(String(req.body?.password || ""), u)) throw fail(401, "bad_credentials", "Email or password is wrong.");
  if (u.deactivated) throw fail(403, "deactivated", "This account has been deactivated. Contact SehatKatha support.");
  if (u.pending) throw fail(403, "pending", "Your account is waiting for approval by the SehatKatha team. You'll get access once it's approved.");
  const admin = isPlatformAdmin(u);
  if (!platformSettings().login_password && !admin) throw fail(403, "password_signin_off", "Email sign-in is turned off. Use “Continue with Google”.");
  S.mutateDb((d) => { const x = d.users.find((y) => y.id === u.id); if (x) { x.last_login_at = S.now(); claimInvites(d, x); } });
  plog("auth", admin ? "ADMIN_LOGIN" : "LOGIN", { user: u.email });
  startSession(res, u.id);
  res.json({ ok: true, platform_admin: admin });
});
app.post("/api/logout", (req, res) => {
  sessions.delete(cookie(req, "sk") || ""); saveSessions();
  res.setHeader("Set-Cookie", "sk=; Path=/; Max-Age=0");
  res.json({ ok: true });
});

app.get("/api/me", (req, res) => {
  const c = ctx(req, { needFamily: false });
  res.json({
    user: { id: c.user.id, name: c.user.name, email: c.user.email },
    platform_admin: isPlatformAdmin(c.user),
    family: c.family ? { id: c.family.id, name: c.family.name, drive_connected: !!c.family.drive_connected, drive_root: c.isAdmin ? c.family.drive_root : null } : null,
    role: c.membership?.role || null,
    members: c.accessible.map((p) => ({ id: p.id, name: p.display_name, relation: p.relation })),
    families: c.actives.map((m) => ({ membership_id: m.id, name: c.d.families.find((f) => f.id === m.family_id).name, role: m.role, current: m.id === c.membership.id })),
    invitations: pendingFor(c.d, c.user),
    storage: storageInfo(c),
    ai: { enabled: AI.aiEnabled(), model: AI.MODEL },
    google: googleInfo(c),
  });
});
// Where this person's uploaded documents go: the family drive (default) or their own Google Drive.
function storageInfo(c) {
  const own = S.storeOfUser(c.d, c.user.id);
  const mine = c.user.storage_pref === "own" && own?.google_drive ? "own" : "family";
  return { can_choose: !!c.family && !c.isAdmin, pref: mine, own: own ? { connected: !!own.google_drive, email: own.google_drive?.email || null } : null, family_owner: c.d.users.find((u) => u.id === c.family?.admin_user_id)?.name || "the Family Admin" };
}
function googleInfo(c) {
  const f = c.family, gd = f?.google_drive, st = f ? G.status.get(f.id) : null;
  return {
    configured: G.configured(),
    signed_in_with_google: !!c.user.google_sub,
    drive_mode: f?.drive_mode || "local",
    drive: gd ? { connected: true, email: gd.email, folder_url: c.isAdmin ? G.driveFolderUrl(f.id) : null, state: st?.state || "idle", pending: st?.pending || 0, last_synced: st?.last_synced || null, last_error: c.isAdmin ? st?.last_error || null : null } : null,
    gmail: c.user.gmail ? { connected: true, email: c.user.gmail.email } : null,
  };
}

app.post("/api/family", (req, res) => {
  const c = ctx(req, { needFamily: false });
  if (c.membership) throw err(409, "You already have a family space.");
  // "solo" = just for me; "family" = I'll add relatives. Both create the same space: you can add family members at any time.
  const solo = req.body?.mode === "solo";
  const name = String(req.body?.name || "").trim() || (solo ? `${c.user.name}'s health records` : `${c.user.name}'s family`);
  S.mutateDb((d) => {
    const f = { id: S.id("f_"), name, admin_user_id: c.user.id, drive_root: null, drive_connected: false, created_at: S.now() };
    d.families.push(f);
    const self = { id: S.id("m_"), family_id: f.id, display_name: c.user.name, relation: "Self", folder: S.safeFolderName(c.user.name), is_archived: false, email: c.user.email };
    d.profiles.push(self);
    const m = { id: S.id("ms_"), family_id: f.id, user_id: c.user.id, email: c.user.email, role: "family_admin", status: "active", linked_member_profile_id: self.id };
    d.memberships.push(m);
    d.users.find((u) => u.id === c.user.id).current_membership_id = m.id;
  });
  res.json({ ok: true });
});

// ------------------------------------------------------------------ Drive / storage
app.post("/api/drive/connect", (req, res) => {
  const c = ctx(req); requireAdmin(c);
  let r;
  if (c.family.google_drive) throw err(409, "Google Drive is connected. Disconnect it first to use a local folder.");
  try { r = S.connectDrive(c.family, "local"); } catch { throw err(500, "Couldn't create the SehatKatha folder. Check the storage path and try again."); }
  S.mutateDb((d) => { const f = d.families.find((x) => x.id === c.family.id); f.drive_root = r.root; f.drive_connected = true; f.drive_mode = "local"; });
  const fam = S.db().families.find((x) => x.id === c.family.id);
  for (const p of S.db().profiles.filter((p) => p.family_id === fam.id)) S.createMemberFolder(fam, p, {});
  S.writeFamilyIndex(fam);
  act(c, null, "DRIVE_CONNECTED");
  res.json({ ok: true, root: r.root, reused: r.existed });
});
app.post("/api/drive/disconnect", (req, res) => {
  const c = ctx(req); requireAdmin(c);
  if (PUBLIC_DEMO) throw err(403, "Storage can't be disconnected in the public demo.");
  S.mutateDb((d) => { d.families.find((x) => x.id === c.family.id).drive_connected = false; });
  act(c, null, "DRIVE_DISCONNECTED");
  res.json({ ok: true });
});

// ------------------------------------------------------------------ home
app.get("/api/home", (req, res) => {
  const c = ctx(req);
  const cards = [], banners = [];
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
  const tmr = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
  for (const p of c.accessible) {
    let rec = null;
    if (c.family.drive_connected) { try { rec = S.readRecord(c.family, p); } catch { rec = null; } }
    const active = rec ? rec.episodes.filter((e) => L.OPEN_STATUSES.includes(e.status)) : [];
    const last = rec ? rec.logs.map((l) => l.created_at || l.event_time).sort().pop() : null;
    cards.push({ id: p.id, name: p.display_name, relation: p.relation, active: active.map((e) => ({ id: e.id, title: e.title, status: e.status })), last_log: last });
    if (!rec) continue;
    for (const v of rec.visits.filter((v) => ["Planned", "Prepared"].includes(v.status))) {
      const n = rec.visitPoints.filter((x) => x.visit_id === v.id && x.status === "Open").length;
      if (v.visit_date === tmr) banners.push({ kind: "visit", member_id: p.id, visit_id: v.id, text: `${p.display_name}'s ${v.specialty ? v.specialty.toLowerCase() + " " : ""}visit tomorrow — ${n} point${n === 1 ? "" : "s"} to discuss` });
      if (v.visit_date === L.today()) banners.push({ kind: "visit", member_id: p.id, visit_id: v.id, text: `${p.display_name}'s visit with ${v.doctor_name || "the doctor"} is today — ${n} point${n === 1 ? "" : "s"} to discuss` });
    }
    for (const a of L.alertsFor(rec)) banners.push({ kind: "alert", member_id: p.id, episode_id: a.episode_id, text: `${p.display_name}: ${a.text}` });
    for (const i of rec.insurance) {
      if (!i.valid_to) continue;
      const left = L.daysBetween(L.today(), i.valid_to);
      if (left >= 0 && left <= 30) banners.push({ kind: "policy", member_id: p.id, text: `${p.display_name}'s policy with ${i.insurer} expires in ${left} day${left === 1 ? "" : "s"} (${L.fmtDate(i.valid_to)}).` });
    }
  }
  res.json({ cards, banners: dedupe(banners) });
});
const dedupe = (a) => [...new Map(a.map((b) => [b.text, b])).values()];

// ------------------------------------------------------------------ members
const PROFILE_FIELDS = ["dob_or_age", "gender", "blood_group", "allergies", "long_term_conditions", "current_medicines", "emergency_contacts", "family_doctor", "emergency_card_enabled"];
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));
const RELATIONS = ["Self", "Spouse", "Son", "Daughter", "Child", "Father", "Mother", "Brother", "Sister", "Grandfather", "Grandmother", "Other"];

app.post("/api/members", (req, res) => {
  const c = ctx(req); requireAdmin(c); requireDrive(c);
  const b = req.body || {};
  const name = String(b.display_name || "").trim();
  if (!name) throw err(400, "Enter a name.");
  if (!RELATIONS.includes(b.relation)) throw err(400, "Pick a relation.");
  const existing = S.db().profiles.filter((p) => p.family_id === c.family.id);
  if (existing.some((p) => p.display_name.toLowerCase() === name.toLowerCase())) throw err(409, "A member with this name already exists.");
  const em = String(b.email || "").trim().toLowerCase();
  if (em && !EMAIL_RE.test(em)) throw err(400, "Check the email address.");
  if (em && em === c.user.email) throw err(400, "That's your own email; you're already in the family.");
  const p = { id: S.id("m_"), family_id: c.family.id, display_name: name, relation: b.relation, folder: S.safeFolderName(name), is_archived: false };
  S.createMemberFolder(c.family, p, pick(b, PROFILE_FIELDS));
  let email_state = "none";
  S.mutateDb((d) => { d.profiles.push(p); if (em) email_state = linkEmail(d, c, p.id, em); });
  S.writeFamilyIndex(c.family);
  act(c, p.id, "MEMBER_ADDED");
  res.json({ id: p.id, email_state });
});

// ---- Linking a family member to an email address (optional) ----
// Registered email -> that person joins this family. Unregistered -> flagged "not registered", and the admin can invite them.
// Linked people see all family profiles by default (access_all); the Family Admin can narrow it under Family & Access.
function linkEmail(d, c, profileId, em) {
  const p = d.profiles.find((x) => x.id === profileId);
  p.email = em;
  const u = d.users.find((x) => x.email === em);
  let m = d.memberships.find((x) => x.family_id === c.family.id && x.email === em && x.status !== "removed");
  if (!m) {
    m = { id: S.id("ms_"), family_id: c.family.id, user_id: u?.id || null, email: em, role: "family_member", status: "invited", linked_member_profile_id: p.id, access_all: true };
    d.memberships.push(m);
  } else if (!m.linked_member_profile_id) m.linked_member_profile_id = p.id;
  if (m.status === "invited" && u) {
    m.user_id = u.id;
    if (!d.memberships.some((x) => x.user_id === u.id && x.status === "active")) { m.status = "active"; u.current_membership_id = m.id; }
  }
  return emailState(d, c.family.id, p);
}
// none | joined | pending_accept (registered, already has a family of their own: waiting to accept) | not_registered
function emailState(d, familyId, p) {
  if (!p.email) return "none";
  const m = d.memberships.find((x) => x.family_id === familyId && x.email === p.email && x.status !== "removed");
  if (!m) return "none";
  if (m.status === "active") return "joined";
  return m.user_id || d.users.some((u) => u.email === p.email) ? "pending_accept" : "not_registered";
}
// Admin-only live check while typing an email in the add-member form.
app.get("/api/email-status", (req, res) => {
  const c = ctx(req); requireAdmin(c);
  const em = String(req.query.email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(em)) return res.json({ valid: false });
  res.json({ valid: true, own: em === c.user.email, registered: c.d.users.some((u) => u.email === em), in_family: c.d.memberships.some((m) => m.family_id === c.family.id && m.email === em && m.status === "active") });
});

app.put("/api/members/:id", (req, res) => {
  const c = ctx(req); requireAdmin(c); requireDrive(c);
  const p = memberOf(c, req.params.id);
  const b = req.body || {};
  if (b.display_name && b.display_name.trim() !== p.display_name) {
    const folder = S.renameMemberFolder(c.family, p, S.safeFolderName(b.display_name));
    S.mutateDb((d) => { const x = d.profiles.find((q) => q.id === p.id); x.display_name = b.display_name.trim(); x.folder = folder; });
    Object.assign(p, { display_name: b.display_name.trim(), folder });
  }
  if (b.relation && RELATIONS.includes(b.relation)) S.mutateDb((d) => { d.profiles.find((q) => q.id === p.id).relation = b.relation; });
  let email_state;
  if (b.email !== undefined) {
    const em = String(b.email || "").trim().toLowerCase();
    if (em && !EMAIL_RE.test(em)) throw err(400, "Check the email address.");
    if (em && em === c.user.email && p.relation !== "Self") throw err(400, "That's your own email.");
    S.mutateDb((d) => {
      const prof = d.profiles.find((q) => q.id === p.id);
      if (prof.email && prof.email !== em) { // old address: drop it if it never joined and no other profile uses it
        const old = d.memberships.find((m) => m.family_id === c.family.id && m.email === prof.email && m.status === "invited");
        if (old && !d.profiles.some((q) => q.id !== prof.id && q.email === prof.email)) { old.status = "removed"; for (const i of d.invites) if (i.membership_id === old.id) i.status = "revoked"; }
      }
      if (em) email_state = linkEmail(d, c, p.id, em); else delete prof.email;
    });
  }
  S.mutateRecord(c.family, p, (rec) => { Object.assign(rec.profile, pick(b.profile || {}, PROFILE_FIELDS), { updated_at: S.now() }); });
  S.writeFamilyIndex(S.db().families.find((f) => f.id === c.family.id));
  act(c, p.id, "PROFILE_UPDATED");
  res.json({ ok: true, email_state });
});

app.post("/api/members/:id/archive", (req, res) => {
  const c = ctx(req); requireAdmin(c);
  const p = memberOf(c, req.params.id);
  S.mutateDb((d) => { d.profiles.find((q) => q.id === p.id).is_archived = true; });
  S.writeFamilyIndex(c.family);
  act(c, p.id, "MEMBER_ARCHIVED");
  res.json({ ok: true });
});

app.get("/api/members/:id", (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  const rec = S.readRecord(c.family, p);
  res.json({
    member: { id: p.id, name: p.display_name, relation: p.relation, email: c.isAdmin ? p.email || "" : "", email_state: c.isAdmin ? emailState(c.d, c.family.id, p) : "none" },
    record: rec,
    alerts: L.alertsFor(rec),
    pattern: L.patternNote(rec),
    conditions: rec.conditions.map((cd) => L.conditionSummary(rec, cd)),
    next_status: Object.fromEntries(rec.episodes.map((e) => [e.id, L.allowedNext(e, c.isAdmin)])),
    stores: storeLabels(c),
    is_admin: c.isAdmin,
  });
});

// Names of the personal Drives holding some of this family's documents ("@us_x/..." paths), for labels in the app.
function storeLabels(c) {
  const out = {};
  for (const m of c.d.memberships.filter((x) => x.family_id === c.family.id && x.status === "active")) {
    const st = S.storeOfUser(c.d, m.user_id);
    if (st) out[st.id] = c.d.users.find((u) => u.id === m.user_id)?.name || "a family member";
  }
  return out;
}
// Where a file uploaded by this person is saved: their own Google Drive if they chose that, else the family drive.
function uploadTarget(c, p) {
  const st = !c.isAdmin && c.user.storage_pref === "own" ? S.storeOfUser(c.d, c.user.id) : null;
  if (st?.google_drive && st.drive_root) { const folder = S.storeFolderFor(st.id, p); return { store: S.storeById(S.db(), st.id), prof: { folder }, prefix: `@${st.id}/${folder}/`, where: `your Google Drive › ${st.root_name}/${folder}` }; }
  return { store: c.family, prof: p, prefix: "", where: `SehatKatha/${p.folder}` };
}
// Admin-only delete of any record row (FR: only admin deletes).
app.delete("/api/members/:id/rows/:tab/:rowId", (req, res) => {
  const c = ctx(req); requireAdmin(c); requireDrive(c);
  const p = memberOf(c, req.params.id);
  if (!S.TABS.includes(req.params.tab)) throw err(400, "Unknown record type.");
  S.mutateRecord(c.family, p, (rec) => {
    const keyOf = (r) => Object.entries(r).find(([k]) => k.endsWith("_id") && !["episode_id", "visit_id", "condition_id", "source_doc_id"].includes(k))?.[1];
    rec[req.params.tab] = rec[req.params.tab].filter((r) => keyOf(r) !== req.params.rowId);
  });
  act(c, p.id, "RECORD_DELETED", { tab: req.params.tab });
  res.json({ ok: true });
});

// ------------------------------------------------------------------ logging (AI-1)
function tzString(mins) { const s = mins <= 0 ? "+" : "-"; const a = Math.abs(mins); return `${s}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`; }

app.post("/api/ai/structure", async (req, res) => {
  const c = ctx(req); requireDrive(c);
  const { text, member_id, now_local, tz_minutes } = req.body || {};
  if (!String(text || "").trim()) throw err(400, "Say or type a note first.");
  if (member_id) memberOf(c, member_id);
  const members = c.accessible.map((p) => ({ id: p.id, name: p.display_name, relation: p.relation }));
  const activeEpisodes = {};
  for (const p of c.accessible) {
    const rec = S.readRecord(c.family, p);
    activeEpisodes[p.id] = rec.episodes.filter((e) => L.OPEN_STATUSES.includes(e.status)).map((e) => ({ id: e.id, title: e.title, main_symptom: e.main_symptom, status: e.status, start_date: e.start_date }));
  }
  const tz = tzString(+tz_minutes || 0);
  const out = await AI.structureLog({ text, nowLocal: now_local || new Date().toISOString(), tzOffset: tz, members, preselectedId: member_id || null, activeEpisodes });
  if (out.member_id && !members.some((m) => m.id === out.member_id)) { out.member_id = null; out.member_confidence = "low"; }
  if (member_id && !out.member_id) out.member_id = member_id;
  res.json({ ...out, active_episodes: activeEpisodes, ai: AI.aiEnabled() });
});

app.post("/api/ai/refine", async (req, res) => {
  const c = ctx(req);
  const { text, member_id, purpose } = req.body || {};
  if (!String(text || "").trim()) throw err(400, "Nothing to refine.");
  const p = member_id ? memberOf(c, member_id) : null;
  let age = "";
  if (p && c.family.drive_connected) age = L.ageOf(S.readRecord(c.family, p).profile.dob_or_age);
  res.json(await AI.refineNote({ text, memberName: p?.display_name || "", age, purpose: purpose === "point" ? "point" : "log" }));
});

app.post("/api/logs/confirm", (req, res) => {
  const c = ctx(req); requireDrive(c);
  const { member_id, entries, episode, original_text, chosen_text } = req.body || {};
  const p = memberOf(c, member_id);
  if (!Array.isArray(entries) || !entries.length) throw err(400, "Nothing to save.");
  const result = S.mutateRecord(c.family, p, (rec) => {
    let epId = null, statusChange = null;
    const firstTime = entries.map((e) => e.event_time).filter(Boolean).sort()[0] || S.now();
    if (episode?.action === "attach" && episode.episode_id) {
      const ep = rec.episodes.find((e) => e.id === episode.episode_id && L.OPEN_STATUSES.includes(e.status));
      if (ep) {
        epId = ep.id;
        // Active → Monitoring once the illness is being tracked with more logs at home.
        if (ep.status === "Active" && rec.logs.some((l) => l.episode_id === ep.id)) { ep.status = "Monitoring"; statusChange = "Monitoring"; ep.history = [...(ep.history || []), { status: "Monitoring", at: S.now(), auto: true }]; }
      }
    } else if (episode?.action === "new") {
      const sym = entries.find((e) => e.symptom)?.symptom || "";
      const ep = { id: S.id("ep_"), title: String(episode.new_title || `${sym || "Illness"} — ${new Date().toLocaleString("en-GB", { month: "short", year: "numeric" })}`).trim(), main_symptom: sym, status: "Active", start_date: String(firstTime).slice(0, 10), end_date: null, doctor_name: null, doctor_visit_date: null, outcome_note: null, summary_doc: null, history: [{ status: "Active", at: S.now() }] };
      ep.title = ep.title[0].toUpperCase() + ep.title.slice(1);
      rec.episodes.push(ep); epId = ep.id;
    }
    const saved = [];
    for (const e of entries) {
      if (e.log_type === "medicine_experience") {
        rec.medicineExperiences.push({ exp_id: S.id("x_"), medicine_name: e.medicine_name || "", effect: ["Reaction", "Did not work", "Worked well"].includes(e.experience_effect) ? e.experience_effect : "Reaction", note: e.note || chosen_text || original_text || "", episode_id: epId, recorded_at: S.now(), recorded_by: c.user.id });
        continue;
      }
      const log = {
        log_id: S.id("l_"), episode_id: epId, event_time: e.event_time || S.now(), log_type: e.log_type || "note",
        symptom: e.symptom || null, reading_name: e.reading_name || null, reading_value: e.reading_value ?? null, reading_unit: e.reading_unit || null,
        medicine_name: e.medicine_name || null, dose: e.dose || null, note: e.note || null,
        original_text: original_text || "", chosen_text: chosen_text || original_text || "", logged_by_user: c.user.id, created_at: S.now(),
      };
      rec.logs.push(log); saved.push(log);
      // Readings for tracked conditions (FR-CHR-02): sugar, BP, etc. from voice logs.
      if (log.log_type === "reading" && log.reading_name && !/temp/i.test(log.reading_name)) {
        const cond = rec.conditions.find((cd) => L.asList(cd.parameters).some((pp) => L.paramMatches(pp, log.reading_name)));
        const bp = String(log.note || "").match(/(\d{2,3})\s*\/\s*(\d{2,3})/);
        rec.readings.push({ reading_id: S.id("r_"), parameter: cond ? L.asList(cond.parameters).find((pp) => L.paramMatches(pp, log.reading_name)) : log.reading_name, value: bp ? +bp[1] : log.reading_value, value_text: bp ? `${bp[1]}/${bp[2]}` : null, unit: log.reading_unit || (bp ? "mmHg" : ""), reading_date: String(log.event_time).slice(0, 10), source: "log", source_ref: log.log_id, condition_id: cond?.condition_id || null });
      }
    }
    return { episode_id: epId, status_change: statusChange, saved: saved.length };
  });
  act(c, p.id, "LOG_CREATED");
  if (result.status_change) act(c, p.id, "EPISODE_STATUS_CHANGED");
  res.json(result);
});

// ------------------------------------------------------------------ episodes
app.post("/api/members/:id/episodes", (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  const { title, main_symptom, start_date } = req.body || {};
  if (!title) throw err(400, "Give the episode a title.");
  const ep = S.mutateRecord(c.family, p, (rec) => {
    const e = { id: S.id("ep_"), title, main_symptom: main_symptom || "", status: "Active", start_date: start_date || L.today(), end_date: null, doctor_name: null, doctor_visit_date: null, outcome_note: null, history: [{ status: "Active", at: S.now() }] };
    rec.episodes.push(e); return e;
  });
  res.json(ep);
});

async function setEpisodeStatus(c, p, epId, status, extra = {}) {
  let resolved = null;
  S.mutateRecord(c.family, p, (rec) => {
    const ep = rec.episodes.find((e) => e.id === epId);
    if (!ep) throw err(404, "Episode not found.");
    if (!L.allowedNext(ep, c.isAdmin).includes(status)) throw err(400, `Can't move from ${ep.status} to ${status}.`);
    ep.status = status;
    ep.history = [...(ep.history || []), { status, at: S.now() }];
    if (status === "Resolved") { ep.end_date = L.today(); if (extra.outcome_note) ep.outcome_note = extra.outcome_note; resolved = ep; }
    if (status === "Active") ep.end_date = null; // reopened (relapse)
    if (status === "Doctor Consulted") { if (extra.doctor_name) ep.doctor_name = extra.doctor_name; ep.doctor_visit_date ||= L.today(); }
  });
  act(c, p.id, "EPISODE_STATUS_CHANGED");
  if (resolved) {
    // FR-EPI-05: AI episode summary saved into Summaries.
    try {
      const rec = S.readRecord(c.family, p);
      const items = rec.logs.filter((l) => l.episode_id === epId).map((l) => ({ time: l.event_time, type: l.log_type, symptom: l.symptom, reading_name: l.reading_name, reading_value: l.reading_value, reading_unit: l.reading_unit, medicine: l.medicine_name, dose: l.dose, note: l.chosen_text || l.note }));
      items.push(...rec.advice.filter((a) => a.episode_id === epId).map((a) => ({ type: "doctor_advice", advice_type: a.advice_type, text: a.text })));
      items.push(...rec.medicineExperiences.filter((m) => m.episode_id === epId).map((m) => ({ type: "medicine_experience", medicine: m.medicine_name, effect: m.effect, note: m.note })));
      const { summary } = await AI.episodeSummary({ memberName: p.display_name, episode: resolved, items });
      const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escHtml(resolved.title)}</title></head><body style="font:18px/1.5 system-ui;max-width:700px;margin:auto;padding:20px"><h1>${escHtml(p.display_name)} — ${escHtml(resolved.title)}</h1><p>${escHtml(L.fmtDate(resolved.start_date))} to ${escHtml(L.fmtDate(resolved.end_date))}</p><p>${escHtml(summary)}</p><p style="color:#555;font-size:14px">AI-generated — check against the original records.</p></body></html>`;
      const rel = S.saveFile(c.family, p, "Summaries", `${L.today()}_Episode-Summary_${S.safeFolderName(resolved.title).replace(/\s+/g, "-")}.html`, Buffer.from(html));
      S.mutateRecord(c.family, p, (rec2) => { const e = rec2.episodes.find((x) => x.id === epId); e.summary_doc = rel; e.summary = summary; });
    } catch (e) { console.warn("Episode summary skipped:", e.message); }
  }
}
const escHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

app.post("/api/members/:id/episodes/:eid/status", async (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  await setEpisodeStatus(c, p, req.params.eid, req.body?.status, req.body || {});
  res.json({ ok: true });
});

// ------------------------------------------------------------------ documents (AI-2)
const pending = new Map(); // upload id → { files, user, created }
setInterval(() => { for (const [k, v] of pending) if (Date.now() - v.created > 3600e3) { v.files.forEach((f) => fs.rm(f.path, () => {})); pending.delete(k); } }, 600e3).unref();
const OK_MIME = ["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"];

function matchMember(c, nameOnDoc) {
  if (!nameOnDoc) return null;
  const n = nameOnDoc.toLowerCase();
  const hits = c.accessible.filter((p) => n.split(/\s+/).some((w) => w.length > 2 && p.display_name.toLowerCase().split(/\s+/).includes(w.replace(/[^a-z]/g, ""))));
  return hits.length === 1 ? hits[0].id : null; // never guess between several
}

app.post("/api/docs/extract", upload.array("files", 60), async (req, res) => {
  const c = ctx(req); requireDrive(c);
  const files = (req.files || []);
  if (!files.length) throw err(400, "Choose a photo or PDF.");
  for (const f of files) if (!OK_MIME.includes(f.mimetype)) { files.forEach((x) => fs.rm(x.path, () => {})); throw err(400, "Use JPG, PNG, WEBP or PDF files."); }
  const mode = req.body.mode === "batch" ? "batch" : "single"; // batch = "Digitise my old file": one document per file
  const groups = mode === "batch" ? files.map((f) => [f]) : [files];
  const members = c.accessible.map((p) => ({ id: p.id, name: p.display_name, relation: p.relation }));
  const out = [];
  for (const g of groups) {
    const upId = S.id("up_");
    pending.set(upId, { files: g.map((f) => ({ path: f.path, mime: f.mimetype, name: f.originalname })), user: c.user.id, created: Date.now() });
    const captured = new Date(Math.max(...g.map((f) => +req.body["lastModified_" + f.originalname] || Date.now()))).toISOString();
    let ex;
    try {
      ex = await AI.extractDocument({ files: g.map((f) => ({ mime: f.mimetype, b64: fs.readFileSync(f.path).toString("base64") })), members, typeHint: req.body.type_hint || null });
    } catch (e) { ex = { readable: true, document_type: req.body.type_hint || "Other", medicines: [], tests: [], insurance: null, summary: "", error: e.message }; }
    out.push({ upload_id: upId, pages: g.length, names: g.map((f) => f.originalname), captured_at: captured, extraction: ex, suggested_member_id: matchMember(c, ex.patient_name_on_document), status: ex.readable === false ? "Needs Re-upload" : "AI Extracted" });
  }
  res.json({ items: out, ai: AI.aiEnabled() });
});

app.post("/api/docs/compare", (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.body?.member_id);
  const rec = S.readRecord(c.family, p);
  res.json({ current: L.currentMeds(rec), changes: L.compareMeds(L.currentMeds(rec), (req.body?.medicines || []).filter((m) => m?.name)) });
});

const SUBFOLDER_FOR = { Prescription: "Prescriptions", "Lab Report": "Reports", "Discharge Summary": "Reports", "Insurance Card": "Insurance & IDs", "Insurance Policy": "Insurance & IDs", Other: "Other" };
const slug = (s) => String(s || "").replace(/^dr\.?\s*/i, "Dr ").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

app.post("/api/docs/file", (req, res) => {
  const c = ctx(req); requireDrive(c);
  const b = req.body || {};
  const p = memberOf(c, b.member_id);
  const up = pending.get(b.upload_id);
  if (!up || up.user !== c.user.id) throw err(410, "This upload has expired. Please upload it again.");
  const f = b.fields || {};
  const type = SUBFOLDER_FOR[f.document_type] ? f.document_type : "Other";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(f.document_date || "") ? f.document_date : null;
  const sortDate = date || String(b.captured_at || S.now()).slice(0, 10);
  const docId = S.id("d_");
  const tgt = uploadTarget(c, p);
  const saved = [];
  up.files.forEach((file, i) => {
    const ext = path.extname(file.name).toLowerCase() || (file.mime === "application/pdf" ? ".pdf" : ".jpg");
    const name = `${sortDate}_${type.replace(/\s+/g, "-")}_${slug(f.doctor_or_lab) || "Unknown"}${up.files.length > 1 ? `_p${i + 1}` : ""}${ext}`;
    saved.push(tgt.prefix + S.saveFile(tgt.store, tgt.prof, SUBFOLDER_FOR[type], name, fs.readFileSync(file.path)));
    fs.rm(file.path, () => {});
  });
  pending.delete(b.upload_id);
  let suggest = null;
  S.mutateRecord(c.family, p, (rec) => {
    rec.documents.push({
      doc_id: docId, files: saved, episode_id: b.episode_id || null, document_type: type, document_date: date, captured_at: b.captured_at || S.now(),
      doctor_or_lab: f.doctor_or_lab || "", patient_name_on_document: f.patient_name_on_document || "", diagnosis_as_written: f.diagnosis_as_written || "",
      medicines: f.medicines || [], tests: f.tests || [], summary: f.summary || "", ai_generated: !!b.ai_generated, status: "Filed", uploaded_by_user: c.user.id, created_at: S.now(),
    });
    // Readings from reports (FR-DOCU-12), only those the user ticked.
    for (const t of (b.readings || [])) {
      const num = parseFloat(String(t.value).replace(/[^0-9.]/g, ""));
      const cond = rec.conditions.find((cd) => L.asList(cd.parameters).some((pp) => L.paramMatches(pp, t.name)));
      rec.readings.push({ reading_id: S.id("r_"), parameter: cond ? L.asList(cond.parameters).find((pp) => L.paramMatches(pp, t.name)) : t.name, value: isNaN(num) ? null : num, value_text: String(t.value), unit: t.unit || "", reference_range: t.reference_range || "", flag: t.flag || null, reading_date: sortDate, source: "report", source_ref: docId, condition_id: cond?.condition_id || null });
    }
    // Medicine history (FR-CHR-05/06), only changes the user confirmed.
    const cur = L.currentMeds(rec);
    for (const ch of (b.med_changes || []).filter((x) => x.apply)) {
      const key = String(ch.medicine).toLowerCase();
      const idx = cur.findIndex((m) => m.name.toLowerCase() === String(ch.prev?.name || ch.medicine).toLowerCase());
      const event = ch.change_type === "added" ? "started" : ch.change_type === "stopped?" ? "stopped" : ch.change_type;
      rec.medicationHistory.push({ med_event_id: S.id("mh_"), medicine_name: ch.medicine, event, dose_before: ch.prev?.dose || null, dose_after: ch.med?.dose || null, frequency: ch.med?.frequency || ch.prev?.frequency || null, event_date: sortDate, doctor_name: f.doctor_or_lab || "", source_doc_id: docId });
      if (event === "started") cur.push({ name: ch.med.name, dose: ch.med.dose || "", frequency: ch.med.frequency || "", since: sortDate });
      else if (event === "stopped") { if (idx >= 0) cur.splice(idx, 1); }
      else if (idx >= 0) cur[idx] = { ...cur[idx], dose: ch.med.dose || cur[idx].dose, frequency: ch.med.frequency || cur[idx].frequency };
      void key;
    }
    if ((b.med_changes || []).some((x) => x.apply)) { rec.profile.current_medicines = cur; rec.profile.updated_at = S.now(); }
    // Insurance details (FR-INS-03)
    if (/Insurance/.test(type) && f.insurance) {
      const i = f.insurance;
      const existing = rec.insurance.find((x) => x.policy_number && x.policy_number === i.policy_number);
      const row = existing || { policy_id: S.id("ins_"), card_file_ids: [], policy_file_ids: [] };
      Object.assign(row, pick(i, ["insurer", "policy_number", "card_member_id", "tpa_name", "tpa_helpline", "sum_insured", "valid_from", "valid_to", "covered_members"]), { policy_type: i.policy_type || row.policy_type || "individual" });
      (type === "Insurance Card" ? row.card_file_ids : row.policy_file_ids).push(...saved);
      if (!existing) rec.insurance.push(row);
    }
    if (type === "Prescription" && b.episode_id) {
      const ep = rec.episodes.find((e) => e.id === b.episode_id);
      if (ep && ["Active", "Monitoring"].includes(ep.status)) suggest = { episode_id: ep.id, title: ep.title, doctor: f.doctor_or_lab || "" };
    }
  });
  act(c, p.id, "DOC_FILED", { doc_type: type });
  res.json({ ok: true, doc_id: docId, files: saved, folder: `${tgt.where}/${SUBFOLDER_FOR[type]}`, suggest_doctor_consulted: suggest });
});

// Aadhaar / PAN / other IDs: image only — never sent to AI, never indexed (FR-INS-04, PR7).
app.post("/api/members/:id/ids", upload.array("files", 4), (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  const type = ["Aadhaar", "PAN", "Other"].includes(req.body.id_type) ? req.body.id_type : "Other";
  const files = req.files || [];
  if (!files.length) throw err(400, "Choose the photo or PDF of the ID.");
  const tgt = uploadTarget(c, p);
  const saved = files.map((f, i) => {
    const ext = path.extname(f.originalname).toLowerCase() || ".jpg";
    const rel = tgt.prefix + S.saveFile(tgt.store, tgt.prof, "Insurance & IDs", `${type}${files.length > 1 ? `_${i + 1}` : ""}${ext}`, fs.readFileSync(f.path));
    fs.rm(f.path, () => {});
    return rel;
  });
  S.mutateRecord(c.family, p, (rec) => rec.idDocuments.push({ id_doc_id: S.id("id_"), id_type: type, files: saved, masked: req.body.masked === "yes" ? "yes" : "no", uploaded_at: S.now() }));
  act(c, p.id, "ID_DOC_SAVED", { doc_type: type });
  res.json({ ok: true });
});

app.get("/api/members/:id/file", (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  const full = S.resolveFile(c.d, c.family, p, String(req.query.path || ""));
  if (!fs.existsSync(full)) throw err(404, "File not found in storage.");
  res.setHeader("Cache-Control", "private, no-store");
  if (req.query.download) res.attachment(path.basename(full));
  res.sendFile(full);
});

// ------------------------------------------------------------------ Ask (AI-3)
function buildRecords(rec) {
  const R = [];
  for (const e of rec.episodes) R.push({ ref: "ep:" + e.id, type: "episode", date: e.start_date, title: e.title, details: { status: e.status, start: e.start_date, end: e.end_date, doctor: e.doctor_name, outcome: e.outcome_note, summary: e.summary } });
  for (const l of rec.logs) R.push({ ref: "log:" + l.log_id, type: "log", date: String(l.event_time).slice(0, 10), title: L.logLine(l), details: { time: l.event_time, episode: rec.episodes.find((e) => e.id === l.episode_id)?.title || null, words: l.chosen_text } });
  for (const d of rec.documents) R.push({ ref: "doc:" + d.doc_id, type: "document", date: d.document_date || String(d.captured_at).slice(0, 10), title: `${d.document_type} — ${d.doctor_or_lab}`, details: { diagnosis: d.diagnosis_as_written, medicines: d.medicines, tests: d.tests, summary: d.summary } });
  for (const m of rec.medicineExperiences) R.push({ ref: "exp:" + m.exp_id, type: "medicine_experience", date: String(m.recorded_at).slice(0, 10), title: `${m.medicine_name} — ${m.effect}`, details: { note: m.note } });
  for (const v of rec.visits) R.push({ ref: "visit:" + v.id, type: "visit", date: v.visit_date, title: `Visit — ${v.doctor_name || ""} ${v.specialty ? "(" + v.specialty + ")" : ""}`, details: { status: v.status, reason: v.reason, points: rec.visitPoints.filter((x) => x.visit_id === v.id).map((x) => ({ point: x.chosen_text, status: x.status, doctor_answer: x.doctor_answer })), advice: rec.advice.filter((a) => a.visit_id === v.id).map((a) => `${a.advice_type}: ${a.text}`), follow_up: v.follow_up_date } });
  for (const r of rec.readings) R.push({ ref: "reading:" + r.reading_id, type: "reading", date: r.reading_date, title: `${r.parameter} ${r.value_text || r.value} ${r.unit || ""}`, details: { source: r.source, flag: r.flag, reference_range: r.reference_range } });
  for (const m of rec.medicationHistory) R.push({ ref: "med:" + m.med_event_id, type: "medicine_change", date: m.event_date, title: `${m.medicine_name} ${m.event}${m.dose_before || m.dose_after ? ` (${m.dose_before || "—"} → ${m.dose_after || "—"})` : ""}`, details: { doctor: m.doctor_name } });
  for (const cd of rec.conditions) R.push({ ref: "cond:" + cd.condition_id, type: "condition", date: cd.diagnosed_on, title: cd.name, details: { parameters: cd.parameters, targets: cd.target_ranges } });
  return R.sort((a, b) => String(b.date).localeCompare(a.date));
}
function timeWindow(q) {
  const t = q.toLowerCase(), d = new Date();
  const iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  const back = (n) => { const x = new Date(d); x.setDate(x.getDate() - n); return iso(x); };
  if (/yesterday/.test(t)) return [back(1), back(1)];
  if (/last week|past week|this week/.test(t)) return [back(8), iso(d)];
  if (/last month|past month/.test(t)) return [back(35), iso(d)];
  const m = t.match(/\b(\d{1,2})\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/);
  if (m && /around|on|near/.test(t)) {
    const month = "janfebmaraprmayjunjulaugsepoctnovdec".indexOf(m[2]) / 3;
    let y = d.getFullYear(); const c = new Date(y, month, +m[1]); if (c > d) c.setFullYear(y - 1);
    const a = new Date(c); a.setDate(a.getDate() - 3); const b = new Date(c); b.setDate(b.getDate() + 3);
    return [iso(a), iso(b)];
  }
  return null;
}
app.post("/api/ask", async (req, res) => {
  const c = ctx(req); requireDrive(c);
  const q = String(req.body?.question || "").trim();
  if (!q) throw err(400, "Ask a question first.");
  let p = req.body?.member_id ? memberOf(c, req.body.member_id) : null;
  if (!p) {
    const t = q.toLowerCase();
    const hits = c.accessible.filter((m) => t.includes(m.display_name.toLowerCase()) || (!["Self", "Other"].includes(m.relation) && new RegExp(`\\b${m.relation.toLowerCase()}('?s)?\\b`).test(t)));
    if (hits.length === 1) p = hits[0];
    else if (/\b(my|me|i)\b/.test(t)) p = c.accessible.find((m) => m.relation === "Self") || null;
  }
  if (!p) return res.json({ need_member: true, members: c.accessible.map((m) => ({ id: m.id, name: m.display_name })) });
  const rec = S.readRecord(c.family, p);
  let records = buildRecords(rec);
  const w = timeWindow(q);
  if (w) records = records.filter((r) => r.date && r.date >= w[0] && r.date <= w[1]);
  records = records.slice(0, 200);
  let out;
  if (!records.length) out = { found: false, answer_text: `I couldn't find records for ${p.display_name}${w ? ` between ${L.fmtDate(w[0])} and ${L.fmtDate(w[1])}` : ""}.`, source_refs: [] };
  else out = await AI.ask({ question: q, memberName: p.display_name, today: L.today(), records });
  const sources = (out.source_refs || []).map((ref) => records.find((r) => r.ref === ref)).filter(Boolean).map((r) => ({ ref: r.ref, type: r.type, date: r.date, title: r.title }));
  act(c, p.id, "ASK");
  res.json({ member: { id: p.id, name: p.display_name }, found: out.found && sources.length > 0 ? true : !!out.found, answer: out.answer_text, sources, ai: AI.aiEnabled() });
});

// ------------------------------------------------------------------ Doctor View, brief, sharing
app.get("/api/members/:id/doctor-view", (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  const rec = S.readRecord(c.family, p);
  const dv = L.doctorView(p.display_name, rec);
  const shares = rec.shares.filter((s) => s.kind === "brief").sort((a, b) => String(b.created_at).localeCompare(a.created_at));
  res.json({ view: dv, speech: L.briefText(dv), share: shares[0] || null });
});

function shareUrl(req, token, kind) { return `${(process.env.APP_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "")}/${kind === "card" ? "card" : "brief"}/${token}`; }

app.post("/api/members/:id/share/:kind/:action", async (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  const kind = req.params.kind === "card" ? "card" : "brief";
  const action = req.params.action;
  let share;
  if (action === "generate") {
    const rec = S.readRecord(c.family, p);
    if (kind === "card" && !rec.profile.emergency_card_enabled) throw err(400, "Turn on the Emergency Card for this member first.");
    const html = kind === "brief" ? L.briefHtml(L.doctorView(p.display_name, rec), S.now()) : L.cardHtml(L.emergencyView(p.display_name, rec));
    const rel = S.saveFile(c.family, p, "Summaries", `${L.today()}_${kind === "brief" ? "Doctor-Brief" : "Emergency-Card"}.html`, Buffer.from(html));
    share = { share_id: S.id("sh_"), kind, file: rel, token: crypto.randomBytes(18).toString("base64url"), status: "Generated", created_at: S.now(), created_by: c.user.id, shared_at: null, revoked_at: null };
    S.mutateRecord(c.family, p, (r) => r.shares.push(share));
    // DB keeps only the pointer needed to serve the link (no content).
    S.mutateDb((d) => d.shares.push({ token: share.token, family_id: c.family.id, member_profile_id: p.id, share_id: share.share_id, kind, status: "Generated", created_at: share.created_at }));
    act(c, p.id, kind === "brief" ? "BRIEF_GENERATED" : "EMERGENCY_CARD_GENERATED");
  } else if (action === "share" || action === "revoke") {
    const sid = req.body?.share_id;
    share = S.mutateRecord(c.family, p, (r) => {
      const s = r.shares.find((x) => x.share_id === sid && x.kind === kind);
      if (!s) throw err(404, "Generate it first.");
      if (action === "revoke" && !c.isAdmin && s.created_by !== c.user.id) throw err(403, "You can only revoke links you shared.");
      if (action === "share") { if (s.status === "Revoked") throw err(400, "This link was revoked. Generate a new one."); s.status = "Shared"; s.shared_at = S.now(); }
      else { s.status = "Revoked"; s.revoked_at = S.now(); }
      return { ...s };
    });
    S.mutateDb((d) => { const x = d.shares.find((y) => y.token === share.token); if (x) x.status = share.status; });
    act(c, p.id, action === "share" ? (kind === "brief" ? "BRIEF_SHARED" : "EMERGENCY_CARD_SHARED") : (kind === "brief" ? "BRIEF_REVOKED" : "EMERGENCY_CARD_REVOKED"));
  } else throw err(404, "Unknown action.");
  const url = shareUrl(req, share.token, kind);
  const qr = share.status === "Shared" ? await QRCode.toString(url, { type: "svg", margin: 1 }) : null;
  res.json({ share, url: share.status === "Shared" ? url : null, qr });
});

// Public read-only link for the doctor (no login). Works while status is Shared.
for (const kind of ["brief", "card"]) {
  app.get(`/${kind}/:token`, (req, res) => {
    const d = S.db();
    const s = d.shares.find((x) => x.token === req.params.token && x.kind === kind);
    const gone = () => res.status(410).send(`<!DOCTYPE html><meta name="viewport" content="width=device-width"><body style="font:20px system-ui;padding:30px">This link is no longer available.</body>`);
    if (!s || s.status !== "Shared") return gone();
    const fam = d.families.find((f) => f.id === s.family_id), prof = d.profiles.find((x) => x.id === s.member_profile_id);
    if (!fam?.drive_connected || !prof) return gone();
    const rec = S.readRecord(fam, prof);
    const row = rec.shares.find((x) => x.share_id === s.share_id);
    if (!row || row.status !== "Shared") return gone();
    const maxDays = platformSettings(d).share_expiry_days; // owner setting: links expire after N days
    if (maxDays && Date.parse(row.shared_at || row.created_at) < Date.now() - maxDays * 864e5) return gone();
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Robots-Tag", "noindex");
    res.sendFile(S.filePath(fam, prof, row.file));
  });
}

// ------------------------------------------------------------------ Emergency
app.get("/api/members/:id/emergency", (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  const rec = S.readRecord(c.family, p);
  const e = L.emergencyView(p.display_name, rec);
  act(c, p.id, "EMERGENCY_VIEW_OPENED");
  const card = rec.shares.filter((s) => s.kind === "card").sort((a, b) => String(b.created_at).localeCompare(a.created_at))[0] || null;
  res.json({ view: e, speech: L.emergencyText(e), card_enabled: !!rec.profile.emergency_card_enabled, card });
});
app.post("/api/members/:id/emergency-card-optin", (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  S.mutateRecord(c.family, p, (r) => { r.profile.emergency_card_enabled = !!req.body?.enabled; r.profile.updated_at = S.now(); });
  res.json({ ok: true });
});

// Send documents (FR-INS-06): returns the pre-selected files and a ready message.
app.get("/api/members/:id/send-docs", (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  const rec = S.readRecord(c.family, p);
  const ins = rec.insurance.find((i) => !i.valid_to || i.valid_to >= L.today()) || rec.insurance[0];
  const files = [];
  for (const i of rec.insurance) {
    for (const f of i.card_file_ids || []) files.push({ path: f, label: `Insurance card — ${i.insurer || ""}`, type: "Insurance card", selected: i === ins });
    for (const f of i.policy_file_ids || []) files.push({ path: f, label: `Policy — ${i.insurer || ""}`, type: "Policy", selected: i === ins });
  }
  for (const d of rec.idDocuments) for (const f of d.files) files.push({ path: f, label: `${d.id_type}${d.masked === "yes" ? " (masked)" : ""}`, type: d.id_type, selected: true });
  const subject = `Cashless request documents — ${p.display_name}${ins?.policy_number ? ` — Policy ${ins.policy_number}` : ""}`;
  const body = `Dear Sir/Madam,\n\nPlease find attached the documents for cashless treatment.\n\nPatient: ${p.display_name}\nInsurer: ${ins?.insurer || "-"}\nPolicy number: ${ins?.policy_number || "-"}\nCard / member ID: ${ins?.card_member_id || "-"}\nTPA: ${ins?.tpa_name || "-"}\n\nRegards`;
  const checklist = [
    ["Insurance card", rec.insurance.some((i) => (i.card_file_ids || []).length)],
    ["Policy", rec.insurance.some((i) => (i.policy_file_ids || []).length)],
    ["Aadhaar", rec.idDocuments.some((d) => d.id_type === "Aadhaar")],
    ["PAN", rec.idDocuments.some((d) => d.id_type === "PAN")],
  ];
  res.json({ files, subject, body, checklist, insurance: rec.insurance });
});
app.post("/api/members/:id/docs-shared", (req, res) => {
  const c = ctx(req);
  const p = memberOf(c, req.params.id);
  act(c, p.id, req.body?.method === "email" ? "DOCS_EMAIL_PREPARED" : "DOCS_SHARED", { doc_types: (req.body?.types || []).map(String).slice(0, 10) });
  res.json({ ok: true });
});

// ------------------------------------------------------------------ Visits (FR-VIS)
app.post("/api/members/:id/visits", (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  const b = req.body || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.visit_date || "")) throw err(400, "Pick the visit date.");
  const v = S.mutateRecord(c.family, p, (rec) => {
    const visit = { id: S.id("v_"), episode_id: b.episode_id || null, visit_date: b.visit_date, doctor_name: b.doctor_name || "", specialty: b.specialty || "", reason: b.reason || "", status: "Planned", follow_up_date: null, completed_at: null, created_at: S.now() };
    rec.visits.push(visit);
    // Unscheduled points join the next planned visit (FR-VIS-04).
    const loose = rec.visitPoints.filter((x) => !x.visit_id && x.status === "Open");
    for (const pt of loose) pt.visit_id = visit.id;
    if (loose.length) visit.status = "Prepared";
    return visit;
  });
  act(c, p.id, "VISIT_CREATED");
  res.json(v);
});
app.post("/api/members/:id/points", (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  const b = req.body || {};
  if (!String(b.original_text || "").trim()) throw err(400, "Add the point first.");
  const pt = S.mutateRecord(c.family, p, (rec) => {
    const visit = b.visit_id ? rec.visits.find((v) => v.id === b.visit_id && ["Planned", "Prepared"].includes(v.status)) : null;
    if (b.visit_id && !visit) throw err(400, "That visit is no longer open.");
    const point = { point_id: S.id("pt_"), visit_id: visit?.id || null, noted_at: S.now(), original_text: b.original_text, refined_text: b.refined_text || null, chosen_text: b.chosen_text || b.original_text, status: "Open", doctor_answer: null, answered_at: null };
    rec.visitPoints.push(point);
    if (visit && visit.status === "Planned") visit.status = "Prepared";
    return point;
  });
  act(c, p.id, "POINT_ADDED");
  res.json(pt);
});
app.put("/api/members/:id/points/:pid", (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  const b = req.body || {};
  const pt = S.mutateRecord(c.family, p, (rec) => {
    const x = rec.visitPoints.find((q) => q.point_id === req.params.pid);
    if (!x) throw err(404, "Point not found.");
    if (b.chosen_text) x.chosen_text = b.chosen_text;
    if (b.status && ["Open", "Asked", "Answered"].includes(b.status)) x.status = b.status;
    if (b.doctor_answer !== undefined) { x.doctor_answer = b.doctor_answer || null; if (b.doctor_answer) { x.status = "Answered"; x.answered_at = S.now(); } }
    return x;
  });
  res.json(pt);
});
app.post("/api/members/:id/points/merge", (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  const { point_ids, text } = req.body || {};
  if (!Array.isArray(point_ids) || point_ids.length < 2 || !text) throw err(400, "Pick at least two points and the merged wording.");
  const pt = S.mutateRecord(c.family, p, (rec) => {
    const pts = rec.visitPoints.filter((x) => point_ids.includes(x.point_id) && x.status === "Open");
    if (pts.length < 2) throw err(400, "Those points can't be merged.");
    const keep = pts[0];
    keep.original_text = pts.map((x) => x.original_text).join(" / ");
    keep.chosen_text = text;
    rec.visitPoints = rec.visitPoints.filter((x) => !pts.slice(1).includes(x));
    return keep;
  });
  res.json(pt);
});
app.post("/api/members/:id/visits/:vid/advice/parse", async (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  const rec = S.readRecord(c.family, p);
  const v = rec.visits.find((x) => x.id === req.params.vid);
  if (!v) throw err(404, "Visit not found.");
  const text = String(req.body?.text || "").trim();
  if (!text) throw err(400, "Record or type what the doctor said.");
  const points = rec.visitPoints.filter((x) => x.visit_id === v.id && x.status !== "Carried forward").map((x) => ({ id: x.point_id, text: x.chosen_text }));
  const out = await AI.adviceCapture({ text, points: points.map((x) => ({ point_id: x.id, id: x.id, text: x.text })), visitDate: v.visit_date });
  out.point_answers = (out.point_answers || []).filter((a) => points.some((x) => x.id === a.point_id));
  res.json({ ...out, points, ai: AI.aiEnabled() });
});
app.post("/api/members/:id/visits/:vid/advice/confirm", (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  const a = req.body || {};
  S.mutateRecord(c.family, p, (rec) => {
    const v = rec.visits.find((x) => x.id === req.params.vid);
    if (!v) throw err(404, "Visit not found.");
    const add = (type, text) => text && rec.advice.push({ advice_id: S.id("ad_"), visit_id: v.id, episode_id: v.episode_id, advice_type: type, text: String(text), recorded_at: S.now() });
    for (const pa of a.point_answers || []) {
      const pt = rec.visitPoints.find((x) => x.point_id === pa.point_id && x.visit_id === v.id);
      if (pt && pa.answer) { pt.doctor_answer = pa.answer; pt.status = "Answered"; pt.answered_at = S.now(); }
    }
    (a.diet?.eat || []).forEach((x) => add("diet_eat", x));
    (a.diet?.avoid || []).forEach((x) => add("diet_avoid", x));
    (a.medicines || []).forEach((m) => add("medicine", L.fmtMed(m) + (m.duration ? ` for ${String(m.duration).replace(/^for\s+/i, "")}` : "")));
    (a.care_advice || []).forEach((x) => add("care", x));
    (a.watch_for || []).forEach((x) => add("watch_for", x));
    (a.general_advice || []).forEach((x) => add("general", x));
    if (a.follow_up_date) v.follow_up_date = a.follow_up_date;
    v.advice_original_text = a.original_text || "";
  });
  act(c, p.id, "ADVICE_RECORDED");
  res.json({ ok: true });
});
app.post("/api/members/:id/visits/:vid/complete", async (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  const carry = req.body?.carry_forward_ids || [];
  let epToMove = null, doctor = "";
  S.mutateRecord(c.family, p, (rec) => {
    const v = rec.visits.find((x) => x.id === req.params.vid);
    if (!v) throw err(404, "Visit not found.");
    if (!["Planned", "Prepared"].includes(v.status)) throw err(400, "This visit is already closed.");
    v.status = "Completed"; v.completed_at = S.now(); doctor = v.doctor_name;
    for (const pt of rec.visitPoints.filter((x) => x.visit_id === v.id && x.status === "Open")) {
      if (carry.includes(pt.point_id)) { pt.status = "Carried forward"; rec.visitPoints.push({ ...pt, point_id: S.id("pt_"), visit_id: nextOpenVisit(rec, v.id), status: "Open", carried_from: pt.point_id }); }
    }
    if (v.episode_id) {
      const ep = rec.episodes.find((e) => e.id === v.episode_id);
      if (ep) { ep.doctor_name ||= v.doctor_name; ep.doctor_visit_date = v.visit_date; if (["Active", "Monitoring"].includes(ep.status)) epToMove = ep.id; }
    }
  });
  if (epToMove) await setEpisodeStatus(c, p, epToMove, "Doctor Consulted", { doctor_name: doctor });
  act(c, p.id, "VISIT_COMPLETED");
  res.json({ ok: true, episode_moved: !!epToMove, review_medicines: true });
});
app.post("/api/members/:id/visits/:vid/cancel", (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  S.mutateRecord(c.family, p, (rec) => {
    const v = rec.visits.find((x) => x.id === req.params.vid);
    if (!v || !["Planned", "Prepared"].includes(v.status)) throw err(400, "This visit can't be cancelled.");
    v.status = "Cancelled";
    const next = nextOpenVisit(rec, v.id);
    for (const pt of rec.visitPoints.filter((x) => x.visit_id === v.id && x.status === "Open")) pt.visit_id = next; // to next visit, or unscheduled
  });
  res.json({ ok: true });
});
function nextOpenVisit(rec, excludeId) {
  return rec.visits.filter((v) => v.id !== excludeId && ["Planned", "Prepared"].includes(v.status)).sort((a, b) => a.visit_date.localeCompare(b.visit_date))[0]?.id || null;
}

// ------------------------------------------------------------------ Conditions & readings (FR-CHR)
app.post("/api/members/:id/conditions", (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  const b = req.body || {};
  const name = String(b.name || "").trim();
  if (!name) throw err(400, "Name the condition.");
  const cond = S.mutateRecord(c.family, p, (rec) => {
    const existing = rec.conditions.find((x) => x.name.toLowerCase() === name.toLowerCase());
    const row = existing || { condition_id: S.id("c_"), name, diagnosed_on: b.diagnosed_on || null, notes: "" };
    row.parameters = L.asList(b.parameters?.length ? b.parameters : L.DEFAULT_PARAMS[name] || []);
    row.target_ranges = b.target_ranges || row.target_ranges || {};
    if (b.diagnosed_on) row.diagnosed_on = b.diagnosed_on;
    if (!existing) rec.conditions.push(row);
    if (!L.asList(rec.profile.long_term_conditions).some((x) => x.toLowerCase() === name.toLowerCase())) rec.profile.long_term_conditions = [...L.asList(rec.profile.long_term_conditions), name].join(", ");
    return row;
  });
  res.json(cond);
});
app.post("/api/members/:id/readings", (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  const b = req.body || {};
  if (!b.parameter || b.value === undefined || b.value === "") throw err(400, "Enter the reading.");
  const bp = String(b.value).match(/(\d{2,3})\s*\/\s*(\d{2,3})/);
  const r = S.mutateRecord(c.family, p, (rec) => {
    const row = { reading_id: S.id("r_"), parameter: b.parameter, value: bp ? +bp[1] : parseFloat(b.value), value_text: String(b.value), unit: b.unit || (bp ? "mmHg" : ""), reading_date: b.reading_date || L.today(), source: b.source === "doctor" ? "doctor" : "log", source_ref: null, condition_id: b.condition_id || null };
    rec.readings.push(row); return row;
  });
  res.json(r);
});

// ------------------------------------------------------------------ Family & Access (admin)
app.get("/api/access", (req, res) => {
  const c = ctx(req); requireAdmin(c);
  const d = c.d;
  const profiles = d.profiles.filter((p) => p.family_id === c.family.id);
  res.json({
    profiles: profiles.map((p) => ({ id: p.id, name: p.display_name, relation: p.relation, archived: !!p.is_archived, email: p.email || "", email_state: emailState(d, c.family.id, p) })),
    email_sending: Mailer.configured(),
    users: d.memberships.filter((m) => m.family_id === c.family.id).map((m) => ({
      membership_id: m.id, email: m.email, name: d.users.find((u) => u.id === m.user_id)?.name || "", role: m.role, status: m.status,
      profile_ids: m.role === "family_admin" || m.access_all ? profiles.map((p) => p.id) : d.access.filter((a) => a.membership_id === m.id).map((a) => a.member_profile_id),
    })),
  });
});
app.post("/api/invite", async (req, res) => {
  const c = ctx(req); requireAdmin(c);
  const em = String(req.body?.email || "").trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(em)) throw err(400, "Enter a valid email.");
  const ids = (req.body?.profile_ids || []).filter((x) => c.d.profiles.some((p) => p.id === x && p.family_id === c.family.id));
  const all = coversFamily(c, ids);
  if (em === c.user.email) throw err(400, "That's your own email.");
  let mid;
  S.mutateDb((d) => {
    if (d.memberships.some((m) => m.email === em && m.family_id === c.family.id && m.status !== "removed")) throw err(409, "This person is already invited or in your family.");
    const u = d.users.find((x) => x.email === em);
    const m = { id: S.id("ms_"), family_id: c.family.id, user_id: u?.id || null, email: em, role: "family_member", status: "invited", linked_member_profile_id: null, access_all: all };
    d.memberships.push(m); mid = m.id;
    for (const pid of ids) d.access.push({ id: S.id("pa_"), membership_id: m.id, member_profile_id: pid });
    if (u && !d.memberships.some((x) => x.user_id === u.id && x.status === "active")) { m.status = "active"; u.current_membership_id = m.id; }
  });
  act(c, null, "ACCESS_CHANGED");
  const inv = await sendInvite(req, c, mid, req.body?.send_email !== false, "");
  res.json({ ok: true, ...inv, note: inv.emailed ? "Invite emailed. You can also copy the link." : "Invite created. Copy the link and send it to them." });
});

// ---- Invites: an email and/or a link to copy (WhatsApp etc.). The link opens a sign-up (or log-in) page for that email. ----
const INVITE_DAYS = 30;
async function sendInvite(req, c, membershipId, sendEmail, memberName) {
  let token, em, m;
  S.mutateDb((d) => {
    m = d.memberships.find((x) => x.id === membershipId && x.family_id === c.family.id);
    em = m.email;
    let inv = d.invites.find((i) => i.membership_id === m.id && i.status === "pending" && Date.parse(i.expires_at) > Date.now());
    if (!inv) { inv = { id: S.id("inv_"), token: crypto.randomBytes(18).toString("base64url"), membership_id: m.id, family_id: c.family.id, email: em, invited_by: c.user.id, status: "pending", created_at: S.now(), expires_at: new Date(Date.now() + INVITE_DAYS * 864e5).toISOString() }; d.invites.push(inv); }
    token = inv.token;
  });
  const link = `${appBase(req)}/#invite/${token}`;
  let emailed = false, email_error = null;
  if (sendEmail) {
    const t = platformSettings().email_templates.invite;
    const fill = (x) => x.replaceAll("{user_name}", memberName || em).replaceAll("{admin_name}", c.user.name).replaceAll("{family_name}", c.family.name).replaceAll("{app_url}", appBase(req)).replaceAll("{invite_link}", link);
    const body = fill(t.body) + (t.body.includes("{invite_link}") ? "" : `\n\nJoin here: ${link}`);
    const r = await Mailer.send({ to: em, subject: fill(t.subject), text: body });
    emailed = r.sent; email_error = r.sent ? null : r.reason;
    S.mutateDb((d) => { const i = d.invites.find((x) => x.token === token); if (i && r.sent) i.emailed_at = S.now(); });
  }
  act(c, null, emailed ? "INVITE_EMAILED" : "INVITE_LINK_CREATED");
  return { link, emailed, email_error, email: em };
}
// Invite (or re-invite) the person linked to a family member's email.
app.post("/api/members/:id/invite", async (req, res) => {
  const c = ctx(req); requireAdmin(c);
  const p = memberOf(c, req.params.id);
  const m = p.email && c.d.memberships.find((x) => x.family_id === c.family.id && x.email === p.email && x.status !== "removed");
  if (!m) throw err(400, "Add an email address for this member first.");
  if (m.status === "active") throw err(409, "They have already joined your family.");
  res.json(await sendInvite(req, c, m.id, req.body?.send_email !== false, p.display_name));
});
app.post("/api/access/:mid/invite", async (req, res) => {
  const c = ctx(req); requireAdmin(c);
  const m = c.d.memberships.find((x) => x.id === req.params.mid && x.family_id === c.family.id);
  if (!m || m.status !== "invited") throw err(400, "There is no open invitation for this person.");
  res.json(await sendInvite(req, c, m.id, req.body?.send_email !== false, ""));
});
// Public: what an invite link is for (needs the secret token). Used by the invite page.
app.get("/api/invite/:token", (req, res) => {
  const d = S.db();
  const inv = d.invites.find((i) => i.token === req.params.token);
  if (!inv || inv.status !== "pending" || Date.parse(inv.expires_at) < Date.now()) throw err(410, "This invite link is no longer valid. Ask for a new one.");
  const m = d.memberships.find((x) => x.id === inv.membership_id);
  if (!m || m.status === "removed") throw err(410, "This invite link is no longer valid. Ask for a new one.");
  const f = d.families.find((x) => x.id === inv.family_id);
  res.json({ email: inv.email, family_name: f?.name || "a family", from: d.users.find((u) => u.id === inv.invited_by)?.name || "", registered: d.users.some((u) => u.email === inv.email), joined: m.status === "active" });
});
// A registered person who already has their own family accepts or declines an invitation.
app.post("/api/invitations/:mid/:action", (req, res) => {
  const c = ctx(req, { needFamily: false });
  S.mutateDb((d) => {
    const m = d.memberships.find((x) => x.id === req.params.mid && x.status === "invited" && x.email === c.user.email);
    if (!m) throw err(404, "That invitation is no longer open.");
    const u = d.users.find((x) => x.id === c.user.id);
    if (req.params.action === "accept") { m.status = "active"; m.user_id = u.id; u.current_membership_id = m.id; for (const i of d.invites) if (i.membership_id === m.id) i.status = "accepted"; }
    else if (req.params.action === "decline") { m.status = "removed"; for (const i of d.invites) if (i.membership_id === m.id) i.status = "revoked"; }
    else throw err(404, "Unknown action.");
  });
  res.json({ ok: true });
});
app.post("/api/switch-family", (req, res) => {
  const c = ctx(req, { needFamily: false });
  if (!c.actives.some((m) => m.id === req.body?.membership_id)) throw err(404, "Family not found.");
  S.mutateDb((d) => { d.users.find((u) => u.id === c.user.id).current_membership_id = req.body.membership_id; });
  res.json({ ok: true });
});
// Where this person's uploaded documents are saved: "family" (the Family Admin's Drive) or "own" (their own Google Drive).
// Only new files follow the choice; files already saved stay where they are and remain visible to everyone with access.
app.post("/api/storage", (req, res) => {
  const c = ctx(req);
  if (c.isAdmin) throw err(400, "You're the Family Admin: the family's Drive is your Drive.");
  const pref = req.body?.pref === "own" ? "own" : "family";
  if (pref === "own" && !S.storeOfUser(c.d, c.user.id)?.google_drive) throw err(409, "Connect your Google Drive first.");
  S.mutateDb((d) => { d.users.find((u) => u.id === c.user.id).storage_pref = pref; });
  act(c, null, pref === "own" ? "STORAGE_OWN" : "STORAGE_FAMILY");
  res.json({ ok: true });
});
app.put("/api/access/:mid", (req, res) => {
  const c = ctx(req); requireAdmin(c);
  const ids = (req.body?.profile_ids || []).filter((x) => c.d.profiles.some((p) => p.id === x && p.family_id === c.family.id));
  S.mutateDb((d) => {
    const m = d.memberships.find((x) => x.id === req.params.mid && x.family_id === c.family.id);
    if (!m || m.role === "family_admin") throw err(400, "Can't change this user's access.");
    if (req.body?.remove) {
      m.status = "removed"; d.access = d.access.filter((a) => a.membership_id !== m.id);
      for (const i of d.invites) if (i.membership_id === m.id) i.status = "revoked";
      return;
    }
    m.access_all = coversFamily(c, ids); // every profile ticked = everyone, including members added later
    d.access = d.access.filter((a) => a.membership_id !== m.id);
    for (const pid of ids) d.access.push({ id: S.id("pa_"), membership_id: m.id, member_profile_id: pid });
  });
  act(c, null, "ACCESS_CHANGED");
  res.json({ ok: true });
});
app.get("/api/activity", (req, res) => {
  const c = ctx(req); requireAdmin(c);
  const d = c.d;
  res.json(d.activity.filter((a) => a.family_id === c.family.id).slice(-300).reverse().map((a) => ({
    ...a, user: d.users.find((u) => u.id === a.user_id)?.name || "", member: d.profiles.find((p) => p.id === a.member_profile_id)?.display_name || "",
  })));
});


// ------------------------------------------------------------------ Google: sign in, Drive, Gmail
const back = (res, hash, msg) => res.redirect(`/#${hash}${msg ? "?msg=" + encodeURIComponent(msg) : ""}`);
app.get("/api/google/start", (req, res) => {
  const purpose = ["login", "drive", "gmail", "owndrive"].includes(req.query.purpose) ? req.query.purpose : "login";
  if (purpose === "login" && !platformSettings().login_google) return back(res, "login", "Google sign-in is turned off.");
  let userId = null;
  if (purpose !== "login" && !sessions.get(cookie(req, "sk") || "")) return back(res, "login", "Please log in first.");
  if (purpose !== "login") {
    const c = ctx(req, { needFamily: purpose === "drive" || purpose === "owndrive" });
    if (purpose === "drive") requireAdmin(c);
    if (purpose === "owndrive" && c.isAdmin) return back(res, "settings", "You're the Family Admin: the family's Drive is your Drive.");
    userId = c.user.id;
  }
  try { res.redirect(G.authUrl(req, purpose, userId)); }
  catch (e) { back(res, purpose === "login" ? "login" : "settings", e.message); }
});
app.get("/api/config", (req, res) => res.json({ google_configured: G.configured(), ai: AI.aiEnabled(), public_demo: PUBLIC_DEMO }));
app.get("/api/google/callback", async (req, res) => {
  const st = G.takeState(String(req.query.state || ""));
  if (!st) return back(res, "login", "That Google sign-in link expired. Please try again.");
  if (req.query.error) return back(res, st.purpose === "login" ? "login" : "settings", req.query.error === "access_denied" ? "Google access wasn't granted." : "Google sign-in failed.");
  try {
    const { tokens, claims, scopes } = await G.exchangeCode(req, String(req.query.code || ""));
    if (st.purpose === "login") {
      if (!claims.sub || !claims.email) throw err(400, "Google didn't share an email address.");
      const email = String(claims.email).toLowerCase();
      const user = S.mutateDb((d) => {
        let u = d.users.find((x) => x.google_sub === claims.sub) || (claims.email_verified ? d.users.find((x) => x.email === email) : null);
        const isNew = !u;
        if (!u) { u = { id: S.id("u_"), email, name: claims.name || email.split("@")[0], salt: null, pass_hash: null, created_at: S.now() }; d.users.push(u); }
        u.google_sub = claims.sub; u.google_email = email; u.last_login_at = S.now();
        if (!claimInvites(d, u) && isNew && platformSettings().signup_mode === "approval") u.pending = true;
        return { ...u };
      });
      if (user.deactivated) { plog("auth", "LOGIN_FAILED", { user: email, reason: "deactivated", method: "google" }); return back(res, "login", "This account has been deactivated. Contact SehatKatha support."); }
      if (user.pending) { plog("auth", "LOGIN_FAILED", { user: email, reason: "pending", method: "google" }); return back(res, "login", "Thanks for signing up. Your account is waiting for approval by the SehatKatha team."); }
      plog("auth", isPlatformAdmin(user) ? "ADMIN_LOGIN" : "LOGIN", { user: email, method: "google" });
      startSession(res, user.id);
      return back(res, "home");
    }
    const uid = sessions.get(cookie(req, "sk") || "");
    if (!uid || uid !== st.userId) return back(res, "login", "Please log in again, then reconnect Google.");
    if (!tokens.refresh_token) throw err(400, "Google didn't return long-term access. Remove SehatKatha from your Google account's third-party access and try again.");
    if (st.purpose === "gmail") {
      if (!scopes.includes(G.SCOPES.gmail[2])) throw err(400, "Gmail permission wasn't granted — tick the Gmail box on Google's screen.");
      S.mutateDb((d) => { d.users.find((u) => u.id === uid).gmail = { refresh_token: tokens.refresh_token, email: claims.email || "", connected_at: S.now() }; });
      const c = ctx(req, { needFamily: false }); if (c.family) act(c, null, "GMAIL_CONNECTED");
      return back(res, "settings", "Gmail connected ✓");
    }
    if (st.purpose === "owndrive") {
      if (!scopes.includes(G.SCOPES.drive[2])) throw err(400, "Drive permission wasn't granted — tick the Drive box on Google's screen.");
      const c = ctx(req);
      let store = S.storeOfUser(c.d, uid);
      const gd = { refresh_token: tokens.refresh_token, email: claims.email || "", connected_at: S.now() };
      if (store) { G.forgetDrive(store.id); S.mutateDb((d) => { S.storeById(d, store.id).google_drive = gd; }); }
      else S.mutateDb((d) => { d.drive_stores.push({ id: S.id("us_"), user_id: uid, root_name: "SehatKatha Documents", drive_mode: "google", drive_connected: true, google_drive: gd, drive_root: null, created_at: S.now() }); });
      store = S.storeOfUser(S.db(), uid);
      const r = S.connectDrive(store, "google");
      S.mutateDb((d) => { const x = S.storeById(d, store.id); x.drive_root = r.root; x.drive_connected = true; d.users.find((u) => u.id === uid).storage_pref = "own"; });
      await G.fullSync(store.id);
      act(c, null, "OWN_DRIVE_CONNECTED");
      const s2 = G.status.get(store.id);
      return back(res, "settings", s2?.state === "error" ? `Drive connected, but the first sync had a problem: ${s2.last_error}` : "Your Google Drive is connected. New documents you upload will be saved there ✓");
    }
    // Drive
    if (!scopes.includes(G.SCOPES.drive[2])) throw err(400, "Drive permission wasn't granted — tick the Drive box on Google's screen.");
    const c = ctx(req); requireAdmin(c);
    const old = c.family.drive_root;
    S.mutateDb((d) => { const f = d.families.find((x) => x.id === c.family.id); f.google_drive = { refresh_token: tokens.refresh_token, email: claims.email || "", connected_at: S.now() }; });
    const r = S.connectDrive(c.family, "google");
    // Carry over records kept in a local folder until now, so they are uploaded to Drive.
    if (old && old !== r.root && fs.existsSync(old)) {
      // An old shared folder also holds other families' members: carry over only this family's folders.
      const shared = S.db().families.some((f) => f.id !== c.family.id && f.drive_root === old);
      const subs = shared ? S.db().profiles.filter((p) => p.family_id === c.family.id).map((p) => p.folder) : [""];
      for (const sub of subs) if (fs.existsSync(path.join(old, sub))) fs.cpSync(path.join(old, sub), path.join(r.root, sub), { recursive: true, force: false, preserveTimestamps: true });
    }
    S.mutateDb((d) => { const f = d.families.find((x) => x.id === c.family.id); Object.assign(f, { drive_root: r.root, drive_connected: true, drive_mode: "google" }); });
    await G.fullSync(c.family.id); // pull existing Drive data first, so nothing on Drive is overwritten
    const famNow = S.db().families.find((x) => x.id === c.family.id);
    for (const p of S.db().profiles.filter((p) => p.family_id === famNow.id)) S.createMemberFolder(famNow, p, {});
    S.writeFamilyIndex(famNow);
    act(c, null, "DRIVE_CONNECTED");
    const s = G.status.get(c.family.id);
    return back(res, "settings", s?.state === "error" ? `Drive connected, but the first sync had a problem: ${s.last_error}` : "Google Drive connected ✓");
  } catch (e) {
    console.warn("Google callback:", e.message);
    return back(res, st.purpose === "login" ? "login" : "settings", e.message);
  }
});
app.post("/api/google/disconnect", async (req, res) => {
  const service = req.body?.service;
  if (service === "gmail") {
    const c = ctx(req, { needFamily: false });
    await G.revoke(c.user.gmail?.refresh_token);
    S.mutateDb((d) => { delete d.users.find((u) => u.id === c.user.id).gmail; });
    return res.json({ ok: true });
  }
  if (service === "owndrive") {
    const c = ctx(req);
    const st = S.storeOfUser(c.d, c.user.id);
    if (st?.google_drive) {
      await G.fullSync(st.id).catch(() => {});
      await G.revoke(st.google_drive.refresh_token);
      // The local working copy stays, so documents already saved there remain viewable in the app; no new files go there.
      S.mutateDb((d) => { delete S.storeById(d, st.id).google_drive; d.users.find((u) => u.id === c.user.id).storage_pref = "family"; });
      G.forgetDrive(st.id);
    }
    return res.json({ ok: true });
  }
  if (service === "drive") {
    const c = ctx(req); requireAdmin(c);
    await G.fullSync(c.family.id).catch(() => {}); // last push before letting go
    await G.revoke(c.family.google_drive?.refresh_token);
    S.mutateDb((d) => { const f = d.families.find((x) => x.id === c.family.id); delete f.google_drive; f.drive_connected = false; f.drive_mode = "local"; });
    G.forgetDrive(c.family.id);
    act(c, null, "DRIVE_DISCONNECTED");
    return res.json({ ok: true });
  }
  throw err(400, "Unknown service.");
});
app.post("/api/google/sync", async (req, res) => {
  const c = ctx(req); requireAdmin(c);
  if (!c.family.google_drive) throw err(400, "Google Drive isn't connected.");
  await G.fullSync(c.family.id);
  res.json({ ok: true, google: googleInfo(ctx(req)) });
});
// Send documents as a Gmail draft (FR-INS-06). The user reviews and presses Send in Gmail.
app.post("/api/members/:id/gmail-draft", async (req, res) => {
  const c = ctx(req); requireDrive(c);
  const p = memberOf(c, req.params.id);
  if (!c.user.gmail?.refresh_token) throw err(400, "Connect Gmail first (Settings → Gmail).");
  const b = req.body || {};
  const to = String(b.to || "").trim();
  if (to && !/^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(to)) throw err(400, "Check the email address.");
  const paths = (b.paths || []).map(String).slice(0, 10);
  const attachments = paths.map((rel) => { const full = S.resolveFile(c.d, c.family, p, rel); if (!fs.existsSync(full)) throw err(404, "A selected file is missing."); return { name: path.basename(full), mime: G.mimeOf(full), data: fs.readFileSync(full) }; });
  const size = attachments.reduce((n, a) => n + a.data.length, 0);
  if (size > 20 * 1024 * 1024) throw err(413, "These files are too large for one email (over 20 MB).");
  const r = await G.createDraft(c.user.gmail.refresh_token, { to, subject: String(b.subject || "Documents"), body: String(b.body || ""), attachments });
  act(c, p.id, "DOCS_GMAIL_DRAFT", { doc_types: (b.types || []).map(String).slice(0, 10) });
  res.json({ ok: true, ...r });
});

// ------------------------------------------------------------------ platform admin console, API tokens, REST API, MCP
mountAdmin(app, { sessions, saveSessions, cookie, err, port: PORT, host: HOST });

// ------------------------------------------------------------------ static + errors
const here = import.meta.dirname; // URL pathname breaks on Windows (/C:/...)
app.get(["/admin", "/admin/"], (req, res) => res.sendFile(path.join(here, "..", "public", "admin.html")));
app.use(express.static(path.join(here, "..", "public"), { index: "index.html" }));
app.use((e, req, res, next) => {
  const status = e.status || (e.type === "entity.too.large" ? 413 : e.code === "LIMIT_FILE_SIZE" ? 413 : 500);
  if (status >= 500) { console.error(e); plog("error", "SERVER_ERROR", { route: `${req.method} ${req.route?.path || req.path.replace(/\/(m|f|u|ms|ep|v|pt|sh|tok)_[\w-]+/g, "/:id")}`, status, kind: e.name || "Error" }); }
  res.status(status).json({ error: status >= 500 && !e.status ? "Something went wrong. Please try again." : e.message });
});

AI.initAI();
if (process.env.SEHATKATHA_SEED !== "0") { seedDemo(); ensureDemoOwner(); }
app.listen(PORT, HOST, () => {
  console.log(`SehatKatha running at http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}`);
  console.log(`Storage (your "Drive"): ${S.DRIVE_DIR}`);
  console.log(G.configured() ? "Google: sign-in, Drive and Gmail available" : "Google: not configured (set GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET to enable)");
  for (const f of G.allStores()) if (f.google_drive?.refresh_token) G.fullSync(f.id);
  console.log(AI.aiEnabled() ? `AI: on (${AI.MODEL})` : "AI: DEMO MODE (no ANTHROPIC_API_KEY) — rule-based fallbacks are used");
});

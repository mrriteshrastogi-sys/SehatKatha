// Storage layer.
// "Your data, your Drive": the app database (app.json) holds ONLY identity, roles,
// access, folder pointers and an activity log (action + time). All health content
// lives in per-member folders under the storage root, which can be a Google Drive
// for desktop folder so it syncs to the family's own Drive.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const DATA_DIR = path.resolve(process.env.SEHATKATHA_DATA_DIR || "./data");
export const DRIVE_DIR = path.resolve(process.env.SEHATKATHA_DRIVE_DIR || path.join(DATA_DIR, "drive"));
const APP_DB = path.join(DATA_DIR, "app.json");

export const SUBFOLDERS = ["Reports", "Prescriptions", "Other", "Insurance & IDs", "Summaries"];
export const TABS = [
  "episodes", "logs", "documents", "medicineExperiences", "visits", "visitPoints",
  "advice", "conditions", "readings", "medicationHistory", "insurance", "idDocuments", "shares",
];

export const id = (p = "") => p + crypto.randomBytes(6).toString("hex");
export const now = () => new Date().toISOString();

// Storage hooks: google.js pushes every change in a Drive-connected family's folder to Google Drive.
export const hooks = { onWrite: null, onRename: null };
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
  if (file !== APP_DB) hooks.onWrite?.(file);
}
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}

// ---------- App database (no health content) ----------
const EMPTY_DB = { users: [], families: [], memberships: [], profiles: [], access: [], activity: [], shares: [], invites: [], drive_stores: [] };
export function db() {
  const d = readJson(APP_DB, structuredClone(EMPTY_DB));
  d.invites ||= []; d.drive_stores ||= []; // older databases predate these tables
  return d;
}
export function saveDb(d) { writeJson(APP_DB, d); }
export function mutateDb(fn) { const d = db(); const r = fn(d); saveDb(d); return r; }

export function logActivity(familyId, userId, memberId, action, extra = {}) {
  // action type, member id, time — plus non-health metadata (e.g. document *types*) only.
  mutateDb((d) => d.activity.push({ id: id("a_"), family_id: familyId, user_id: userId, member_profile_id: memberId || null, action, ...extra, created_at: now() }));
}

// ---------- Passwords ----------
export function hashPassword(pw, salt = crypto.randomBytes(16).toString("hex")) {
  return { salt, hash: crypto.scryptSync(pw, salt, 64).toString("hex") };
}
export function checkPassword(pw, user) {
  const { hash } = hashPassword(pw, user.salt);
  return crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(user.pass_hash, "hex"));
}

// ---------- Drive (storage root) ----------
export function rootDir(family) { return family.drive_root; }
// mode "local": a folder on this computer (optionally a Google Drive for desktop folder).
// mode "google": Google Drive via the API; this local folder is only a working copy that syncs.
export function connectDrive(family, mode = "local") {
  // Each family gets its own local folder. One shared SehatKatha folder held member folders by name only,
  // so two families with an "Aarav" read and wrote the same record. A family reconnecting keeps its folder.
  const own = family.drive_mode !== "google" && family.drive_root;
  const root = mode === "google" ? path.join(DATA_DIR, "drive-cache", family.id, "SehatKatha")
    : own || path.join(DRIVE_DIR, "SehatKatha", `${safeFolderName(family.name || "Family")} (${family.id})`);
  const existed = fs.existsSync(root); // reuse if present (FR-ONB-05)
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(path.join(root, "Family Insurance"), { recursive: true });
  return { root, existed };
}
// ---------- Personal document storage ----------
// A family member may keep the documents they upload in their OWN Google Drive instead of the Family Admin's.
// Such a "drive store" looks like a tiny family (id, drive_root, google_drive) so the Drive sync code treats both alike.
// Paths of files kept there are stored as "@<storeId>/<folder>/<Subfolder>/<file>"; plain paths live in the family drive.
export const storeById = (d, sid) => d.drive_stores?.find((s) => s.id === sid) || null;
export const storeOfUser = (d, uid) => d.drive_stores?.find((s) => s.user_id === uid) || null;
export function storeFolderFor(storeId, profile) {
  // The member's folder name inside a personal store is fixed when first used, so renaming a profile never orphans files.
  const cur = db().profiles.find((p) => p.id === profile.id);
  if (cur?.store_folders?.[storeId]) return cur.store_folders[storeId];
  const folder = safeFolderName(profile.display_name);
  mutateDb((d) => { const p = d.profiles.find((x) => x.id === profile.id); if (p) (p.store_folders ||= {})[storeId] = folder; });
  return folder;
}
// Turns a stored file path into an absolute path, or null when it isn't one this family may read.
export function resolveFile(d, family, profile, rel) {
  rel = String(rel || "");
  if (!rel.startsWith("@")) return filePath(family, profile, rel);
  const [sid, folder, ...rest] = rel.slice(1).split("/");
  const store = storeById(d, sid);
  const owner = store && d.memberships.find((m) => m.user_id === store.user_id && m.family_id === family.id && m.status === "active");
  if (!owner || !store.drive_root || !folder || folder !== profile.store_folders?.[sid] || !rest.length) throw Object.assign(new Error("File not found in storage."), { status: 404 });
  const dir = path.resolve(store.drive_root, folder);
  const full = path.resolve(dir, rest.join("/"));
  if (!full.startsWith(dir + path.sep)) throw Object.assign(new Error("Bad path"), { status: 400 });
  return full;
}
export function safeFolderName(name) {
  return String(name).replace(/[\\/:*?"<>|]/g, "-").trim().slice(0, 60) || "Member";
}
export function memberDir(family, profile) { return path.join(family.drive_root, profile.folder); }

// Families created before per-family folders still share one; never let a profile adopt another family's member folder.
export function folderTakenElsewhere(family, folder, d = db()) {
  return d.profiles.some((p) => p.family_id !== family.id && p.folder === folder && d.families.find((f) => f.id === p.family_id)?.drive_root === family.drive_root);
}
export function createMemberFolder(family, profile, profileTab) {
  if (folderTakenElsewhere(family, profile.folder)) throw Object.assign(new Error("This name is already used in the shared storage folder. Add a surname or nickname to tell them apart."), { status: 409 });
  const dir = memberDir(family, profile);
  for (const s of SUBFOLDERS) fs.mkdirSync(path.join(dir, s), { recursive: true });
  const recFile = path.join(dir, "health_record.json");
  if (!fs.existsSync(recFile)) {
    const rec = { profile: { ...profileTab, updated_at: now() } };
    for (const t of TABS) rec[t] = [];
    writeJson(recFile, rec);
  }
  writeFamilyIndex(family);
}
export function renameMemberFolder(family, profile, newFolder) {
  const from = memberDir(family, profile);
  const to = path.join(family.drive_root, newFolder);
  if (from !== to && fs.existsSync(from) && !fs.existsSync(to)) { fs.renameSync(from, to); hooks.onRename?.(from, to); }
  return fs.existsSync(to) ? newFolder : profile.folder;
}
export function writeFamilyIndex(family) {
  const d = db();
  const members = d.profiles.filter((p) => p.family_id === family.id)
    .map((p) => ({ member_profile_id: p.id, display_name: p.display_name, relation: p.relation, folder: p.folder, archived: !!p.is_archived }));
  writeJson(path.join(family.drive_root, "_family.json"), { family: family.name, members, updated_at: now() });
}

// ---------- Member health record (lives in the member's folder) ----------
export function readRecord(family, profile) {
  const rec = readJson(path.join(memberDir(family, profile), "health_record.json"), null);
  if (!rec) throw Object.assign(new Error("Couldn't read this member's record from storage."), { status: 503 });
  for (const t of TABS) rec[t] ||= [];
  rec.profile ||= {};
  return rec;
}
export function writeRecord(family, profile, rec) {
  try {
    writeJson(path.join(memberDir(family, profile), "health_record.json"), rec);
  } catch (e) {
    throw Object.assign(new Error("Couldn't save to Drive — retry"), { status: 503 });
  }
}
export function mutateRecord(family, profile, fn) {
  const rec = readRecord(family, profile);
  const r = fn(rec);
  writeRecord(family, profile, rec);
  return r;
}

export function saveFile(family, profile, sub, name, buffer) {
  const dir = path.join(memberDir(family, profile), sub);
  fs.mkdirSync(dir, { recursive: true });
  let file = name, n = 1;
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  while (fs.existsSync(path.join(dir, file))) file = `${base}_${++n}${ext}`;
  fs.writeFileSync(path.join(dir, file), buffer);
  hooks.onWrite?.(path.join(dir, file));
  return path.posix.join(sub, file); // stored as path relative to member folder
}
export function filePath(family, profile, rel) {
  const dir = memberDir(family, profile);
  const full = path.resolve(dir, rel);
  if (!full.startsWith(dir + path.sep)) throw Object.assign(new Error("Bad path"), { status: 400 });
  return full;
}

// Google integration: Sign in with Google, Google Drive storage, Gmail drafts.
//
// Uses the user's own Google account via OAuth 2.0 (no Google SDK, plain HTTPS).
//  - Sign in:  openid email profile
//  - Drive:    https://www.googleapis.com/auth/drive.file  (only files SehatKatha creates)
//  - Gmail:    https://www.googleapis.com/auth/gmail.compose  (create drafts; the user presses Send)
//
// Drive storage model: the family's records live in "My Drive / SehatKatha". The server keeps a
// local working copy (cache) of that folder and syncs it both ways: every write is pushed to Drive,
// and Drive is pulled on connect, at start-up and every few minutes (another device may have written).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import * as S from "./store.js";

const CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || "";
export const configured = () => !!(CLIENT_ID && CLIENT_SECRET);

export const SCOPES = {
  login: ["openid", "email", "profile"],
  drive: ["openid", "email", "https://www.googleapis.com/auth/drive.file"],
  gmail: ["openid", "email", "https://www.googleapis.com/auth/gmail.compose"],
};
SCOPES.owndrive = SCOPES.drive; // a member's own Drive for their documents: same permission (files the app creates)
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const DRIVE = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const FOLDER = "application/vnd.google-apps.folder";
const ROOT_NAME = "SehatKatha";

const err = (status, message) => Object.assign(new Error(message), { status });

// ------------------------------------------------------------------ OAuth
const states = new Map(); // state -> { purpose, userId, created, returnTo }
export function redirectUri(req) {
  const base = process.env.APP_URL || `${req.protocol}://${req.get("host")}`;
  return `${base.replace(/\/$/, "")}/api/google/callback`;
}
export function authUrl(req, purpose, userId) {
  if (!configured()) throw err(501, "Google isn't set up on this server yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (see README).");
  const state = crypto.randomBytes(18).toString("base64url");
  states.set(state, { purpose, userId, created: Date.now() });
  for (const [k, v] of states) if (Date.now() - v.created > 15 * 60e3) states.delete(k);
  const p = new URLSearchParams({
    client_id: CLIENT_ID, redirect_uri: redirectUri(req), response_type: "code", state,
    scope: SCOPES[purpose].join(" "), include_granted_scopes: "true",
    ...(purpose === "login" ? { prompt: "select_account" } : { access_type: "offline", prompt: "consent" }),
  });
  return `${AUTH_URL}?${p}`;
}
export function takeState(state) { const s = states.get(state); states.delete(state); return s; }

export async function exchangeCode(req, code) {
  const r = await fetch(TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: CLIENT_ID, client_secret: CLIENT_SECRET, redirect_uri: redirectUri(req), grant_type: "authorization_code" }) });
  const j = await r.json();
  if (!r.ok) throw err(400, "Google sign-in failed: " + (j.error_description || j.error || r.status));
  // The id_token comes straight from Google's token endpoint over TLS, so its claims can be read directly.
  const claims = j.id_token ? JSON.parse(Buffer.from(j.id_token.split(".")[1], "base64url").toString()) : {};
  return { tokens: j, claims, scopes: String(j.scope || "").split(" ") };
}

const access = new Map(); // refresh_token -> { token, exp }
async function accessToken(refresh) {
  if (!refresh) throw err(401, "Google isn't connected.");
  const c = access.get(refresh);
  if (c && c.exp > Date.now() + 60e3) return c.token;
  const r = await fetch(TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ refresh_token: refresh, client_id: CLIENT_ID, client_secret: CLIENT_SECRET, grant_type: "refresh_token" }) });
  const j = await r.json();
  if (!r.ok) throw err(401, j.error === "invalid_grant" ? "Google access was removed or expired. Please reconnect." : "Couldn't refresh Google access.");
  access.set(refresh, { token: j.access_token, exp: Date.now() + (j.expires_in || 3000) * 1000 });
  return j.access_token;
}
async function gfetch(refresh, url, init = {}) {
  const tok = await accessToken(refresh);
  const r = await fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${tok}` } });
  if (!r.ok) {
    const t = await r.text().catch(() => "");
    throw err(r.status === 401 || r.status === 403 ? r.status : 502, `Google ${r.status}: ${t.slice(0, 200)}`);
  }
  return r;
}
export async function revoke(refresh) {
  if (!refresh) return;
  await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(refresh)}`, { method: "POST" }).catch(() => {});
  access.delete(refresh);
}

// ------------------------------------------------------------------ Drive sync
// Index file: relative path -> { id, modified } for one family. Pointers only, no content.
const idxFile = (fid) => path.join(S.DATA_DIR, `drive_index_${fid}.json`);
const readIdx = (fid) => { try { return JSON.parse(fs.readFileSync(idxFile(fid), "utf8")); } catch { return { root: null, files: {} }; } };
const writeIdx = (fid, x) => fs.writeFileSync(idxFile(fid), JSON.stringify(x));
export const status = new Map(); // fid -> { state, pending, last_synced, last_error }
const st = (fid) => { if (!status.has(fid)) status.set(fid, { state: "idle", pending: 0, last_synced: null, last_error: null }); return status.get(fid); };

// A "store" is a family's Drive, or one member's personal Drive for their documents (see store.js). Both sync the same way.
export const allStores = (d = S.db()) => [...d.families, ...(d.drive_stores || [])];
const fam = (fid) => allStores().find((f) => f.id === fid);
const rootName = (f) => f?.root_name || ROOT_NAME;
const refreshOf = (f) => f?.google_drive?.refresh_token;
const q = (s) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

async function listChildren(refresh, parentId) {
  const out = []; let pageToken = "";
  do {
    const p = new URLSearchParams({ q: `'${parentId}' in parents and trashed=false`, fields: "nextPageToken,files(id,name,mimeType,modifiedTime)", pageSize: "1000", ...(pageToken ? { pageToken } : {}) });
    const j = await (await gfetch(refresh, `${DRIVE}/files?${p}`)).json();
    out.push(...j.files); pageToken = j.nextPageToken || "";
  } while (pageToken);
  return out;
}
async function createFolder(refresh, name, parent) {
  const r = await gfetch(refresh, `${DRIVE}/files?fields=id`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, mimeType: FOLDER, ...(parent ? { parents: [parent] } : {}) }) });
  return (await r.json()).id;
}
async function findOrCreateRoot(refresh, name = ROOT_NAME) {
  const p = new URLSearchParams({ q: `name='${q(name)}' and mimeType='${FOLDER}' and 'root' in parents and trashed=false`, fields: "files(id)" });
  const j = await (await gfetch(refresh, `${DRIVE}/files?${p}`)).json();
  if (j.files?.[0]) return { id: j.files[0].id, existed: true };
  return { id: await createFolder(refresh, name, "root"), existed: false };
}
async function remoteTree(refresh, rootId) {
  const files = {}, folders = { "": rootId };
  const walk = async (id, prefix) => {
    for (const f of await listChildren(refresh, id)) {
      const rel = prefix ? `${prefix}/${f.name}` : f.name;
      if (f.mimeType === FOLDER) { folders[rel] = f.id; await walk(f.id, rel); }
      else files[rel] = { id: f.id, modified: f.modifiedTime };
    }
  };
  await walk(rootId, "");
  return { files, folders };
}
function localFiles(root) {
  const out = [];
  const walk = (dir, prefix) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.endsWith(".tmp")) continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), rel); else out.push(rel);
    }
  };
  walk(root, "");
  return out;
}
const MIME = { ".json": "application/json", ".html": "text/html", ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml" };

async function ensureFolderPath(refresh, idx, folders, relDir) {
  if (!relDir) return idx.root;
  if (folders[relDir]) return folders[relDir];
  const parent = await ensureFolderPath(refresh, idx, folders, path.posix.dirname(relDir) === "." ? "" : path.posix.dirname(relDir));
  // Look before creating, so two devices don't make duplicate folders.
  const name = path.posix.basename(relDir);
  const p = new URLSearchParams({ q: `name='${q(name)}' and mimeType='${FOLDER}' and '${parent}' in parents and trashed=false`, fields: "files(id)" });
  const found = (await (await gfetch(refresh, `${DRIVE}/files?${p}`)).json()).files?.[0];
  folders[relDir] = found ? found.id : await createFolder(refresh, name, parent);
  return folders[relDir];
}
async function uploadFile(refresh, idx, folders, root, rel) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) return;
  const buf = fs.readFileSync(full);
  const mime = MIME[path.extname(rel).toLowerCase()] || "application/octet-stream";
  const known = idx.files[rel];
  let r;
  if (known?.id) {
    r = await gfetch(refresh, `${UPLOAD}/files/${known.id}?uploadType=media&fields=id,modifiedTime`, { method: "PATCH", headers: { "Content-Type": mime }, body: buf }).catch((e) => (e.status === 502 && /404/.test(e.message) ? null : Promise.reject(e)));
  }
  if (!r) {
    const parent = await ensureFolderPath(refresh, idx, folders, path.posix.dirname(rel) === "." ? "" : path.posix.dirname(rel));
    const boundary = "sk" + crypto.randomBytes(8).toString("hex");
    const meta = JSON.stringify({ name: path.posix.basename(rel), parents: [parent] });
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`),
      buf, Buffer.from(`\r\n--${boundary}--`),
    ]);
    r = await gfetch(refresh, `${UPLOAD}/files?uploadType=multipart&fields=id,modifiedTime`, { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body });
  }
  const j = await r.json();
  idx.files[rel] = { id: j.id, modified: j.modifiedTime };
}
async function downloadFile(refresh, root, rel, fileId) {
  const r = await gfetch(refresh, `${DRIVE}/files/${fileId}?alt=media`);
  const buf = Buffer.from(await r.arrayBuffer());
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full + ".tmp", buf); fs.renameSync(full + ".tmp", full);
}

// Full two-way sync. Newer side wins per file (by modified time).
const running = new Map();
export function fullSync(fid) {
  if (running.has(fid)) return running.get(fid);
  const p = (async () => {
    const f = fam(fid); const refresh = refreshOf(f);
    if (!refresh || !f.drive_root) return;
    const s = st(fid); s.state = "syncing";
    try {
      const idx = readIdx(fid);
      if (!idx.root) idx.root = (await findOrCreateRoot(refresh, rootName(f))).id;
      const remote = await remoteTree(refresh, idx.root);
      idx.folders = remote.folders;
      const local = new Set(localFiles(f.drive_root));
      for (const [rel, r] of Object.entries(remote.files)) {
        const full = path.join(f.drive_root, rel);
        const lm = local.has(rel) ? fs.statSync(full).mtimeMs : 0;
        const known = idx.files[rel];
        // Remote changed since we last saw it and is newer than our copy → pull.
        if (!local.has(rel) || (known?.modified !== r.modified && Date.parse(r.modified) > lm + 2000)) {
          await downloadFile(refresh, f.drive_root, rel, r.id);
          fs.utimesSync(full, new Date(), new Date(Date.parse(r.modified)));
        }
        idx.files[rel] = { id: r.id, modified: r.modified };
      }
      for (const rel of local) {
        const r = remote.files[rel];
        const lm = fs.statSync(path.join(f.drive_root, rel)).mtimeMs;
        if (!r || lm > Date.parse(r.modified) + 2000) await uploadFile(refresh, idx, remote.folders, f.drive_root, rel);
      }
      writeIdx(fid, idx);
      Object.assign(s, { state: "ok", last_synced: new Date().toISOString(), last_error: null });
    } catch (e) {
      Object.assign(s, { state: "error", last_error: e.message });
      console.warn("Drive sync:", e.message);
    }
  })().finally(() => running.delete(fid));
  running.set(fid, p);
  return p;
}

// Push one changed file soon after it is written (debounced, serial per family).
const timers = new Map(), chains = new Map();
export function queuePush(absPath) {
  const f = allStores().find((x) => x.google_drive?.refresh_token && x.drive_root && absPath.startsWith(x.drive_root + path.sep));
  if (!f) return;
  const rel = path.relative(f.drive_root, absPath).split(path.sep).join("/");
  const key = f.id + "|" + rel;
  clearTimeout(timers.get(key));
  st(f.id).pending++;
  timers.set(key, setTimeout(() => {
    timers.delete(key);
    const prev = chains.get(f.id) || Promise.resolve();
    const next = prev.then(async () => {
      const s = st(f.id);
      try {
        const idx = readIdx(f.id); const refresh = refreshOf(fam(f.id));
        if (!idx.root) idx.root = (await findOrCreateRoot(refresh, rootName(fam(f.id)))).id;
        idx.folders ||= { "": idx.root };
        await uploadFile(refresh, idx, idx.folders, f.drive_root, rel);
        writeIdx(f.id, idx);
        Object.assign(s, { state: "ok", last_synced: new Date().toISOString(), last_error: null });
      } catch (e) {
        Object.assign(s, { state: "error", last_error: e.message });
        setTimeout(() => queuePush(absPath), 30e3); // retry later; the local copy is safe meanwhile
      } finally { s.pending = Math.max(0, s.pending - 1); }
    });
    chains.set(f.id, next.catch(() => {}));
  }, 700));
}
export async function renameRemote(absFrom, absTo) {
  const f = S.db().families.find((x) => x.google_drive?.refresh_token && x.drive_root && absFrom.startsWith(x.drive_root + path.sep));
  if (!f) return;
  const idx = readIdx(f.id); const from = path.relative(f.drive_root, absFrom).split(path.sep).join("/"); const to = path.relative(f.drive_root, absTo).split(path.sep).join("/");
  const folderId = idx.folders?.[from];
  try {
    if (folderId) await gfetch(refreshOf(f), `${DRIVE}/files/${folderId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: path.posix.basename(to) }) });
    for (const k of Object.keys(idx.folders || {})) if (k === from || k.startsWith(from + "/")) { idx.folders[to + k.slice(from.length)] = idx.folders[k]; delete idx.folders[k]; }
    for (const k of Object.keys(idx.files)) if (k.startsWith(from + "/")) { idx.files[to + k.slice(from.length)] = idx.files[k]; delete idx.files[k]; }
    writeIdx(f.id, idx);
  } catch (e) { st(f.id).last_error = e.message; }
}
export function forgetDrive(fid) { try { fs.rmSync(idxFile(fid)); } catch {} status.delete(fid); }
export function driveFolderUrl(fid) { const i = readIdx(fid); return i.root ? `https://drive.google.com/drive/folders/${i.root}` : null; }

// Periodic pull so changes made on another device show up.
setInterval(() => { for (const f of allStores()) if (f.google_drive?.refresh_token) fullSync(f.id); }, 3 * 60e3).unref();

// ------------------------------------------------------------------ Gmail drafts
const b64url = (b) => Buffer.from(b).toString("base64url");
const encWord = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString("base64")}?=`);
export async function createDraft(refresh, { to, subject, body, attachments }) {
  const boundary = "sk" + crypto.randomBytes(8).toString("hex");
  const lines = [
    ...(to ? [`To: ${to}`] : []), `Subject: ${encWord(subject)}`, "MIME-Version: 1.0", `Content-Type: multipart/mixed; boundary="${boundary}"`, "",
    `--${boundary}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", Buffer.from(body).toString("base64").replace(/.{76}/g, "$&\r\n"),
  ];
  for (const a of attachments) {
    lines.push(`--${boundary}`, `Content-Type: ${a.mime}; name="${a.name}"`, `Content-Disposition: attachment; filename="${a.name}"`, "Content-Transfer-Encoding: base64", "", a.data.toString("base64").replace(/.{76}/g, "$&\r\n"));
  }
  lines.push(`--${boundary}--`, "");
  const r = await gfetch(refresh, `${GMAIL}/drafts`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: { raw: b64url(lines.join("\r\n")) } }) });
  const j = await r.json();
  return { draft_id: j.id, message_id: j.message?.id, url: "https://mail.google.com/mail/u/0/#drafts" };
}
export const mimeOf = (name) => MIME[path.extname(name).toLowerCase()] || "application/octet-stream";

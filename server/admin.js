// Platform admin console (back-office), personal API tokens, curated REST API and MCP server.
//
// Privacy rule for this whole file: the platform admin sees ONLY the app database (identity, roles,
// access, folder pointers, share pointers, activity) — never a family's health records. The API and
// MCP tools act as ONE user: each call is replayed against the normal app routes with that user's
// identity, so every family / ProfileAccess check in index.js applies unchanged.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import * as S from "./store.js";
import * as G from "./google.js";
import * as AI from "./ai.js";
import * as L from "./logic.js";
import { settings, DEFAULTS, EMAIL_PLACEHOLDERS, envAdmins, isPlatformAdmin, plog, events } from "./platform.js";
import * as Mailer from "./mailer.js";

const SAFETY = "Not medical advice. SehatKatha only structures or summarises your own records; it never diagnoses or recommends treatment.";
const DAY = 864e5;

export function mountAdmin(app, { sessions, saveSessions, cookie, err, port, host }) {
  const internalBase = () => `http://${!host || host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host}:${port}`;
  const appUrl = (req) => (process.env.APP_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");

  // Replay a request against the normal app routes as `userId` (all access checks apply).
  async function asUser(userId, method, p, body) {
    const t = "int_" + crypto.randomBytes(24).toString("hex");
    if (userId) sessions.set(t, userId);
    try {
      const r = await fetch(internalBase() + p, { method, redirect: "manual", headers: { "content-type": "application/json", ...(userId ? { cookie: `sk=${t}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await r.text();
      let data; try { data = JSON.parse(text); } catch { data = text; }
      return { status: r.status, data, headers: r.headers };
    } finally { sessions.delete(t); }
  }

  function adminCtx(req) {
    const uid = sessions.get(cookie(req, "sk") || "");
    if (!uid) throw err(401, "Please log in.");
    const d = S.db();
    const user = d.users.find((u) => u.id === uid);
    if (!user) throw err(401, "Please log in.");
    if (!isPlatformAdmin(user)) throw err(403, "Only SehatKatha platform admins can open the admin console.");
    return { user, d };
  }
  const audit = (c, event, extra = {}) => plog("admin", event, { by: c.user.email, ...extra });

  // ------------------------------------------------------------ helpers over the app DB (no health data)
  const famName = (d, id) => d.families.find((f) => f.id === id)?.name || "—";
  const membershipOf = (d, uid) => d.memberships.find((m) => m.user_id === uid && m.status === "active");
  const userStatus = (u) => (u.deactivated ? "deactivated" : u.pending ? "pending" : "active");
  const lastActivity = (d, fid) => d.activity.filter((a) => a.family_id === fid).reduce((m, a) => (a.created_at > m ? a.created_at : m), "");
  const liveShares = (d, fid) => d.shares.filter((s) => (!fid || s.family_id === fid) && s.status === "Shared");
  const mask = (s) => (s ? "••••" + String(s).slice(-4) : null);
  const tokensOf = (d) => (d.api_tokens ||= []);

  function revokeShares(d, familyId) {
    let n = 0;
    for (const s of d.shares.filter((x) => (!familyId || x.family_id === familyId) && x.status !== "Revoked")) {
      s.status = "Revoked"; n++;
      const fam = d.families.find((f) => f.id === s.family_id), prof = d.profiles.find((p) => p.id === s.member_profile_id);
      if (fam?.drive_root && prof) {
        try { S.mutateRecord(fam, prof, (r) => { const row = r.shares.find((x) => x.share_id === s.share_id); if (row && row.status !== "Revoked") { row.status = "Revoked"; row.revoked_at = S.now(); } }); } catch { /* record unavailable: the DB pointer is already revoked */ }
      }
    }
    return n;
  }

  // ------------------------------------------------------------ overview
  app.get("/api/admin/overview", (req, res) => {
    const c = adminCtx(req); const d = c.d; const st = settings(d);
    const week = Date.now() - 7 * DAY;
    const activeFams = new Set(d.activity.filter((a) => Date.parse(a.created_at) > week).map((a) => a.family_id));
    const ev = events();
    const errors24 = ev.filter((e) => e.type === "error" && Date.parse(e.at) > Date.now() - DAY).length;
    const backups = listBackups();
    const sec = d.security_last || null;
    const alerts = [];
    if (!backups.length) alerts.push({ tone: "amber", text: "No backup taken yet.", go: "backup" });
    else if (Date.parse(backups[0].created_at) < Date.now() - 7 * DAY) alerts.push({ tone: "amber", text: "The last backup is more than 7 days old.", go: "backup" });
    if (errors24) alerts.push({ tone: "red", text: `${errors24} server error${errors24 > 1 ? "s" : ""} in the last 24 hours.`, go: "activity/errors" });
    if (!sec) alerts.push({ tone: "amber", text: "The security check has never been run.", go: "security" });
    else if (sec.summary.fail) alerts.push({ tone: "red", text: `Security check: ${sec.summary.fail} failing.`, go: "security" });
    const pending = d.users.filter((u) => u.pending && !u.deactivated).length;
    if (pending) alerts.push({ tone: "teal", text: `${pending} sign-up${pending > 1 ? "s" : ""} waiting for approval.`, go: "users/pending" });
    if (st.signup_mode === "open") alerts.push({ tone: "teal", text: "Sign-up is open: anyone can create an account and a family.", go: "settings" });
    const shares = liveShares(d);
    res.json({
      counts: {
        users: d.users.length, users_week: d.users.filter((u) => Date.parse(u.created_at) > week).length,
        families: d.families.length, families_week: d.families.filter((f) => Date.parse(f.created_at) > week).length,
        active_families: activeFams.size, profiles: d.profiles.filter((p) => !p.is_archived).length,
        shares_live: shares.length, briefs: shares.filter((s) => s.kind === "brief").length, cards: shares.filter((s) => s.kind === "card").length,
        platform_admins: d.users.filter(isPlatformAdmin).length,
      },
      ai: { enabled: AI.aiEnabled(), model: AI.MODEL },
      google: { configured: G.configured() },
      api_enabled: st.api_enabled, mcp_enabled: st.mcp_enabled,
      security: sec ? { at: sec.at, summary: sec.summary } : null,
      backup: backups[0] || null,
      alerts,
      recent: ev.filter((e) => e.type !== "error").slice(-12).reverse(),
    });
  });

  // ------------------------------------------------------------ users
  app.get("/api/admin/users", (req, res) => {
    const { d } = adminCtx(req);
    const env = envAdmins();
    res.json(d.users.map((u) => {
      const m = membershipOf(d, u.id);
      return {
        id: u.id, name: u.name, email: u.email, created_at: u.created_at, last_login_at: u.last_login_at || null,
        platform_admin: isPlatformAdmin(u) || (env.includes(u.email) && !u.deactivated), admin_from_env: env.includes(u.email),
        family: m ? { id: m.family_id, name: famName(d, m.family_id), role: m.role } : null,
        signin: [u.pass_hash ? "Password" : null, u.google_sub ? "Google" : null].filter(Boolean).join(" + ") || "—",
        status: userStatus(u),
      };
    }));
  });
  app.post("/api/admin/users/:id", (req, res) => {
    const c = adminCtx(req);
    const action = String(req.body?.action || "");
    const r = S.mutateDb((d) => {
      const u = d.users.find((x) => x.id === req.params.id);
      if (!u) throw err(404, "User not found.");
      const admins = d.users.filter(isPlatformAdmin);
      if (["deactivate", "remove_admin", "reject"].includes(action) && u.id === c.user.id) throw err(400, "You can't do this to your own account.");
      if (action === "make_admin") { if (u.deactivated || u.pending) throw err(400, "Activate the account first."); u.platform_role = "admin"; }
      else if (action === "remove_admin") {
        if (envAdmins().includes(u.email)) throw err(400, "This admin is set in PLATFORM_ADMIN_EMAILS. Remove them there.");
        if (admins.length <= 1) throw err(400, "SehatKatha needs at least one platform admin.");
        delete u.platform_role;
      } else if (action === "deactivate") { u.deactivated = true; u.deactivated_at = S.now(); }
      else if (action === "reactivate") { delete u.deactivated; delete u.deactivated_at; }
      else if (action === "approve") { delete u.pending; u.approved_at = S.now(); }
      else if (action === "reject") { if (!u.pending) throw err(400, "Only pending sign-ups can be rejected."); u.deactivated = true; u.deactivated_at = S.now(); }
      else throw err(400, "Unknown action.");
      return { email: u.email, id: u.id };
    });
    if (["deactivate", "reject"].includes(action)) { for (const [t, uid] of sessions) if (uid === r.id) sessions.delete(t); saveSessions(); }
    audit(c, "ADMIN_USER_" + action.toUpperCase(), { target: r.email });
    res.json({ ok: true });
  });

  // ------------------------------------------------------------ families directory (counts only)
  const familyRow = (d, f) => {
    const ms = d.memberships.filter((m) => m.family_id === f.id);
    const admin = d.users.find((u) => u.id === ms.find((m) => m.role === "family_admin" && m.status === "active")?.user_id);
    const sync = f.google_drive ? G.status.get(f.id) : null;
    return {
      id: f.id, name: f.name, created_at: f.created_at || null, admin_email: admin?.email || "—",
      profiles: d.profiles.filter((p) => p.family_id === f.id && !p.is_archived).length,
      archived_profiles: d.profiles.filter((p) => p.family_id === f.id && p.is_archived).length,
      people: ms.filter((m) => m.status === "active").length, invites: ms.filter((m) => m.status === "invited").length,
      storage: !f.drive_connected ? "Not connected" : f.drive_mode === "google" ? "Google Drive" : "Local folder",
      sync: sync ? { state: sync.state, last_synced: sync.last_synced || null, error: !!sync.last_error } : null,
      shares_live: liveShares(d, f.id).length, last_activity: lastActivity(d, f.id) || null,
    };
  };
  app.get("/api/admin/families", (req, res) => { const { d } = adminCtx(req); res.json(d.families.map((f) => familyRow(d, f))); });
  app.get("/api/admin/families/:id", (req, res) => {
    const { d } = adminCtx(req);
    const f = d.families.find((x) => x.id === req.params.id); if (!f) throw err(404, "Family not found.");
    const ms = d.memberships.filter((m) => m.family_id === f.id && m.status !== "removed");
    const month = Date.now() - 30 * DAY;
    res.json({
      ...familyRow(d, f),
      memberships: ms.map((m) => ({ id: m.id, email: m.email || d.users.find((u) => u.id === m.user_id)?.email, role: m.role, status: m.status, profiles_granted: m.role === "family_admin" ? "all" : d.access.filter((a) => a.membership_id === m.id).length })),
      activity_30d: d.activity.filter((a) => a.family_id === f.id && Date.parse(a.created_at) > month).length,
    });
  });
  app.post("/api/admin/families/:id/revoke-shares", (req, res) => {
    const c = adminCtx(req);
    const n = S.mutateDb((d) => { if (!d.families.some((f) => f.id === req.params.id)) throw err(404, "Family not found."); return revokeShares(d, req.params.id); });
    S.logActivity(req.params.id, c.user.id, null, "ADMIN_SHARES_REVOKED", { count: n });
    audit(c, "ADMIN_SHARES_REVOKED", { family: req.params.id, count: n });
    res.json({ ok: true, revoked: n });
  });
  app.post("/api/admin/families/:id/transfer", (req, res) => {
    const c = adminCtx(req);
    S.mutateDb((d) => {
      const f = d.families.find((x) => x.id === req.params.id); if (!f) throw err(404, "Family not found.");
      const to = d.memberships.find((m) => m.id === req.body?.membership_id && m.family_id === f.id && m.status === "active");
      if (!to) throw err(400, "Pick an active member of this family.");
      for (const m of d.memberships.filter((x) => x.family_id === f.id && x.role === "family_admin")) m.role = "family_member";
      to.role = "family_admin"; f.admin_user_id = to.user_id;
      d.access = d.access.filter((a) => a.membership_id !== to.id); // admins see all profiles
    });
    S.logActivity(req.params.id, c.user.id, null, "ADMIN_FAMILY_ADMIN_TRANSFERRED");
    audit(c, "ADMIN_FAMILY_ADMIN_TRANSFERRED", { family: req.params.id });
    res.json({ ok: true });
  });
  app.get("/api/admin/families/:id/activity.csv", (req, res) => {
    const c = adminCtx(req); const d = c.d;
    const rows = d.activity.filter((a) => a.family_id === req.params.id);
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = ["time,action,user,member_profile_id,doc_types"].concat(rows.map((a) => [a.created_at, a.action, d.users.find((u) => u.id === a.user_id)?.email || a.user_id, a.member_profile_id, (a.doc_types || [a.doc_type]).filter(Boolean).join(" ")].map(q).join(","))).join("\n");
    audit(c, "ADMIN_ACTIVITY_EXPORTED", { family: req.params.id });
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.attachment(`sehatkatha-activity-${req.params.id}.csv`);
    res.send(csv);
  });

  // ------------------------------------------------------------ data browser (app DB only, secrets redacted)
  const TABLES = {
    users: (d) => d.users.map((u) => ({ id: u.id, name: u.name, email: u.email, platform_role: u.platform_role || (envAdmins().includes(u.email) ? "admin (env)" : "user"), status: userStatus(u), password: u.pass_hash ? "set (hidden)" : "—", google: u.google_sub ? "linked" : "—", gmail: u.gmail ? "connected (token hidden)" : "—", created_at: u.created_at })),
    families: (d) => d.families.map((f) => ({ id: f.id, name: f.name, admin_user_id: f.admin_user_id, drive_connected: !!f.drive_connected, drive_mode: f.drive_mode || "local", google_drive: f.google_drive ? "connected (token hidden)" : "—", created_at: f.created_at || "" })),
    memberships: (d) => d.memberships.map((m) => ({ id: m.id, family_id: m.family_id, user_id: m.user_id, email: m.email, role: m.role, status: m.status })),
    profiles: (d) => d.profiles.map((p) => ({ id: p.id, family_id: p.family_id, display_name: p.display_name, relation: p.relation, is_archived: !!p.is_archived })),
    access: (d) => d.access.map((a) => ({ id: a.id, membership_id: a.membership_id, member_profile_id: a.member_profile_id })),
    shares: (d) => d.shares.map((s) => ({ share_id: s.share_id, kind: s.kind, status: s.status, family_id: s.family_id, member_profile_id: s.member_profile_id, token: mask(s.token) })),
    activity: (d) => d.activity.slice(-500).reverse().map((a) => ({ id: a.id, created_at: a.created_at, family_id: a.family_id, user_id: a.user_id, member_profile_id: a.member_profile_id, action: a.action })),
    api_tokens: (d) => tokensOf(d).map((t) => ({ id: t.id, user_id: t.user_id, name: t.name, token: t.prefix + "••••", created_at: t.created_at, expires_at: t.expires_at, revoked: !!t.revoked_at })),
    invites: (d) => (d.invites || []).map((i) => ({ id: i.id, family_id: i.family_id, membership_id: i.membership_id, email: i.email, invited_by: i.invited_by, status: i.status, token: mask(i.token), created_at: i.created_at, expires_at: i.expires_at })),
    drive_stores: (d) => (d.drive_stores || []).map((s) => ({ id: s.id, user_id: s.user_id, root_name: s.root_name, drive_mode: s.drive_mode, drive_connected: !!s.drive_connected, google_drive: s.google_drive ? "connected (token hidden)" : "—", created_at: s.created_at })),
  };
  app.get("/api/admin/data", (req, res) => { const { d } = adminCtx(req); res.json(Object.keys(TABLES).map((k) => ({ name: k, count: TABLES[k](d).length }))); });
  app.get("/api/admin/data/:table", (req, res) => {
    const { d } = adminCtx(req);
    const f = TABLES[req.params.table]; if (!f) throw err(404, "Unknown table.");
    res.json({ name: req.params.table, rows: f(d).slice(0, 500) });
  });

  // ------------------------------------------------------------ activity & logs
  app.get("/api/admin/activity", (req, res) => {
    const { d } = adminCtx(req);
    const { family = "", action = "", days = "" } = req.query;
    const since = days ? Date.now() - Number(days) * DAY : 0;
    const rows = d.activity.filter((a) => (!family || a.family_id === family) && (!action || a.action === action) && (!since || Date.parse(a.created_at) > since)).slice(-500).reverse();
    res.json({
      rows: rows.map((a) => ({ at: a.created_at, family: famName(d, a.family_id), family_id: a.family_id, user: d.users.find((u) => u.id === a.user_id)?.email || "—", action: a.action, member_profile_id: a.member_profile_id, doc_types: a.doc_types || (a.doc_type ? [a.doc_type] : []) })),
      actions: [...new Set(d.activity.map((a) => a.action))].sort(),
      families: d.families.map((f) => ({ id: f.id, name: f.name })),
    });
  });
  app.get("/api/admin/logs", (req, res) => {
    adminCtx(req);
    const type = String(req.query.type || "");
    res.json(events().filter((e) => !type || e.type === type).slice(-500).reverse());
  });

  // ------------------------------------------------------------ security center
  async function runSecurity(c, req) {
    const d = S.db(); const out = [];
    const add = (id, name, status, detail) => out.push({ id, name, status, detail });
    const nonAdmins = d.users.filter((u) => !isPlatformAdmin(u) && !u.deactivated && !u.pending);
    const famUser = (fid, role) => d.memberships.find((m) => m.family_id === fid && m.status === "active" && (!role || m.role === role) && nonAdmins.some((u) => u.id === m.user_id));

    // 1. every private route needs a session
    const probes = ["/api/me", "/api/home", "/api/activity", "/api/admin/overview", "/api/admin/data/users", "/api/tokens"];
    const anon = await Promise.all(probes.map((p) => asUser(null, "GET", p)));
    const leaks = probes.filter((p, i) => anon[i].status !== 401);
    add("auth_required", "Private routes need a signed-in user", leaks.length ? "fail" : "pass", leaks.length ? `Open without sign-in: ${leaks.join(", ")}` : `${probes.length} routes refused an anonymous request (401).`);

    // 2. admin console is platform-admin only
    if (nonAdmins.length) {
      const r = await asUser(nonAdmins[0].id, "GET", "/api/admin/overview");
      add("admin_only", "Admin console refuses family users", r.status === 403 ? "pass" : "fail", `A normal user got ${r.status} from /api/admin/overview.`);
    } else add("admin_only", "Admin console refuses family users", "skip", "No family users yet.");

    // 3. family isolation (R-15.2.1)
    const fams = d.families.filter((f) => f.drive_connected);
    let iso = null;
    for (const a of fams) for (const b of fams) {
      if (iso || a.id === b.id) continue;
      const m = famUser(a.id); const prof = d.profiles.find((p) => p.family_id === b.id);
      if (m && prof) iso = { m, prof };
    }
    if (iso) {
      const r1 = await asUser(iso.m.user_id, "GET", `/api/members/${iso.prof.id}`);
      const r2 = await asUser(iso.m.user_id, "GET", `/api/members/${iso.prof.id}/file?path=health_record.json`);
      const r3 = await asUser(iso.m.user_id, "POST", `/api/members/${iso.prof.id}/points`, { original_text: "isolation probe" });
      const ok = [r1, r2, r3].every((r) => r.status === 404);
      add("family_isolation", "Families can't see each other's records", ok ? "pass" : "fail", `Another family's profile ID returned ${r1.status} / ${r2.status} / ${r3.status} (read, file, write).`);
    } else add("family_isolation", "Families can't see each other's records", "warn", "Needs two families with storage connected. Create a second test family to run this check.");

    // 3b. families sharing one storage folder (made before per-family folders); a member folder used by two families is a live leak
    const byRoot = {};
    for (const f of fams) if (f.drive_root) (byRoot[f.drive_root] ||= []).push(f);
    const sharedRoots = Object.values(byRoot).filter((g) => g.length > 1);
    const clashes = sharedRoots.flatMap((g) => {
      const ids = new Set(g.map((f) => f.id)), seen = {};
      for (const p of d.profiles.filter((x) => ids.has(x.family_id))) (seen[p.folder] ||= new Set()).add(p.family_id);
      return Object.entries(seen).filter(([, s]) => s.size > 1).map(([folder]) => folder);
    });
    add("separate_storage", "Each family has its own storage folder", clashes.length ? "fail" : sharedRoots.length ? "warn" : "pass",
      clashes.length ? `Member folder${clashes.length === 1 ? "" : "s"} used by more than one family: ${clashes.join(", ")}. Those records are mixed; move one family to its own folder.`
        : sharedRoots.length ? `${sharedRoots.reduce((n, g) => n + g.length, 0)} families share an older storage folder: ${sharedRoots.map((g) => g.map((f) => f.name).join(" + ")).join("; ")}. Protected against new name clashes, but their files sit together.`
        : `${fams.length} famil${fams.length === 1 ? "y has" : "ies each have"} a separate folder.`);

    // 4. Family Member restrictions (R-15.2.2, R-15.2.5)
    let mem = null;
    const members = d.memberships.filter((x) => x.role === "family_member" && x.status === "active" && nonAdmins.some((u) => u.id === x.user_id));
    for (const m of members.filter((x) => !x.access_all)) { // access_all members may see every profile in their family
      const granted = d.access.filter((a) => a.membership_id === m.id).map((a) => a.member_profile_id);
      const other = d.profiles.find((p) => p.family_id === m.family_id && !granted.includes(p.id));
      if (other) { mem = { m, other }; break; }
    }
    if (mem) {
      const r1 = await asUser(mem.m.user_id, "GET", `/api/members/${mem.other.id}`);
      add("member_restriction", "Family Members see only granted profiles", r1.status === 404 ? "pass" : "fail", `An ungranted profile returned ${r1.status}.`);
    } else add("member_restriction", "Family Members see only granted profiles", "skip", "Every Family Member sees the whole family; none is limited to some profiles.");
    if (members.length) {
      const r2 = await asUser(members[0].user_id, "GET", "/api/access");
      add("member_admin_actions", "Family Members can't change access", r2.status === 403 ? "pass" : "fail", `Family & access returned ${r2.status} for a Family Member.`);
    } else add("member_admin_actions", "Family Members can't change access", "skip", "No Family Member yet.");

    // 5. revoked and unknown share links (R-15.2.3)
    const revoked = d.shares.filter((s) => s.status === "Revoked").slice(0, 10);
    const probesS = await Promise.all([...revoked.map((s) => asUser(null, "GET", `/${s.kind}/${s.token}`)), asUser(null, "GET", `/brief/${crypto.randomBytes(18).toString("base64url")}`)]);
    const badS = probesS.filter((r) => r.status === 200).length;
    add("revoked_links", "Revoked and unknown share links don't open", badS ? "fail" : "pass", `${revoked.length} revoked link${revoked.length === 1 ? "" : "s"} and 1 random link tested; ${badS ? badS + " opened" : "none opened"}.`);

    // 6. file URLs (R-15.2.4)
    const anyFam = fams.find((f) => famUser(f.id, "family_admin"));
    if (anyFam) {
      const m = famUser(anyFam.id, "family_admin"); const prof = d.profiles.find((p) => p.family_id === anyFam.id);
      const t1 = await asUser(m.user_id, "GET", `/api/members/${prof.id}/file?path=${encodeURIComponent("../../app.json")}`);
      const t2 = await asUser(null, "GET", `/api/members/${prof.id}/file?path=health_record.json`);
      add("file_urls", "Files need sign-in and can't escape the member folder", t1.status !== 200 && t2.status === 401 ? "pass" : "fail", `Path traversal returned ${t1.status}; anonymous file request returned ${t2.status}.`);
    } else add("file_urls", "Files need sign-in and can't escape the member folder", "skip", "No family with storage yet.");

    // 7. secrets never leave the server
    const sample = nonAdmins.slice(0, 5);
    const mes = await Promise.all(sample.map((u) => asUser(u.id, "GET", "/api/me")));
    const dump = JSON.stringify(mes.map((r) => r.data)) + JSON.stringify(Object.values(TABLES).map((f) => f(d)));
    const leaked = ["pass_hash", "refresh_token", "\"salt\""].filter((k) => dump.includes(k));
    add("secrets", "Passwords and Google tokens never sent to the browser", leaked.length ? "fail" : "pass", leaked.length ? `Found: ${leaked.join(", ")}` : `Checked /api/me for ${sample.length} user(s) and every admin data table.`);

    // 8. no server files served
    const files = ["/.env", "/app.json", "/data/app.json", "/server/index.js", "/package.json", "/../data/app.json"];
    const fr = await Promise.all(files.map((p) => asUser(null, "GET", p)));
    const served = files.filter((p, i) => fr[i].status === 200);
    add("static_files", "Server and data files aren't downloadable", served.length ? "fail" : "pass", served.length ? `Served: ${served.join(", ")}` : `${files.length} paths checked.`);

    // 9. browser protections
    const home = await asUser(null, "GET", "/");
    const h = (k) => home.headers.get(k) || "";
    const hdrOk = h("x-frame-options") === "DENY" && h("x-content-type-options") === "nosniff" && /microphone=\(self\)/.test(h("permissions-policy"));
    add("headers", "No iframe embedding; camera and mic limited to this app", hdrOk ? "pass" : "fail", `X-Frame-Options: ${h("x-frame-options") || "missing"} · Permissions-Policy: ${h("permissions-policy") || "missing"}`);
    const rb = await asUser(null, "GET", "/robots.txt");
    add("noindex", "Share links and app pages are not indexed", String(rb.data).includes("Disallow: /brief/") ? "pass" : "fail", "robots.txt blocks /brief/, /card/, /api/ and /admin; share pages also send X-Robots-Tag: noindex.");

    // 10. admins, tokens, transport, backups
    const admins = d.users.filter(isPlatformAdmin).length;
    add("admin_count", "A small number of platform admins", admins >= 1 && admins <= 5 ? "pass" : "warn", `${admins} platform admin${admins === 1 ? "" : "s"}. Platform admins can see every family's directory entry.`);
    const old = tokensOf(d).filter((t) => !t.revoked_at && Date.parse(t.created_at) < Date.now() - 90 * DAY);
    add("token_rotation", "API tokens rotated within 90 days", old.length ? "warn" : "pass", old.length ? `${old.length} token(s) older than 90 days.` : `${tokensOf(d).filter((t) => !t.revoked_at).length} active token(s), none older than 90 days.`);
    const base = process.env.APP_URL || "";
    add("https", "Served over HTTPS (or localhost)", !base || /^https:|\/\/(localhost|127\.0\.0\.1)/.test(base) ? (base.startsWith("https:") ? "pass" : "warn") : "fail", base ? `APP_URL is ${base}` : "APP_URL not set: fine on this computer; use HTTPS before real families use it.");
    const bk = listBackups()[0];
    add("backup", "A recent backup exists", bk && Date.parse(bk.created_at) > Date.now() - 7 * DAY ? "pass" : "warn", bk ? `Last backup ${bk.created_at.slice(0, 16).replace("T", " ")}.` : "No backup yet.");

    const summary = { pass: 0, fail: 0, warn: 0, skip: 0 }; for (const r of out) summary[r.status]++;
    const result = { at: S.now(), by: c.user.email, summary, results: out };
    S.mutateDb((dd) => { dd.security_last = result; });
    audit(c, "ADMIN_SECURITY_CHECK", { pass: summary.pass, fail: summary.fail });
    return result;
  }
  app.get("/api/admin/security", (req, res) => { const { d } = adminCtx(req); res.json(d.security_last || null); });
  app.post("/api/admin/security/run", async (req, res) => { const c = adminCtx(req); res.json(await runSecurity(c, req)); });
  app.post("/api/admin/security/revoke-all-shares", (req, res) => {
    const c = adminCtx(req);
    if (req.body?.confirm !== "REVOKE") throw err(400, "Type REVOKE to confirm.");
    const n = S.mutateDb((d) => revokeShares(d, null));
    audit(c, "ADMIN_ALL_SHARES_REVOKED", { count: n });
    res.json({ ok: true, revoked: n });
  });
  app.post("/api/admin/security/sign-out-everyone", (req, res) => {
    const c = adminCtx(req);
    const mine = cookie(req, "sk");
    let n = 0; for (const t of [...sessions.keys()]) if (t !== mine) { sessions.delete(t); n++; }
    saveSessions(); audit(c, "ADMIN_SIGNED_OUT_EVERYONE", { count: n });
    res.json({ ok: true, ended: n });
  });

  // ------------------------------------------------------------ backup & restore (app DB only)
  const BK = () => path.join(S.DATA_DIR, "backups");
  const APPDB = () => path.join(S.DATA_DIR, "app.json");
  function listBackups() {
    try {
      return fs.readdirSync(BK()).filter((f) => /^backup-[\w-]+\.json$/.test(f)).map((f) => { const st = fs.statSync(path.join(BK(), f)); return { name: f, size: st.size, created_at: st.mtime.toISOString() }; }).sort((a, b) => b.created_at.localeCompare(a.created_at));
    } catch { return []; }
  }
  function makeBackup(label = "") {
    fs.mkdirSync(BK(), { recursive: true });
    const name = `backup-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}${label ? "-" + label : ""}.json`;
    fs.copyFileSync(APPDB(), path.join(BK(), name));
    return name;
  }
  const backupFile = (name) => { if (!/^backup-[\w-]+\.json$/.test(name)) throw err(400, "Bad backup name."); const f = path.join(BK(), name); if (!fs.existsSync(f)) throw err(404, "Backup not found."); return f; };
  function verify(file) {
    let j; try { j = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return { ok: false, problem: "Not valid JSON." }; }
    const need = ["users", "families", "memberships", "profiles", "access", "activity", "shares"];
    const missing = need.filter((k) => !Array.isArray(j[k]));
    return missing.length ? { ok: false, problem: "Missing tables: " + missing.join(", ") } : { ok: true, counts: Object.fromEntries(need.map((k) => [k, j[k].length])) };
  }
  app.get("/api/admin/backups", (req, res) => { adminCtx(req); res.json({ backups: listBackups(), data_dir: S.DATA_DIR }); });
  app.post("/api/admin/backups", (req, res) => { const c = adminCtx(req); const name = makeBackup(); audit(c, "ADMIN_BACKUP_CREATED", { name }); res.json({ ok: true, name }); });
  app.post("/api/admin/backups/:name/verify", (req, res) => { const c = adminCtx(req); const r = verify(backupFile(req.params.name)); audit(c, "ADMIN_BACKUP_VERIFIED", { name: req.params.name, ok: r.ok }); res.json(r); });
  app.post("/api/admin/backups/:name/restore", (req, res) => {
    const c = adminCtx(req);
    const f = backupFile(req.params.name); const v = verify(f);
    if (!v.ok) throw err(400, "This backup can't be restored: " + v.problem);
    if (req.body?.confirm !== "RESTORE") throw err(400, "Type RESTORE to confirm.");
    const safety = makeBackup("before-restore");
    S.saveDb(JSON.parse(fs.readFileSync(f, "utf8")));
    audit(c, "ADMIN_BACKUP_RESTORED", { name: req.params.name, safety });
    res.json({ ok: true, safety_backup: safety });
  });
  app.get("/api/admin/backups/:name/download", (req, res) => { const c = adminCtx(req); const f = backupFile(req.params.name); audit(c, "ADMIN_BACKUP_DOWNLOADED", { name: req.params.name }); res.download(f); });

  // ------------------------------------------------------------ settings
  app.get("/api/admin/settings", (req, res) => { const { d } = adminCtx(req); res.json({ settings: settings(d), env_admins: envAdmins(), google_configured: G.configured() }); });
  app.put("/api/admin/settings", (req, res) => {
    const c = adminCtx(req); const b = req.body || {};
    const changed = S.mutateDb((d) => {
      const cur = settings(d); const next = { ...(d.settings || {}) }; const ch = [];
      const set = (k, v) => { if (cur[k] !== v) { next[k] = v; ch.push(k); } };
      if (b.signup_mode !== undefined) { if (!["open", "approval"].includes(b.signup_mode)) throw err(400, "Sign-up must be open or approval."); set("signup_mode", b.signup_mode); }
      for (const k of ["login_password", "login_google", "api_enabled", "mcp_enabled"]) if (b[k] !== undefined) set(k, !!b[k]);
      if (b.share_expiry_days !== undefined) { const n = Number(b.share_expiry_days); if (!Number.isInteger(n) || n < 0 || n > 365) throw err(400, "Link expiry must be 0–365 days."); set("share_expiry_days", n); }
      if (b.support_email !== undefined) { const e = String(b.support_email).trim(); if (e && !/^\S+@\S+\.\S+$/.test(e)) throw err(400, "Check the support email."); set("support_email", e); }
      const after = { ...cur, ...next };
      if (!after.login_password && !(after.login_google && G.configured())) throw err(400, "Keep at least one working sign-in method on.");
      d.settings = next; return ch;
    });
    if (changed.length) audit(c, "ADMIN_SETTINGS_CHANGED", { keys: changed.join(",") });
    res.json({ ok: true, changed });
  });

  // ------------------------------------------------------------ integrations & email templates
  app.get("/api/admin/integrations", (req, res) => {
    const { d } = adminCtx(req); const st = settings(d);
    res.json({
      google: { configured: G.configured(), redirect_uri: (process.env.APP_URL || appUrl(req)) + "/api/google/callback", scopes: G.SCOPES },
      families: d.families.map((f) => { const s = f.google_drive ? G.status.get(f.id) : null; return { id: f.id, name: f.name, storage: !f.drive_connected ? "Not connected" : f.drive_mode === "google" ? "Google Drive" : "Local folder", sync_state: s?.state || null, last_synced: s?.last_synced || null, pending: s?.pending || 0, has_error: !!s?.last_error }; }),
      gmail_users: d.users.filter((u) => u.gmail).length,
      email: { sending: Mailer.configured(), from: process.env.SEHATKATHA_EMAIL_FROM || null, templates: st.email_templates, placeholders: EMAIL_PLACEHOLDERS },
    });
  });
  app.put("/api/admin/email-templates/:key", (req, res) => {
    const c = adminCtx(req);
    const key = req.params.key; if (!DEFAULTS.email_templates[key]) throw err(404, "Unknown template.");
    const subject = String(req.body?.subject || "").trim(), body = String(req.body?.body || "").trim();
    if (!subject || !body) throw err(400, "Add a subject and a message.");
    const bad = [...(subject + body).matchAll(/\{[a-z_]+\}/g)].map((m) => m[0]).filter((p) => !EMAIL_PLACEHOLDERS.includes(p));
    if (bad.length) throw err(400, `Only these placeholders are allowed: ${EMAIL_PLACEHOLDERS.join(", ")}. Remove ${[...new Set(bad)].join(", ")}.`);
    S.mutateDb((d) => { d.settings = d.settings || {}; d.settings.email_templates = { ...(d.settings.email_templates || {}), [key]: { subject, body } }; });
    audit(c, "ADMIN_EMAIL_TEMPLATE_CHANGED", { template: key });
    res.json({ ok: true });
  });
  app.delete("/api/admin/email-templates/:key", (req, res) => {
    const c = adminCtx(req);
    S.mutateDb((d) => { if (d.settings?.email_templates) delete d.settings.email_templates[req.params.key]; });
    audit(c, "ADMIN_EMAIL_TEMPLATE_RESET", { template: req.params.key });
    res.json({ ok: true });
  });

  // ------------------------------------------------------------ API & MCP (admin view)
  app.get("/api/admin/api", (req, res) => {
    const { d } = adminCtx(req); const st = settings(d);
    const calls = events().filter((e) => e.type === "api");
    res.json({
      api_enabled: st.api_enabled, mcp_enabled: st.mcp_enabled,
      mcp_url: appUrl(req) + "/mcp", api_base: appUrl(req) + "/api/v1",
      tools: TOOLS.map((t) => ({ name: t.name, kind: t.kind, description: t.description })),
      not_exposed: ["Delete records", "Export", "Invite people", "Change access", "Archive profiles"],
      tokens: tokensOf(d).map((t) => ({ id: t.id, name: t.name, prefix: t.prefix, user: d.users.find((u) => u.id === t.user_id)?.email || "—", created_at: t.created_at, last_used_at: t.last_used_at || null, expires_at: t.expires_at, revoked: !!t.revoked_at, expired: Date.parse(t.expires_at) < Date.now() })),
      calls_24h: calls.filter((e) => Date.parse(e.at) > Date.now() - DAY).length,
      recent_calls: calls.slice(-15).reverse(),
    });
  });
  app.post("/api/admin/tokens/:id/revoke", (req, res) => {
    const c = adminCtx(req);
    S.mutateDb((d) => { const t = tokensOf(d).find((x) => x.id === req.params.id); if (!t) throw err(404, "Token not found."); t.revoked_at = t.revoked_at || S.now(); });
    audit(c, "ADMIN_TOKEN_REVOKED", { token: req.params.id });
    res.json({ ok: true });
  });

  // ============================================================ personal API tokens (family users)
  function sessionUser(req) {
    const uid = sessions.get(cookie(req, "sk") || ""); if (!uid) throw err(401, "Please log in.");
    const u = S.db().users.find((x) => x.id === uid); if (!u) throw err(401, "Please log in.");
    return u;
  }
  app.get("/api/tokens", (req, res) => {
    const u = sessionUser(req); const d = S.db(); const st = settings(d);
    res.json({ api_enabled: st.api_enabled, mcp_enabled: st.mcp_enabled, mcp_url: appUrl(req) + "/mcp", api_base: appUrl(req) + "/api/v1",
      tokens: tokensOf(d).filter((t) => t.user_id === u.id && !t.revoked_at).map((t) => ({ id: t.id, name: t.name, prefix: t.prefix, created_at: t.created_at, last_used_at: t.last_used_at || null, expires_at: t.expires_at })) });
  });
  app.post("/api/tokens", (req, res) => {
    const u = sessionUser(req); const st = settings();
    if (!st.api_enabled && !st.mcp_enabled) throw err(403, "Connecting AI assistants is turned off for SehatKatha right now.");
    const name = String(req.body?.name || "").trim().slice(0, 40) || "AI assistant";
    const secret = "skt_" + crypto.randomBytes(24).toString("base64url");
    const t = { id: S.id("tok_"), user_id: u.id, name, prefix: secret.slice(0, 10), hash: crypto.createHash("sha256").update(secret).digest("hex"), created_at: S.now(), expires_at: new Date(Date.now() + 90 * DAY).toISOString() };
    S.mutateDb((d) => { if (tokensOf(d).filter((x) => x.user_id === u.id && !x.revoked_at).length >= 5) throw err(400, "You can have up to 5 tokens. Revoke one first."); tokensOf(d).push(t); });
    const m = membershipOf(S.db(), u.id); if (m) S.logActivity(m.family_id, u.id, null, "API_TOKEN_CREATED");
    plog("api", "TOKEN_CREATED", { user: u.email });
    res.json({ id: t.id, token: secret, expires_at: t.expires_at });
  });
  app.delete("/api/tokens/:id", (req, res) => {
    const u = sessionUser(req);
    S.mutateDb((d) => { const t = tokensOf(d).find((x) => x.id === req.params.id && x.user_id === u.id); if (!t) throw err(404, "Token not found."); t.revoked_at = S.now(); });
    const m = membershipOf(S.db(), u.id); if (m) S.logActivity(m.family_id, u.id, null, "API_TOKEN_REVOKED");
    res.json({ ok: true });
  });

  // Notes proposed by an AI assistant wait here until the user confirms them in the app (never auto-saved).
  const drafts = new Map();
  setInterval(() => { for (const [k, v] of drafts) if (Date.now() - v.created > 24 * 36e5) drafts.delete(k); }, 36e5).unref();
  app.get("/api/drafts/:id", (req, res) => {
    const u = sessionUser(req); const dr = drafts.get(req.params.id);
    if (!dr || dr.user_id !== u.id) throw err(404, "This note has expired. Ask your assistant again.");
    res.json({ text: dr.text, member_id: dr.member_id });
  });
  app.delete("/api/drafts/:id", (req, res) => { const u = sessionUser(req); const dr = drafts.get(req.params.id); if (dr?.user_id === u.id) drafts.delete(req.params.id); res.json({ ok: true }); });

  // ============================================================ tools (shared by REST /api/v1 and MCP)
  const need = (v, msg) => { if (!v) throw err(400, msg); return v; };
  const call = async (u, method, p, body) => {
    const r = await asUser(u.id, method, p, body);
    if (r.status >= 400) throw err(r.status, r.data?.error || "That didn't work.");
    return r.data;
  };
  const TOOLS = [
    { name: "list_my_members", kind: "read", description: "List the family profiles you can see in SehatKatha.", schema: { type: "object", properties: {} },
      run: async (u) => { const me = await call(u, "GET", "/api/me"); return { data: me.members, text: me.members.length ? me.members.map((m) => `${m.name} (${m.relation}) — id ${m.id}`).join("\n") : "No profiles are shared with you yet." }; } },
    { name: "get_member_summary", kind: "read", description: "A person's profile: age, blood group, allergies, long-term conditions, current medicines and medicine reactions.", schema: { type: "object", properties: { member_id: { type: "string" } }, required: ["member_id"] },
      run: async (u, a) => { const r = await call(u, "GET", `/api/members/${encodeURIComponent(need(a.member_id, "member_id is required."))}`); const p = r.record.profile || {};
        const meds = L.currentMeds(r.record).map(L.fmtMed);
        const data = { name: r.member.name, relation: r.member.relation, age_or_dob: p.dob_or_age || null, blood_group: p.blood_group || null, allergies: L.asList(p.allergies), long_term_conditions: L.asList(p.long_term_conditions), current_medicines: meds, medicine_reactions: r.record.medicineExperiences.map((m) => `${m.medicine_name}: ${m.effect}`) };
        return { data, text: [`${data.name} (${data.relation})`, `Age/DOB: ${data.age_or_dob || "—"} · Blood group: ${data.blood_group || "—"}`, `Allergies: ${data.allergies.join(", ") || "none recorded"}`, `Long-term conditions: ${data.long_term_conditions.join(", ") || "none recorded"}`, `Current medicines: ${meds.join("; ") || "none recorded"}`, `Medicine reactions: ${data.medicine_reactions.join("; ") || "none recorded"}`].join("\n"), member_id: r.member.id }; } },
    { name: "get_active_episodes", kind: "read", description: "Illness episodes that are still open, with their most recent logs.", schema: { type: "object", properties: { member_id: { type: "string" } }, required: ["member_id"] },
      run: async (u, a) => { const r = await call(u, "GET", `/api/members/${encodeURIComponent(need(a.member_id, "member_id is required."))}`);
        const eps = r.record.episodes.filter((e) => L.OPEN_STATUSES.includes(e.status)).map((e) => ({ id: e.id, title: e.title, status: e.status, start_date: e.start_date, recent_logs: r.record.logs.filter((l) => l.episode_id === e.id).sort((x, y) => String(y.event_time).localeCompare(x.event_time)).slice(0, 5).map((l) => `${l.event_time} — ${L.logLine(l)}`) }));
        return { data: eps, member_id: r.member.id, text: eps.length ? eps.map((e) => `${e.title} — ${e.status} since ${e.start_date}\n  ${e.recent_logs.join("\n  ") || "no logs"}`).join("\n") : `${r.member.name} has no open episodes.` }; } },
    { name: "ask_records", kind: "read", description: "Ask a question about a person's records. Answers come only from the records, with sources.", schema: { type: "object", properties: { question: { type: "string" }, member_id: { type: "string" } }, required: ["question"] },
      run: async (u, a) => { const r = await call(u, "POST", "/api/ask", { question: need(String(a.question || "").trim(), "question is required."), member_id: a.member_id || undefined });
        if (r.need_member) return { data: r, text: "Which person? Call again with member_id. Options: " + r.members.map((m) => `${m.name} (${m.id})`).join(", ") };
        return { data: r, member_id: r.member.id, text: `${r.answer}${r.sources?.length ? "\nSources: " + r.sources.map((s) => `${s.type} ${s.date || ""} ${s.title || ""}`.trim()).join("; ") : ""}` }; } },
    { name: "get_doctor_brief", kind: "read", description: "The Doctor View summary for a person (AI-free, built from the records).", schema: { type: "object", properties: { member_id: { type: "string" } }, required: ["member_id"] },
      run: async (u, a) => { const r = await call(u, "GET", `/api/members/${encodeURIComponent(need(a.member_id, "member_id is required."))}/doctor-view`); return { data: r.view, text: r.speech, member_id: a.member_id }; } },
    { name: "log_note", kind: "write", description: "Propose a health note (e.g. 'Aarav had fever 101 at 9 pm'). It is NOT saved: the user reviews and confirms it in SehatKatha using the returned link.", schema: { type: "object", properties: { text: { type: "string" }, member_id: { type: "string" } }, required: ["text"] },
      run: async (u, a, req) => { const text = need(String(a.text || "").trim(), "text is required.").slice(0, 2000);
        if (a.member_id) await call(u, "GET", `/api/members/${encodeURIComponent(a.member_id)}/doctor-view`); // access check
        const id = crypto.randomBytes(12).toString("base64url"); drafts.set(id, { user_id: u.id, text, member_id: a.member_id || "", created: Date.now() });
        const link = `${appUrl(req)}/#log${a.member_id ? "/" + encodeURIComponent(a.member_id) : ""}?draft=${id}`;
        return { data: { status: "pending_confirmation", confirm_url: link }, member_id: a.member_id || null, text: `Not saved yet. Open this link to review and confirm the note in SehatKatha: ${link}` }; } },
    { name: "add_visit_point", kind: "write", description: "Add a point to discuss at the person's next doctor visit. The original wording is kept.", schema: { type: "object", properties: { member_id: { type: "string" }, text: { type: "string" }, visit_id: { type: "string" } }, required: ["member_id", "text"] },
      run: async (u, a) => { const r = await call(u, "POST", `/api/members/${encodeURIComponent(need(a.member_id, "member_id is required."))}/points`, { original_text: need(String(a.text || "").trim(), "text is required."), visit_id: a.visit_id || undefined }); return { data: r, member_id: a.member_id, text: `Added to the visit points: “${r.chosen_text}”.` }; } },
    { name: "create_share_link", kind: "write", description: "Create a read-only Doctor Brief (kind=brief) or Emergency Card (kind=card) link for a person.", schema: { type: "object", properties: { member_id: { type: "string" }, kind: { type: "string", enum: ["brief", "card"] } }, required: ["member_id"] },
      run: async (u, a) => { const kind = a.kind === "card" ? "card" : "brief"; const mid = encodeURIComponent(need(a.member_id, "member_id is required."));
        const g = await call(u, "POST", `/api/members/${mid}/share/${kind}/generate`, {});
        const s = await call(u, "POST", `/api/members/${mid}/share/${kind}/share`, { share_id: g.share.share_id });
        return { data: { share_id: s.share.share_id, url: s.url, kind }, member_id: a.member_id, text: `Link ready (revoke any time with revoke_share): ${s.url}` }; } },
    { name: "revoke_share", kind: "write", description: "Stop a Doctor Brief or Emergency Card link from working.", schema: { type: "object", properties: { member_id: { type: "string" }, kind: { type: "string", enum: ["brief", "card"] }, share_id: { type: "string" } }, required: ["member_id", "share_id"] },
      run: async (u, a) => { const kind = a.kind === "card" ? "card" : "brief"; await call(u, "POST", `/api/members/${encodeURIComponent(need(a.member_id, "member_id is required."))}/share/${kind}/revoke`, { share_id: need(a.share_id, "share_id is required.") }); return { data: { revoked: true }, member_id: a.member_id, text: "The link no longer works." }; } },
  ];
  async function runTool(u, name, args, req, via) {
    const t = TOOLS.find((x) => x.name === name); if (!t) throw err(404, `Unknown tool: ${name}`);
    const r = await t.run(u, args || {}, req);
    const m = membershipOf(S.db(), u.id);
    if (m) S.logActivity(m.family_id, u.id, r.member_id || null, `MCP:${name}`, { via });
    plog("api", `${via.toUpperCase()}:${name}`, { user: u.email });
    return r;
  }

  function bearerUser(req) {
    const h = String(req.headers.authorization || ""); const tok = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
    if (!tok) throw err(401, "Add an Authorization: Bearer <token> header. Create a token in SehatKatha → Settings → AI assistants.");
    const hash = crypto.createHash("sha256").update(tok).digest("hex");
    const d = S.db(); const t = tokensOf(d).find((x) => x.hash === hash);
    if (!t || t.revoked_at) throw err(401, "This token was revoked or doesn't exist.");
    if (Date.parse(t.expires_at) < Date.now()) throw err(401, "This token has expired. Create a new one in Settings.");
    const u = d.users.find((x) => x.id === t.user_id);
    if (!u || u.deactivated || u.pending) throw err(401, "This account can't use the API.");
    if (!t.last_used_at || Date.now() - Date.parse(t.last_used_at) > 6e4) S.mutateDb((dd) => { const x = tokensOf(dd).find((y) => y.id === t.id); if (x) x.last_used_at = S.now(); });
    return u;
  }

  // ------------------------------------------------------------ curated REST API
  const v1 = (method, p, tool, argsOf) => app[method](p, async (req, res) => {
    if (!settings().api_enabled) throw err(503, "The SehatKatha API is turned off.");
    const u = bearerUser(req);
    const r = await runTool(u, tool, argsOf(req), req, "api");
    res.json({ tool, result: r.data, text: r.text, notice: SAFETY });
  });
  v1("get", "/api/v1/members", "list_my_members", () => ({}));
  v1("get", "/api/v1/members/:id/summary", "get_member_summary", (req) => ({ member_id: req.params.id }));
  v1("get", "/api/v1/members/:id/episodes", "get_active_episodes", (req) => ({ member_id: req.params.id }));
  v1("get", "/api/v1/members/:id/doctor-brief", "get_doctor_brief", (req) => ({ member_id: req.params.id }));
  v1("post", "/api/v1/ask", "ask_records", (req) => req.body || {});
  v1("post", "/api/v1/notes", "log_note", (req) => req.body || {});
  v1("post", "/api/v1/members/:id/points", "add_visit_point", (req) => ({ ...(req.body || {}), member_id: req.params.id }));
  v1("post", "/api/v1/members/:id/share-links", "create_share_link", (req) => ({ ...(req.body || {}), member_id: req.params.id }));
  v1("post", "/api/v1/members/:id/share-links/:sid/revoke", "revoke_share", (req) => ({ ...(req.body || {}), member_id: req.params.id, share_id: req.params.sid }));

  // ------------------------------------------------------------ MCP server (Streamable HTTP, JSON responses)
  app.get("/mcp", (req, res) => res.status(405).set("Allow", "POST").json({ error: "Use POST for MCP requests." }));
  app.post("/mcp", async (req, res) => {
    const rpcErr = (id, code, message, status = 200) => res.status(status).json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
    if (!settings().mcp_enabled) return rpcErr(req.body?.id, -32001, "MCP access to SehatKatha is turned off by the administrator.", 503);
    let u;
    try { u = bearerUser(req); } catch (e) { res.set("WWW-Authenticate", 'Bearer realm="SehatKatha"'); return rpcErr(req.body?.id, -32001, e.message, 401); }
    const msgs = Array.isArray(req.body) ? req.body : [req.body];
    const out = [];
    for (const m of msgs) {
      if (!m || m.jsonrpc !== "2.0" || typeof m.method !== "string") { out.push({ jsonrpc: "2.0", id: m?.id ?? null, error: { code: -32600, message: "Invalid request" } }); continue; }
      if (m.id === undefined) continue; // notification (e.g. notifications/initialized)
      try {
        let result;
        if (m.method === "initialize") result = { protocolVersion: m.params?.protocolVersion || "2025-06-18", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "sehatkatha", version: "1.0.0" }, instructions: `SehatKatha family health diary for ${u.name}. ${SAFETY} Notes are never saved without the user's confirmation in the app.` };
        else if (m.method === "ping") result = {};
        else if (m.method === "tools/list") result = { tools: TOOLS.map((t) => ({ name: t.name, description: `${t.description} ${SAFETY}`, inputSchema: t.schema, annotations: { readOnlyHint: t.kind === "read" } })) };
        else if (m.method === "tools/call") {
          try { const r = await runTool(u, m.params?.name, m.params?.arguments, req, "mcp"); result = { content: [{ type: "text", text: `${r.text}\n\n${SAFETY}` }], structuredContent: { result: r.data } }; }
          catch (e) { result = { content: [{ type: "text", text: e.message || "That didn't work." }], isError: true }; }
        } else { out.push({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } }); continue; }
        out.push({ jsonrpc: "2.0", id: m.id, result });
      } catch (e) { out.push({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: e.message } }); }
    }
    if (!out.length) return res.status(202).end();
    res.json(Array.isArray(req.body) ? out : out[0]);
  });

  return { asUser };
}

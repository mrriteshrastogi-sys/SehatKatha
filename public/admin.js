// SehatKatha admin console (platform owner). Shows accounts, families, access, links, logs and
// system health only — never symptoms, readings, documents or AI text (health data stays in each family's Drive).
"use strict";
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const main = $("#amain"), nav = $("#anav");
let ME = null;

async function api(path, opts = {}) {
  const o = { method: opts.method || (opts.body !== undefined ? "POST" : "GET"), headers: {} };
  if (opts.body !== undefined) { o.headers["content-type"] = "application/json"; o.body = JSON.stringify(opts.body); }
  const r = await fetch(path, o);
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { location.href = "/#login?msg=" + encodeURIComponent("Log in with an admin account to open the admin console."); throw new Error("Please log in."); }
  if (!r.ok) { const e = new Error(j.error || `Something went wrong (${r.status}).`); e.status = r.status; throw e; }
  return j;
}
function toast(msg, ms = 3200) { $(".toast")?.remove(); const t = document.createElement("div"); t.className = "toast"; t.setAttribute("role", "status"); t.textContent = msg; document.body.append(t); setTimeout(() => t.remove(), ms); }
const fmtDT = (s) => { if (!s) return "—"; const d = new Date(s); return isNaN(d) ? String(s) : d.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }); };
const fmtD = (s) => { if (!s) return "—"; const d = new Date(s); return isNaN(d) ? String(s) : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); };
function ago(s) { if (!s) return "never"; const m = Math.round((Date.now() - Date.parse(s)) / 60000); if (m < 1) return "just now"; if (m < 60) return m + " min ago"; const h = Math.round(m / 60); if (h < 24) return h + " h ago"; return Math.round(h / 24) + " d ago"; }
const chip = (t, tone = "") => `<span class="chip ${tone}">${esc(t)}</span>`;
const STATUS_TONE = { active: "green", pending: "amber", deactivated: "grey", pass: "green", fail: "red", warn: "amber", skip: "grey" };
const stat = (l, v, s = "") => `<div class="stat"><div class="l">${esc(l)}</div><div class="v">${esc(v)}</div><div class="s">${esc(s)}</div></div>`;
const head = (title, sub, actions = "") => `<div class="ahead"><div class="grow"><h1>${esc(title)}</h1><p class="mute">${sub}</p></div>${actions}</div>`;
function busy(btn, text) { const old = btn.innerHTML; btn.disabled = true; btn.textContent = text; return () => { btn.disabled = false; btn.innerHTML = old; }; }
function ask(text, word) { const v = prompt(`${text}\n\nType ${word} to confirm.`); return v === word; }
const go = (h) => { if (location.hash === "#" + h) router(); else location.hash = h; };
const evText = (e) => Object.entries(e).filter(([k]) => !["id", "type", "event", "at"].includes(k)).map(([k, v]) => `${k}: ${v}`).join(" · ");

// ------------------------------------------------------------------ navigation (Figma: AdminNav)
const NAV = [
  ["OPERATIONS", [["overview", "Overview"], ["users", "Users"], ["families", "Families"], ["data", "Data"], ["activity", "Activity & logs"]]],
  ["PROTECT", [["security", "Security"], ["backup", "Backup & restore"]]],
  ["CONNECT", [["api", "API & MCP"], ["integrations", "Integrations & email"], ["settings", "Settings"]]],
];
function drawNav(cur, pending = 0) {
  nav.innerHTML = `<div class="brand">SehatKatha</div><div class="sub">Admin console</div>
  ${NAV.map(([sec, items]) => `<div class="sec">${sec}</div>` + items.map(([k, l]) => `<a href="#${k}" class="${cur === k ? "on" : ""}" ${cur === k ? 'aria-current="page"' : ""}>${esc(l)}${k === "users" && pending ? `<span class="n" aria-label="${pending} waiting">${pending}</span>` : ""}</a>`).join("")).join("")}
  <div class="foot"><div class="mute" style="color:#9fd6cf">${esc(ME?.user?.email || "")}</div><a href="/#home">Open the family app</a><a href="#" id="alogout">Log out</a></div>`;
  $("#alogout").onclick = async (e) => { e.preventDefault(); await fetch("/api/logout", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }); location.href = "/#login"; };
  $$("a", nav).forEach((a) => a.addEventListener("click", () => { nav.classList.remove("open"); $("#menu").setAttribute("aria-expanded", "false"); }));
}
$("#menu").onclick = () => { const o = nav.classList.toggle("open"); $("#menu").setAttribute("aria-expanded", String(o)); };

const routes = { overview, users, families, data, activity, security, backup, api: apiPage, integrations, settings };
let pendingCount = 0;
async function router() {
  const [name = "overview", ...args] = location.hash.slice(1).split("/");
  const fn = routes[name] ? name : "overview";
  drawNav(fn, pendingCount);
  main.innerHTML = `<p class="mute">Loading…</p>`;
  try { await routes[fn](...args.map(decodeURIComponent)); document.title = `${NAV.flatMap((x) => x[1]).find((x) => x[0] === fn)?.[1] || "Admin"} · SehatKatha admin`; }
  catch (e) { main.innerHTML = `<div class="banner red">${esc(e.message)}</div><button id="retry">Try again</button>`; $("#retry").onclick = router; }
  main.focus?.();
}
window.addEventListener("hashchange", router);

(async function boot() {
  try { ME = await api("/api/me"); } catch { return; }
  if (!ME.platform_admin) {
    nav.innerHTML = ""; main.style.marginLeft = "0";
    main.innerHTML = `<div class="card" style="max-width:520px;margin:60px auto"><h1>Admin console</h1><p>This area is only for the people who run SehatKatha. Your account (${esc(ME.user?.email)}) isn't a platform admin.</p><p class="mute">Family Admins manage their family from <b>Family &amp; access</b> in the app.</p><a class="btn primary" href="/#home">Back to the app</a></div>`;
    return;
  }
  try { pendingCount = (await api("/api/admin/users")).filter((u) => u.status === "pending").length; } catch {}
  router();
})();

// ------------------------------------------------------------------ Overview
async function overview() {
  const o = await api("/api/admin/overview");
  const c = o.counts, s = o.security?.summary;
  main.innerHTML = head("Overview", `Everything here is account and system data. Health records live in each family's own Drive and are never shown in this console.`, `<button id="runsec" class="primary">Run security check</button>`) + `
  <div class="stats">
    ${stat("Users", c.users, `+${c.users_week} this week`)}
    ${stat("Families", c.families, `${c.active_families} active in the last 7 days`)}
    ${stat("Profiles", c.profiles, "people being tracked")}
    ${stat("Live share links", c.shares_live, `${c.briefs} briefs · ${c.cards} emergency cards`)}
    ${stat("Platform admins", c.platform_admins, "can open this console")}
    ${stat("Security", s ? `${s.pass}/${s.pass + s.fail + s.warn + s.skip}` : "—", s ? `${s.fail} failing · ${s.warn} warnings · ${ago(o.security.at)}` : "never run")}
  </div>
  <div class="cols">
    <div>
      <div class="card"><h3 style="margin-top:0">Needs your attention</h3>
        ${o.alerts.length ? o.alerts.map((a) => `<div class="banner ${a.tone === "red" ? "red" : a.tone === "teal" ? "teal" : ""} row"><span class="grow">${esc(a.text)}</span>${a.go ? `<a class="btn small" href="#${a.go}">Open</a>` : ""}</div>`).join("") : `<p class="mute">Nothing right now.</p>`}
      </div>
      <div class="card"><h3 style="margin-top:0">Recent system events</h3>
        <table class="tbl"><tbody>${o.recent.slice(0, 10).map((e) => `<tr><td class="mono">${esc(e.event)}</td><td>${esc(evText(e))}</td><td class="mute" style="white-space:nowrap">${ago(e.at)}</td></tr>`).join("") || `<tr><td class="mute">No events yet.</td></tr>`}</tbody></table>
        <p><a href="#activity/logs">All logs →</a></p>
      </div>
    </div>
    <div>
      <div class="card"><h3 style="margin-top:0">System</h3>
        <table class="tbl"><tbody>
          <tr><td>AI</td><td>${o.ai.enabled ? chip("On", "green") : chip("Demo mode (no API key)", "amber")} <span class="mono">${esc(o.ai.model)}</span></td></tr>
          <tr><td>Google sign-in &amp; Drive</td><td>${o.google.configured ? chip("Configured", "green") : chip("Not configured", "grey")}</td></tr>
          <tr><td>REST API</td><td>${o.api_enabled ? chip("On", "green") : chip("Off", "grey")}</td></tr>
          <tr><td>MCP server</td><td>${o.mcp_enabled ? chip("On", "green") : chip("Off", "grey")}</td></tr>
          <tr><td>Last backup</td><td>${o.backup ? `${fmtDT(o.backup.created_at)}` : chip("None yet", "amber")}</td></tr>
        </tbody></table>
      </div>
      <div class="card"><h3 style="margin-top:0">Privacy promise</h3><p class="note">This console shows who has an account, which family they belong to, roles, access, share links (tokens hidden) and logs. It never shows symptoms, readings, medicines, documents or AI answers.</p></div>
    </div>
  </div>`;
  $("#runsec").onclick = async (e) => { const done = busy(e.target, "Checking…"); try { await api("/api/admin/security/run", { body: {} }); go("security"); } catch (x) { toast(x.message); done(); } };
}

// ------------------------------------------------------------------ Users
async function users(tab = "all") {
  const list = await api("/api/admin/users");
  pendingCount = list.filter((u) => u.status === "pending").length; drawNav("users", pendingCount);
  const shown = list.filter((u) => tab === "all" ? u.status === "active" : u.status === tab);
  const n = (s) => list.filter((u) => u.status === s).length;
  main.innerHTML = head("Users", "Everyone with a SehatKatha account. Make someone a platform admin, approve new sign-ups, or deactivate an account.") + `
  <div class="atabs" role="tablist">
    <a href="#users" class="${tab === "all" ? "on" : ""}">Active (${n("active")})</a>
    <a href="#users/pending" class="${tab === "pending" ? "on" : ""}">Waiting for approval (${n("pending")})</a>
    <a href="#users/deactivated" class="${tab === "deactivated" ? "on" : ""}">Deactivated (${n("deactivated")})</a>
  </div>
  <div class="filters"><input id="q" type="search" placeholder="Search name or email" aria-label="Search users"></div>
  <div class="tscroll"><table class="tbl" id="ut"><thead><tr><th>Name</th><th>Email</th><th>Family &amp; role</th><th>Sign-in</th><th>Platform role</th><th>Joined</th><th>Last login</th><th></th></tr></thead><tbody>
  ${shown.map((u) => `<tr data-q="${esc((u.name + " " + u.email).toLowerCase())}">
    <td><b>${esc(u.name)}</b></td><td>${esc(u.email)}</td>
    <td>${u.family ? `${esc(u.family.name)} · ${u.family.role === "family_admin" ? "Family Admin" : "Family Member"}` : `<span class="mute">No family</span>`}</td>
    <td>${esc(u.signin)}</td>
    <td>${u.platform_admin ? chip(u.admin_from_env ? "Admin (from .env)" : "Admin", "") : `<span class="mute">User</span>`}</td>
    <td>${fmtD(u.created_at)}</td><td>${ago(u.last_login_at)}</td>
    <td style="text-align:right">${userActions(u)}</td></tr>`).join("") || `<tr><td colspan="8" class="mute">No one here.</td></tr>`}
  </tbody></table></div>
  <p class="note">Admins listed in <span class="mono">PLATFORM_ADMIN_EMAILS</span> in the server's .env can't be removed here. You can't change your own account, and there is always at least one admin.</p>`;
  $("#q").oninput = (e) => { const q = e.target.value.toLowerCase().trim(); $$("#ut tbody tr[data-q]").forEach((r) => (r.hidden = q && !r.dataset.q.includes(q))); };
  $$("[data-act]").forEach((b) => (b.onclick = async () => {
    const [id, action] = b.dataset.act.split(":");
    const u = list.find((x) => x.id === id);
    const msgs = { deactivate: `Deactivate ${u.email}? They are signed out at once and can't log in until you reactivate them. Their family's records are not touched.`, make_admin: `Make ${u.email} a platform admin? They will be able to open this console.`, remove_admin: `Remove admin rights from ${u.email}?`, reject: `Reject the sign-up from ${u.email}? The account is deactivated.` };
    if (msgs[action] && !confirm(msgs[action])) return;
    const done = busy(b, "…");
    try { await api(`/api/admin/users/${id}`, { body: { action } }); toast("Saved."); router(); } catch (e) { toast(e.message); done(); }
  }));
}
function userActions(u) {
  const me = u.id === ME.user.id;
  if (me) return `<span class="mute">You</span>`;
  const b = (a, l, cls = "") => `<button class="small ${cls}" data-act="${u.id}:${a}">${l}</button>`;
  if (u.status === "pending") return b("approve", "Approve", "primary") + " " + b("reject", "Reject");
  if (u.status === "deactivated") return b("reactivate", "Reactivate");
  return (u.platform_admin ? (u.admin_from_env ? "" : b("remove_admin", "Remove admin")) : b("make_admin", "Make admin")) + " " + b("deactivate", "Deactivate", "danger");
}

// ------------------------------------------------------------------ Families
async function families(id) {
  const list = await api("/api/admin/families");
  main.innerHTML = head("Families", "A directory of family workspaces: who runs each one, how many profiles and people, storage and share links. No health details.") + `
  <div class="filters"><input id="q" type="search" placeholder="Search family or admin email" aria-label="Search families"></div>
  <div class="tscroll"><table class="tbl" id="ft"><thead><tr><th>Family</th><th>Family Admin</th><th>Profiles</th><th>People</th><th>Invites</th><th>Storage</th><th>Live links</th><th>Created</th><th>Last activity</th></tr></thead><tbody>
  ${list.map((f) => `<tr class="click" tabindex="0" data-id="${f.id}" data-q="${esc((f.name + " " + f.admin_email).toLowerCase())}"><td><b>${esc(f.name)}</b></td><td>${esc(f.admin_email)}</td><td>${f.profiles}${f.archived_profiles ? ` <span class="mute">(+${f.archived_profiles} archived)</span>` : ""}</td><td>${f.people}</td><td>${f.invites}</td><td>${esc(f.storage)}${f.sync ? ` · ${esc(f.sync)}` : ""}</td><td>${f.shares_live}</td><td>${fmtD(f.created_at)}</td><td>${ago(f.last_activity)}</td></tr>`).join("") || `<tr><td colspan="9" class="mute">No families yet.</td></tr>`}
  </tbody></table></div>`;
  $("#q").oninput = (e) => { const q = e.target.value.toLowerCase().trim(); $$("#ft tbody tr[data-q]").forEach((r) => (r.hidden = q && !r.dataset.q.includes(q))); };
  $$("#ft tr[data-id]").forEach((r) => { r.onclick = () => go("families/" + r.dataset.id); r.onkeydown = (e) => e.key === "Enter" && r.onclick(); });
  if (id) familyDrawer(id);
}
async function familyDrawer(id) {
  const f = await api("/api/admin/families/" + encodeURIComponent(id));
  const close = () => go("families");
  const wrap = document.createElement("div");
  wrap.innerHTML = `<div class="scrim"></div><aside class="drawer" role="dialog" aria-modal="true" aria-label="${esc(f.name)}">
    <div class="row"><h2 class="grow" style="margin:0">${esc(f.name)}</h2><button class="ghost small" id="dclose" aria-label="Close">✕</button></div>
    <p class="mute">Created ${fmtD(f.created_at)} · ${f.activity_30d} actions in the last 30 days · ${esc(f.storage)}</p>
    <h3>People</h3>
    <table class="tbl"><thead><tr><th>Email</th><th>Role</th><th>Status</th><th>Profiles</th></tr></thead><tbody>
    ${f.memberships.map((m) => `<tr><td>${esc(m.email)}</td><td>${m.role === "family_admin" ? "Family Admin" : "Family Member"}</td><td>${chip(m.status, STATUS_TONE[m.status] || "")}</td><td>${esc(m.profiles_granted)}</td></tr>`).join("")}
    </tbody></table>
    <h3>Actions</h3>
    <div class="stack">
      <div class="card"><b>Make someone else the Family Admin</b><p class="note">Use this when the Family Admin has lost access. The current admin becomes a Family Member.</p>
        <div class="row"><select id="tm" class="grow" aria-label="New Family Admin">${f.memberships.filter((m) => m.role !== "family_admin" && m.status === "active").map((m) => `<option value="${m.id}">${esc(m.email)}</option>`).join("") || `<option value="">No other active person</option>`}</select><button id="tbtn">Transfer</button></div></div>
      <div class="card danger-zone"><b>Revoke this family's share links</b><p class="note">${f.shares_live} live doctor brief / emergency card links stop opening at once.</p><button class="danger" id="rbtn" ${f.shares_live ? "" : "disabled"}>Revoke links</button></div>
      <div class="card"><b>Activity export</b><p class="note">A CSV of actions (who, what, when, which profile). No health details.</p><a class="btn" href="/api/admin/families/${encodeURIComponent(f.id)}/activity.csv">Download CSV</a></div>
    </div></aside>`;
  document.body.append(wrap);
  const kill = () => { wrap.remove(); window.removeEventListener("hashchange", kill); };
  window.addEventListener("hashchange", kill);
  $(".scrim", wrap).onclick = close; $("#dclose").onclick = close; $("#dclose").focus();
  wrap.onkeydown = (e) => e.key === "Escape" && close();
  $("#tbtn").onclick = async (e) => { const v = $("#tm").value; if (!v) return; if (!confirm("Make this person the Family Admin?")) return; const done = busy(e.target, "Saving…"); try { await api(`/api/admin/families/${f.id}/transfer`, { body: { membership_id: v } }); toast("Family Admin changed."); kill(); router(); } catch (x) { toast(x.message); done(); } };
  $("#rbtn").onclick = async (e) => { if (!confirm(`Revoke all ${f.shares_live} live links for ${f.name}?`)) return; const done = busy(e.target, "Revoking…"); try { const r = await api(`/api/admin/families/${f.id}/revoke-shares`, { body: {} }); toast(`${r.revoked ?? 0} link(s) revoked.`); kill(); router(); } catch (x) { toast(x.message); done(); } };
}

// ------------------------------------------------------------------ Data tables (app DB only)
async function data(table) {
  const tables = await api("/api/admin/data");
  table = table || tables[0].name;
  const t = await api("/api/admin/data/" + encodeURIComponent(table));
  const cols = [...new Set(t.rows.flatMap((r) => Object.keys(r)))];
  main.innerHTML = head("Data", `Read-only view of the app database (accounts, roles, access, links, activity). Secrets are hidden. Health records aren't in this database.`) + `
  <div class="atabs">${tables.map((x) => `<a href="#data/${x.name}" class="${x.name === table ? "on" : ""}">${esc(x.name)} (${x.count})</a>`).join("")}</div>
  <div class="filters"><input id="q" type="search" placeholder="Filter rows" aria-label="Filter rows"><span class="mute">${t.rows.length} row(s)${t.rows.length >= 500 ? " — newest 500 shown" : ""}</span></div>
  <div class="tscroll"><table class="tbl" id="dt"><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>
  ${t.rows.map((r) => `<tr data-q="${esc(JSON.stringify(r).toLowerCase())}">${cols.map((c) => `<td class="${/id$|token|prefix/.test(c) ? "mono" : ""}">${esc(typeof r[c] === "object" && r[c] !== null ? JSON.stringify(r[c]) : r[c] ?? "")}</td>`).join("")}</tr>`).join("") || `<tr><td class="mute">Empty.</td></tr>`}
  </tbody></table></div>`;
  $("#q").oninput = (e) => { const q = e.target.value.toLowerCase().trim(); $$("#dt tbody tr[data-q]").forEach((r) => (r.hidden = q && !r.dataset.q.includes(q))); };
}

// ------------------------------------------------------------------ Activity & logs
async function activity(tab = "family", ...rest) {
  if (tab === "logs") return logs(rest[0] || "");
  const qs = new URLSearchParams(); for (const k of ["family", "action", "days"]) if (window.__af?.[k]) qs.set(k, window.__af[k]);
  const a = await api("/api/admin/activity?" + qs);
  const f = window.__af || {};
  main.innerHTML = head("Activity & logs", "What people did in the app (no health details), plus system logs: sign-ins, admin actions, API calls and errors.") + tabsAL("family") + `
  <div class="filters">
    <select id="ff" aria-label="Family"><option value="">All families</option>${a.families.map((x) => `<option value="${x.id}" ${f.family === x.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select>
    <select id="fa" aria-label="Action"><option value="">All actions</option>${a.actions.map((x) => `<option ${f.action === x ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>
    <select id="fd" aria-label="Period"><option value="">All time</option>${[1, 7, 30, 90].map((n) => `<option value="${n}" ${String(f.days) === String(n) ? "selected" : ""}>Last ${n} day${n > 1 ? "s" : ""}</option>`).join("")}</select>
  </div>
  <div class="tscroll"><table class="tbl"><thead><tr><th>When</th><th>Family</th><th>User</th><th>Action</th><th>Profile</th><th>Doc type</th></tr></thead><tbody>
  ${a.rows.map((r) => `<tr><td>${fmtDT(r.at)}</td><td>${esc(r.family)}</td><td>${esc(r.user)}</td><td class="mono">${esc(r.action)}</td><td class="mono">${esc(r.member_profile_id || "")}</td><td>${esc(r.doc_types.join(", "))}</td></tr>`).join("") || `<tr><td colspan="6" class="mute">No activity matches.</td></tr>`}
  </tbody></table></div>`;
  const upd = () => { window.__af = { family: $("#ff").value, action: $("#fa").value, days: $("#fd").value }; router(); };
  $("#ff").onchange = $("#fa").onchange = $("#fd").onchange = upd;
}
const tabsAL = (cur, sub = "") => `<div class="atabs"><a href="#activity" class="${cur === "family" ? "on" : ""}">Family activity</a>${["", "auth", "admin", "api", "error"].map((t) => `<a href="#activity/logs${t ? "/" + t : ""}" class="${cur === "logs" && sub === t ? "on" : ""}">${t ? { auth: "Sign-ins", admin: "Admin actions", api: "API & MCP calls", error: "Errors" }[t] : "All system logs"}</a>`).join("")}</div>`;
async function logs(type) {
  const ev = await api("/api/admin/logs?type=" + encodeURIComponent(type));
  main.innerHTML = head("Activity & logs", "System events kept on the server (newest 2,000). Error entries hold the route and status only — never request bodies.") + tabsAL("logs", type) + `
  <div class="tscroll"><table class="tbl"><thead><tr><th>When</th><th>Type</th><th>Event</th><th>Details</th></tr></thead><tbody>
  ${ev.map((e) => `<tr><td>${fmtDT(e.at)}</td><td>${chip(e.type, e.type === "error" ? "red" : e.type === "admin" ? "amber" : "")}</td><td class="mono">${esc(e.event)}</td><td>${esc(evText(e))}</td></tr>`).join("") || `<tr><td colspan="4" class="mute">Nothing logged yet.</td></tr>`}
  </tbody></table></div>`;
}

// ------------------------------------------------------------------ Security center
async function security() {
  const s = await api("/api/admin/security");
  const sum = s?.summary;
  main.innerHTML = head("Security", "Live checks against this server: sign-in walls, admin-only areas, family isolation, revoked links, file paths, headers and more.", `<button id="run" class="primary">${s ? "Run again" : "Run security check"}</button>`) + `
  ${s ? `<div class="stats">${stat("Passed", sum.pass)}${stat("Failed", sum.fail)}${stat("Warnings", sum.warn)}${stat("Last run", ago(s.at), s.by || "")}</div>
  <div class="card">${s.results.map((r) => `<div class="check"><span class="dot ${r.status}" aria-hidden="true">${{ pass: "✓", fail: "!", warn: "!", skip: "–" }[r.status]}</span><div class="grow"><b>${esc(r.name)}</b> ${chip(r.status, STATUS_TONE[r.status])}<div class="note">${esc(r.detail)}</div></div></div>`).join("")}</div>` : `<div class="card"><p>The security check has never been run on this server.</p></div>`}
  <h2>Emergency actions</h2>
  <div class="cols"><div class="card danger-zone"><b>Revoke every share link</b><p class="note">All doctor briefs and emergency cards across every family stop opening. Families can create new ones.</p><button class="danger" id="rall">Revoke all links</button></div>
  <div class="card danger-zone"><b>Sign out everyone</b><p class="note">Ends every session except yours. Use after a suspected leak. People simply log in again.</p><button class="danger" id="sall">Sign out everyone</button></div></div>`;
  $("#run").onclick = async (e) => { const done = busy(e.target, "Checking…"); try { await api("/api/admin/security/run", { body: {} }); toast("Security check finished."); router(); } catch (x) { toast(x.message); done(); } };
  $("#rall").onclick = async () => { if (!ask("Revoke every live share link for every family?", "REVOKE")) return; try { const r = await api("/api/admin/security/revoke-all-shares", { body: { confirm: "REVOKE" } }); toast(`${r.revoked} link(s) revoked.`); } catch (x) { toast(x.message); } };
  $("#sall").onclick = async () => { if (!confirm("Sign out everyone except you?")) return; try { const r = await api("/api/admin/security/sign-out-everyone", { body: {} }); toast(`${r.ended} session(s) ended.`); } catch (x) { toast(x.message); } };
}

// ------------------------------------------------------------------ Backup & restore
async function backup() {
  const b = await api("/api/admin/backups");
  main.innerHTML = head("Backup & restore", `Backs up the app database (accounts, families, access, links, activity, settings). Health records are files in each family's Drive and are backed up there.`, `<button id="mk" class="primary">Back up now</button>`) + `
  <div class="tscroll"><table class="tbl"><thead><tr><th>Backup</th><th>Taken</th><th>Size</th><th></th></tr></thead><tbody>
  ${b.backups.map((x) => `<tr><td class="mono">${esc(x.name)}</td><td>${fmtDT(x.created_at)}</td><td>${(x.size / 1024).toFixed(1)} KB</td><td style="text-align:right"><button class="small" data-v="${esc(x.name)}">Verify</button> <a class="btn small" href="/api/admin/backups/${encodeURIComponent(x.name)}/download">Download</a> <button class="small danger" data-r="${esc(x.name)}">Restore</button></td></tr>`).join("") || `<tr><td colspan="4" class="mute">No backups yet. Take one before changing settings or restoring.</td></tr>`}
  </tbody></table></div>
  <p class="note">Stored in <span class="mono">${esc(b.data_dir)}/backups</span>. Restoring first saves a safety backup of the current state, so a restore can be undone.</p>`;
  $("#mk").onclick = async (e) => { const done = busy(e.target, "Backing up…"); try { const r = await api("/api/admin/backups", { body: {} }); toast("Saved " + r.name); router(); } catch (x) { toast(x.message); done(); } };
  $$("[data-v]").forEach((btn) => (btn.onclick = async () => { const done = busy(btn, "…"); try { const r = await api(`/api/admin/backups/${encodeURIComponent(btn.dataset.v)}/verify`, { body: {} }); toast(r.ok ? "Backup is readable: " + Object.entries(r.counts).map(([k, v]) => `${k} ${v}`).join(", ") : "Problem: " + r.problem, 6000); } catch (x) { toast(x.message); } done(); }));
  $$("[data-r]").forEach((btn) => (btn.onclick = async () => { if (!ask(`Restore ${btn.dataset.r}? Accounts, families, access and links go back to that moment.`, "RESTORE")) return; try { const r = await api(`/api/admin/backups/${encodeURIComponent(btn.dataset.r)}/restore`, { body: { confirm: "RESTORE" } }); toast("Restored. Safety backup: " + r.safety_backup, 6000); router(); } catch (x) { toast(x.message); } }));
}

// ------------------------------------------------------------------ API & MCP
async function apiPage() {
  const a = await api("/api/admin/api");
  const ex = `claude mcp add --transport http sehatkatha ${a.mcp_url} \\\n  --header "Authorization: Bearer skt_your_token"`;
  const curl = `curl -H "Authorization: Bearer skt_your_token" \\\n  ${a.api_base}/members`;
  main.innerHTML = head("API & MCP", "Let family users connect AI assistants (Claude and other MCP clients) to their own records. Every call runs as that user, with the same access rules as the app.") + `
  <div class="stats">${stat("REST API", a.api_enabled ? "On" : "Off")}${stat("MCP server", a.mcp_enabled ? "On" : "Off")}${stat("Active tokens", a.tokens.filter((t) => !t.revoked && !t.expired).length, "90-day expiry")}${stat("Calls (24 h)", a.calls_24h)}</div>
  ${!a.api_enabled && !a.mcp_enabled ? `<div class="banner teal row"><span class="grow">Both are off. Turn them on in Settings; users can then create tokens in the app under Settings → AI assistants.</span><a class="btn small" href="#settings">Settings</a></div>` : ""}
  <div class="cols"><div>
  <div class="card"><h3 style="margin-top:0">Tools offered</h3><table class="tbl"><tbody>${a.tools.map((t) => `<tr><td class="mono nw">${esc(t.name)}</td><td>${chip(t.kind, t.kind === "write" ? "amber" : "")}</td><td>${esc(t.description)}</td></tr>`).join("")}</tbody></table>
  <p class="note">Write tools never save health data straight away: <span class="mono">log_note</span> returns a link to a draft the user confirms in the app. Not exposed: ${esc(a.not_exposed.join(", "))}.</p></div>
  <div class="card"><h3 style="margin-top:0">Tokens</h3><div class="tscroll" style="border:0"><table class="tbl"><thead><tr><th>Name</th><th>User</th><th>Prefix</th><th>Created</th><th>Last used</th><th>Expires</th><th></th></tr></thead><tbody>
  ${a.tokens.map((t) => `<tr><td>${esc(t.name)}</td><td>${esc(t.user)}</td><td class="mono">${esc(t.prefix)}…</td><td>${fmtD(t.created_at)}</td><td>${ago(t.last_used_at)}</td><td>${t.revoked ? chip("Revoked", "grey") : t.expired ? chip("Expired", "amber") : fmtD(t.expires_at)}</td><td>${t.revoked ? "" : `<button class="small danger" data-rv="${t.id}">Revoke</button>`}</td></tr>`).join("") || `<tr><td colspan="7" class="mute">No tokens yet.</td></tr>`}
  </tbody></table></div></div>
  </div><div>
  <div class="card"><h3 style="margin-top:0">Connect Claude Code</h3><pre class="code">${esc(ex)}</pre><h3>REST example</h3><pre class="code">${esc(curl)}</pre><p class="note">MCP: <span class="mono">${esc(a.mcp_url)}</span> (Streamable HTTP, JSON-RPC). REST: <span class="mono">${esc(a.api_base)}</span>.</p></div>
  <div class="card"><h3 style="margin-top:0">Recent calls</h3><table class="tbl"><tbody>${a.recent_calls.map((e) => `<tr><td class="mono">${esc(e.event)}</td><td>${esc(evText(e))}</td><td class="mute">${ago(e.at)}</td></tr>`).join("") || `<tr><td class="mute">No calls yet.</td></tr>`}</tbody></table></div>
  </div></div>`;
  $$("[data-rv]").forEach((b) => (b.onclick = async () => { if (!confirm("Revoke this token? Any assistant using it stops working.")) return; try { await api(`/api/admin/tokens/${b.dataset.rv}/revoke`, { body: {} }); toast("Token revoked."); router(); } catch (x) { toast(x.message); } }));
}

// ------------------------------------------------------------------ Integrations & email
async function integrations() {
  const g = await api("/api/admin/integrations");
  const T = g.email.templates;
  const LABEL = { invite: "Family invite", access_approved: "Account approved", visit_reminder: "Visit reminder" };
  const sample = { "{user_name}": "Asha", "{admin_name}": "Ravi", "{family_name}": "Sharma family", "{app_url}": location.origin };
  const fill = (s) => s.replace(/\{[a-z_]+\}/g, (m) => sample[m] ?? m);
  main.innerHTML = head("Integrations & email", "Google sign-in, Drive and Gmail status, and the wording of emails SehatKatha prepares.") + `
  <div class="cols"><div>
  <div class="card"><h3 style="margin-top:0">Google</h3>
    <p>${g.google.configured ? chip("Configured", "green") : chip("Not configured", "grey")} ${g.google.configured ? "" : `<span class="note">Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env.</span>`}</p>
    <p class="note">Redirect URI to register in Google Cloud: <span class="mono">${esc(g.google.redirect_uri)}</span></p>
    <table class="tbl"><tbody>${Object.entries(g.google.scopes).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="mono">${esc(v.filter((s) => s.startsWith("http")).map((s) => s.split("/").pop()).join(", ") || "basic profile")}</td></tr>`).join("")}</tbody></table>
    <p class="note">${g.gmail_users} user(s) connected Gmail. Gmail is used only to create drafts — SehatKatha never sends email on its own.</p></div>
  <div class="card"><h3 style="margin-top:0">Family storage</h3><div class="tscroll" style="border:0"><table class="tbl"><thead><tr><th>Family</th><th>Storage</th><th>Sync</th><th>Last synced</th></tr></thead><tbody>
  ${g.families.map((f) => `<tr><td>${esc(f.name)}</td><td>${esc(f.storage)}</td><td>${f.has_error ? chip("Error", "red") : f.sync_state ? chip(f.sync_state, "") : "—"}${f.pending ? ` · ${f.pending} waiting` : ""}</td><td>${ago(f.last_synced)}</td></tr>`).join("")}
  </tbody></table></div></div>
  </div><div>
  <div class="card"><h3 style="margin-top:0">Email templates</h3><p class="note">Placeholders: ${g.email.placeholders.map((p) => `<span class="mono">${esc(p)}</span>`).join(" ")}. Templates must never contain health details.</p>
  <select id="tk" aria-label="Template">${Object.keys(T).map((k) => `<option value="${k}">${esc(LABEL[k] || k)}</option>`).join("")}</select>
  <label for="ts">Subject</label><input id="ts"><label for="tb">Message</label><textarea id="tb" rows="8"></textarea>
  <div class="row" style="margin-top:8px"><button class="primary" id="tsave">Save template</button><button id="treset">Reset to default</button></div>
  <h3>Preview</h3><div class="card" style="background:#fafcfc"><b id="pvs"></b><p id="pvb" style="white-space:pre-wrap"></p></div></div>
  </div></div>`;
  const load = () => { const t = T[$("#tk").value]; $("#ts").value = t.subject; $("#tb").value = t.body; pv(); };
  const pv = () => { $("#pvs").textContent = fill($("#ts").value); $("#pvb").textContent = fill($("#tb").value); };
  $("#tk").onchange = load; $("#ts").oninput = $("#tb").oninput = pv; load();
  $("#tsave").onclick = async (e) => { const done = busy(e.target, "Saving…"); try { await api(`/api/admin/email-templates/${$("#tk").value}`, { method: "PUT", body: { subject: $("#ts").value, body: $("#tb").value } }); T[$("#tk").value] = { subject: $("#ts").value, body: $("#tb").value }; toast("Template saved."); } catch (x) { toast(x.message, 6000); } done(); };
  $("#treset").onclick = async () => { if (!confirm("Go back to the default wording?")) return; try { await api(`/api/admin/email-templates/${$("#tk").value}`, { method: "DELETE" }); toast("Reset."); router(); } catch (x) { toast(x.message); } };
}

// ------------------------------------------------------------------ Settings
async function settings() {
  const { settings: s, env_admins, google_configured } = await api("/api/admin/settings");
  const tg = (k, title, note, dis = false) => `<div class="toggle"><div><b>${title}</b><div class="note">${note}</div></div><input type="checkbox" id="s_${k}" ${s[k] ? "checked" : ""} ${dis ? "disabled" : ""} aria-label="${esc(title)}"></div>`;
  main.innerHTML = head("Settings", "App-wide rules. Changes take effect straight away and are written to the admin log.") + `
  <div class="cols"><div>
  <div class="card"><h3 style="margin-top:0">Sign-up &amp; sign-in</h3>
    <div class="toggle"><div><b>Who can sign up</b><div class="note">With approval, new accounts wait in Users → Waiting for approval. People invited by a family are let in straight away.</div></div>
      <select id="s_signup_mode" style="width:auto"><option value="open" ${s.signup_mode === "open" ? "selected" : ""}>Anyone</option><option value="approval" ${s.signup_mode === "approval" ? "selected" : ""}>Needs admin approval</option></select></div>
    ${tg("login_password", "Email & password sign-in", "If off, only platform admins can still use a password.")}
    ${tg("login_google", "Sign in with Google", google_configured ? "Google is configured." : "Google isn't configured on this server yet.")}
  </div>
  <div class="card"><h3 style="margin-top:0">Sharing</h3>
    <div class="toggle"><div><b>Share links expire after</b><div class="note">Doctor briefs and emergency cards. 0 = they last until the family revokes them.</div></div><div class="row" style="flex-wrap:nowrap"><input id="s_share_expiry_days" type="number" min="0" max="365" value="${s.share_expiry_days}" style="width:90px"> <span>days</span></div></div>
  </div></div><div>
  <div class="card"><h3 style="margin-top:0">AI assistants</h3>
    ${tg("api_enabled", "REST API", "Lets users call /api/v1 with a personal token.")}
    ${tg("mcp_enabled", "MCP server", "Lets users connect Claude and other MCP clients at /mcp. Turning it off is an instant kill switch.")}
  </div>
  <div class="card"><h3 style="margin-top:0">Support</h3><label for="s_support_email">Support email shown to users</label><input id="s_support_email" type="email" value="${esc(s.support_email)}" placeholder="help@example.com">
    <p class="note">Platform admins from .env (<span class="mono">PLATFORM_ADMIN_EMAILS</span>): ${env_admins.length ? env_admins.map(esc).join(", ") : "none"}.</p></div>
  </div></div>
  <div class="row"><button class="primary" id="ssave">Save settings</button><span class="mute" id="sst"></span></div>`;
  $("#ssave").onclick = async (e) => {
    const body = { signup_mode: $("#s_signup_mode").value, share_expiry_days: Number($("#s_share_expiry_days").value), support_email: $("#s_support_email").value };
    for (const k of ["login_password", "login_google", "api_enabled", "mcp_enabled"]) body[k] = $("#s_" + k).checked;
    const done = busy(e.target, "Saving…");
    try { const r = await api("/api/admin/settings", { method: "PUT", body }); toast(r.changed.length ? "Saved: " + r.changed.join(", ") : "Nothing changed."); } catch (x) { toast(x.message, 6000); }
    done();
  };
}

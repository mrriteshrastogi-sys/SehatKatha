"use strict";
{
// ====================================================================== utilities
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const app = $("#app");
let ME = null;
const memberCache = new Map();

async function api(path, opts = {}) {
  const init = { method: opts.method || (opts.body || opts.form ? "POST" : "GET"), headers: {} };
  if (opts.form) init.body = opts.form;
  else if (opts.body !== undefined) { init.headers["Content-Type"] = "application/json"; init.body = JSON.stringify(opts.body); }
  let res;
  try { res = await fetch(path, init); } catch { throw new Error("Can't reach SehatKatha. Is the app still running?"); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.includes("/login")) { ME = null; go("login"); throw new Error(data.error || "Please log in."); }
  if (!res.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}
function toast(msg, ms = 3200) {
  $$(".toast").forEach((t) => t.remove());
  const t = document.createElement("div"); t.className = "toast"; t.setAttribute("role", "status"); t.textContent = msg;
  document.body.append(t); setTimeout(() => t.remove(), ms);
}
const go = (h) => { if (location.hash === "#" + h) router(); else location.hash = h; };
const pad = (n) => String(n).padStart(2, "0");
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const parseD = (s) => new Date(String(s).length <= 10 ? s + "T00:00:00" : s);
const fmtDate = (s) => { if (!s) return ""; const d = parseD(s); return isNaN(d) ? String(s) : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); };
const fmtShort = (s) => { if (!s) return ""; const d = parseD(s); return isNaN(d) ? String(s) : d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }); };
const fmtTime = (s) => { if (!s || String(s).length <= 10) return ""; const d = new Date(s); return isNaN(d) ? "" : d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).toLowerCase(); };
const fmtDT = (s) => [fmtDate(s), fmtTime(s)].filter(Boolean).join(" · ");
function ago(s) {
  if (!s) return "never";
  const m = Math.round((Date.now() - new Date(s)) / 60000);
  if (m < 1) return "just now"; if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24); return d === 1 ? "yesterday" : `${d} days ago`;
}
function toLocalInput(iso) { if (!iso) return ""; const d = new Date(iso); if (isNaN(d)) return ""; return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function fromLocalInput(v) {
  if (!v) return null; const d = new Date(v); const off = -d.getTimezoneOffset();
  return `${v}:00${off >= 0 ? "+" : "-"}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}
function nowLocalIso() { return fromLocalInput(toLocalInput(new Date().toISOString())); }
const ageOf = (v) => {
  if (!v) return ""; if (/^\d{4}-\d{2}-\d{2}$/.test(v)) { const b = new Date(v), n = new Date(); let y = n.getFullYear() - b.getFullYear(); if (n < new Date(n.getFullYear(), b.getMonth(), b.getDate())) y--; return y < 2 ? `${(n.getFullYear() - b.getFullYear()) * 12 + n.getMonth() - b.getMonth()} months` : `${y} years`; }
  return /^\d+$/.test(String(v)) ? `${v} years` : String(v);
};
const asList = (v) => (Array.isArray(v) ? v : String(v || "").split(/[,;\n]/)).map((s) => String(s).trim()).filter(Boolean);
const AI_LABEL = `<p class="ai-label">AI-generated — check against the original.</p>`;
const memberName = (id) => ME?.members.find((m) => m.id === id)?.name || "";
const fileUrl = (mid, p, dl) => `/api/members/${encodeURIComponent(mid)}/file?path=${encodeURIComponent(p)}${dl ? "&download=1" : ""}`;
async function loadMember(id, fresh = false) {
  if (!fresh && memberCache.has(id)) return memberCache.get(id);
  const d = await api(`/api/members/${encodeURIComponent(id)}`); memberCache.set(id, d); return d;
}
const invalidate = (id) => (id ? memberCache.delete(id) : memberCache.clear());
function busy(btn, text) { const old = btn.innerHTML; btn.disabled = true; btn.textContent = text; return () => { btn.disabled = false; btn.innerHTML = old; }; }
function lineOf(l) {
  const t = fmtTime(l.event_time), p = [];
  if (l.reading_name) p.push(/temp/i.test(l.reading_name) ? `${l.reading_value}${l.reading_unit || "°F"}` : `${l.reading_name} ${l.reading_value ?? l.note ?? ""}${l.reading_unit ? " " + l.reading_unit : ""}`);
  else if (l.log_type === "symptom" && l.symptom) p.push(cap(l.symptom));
  if (l.medicine_name) p.push(`${l.medicine_name}${l.dose ? " " + l.dose : ""}`);
  if (l.log_type === "food") p.push(l.note || l.chosen_text || "");
  if (!p.length) p.push(l.chosen_text || l.note || l.original_text || "");
  return p.filter(Boolean).join(" · ") + (t ? ` · ${t}` : "");
}
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const ICON = { reading: "🌡", symptom: "🤒", medicine: "💊", food: "🍲", note: "📝", medicine_experience: "⚠", document: "📄", episode: "🩺", visit: "👩‍⚕️", status: "↪" };
const STATUS_CHIP = { Active: "red", Monitoring: "amber", "Doctor Consulted": "", Recovering: "green", Resolved: "grey", Archived: "grey", Planned: "", Prepared: "amber", Completed: "green", Cancelled: "grey", Open: "amber", Asked: "", Answered: "green", "Carried forward": "grey", Generated: "", Shared: "green", Revoked: "grey", Filed: "green" };
const chip = (s) => `<span class="chip ${STATUS_CHIP[s] ?? ""}">${esc(s)}</span>`;

// ====================================================================== voice in / out
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const micHtml = (id, ph = "", rows = 3) => `<textarea id="${id}" rows="${rows}" placeholder="${esc(ph)}"></textarea>
<div class="row" style="margin-top:8px"><button type="button" class="mic" data-mic="${id}">🎤 Speak</button><span class="mute" data-micnote="${id}"></span></div>`;
function bindMics(root = app) {
  for (const btn of $$("[data-mic]", root)) {
    const ta = $("#" + btn.dataset.mic), note = $(`[data-micnote="${btn.dataset.mic}"]`, root);
    if (!SR) { btn.hidden = true; if (note) note.textContent = "Voice isn't supported here — use your keyboard's mic or type instead."; continue; }
    let rec = null;
    btn.onclick = () => {
      if (rec) { rec.stop(); return; }
      rec = new SR(); rec.lang = "en-IN"; rec.interimResults = true; rec.continuous = true;
      const base = ta.value.trim() ? ta.value.trim() + " " : ""; let fin = "";
      rec.onresult = (e) => { let interim = ""; for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) fin += r[0].transcript + " "; else interim += r[0].transcript; } ta.value = (base + fin + interim).trimStart(); ta.dispatchEvent(new Event("input")); };
      rec.onerror = (e) => { if (e.error === "not-allowed") note && (note.textContent = "Microphone permission denied — type instead."); };
      rec.onend = () => { rec = null; btn.classList.remove("live"); btn.textContent = "🎤 Speak"; if (note) note.textContent = ""; };
      try { rec.start(); btn.classList.add("live"); btn.textContent = "■ Stop"; if (note) note.textContent = "Listening…"; } catch { rec = null; }
    };
  }
}
const Speaker = {
  lines: [], i: 0, on: false, label: "",
  start(lines, label = "Reading aloud") {
    if (!("speechSynthesis" in window)) { toast("Read aloud isn't supported in this browser."); return; }
    speechSynthesis.cancel(); this.lines = lines.filter(Boolean); this.i = 0; this.on = true; this.label = label; this.bar(); this.next();
  },
  voice() { const v = speechSynthesis.getVoices(); return v.find((x) => x.lang === "en-IN") || v.find((x) => /^en/.test(x.lang)); },
  next() {
    if (!this.on) return;
    if (this.i >= this.lines.length) { this.stop(); return; }
    const u = new SpeechSynthesisUtterance(this.lines[this.i]); const v = this.voice(); if (v) u.voice = v; u.lang = v?.lang || "en-IN"; u.rate = 0.95;
    u.onend = () => { if (this.on) { this.i++; this.next(); } };
    u.onerror = () => { if (this.on) { this.i++; this.next(); } };
    speechSynthesis.speak(u); this.bar();
  },
  pause() { if (speechSynthesis.paused) speechSynthesis.resume(); else speechSynthesis.pause(); this.bar(); },
  stop() { this.on = false; speechSynthesis.cancel(); $(".speakbar")?.remove(); },
  bar() {
    let b = $(".speakbar");
    if (!b) { b = document.createElement("div"); b.className = "speakbar"; b.setAttribute("role", "region"); b.setAttribute("aria-label", "Read aloud controls"); document.body.append(b); }
    b.innerHTML = `<span>🔊 ${esc(this.label)} — part ${Math.min(this.i + 1, this.lines.length)} of ${this.lines.length}</span><button type="button" data-sp="pause">${speechSynthesis.paused ? "Resume" : "Pause"}</button><button type="button" data-sp="stop">Stop</button>`;
    b.querySelector('[data-sp="pause"]').onclick = () => this.pause();
    b.querySelector('[data-sp="stop"]').onclick = () => this.stop();
  },
};

// ====================================================================== charts
function lineChart(svg, pts, { unit = "", target = "" } = {}) {
  const draw = () => {
    const W = svg.clientWidth || 300, H = 200, P = { l: 40, r: 14, t: 22, b: 30 };
    if (!pts.length) { svg.innerHTML = ""; return; }
    const xs = pts.map((p) => +parseD(p.x)), ys = pts.map((p) => p.y);
    let x0 = Math.min(...xs), x1 = Math.max(...xs); if (x0 === x1) { x0 -= 864e5; x1 += 864e5; }
    let y0 = Math.min(...ys), y1 = Math.max(...ys); const pad_ = (y1 - y0) * 0.2 || 1; y0 -= pad_; y1 += pad_;
    const X = (v) => P.l + ((v - x0) / (x1 - x0)) * (W - P.l - P.r), Y = (v) => P.t + (1 - (v - y0) / (y1 - y0)) * (H - P.t - P.b);
    const tnum = parseFloat(String(target).replace(/[^0-9.]/g, ""));
    let s = `<line x1="${P.l}" y1="${H - P.b}" x2="${W - P.r}" y2="${H - P.b}" stroke="#d5e3e0"/>`;
    for (const v of [y0 + pad_, (y0 + y1) / 2, y1 - pad_]) s += `<text x="${P.l - 6}" y="${Y(v) + 4}" font-size="12" text-anchor="end" fill="#4b5d5a">${esc(+v.toFixed(1))}</text><line x1="${P.l}" x2="${W - P.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="#eef3f2"/>`;
    if (!isNaN(tnum) && tnum > y0 && tnum < y1) s += `<line x1="${P.l}" x2="${W - P.r}" y1="${Y(tnum)}" y2="${Y(tnum)}" stroke="#18794e" stroke-dasharray="5 4"/><text x="${W - P.r}" y="${Y(tnum) - 5}" font-size="12" text-anchor="end" fill="#18794e">target ${esc(target)}</text>`;
    s += `<polyline fill="none" stroke="#0f766e" stroke-width="2.5" points="${pts.map((p) => `${X(+parseD(p.x))},${Y(p.y)}`).join(" ")}"/>`;
    // Label points from the newest backwards, skipping any that would overlap the previous label.
    const show = new Set(); let lastX = Infinity;
    for (let i = pts.length - 1; i >= 0; i--) { const cx = X(+parseD(pts[i].x)); if (lastX - cx >= 84) { show.add(i); lastX = cx; } }
    pts.forEach((p, i) => {
      const cx = X(+parseD(p.x)), cy = Y(p.y);
      s += `<circle cx="${cx}" cy="${cy}" r="5" fill="${p.hot ? "#c0262d" : "#0f766e"}"><title>${esc(p.label || `${p.y}${unit} · ${fmtDT(p.x)}`)}</title></circle>`;
      if (show.has(i)) {
        s += `<text x="${cx}" y="${cy - 9}" font-size="12" text-anchor="middle" fill="#10201e" font-weight="600">${esc(p.y)}</text>`;
        s += `<text x="${Math.min(Math.max(cx, P.l + 20), W - P.r - 20)}" y="${H - 10}" font-size="12" text-anchor="middle" fill="#4b5d5a">${esc(p.xl || fmtShort(p.x))}</text>`;
      }
    });
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.innerHTML = s;
  };
  const ro = new ResizeObserver(draw); ro.observe(svg); draw();
}

// ====================================================================== router
const routes = { login, register, invite, setup, home, log, member, episode, upload, ask, doctor, emergency, visit, visitnew, condition, insurance, family, profile, settings };
async function router() {
  const [hpath, hquery = ""] = location.hash.slice(1).split("?");
  const hq = new URLSearchParams(hquery), msg = hq.get("msg");
  window.__draft = hq.get("draft") || window.__draft || null;
  if (hquery) { history.replaceState(null, "", "#" + (hpath || "home")); if (msg) setTimeout(() => toast(msg, 5200), 300); }
  const [name, ...args] = (hpath || "home").split("/").map(decodeURIComponent);
  window.scrollTo(0, 0);
  if (!["doctor", "emergency", "visit"].includes(name)) Speaker.stop();
  try {
    if (!ME && !["login", "register", "invite"].includes(name)) {
      try { ME = await api("/api/me"); } catch { return; }
    }
    if (ME && ME.platform_admin && !ME.family && !["login", "register", "settings"].includes(name)) { location.href = "/admin"; return; }
    if (ME && (!ME.family || !ME.family.drive_connected) && !["login", "register", "invite", "setup", "settings"].includes(name)) return go("setup");
    $("#top").hidden = !ME || !ME.family;
    shell(name);
    app.innerHTML = `<p class="mute">Loading…</p>`;
    await (routes[name] || home)(...args);
  } catch (e) {
    app.innerHTML = `<div class="card"><p class="err">${esc(e.message)}</p><p><a class="btn" href="#home">Back to Home</a> <button type="button" id="retry">Retry</button></p></div>`;
    $("#retry").onclick = router;
  }
}
window.addEventListener("hashchange", router);

// ====================================================================== app shell (Figma: mobile tab bar with centre mic, desktop sidebar)
const NAVICON = {
  home: '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
  ask: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  docs: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
  family: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17" cy="9" r="2.4"/><path d="M16 14c2.8 0 5 2.2 5 5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
};
const svg = (k) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${NAVICON[k]}</svg>`;
const NAV_OF = { home: "home", member: "home", episode: "home", condition: "home", emergency: "home", doctor: "home", visit: "home", visitnew: "home", insurance: "home", log: "log", ask: "ask", upload: "upload", family: "family", profile: "family", settings: "settings" };
function shell(name) {
  const on = !!(ME && ME.family && ME.family.drive_connected && !["login", "register", "invite", "setup"].includes(name));
  document.body.classList.toggle("authed", on);
  $("#side").hidden = $("#tabs").hidden = !on;
  if (!on) return;
  const cur = NAV_OF[name] || "home", admin = ME.role === "family_admin";
  const t = (k, href, label, ic, cls = "") => `<a href="${href}" class="${cls} ${cur === k ? "on" : ""}" ${cur === k ? 'aria-current="page"' : ""}>${cls === "fab" ? `<span class="ring">${svg(ic)}</span>` : svg(ic)}<span>${label}</span></a>`;
  $("#tabs").innerHTML = t("home", "#home", "Home", "home") + t("ask", "#ask", "Ask", "ask") + t("log", "#log", "Log", "mic", "fab") + t("upload", "#upload", "Docs", "docs") + (admin ? t("family", "#family", "Family", "family") : t("settings", "#settings", "Settings", "settings"));
  const n = (k, href, label, ic, cls = "") => `<a class="nav ${cls} ${cur === k ? "on" : ""}" href="${href}" ${cur === k ? 'aria-current="page"' : ""}>${svg(ic)}${label}</a>`;
  const g = ME.google || {}, d = g.drive, gm = g.gmail;
  const driveLine = d ? `<span class="dot ${d.state === "error" ? "warn" : "ok"}"></span><b>Google Drive</b> · ${d.state === "error" ? "sync problem" : d.pending ? "syncing…" : d.last_synced ? "synced " + esc(ago(d.last_synced)) : "connected"}`
    : `<span class="dot ok"></span><b>Storage</b> · folder on this computer`;
  const mailLine = gm ? `<span class="dot ok"></span><b>Gmail</b> · drafts on` : `<span class="dot"></span><b>Gmail</b> · <a href="#settings">connect</a>`;
  $("#side").innerHTML = `<a class="brand" href="#home"><i>${svg("home").replace('stroke="currentColor"', 'stroke="#fff"')}</i>SehatKatha</a>
    ${n("log", "#log", "New log", "mic", "cta")}${n("home", "#home", "Home", "home")}${n("ask", "#ask", "Ask your records", "ask")}${n("upload", "#upload", "Upload a document", "docs")}
    ${admin ? n("family", "#family", "Family &amp; access", "family") : ""}${n("settings", "#settings", "Settings", "settings")}${ME.platform_admin ? `<a class="nav" href="/admin">${svg("settings")}Admin console</a>` : ""}
    <div class="conn"><div>${driveLine}</div><div style="margin-top:6px">${mailLine}</div></div>
    <div class="who">${esc(ME.user.name)} · ${admin ? "Family Admin" : "Family Member"}</div>`;
}
let CONFIG = null;
const config = async () => CONFIG || (CONFIG = await api("/api/config").catch(() => ({})));
const GLOGO = `<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.5l6.7-6.7C35.6 2.4 30.2 0 24 0 14.6 0 6.6 5.4 2.6 13.3l7.8 6C12.3 13.6 17.6 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 7l7.4 5.7c4.3-4 6.9-9.9 6.9-17.2z"/><path fill="#FBBC05" d="M10.4 28.7c-.5-1.4-.8-3-.8-4.7s.3-3.2.8-4.7l-7.8-6C1 16.6 0 20.2 0 24s1 7.4 2.6 10.7l7.8-6z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.8 2.3-8.5 2.3-6.4 0-11.7-4.1-13.6-9.8l-7.8 6C6.6 42.6 14.6 48 24 48z"/></svg>`;
async function refreshMe() { ME = await api("/api/me"); }

// ====================================================================== auth & setup
function login() {
  $("#top").hidden = true;
  app.innerHTML = `<div class="hero"><h1>SehatKatha</h1><p>Your family's health story, in your own Drive.</p></div>
  <form class="card" id="f"><h2 style="margin-top:0">Log in</h2>
  <div id="gsign"></div>
  <label for="em">Email</label><input id="em" type="email" autocomplete="username" required>
  <label for="pw">Password</label><input id="pw" type="password" autocomplete="current-password" required>
  <p class="err" id="er"></p><button class="primary" style="width:100%">Log in</button>
  <p style="margin-top:12px">New here? <a href="#register">Create an account</a></p></form>
  <div class="card mute"><b>Demo accounts</b> (fictional data): <br>Family Admin — subham@demo.local / demo1234<br>Family Member (sees everyone) — priya@demo.local / demo1234<span id="ownerhint"><br>Platform owner (admin console) — owner@sehatkatha.example / demo1234</span></div>`;
  const inviteEmail = sessionStorage.getItem("inviteEmail"); if (inviteEmail) $("#em").value = inviteEmail;
  config().then((c) => { if (c.public_demo) { $("#ownerhint")?.remove(); $("#f")?.insertAdjacentHTML("beforebegin", DEMO_NOTE); } });
  config().then((c) => { if (c.google_configured && $("#gsign")) $("#gsign").innerHTML = `<a class="btn gbtn" href="/api/google/start?purpose=login">${GLOGO} Continue with Google</a>
    <p class="mute" style="margin:8px 0 0">Google shares only your name and email to sign you in. Drive and Gmail are asked for separately, later, and only if you choose.</p><div class="or">or use email</div>`; });
  $("#f").onsubmit = async (e) => {
    e.preventDefault();
    try { await api("/api/login", { body: { email: $("#em").value, password: $("#pw").value } }); invalidate(); await refreshMe(); if (ME.platform_admin && !ME.family) { location.href = "/admin"; return; } go("home"); }
    catch (er) { $("#er").textContent = er.message; }
  };
}
function register() {
  $("#top").hidden = true;
  config().then((c) => { if (c.public_demo) $("#f")?.insertAdjacentHTML("beforebegin", DEMO_NOTE); });
  app.innerHTML = `<div class="hero"><h1>Create your account</h1><p>If a family admin invited you, sign up with that email to join their family.</p></div>
  <form class="card" id="f"><label for="nm">Your name</label><input id="nm" required autocomplete="name">
  <label for="em">Email</label><input id="em" type="email" required autocomplete="email">
  <label for="pw">Password (6+ characters)</label><input id="pw" type="password" minlength="6" required autocomplete="new-password">
  <p class="err" id="er"></p><button class="primary" style="width:100%">Sign up</button>
  <p class="mute" style="margin-top:10px">Have a Google account? You can also <a href="#login">continue with Google</a> on the log-in page.</p><p style="margin-top:12px"><a href="#login">I already have an account</a></p></form>`;
  const inviteEmail = sessionStorage.getItem("inviteEmail");
  if (inviteEmail) { $("#em").value = inviteEmail; $("#em").readOnly = true; $("#em").insertAdjacentHTML("afterend", `<p class="mute">You were invited with this email address, so it can't be changed.</p>`); }
  $("#f").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api("/api/register", { body: { name: $("#nm").value, email: $("#em").value, password: $("#pw").value } });
      if (r.pending) { app.innerHTML = `<div class="hero"><h1>Thanks — you're on the list</h1><p>New accounts need a quick approval from the SehatKatha team. You'll be able to log in once it's approved.</p></div><p><a class="btn" href="#login">Back to log in</a></p>`; return; }
      sessionStorage.removeItem("inviteEmail");
      await refreshMe(); go(ME.family ? "home" : "setup");
    }
    catch (er) { $("#er").textContent = er.message; }
  };
}
const DEMO_NOTE = `<div class="banner" role="note">Public demo with fictional data. Please don't enter real health information. Anything you add may be seen by other visitors and is wiped when the demo restarts.</div>`;
const PRIVACY = `<p><b>Your data, your Drive.</b> Your family's health notes, reports, prescriptions and summaries are saved as files in a <b>SehatKatha</b> folder in your own storage (point it at your Google Drive folder to keep it in your Drive). The app's own database keeps only accounts, roles, who can see which profile, folder locations and an activity log with no health details.</p>
<p>When you use AI features, the relevant text or image is sent to an AI service to process and is not stored by SehatKatha. Aadhaar and PAN images are never sent to AI.</p>`;
// Invitations from a family admin who added this person's email. Shown on Home, Setup and Settings.
function invitationsHtml() {
  const inv = ME?.invitations || [];
  return inv.map((i) => `<div class="banner teal"><p><b>${esc(i.from || "Someone")}</b> invited you to join <b>${esc(i.family_name)}</b> on SehatKatha. You'll see the family's health records and can add to them.</p>
    <div class="row"><button type="button" class="primary small" data-ia="accept" data-im="${i.membership_id}">Join ${esc(i.family_name)}</button><button type="button" class="small ghost" data-ia="decline" data-im="${i.membership_id}">Not now</button></div></div>`).join("");
}
function bindInvitations() {
  $$("[data-ia]").forEach((b) => (b.onclick = async () => {
    try { await api(`/api/invitations/${b.dataset.im}/${b.dataset.ia}`, { body: {} }); invalidate(); await refreshMe(); toast(b.dataset.ia === "accept" ? "You joined the family ✓" : "Invitation declined"); go("home"); }
    catch (e) { toast(e.message); }
  }));
}
// The page behind an invite link (email or WhatsApp).
async function invite(token) {
  $("#top").hidden = true;
  let inv;
  try { inv = await api(`/api/invite/${encodeURIComponent(token)}`); }
  catch (e) { app.innerHTML = `<div class="card"><h2>This invite can't be used</h2><p class="err">${esc(e.message)}</p><a class="btn" href="#login">Go to log in</a></div>`; return; }
  try { await refreshMe(); } catch { ME = null; }
  if (ME && ME.user.email === inv.email) return go("home");
  sessionStorage.setItem("inviteEmail", inv.email);
  app.innerHTML = `<div class="hero"><h1>You're invited</h1><p><b>${esc(inv.from || "Someone")}</b> invited you to join <b>${esc(inv.family_name)}</b> on SehatKatha, a private family health diary.</p></div>
  <div class="card"><p>Invitation for <b>${esc(inv.email)}</b></p>
  ${inv.joined ? `<p>You've already joined. Log in to continue.</p><a class="btn primary" href="#login" style="width:100%">Log in</a>`
    : inv.registered ? `<p>You already have a SehatKatha account with this email. Log in to join the family.</p><a class="btn primary" href="#login" style="width:100%">Log in to join</a>`
    : `<p>Create your account with this email to join the family and see its health records.</p><a class="btn primary" href="#register" style="width:100%">Create my account</a>`}</div>`;
}
async function setup() {
  await refreshMe();
  $("#top").hidden = true;
  if (!ME.family) {
    app.innerHTML = `<div class="hero"><h1>Welcome, ${esc(ME.user.name)}</h1><p>How would you like to use SehatKatha?</p></div>
    ${invitationsHtml()}
    <div class="card"><button type="button" class="choice" id="solo"><b>Just for me</b><small>Keep only your own health records. You can add family members whenever you like.</small></button>
    <button type="button" class="choice" id="fam"><b>Me and my family</b><small>Add your spouse, children or parents. Invite them by email so everyone sees the same family records.</small></button>
    <div id="fnbox" hidden><label for="fn">Family name (optional)</label><input id="fn" placeholder="e.g. Sharma family"><button type="button" class="primary" id="fgo" style="width:100%;margin-top:10px">Continue</button></div><p class="err" id="er"></p></div>
    <div class="card mute">Signed in as <b>${esc(ME.user.email)}</b>. <button type="button" class="small" id="lo">Log out</button></div>`;
    bindInvitations();
    const create = async (mode) => { try { await api("/api/family", { body: { mode, name: mode === "family" ? $("#fn").value : "" } }); setup(); } catch (er) { $("#er").textContent = er.message; } };
    $("#solo").onclick = () => create("solo");
    $("#fam").onclick = () => { $("#fnbox").hidden = false; $("#fn").focus(); };
    $("#fgo").onclick = () => create("family");
    $("#lo").onclick = logout;
    return;
  }
  if (ME.family.drive_connected) return go("home");
  if (ME.role !== "family_admin") {
    app.innerHTML = `<div class="card"><h2>Waiting for your Family Admin</h2><p>Storage isn't connected for ${esc(ME.family.name)} yet. Logging is blocked until the admin connects it.</p><button id="lo">Log out</button></div>`;
    $("#lo").onclick = logout; return;
  }
  app.innerHTML = `<div class="hero"><h1>Your data, your Drive</h1><p>One step before you start logging.</p></div>
  <div class="card">${PRIVACY}</div>
  <div class="card"><h3 style="margin-top:0">Where should your family's records live?</h3>
  <div id="gopt"></div>
  <button class="choice" id="cd"><b>Use a folder on this computer</b><small>Point it at a Google Drive for desktop folder to keep it in your Drive. Works offline.</small></button><p class="err" id="er"></p>
  <p class="mute">SehatKatha creates a <b>SehatKatha</b> folder, a family index and one folder per member. If the folder already exists from before, it's reused.</p></div>`;
  config().then((c) => { $("#gopt") && ($("#gopt").innerHTML = c.google_configured ? `<a class="btn primary choice" href="/api/google/start?purpose=drive"><b>Connect Google Drive</b> (recommended)<small style="color:#d8f1ed">Google asks you to allow access only to files SehatKatha creates. Your other Drive files stay private.</small></a>` : `<p class="mute">Google Drive sign-in isn't set up on this server yet (see README → Google setup). You can start with a local folder and connect Google Drive later from Settings.</p>`); });
  $("#cd").onclick = async () => {
    const done = busy($("#cd"), "Connecting…");
    try { const r = await api("/api/drive/connect", { body: {} }); toast(r.reused ? "Drive connected ✓ (existing folder reused)" : "Drive connected ✓"); await refreshMe(); go("home"); }
    catch (er) { done(); $("#er").textContent = er.message + " Please retry."; }
  };
}
async function logout() { await api("/api/logout", { body: {} }).catch(() => {}); ME = null; invalidate(); Speaker.stop(); go("login"); }

// ====================================================================== home
async function home() {
  await refreshMe();
  const h = await api("/api/home");
  const hour = new Date().getHours();
  const greet = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  app.innerHTML = `${(await config()).public_demo ? DEMO_NOTE : ""}<section class="hero"><h1>${greet}, ${esc(ME.user.name)}</h1><p>${esc(ME.family.name)} · ${ME.role === "family_admin" ? "Family Admin" : "Family Member"}</p>
    <button class="bigmic" id="logbtn">🎤 Log</button>
    <form class="askbar" id="askf"><input id="askq" placeholder="Ask: When was Aarav last sick?" aria-label="Ask a question"><button>Ask</button></form></section>
  ${h.banners.map((b) => `<a class="banner ${b.kind === "alert" ? "red" : b.kind === "visit" ? "teal" : ""}" style="display:block;text-decoration:none" href="${b.kind === "visit" ? `#visit/${b.member_id}/${b.visit_id}` : b.kind === "alert" ? `#episode/${b.member_id}/${b.episode_id}` : `#insurance/${b.member_id}`}">${esc(b.text)}</a>`).join("")}
  ${invitationsHtml()}
  <h2>${h.cards.length > 1 ? "Family" : "Your records"}</h2>
  <div class="members">${h.cards.map((c) => `<div class="mcard">
    <div class="row"><div class="avatar" aria-hidden="true">${esc(c.name[0])}</div><div class="grow"><a class="name" href="#member/${c.id}">${esc(c.name)}</a><div class="mute">${esc(c.relation)} · last log ${esc(ago(c.last_log))}</div></div></div>
    <div class="row">${c.active.length ? c.active.map((e) => `<a href="#episode/${c.id}/${e.id}" style="text-decoration:none">${chip(e.status)} <span class="mute">${esc(e.title)}</span></a>`).join("<br>") : `<span class="chip green">No active illness</span>`}</div>
    <div class="acts"><a class="btn small" href="#log/${c.id}">🎤 Log</a><a class="btn small emg" href="#emergency/${c.id}">Emergency</a></div></div>`).join("")}
  ${ME.role === "family_admin" ? `<a class="mcard" href="#family" style="text-decoration:none;align-items:center;justify-content:center;min-height:120px;color:var(--teal-d);font-weight:700">+ Add family member</a>` : ""}</div>
  ${h.cards.length ? "" : `<div class="card mute">No family profiles yet.${ME.role === "family_admin" ? " Add your first member." : " Ask your Family Admin to share a profile with you."}</div>`}`;
  bindInvitations();
  $("#logbtn").onclick = () => go("log");
  $("#askf").onsubmit = (e) => { e.preventDefault(); sessionStorage.setItem("askq", $("#askq").value); go("ask"); };
}

// ====================================================================== Quick Log (S4)
async function log(memberId) {
  if (memberId) memberName(memberId) || (memberId = "");
  app.innerHTML = `<h1>Quick log</h1><p class="mute">Speak or type, e.g. “Aarav had fever 101 at 9 pm, gave Crocin syrup 5 ml”. Nothing is saved until you confirm.</p>
  <div class="card"><label for="who">Who is this about?</label><select id="who"><option value="">Let SehatKatha work it out from the note</option>${ME.members.map((m) => `<option value="${m.id}" ${m.id === memberId ? "selected" : ""}>${esc(m.name)} (${esc(m.relation)})</option>`).join("")}</select>
  <label for="note">Your note</label>${micHtml("note", "What happened? Temperature, medicine and dose, food, how they feel…")}
  <div id="refbox"></div>
  <div class="row" style="margin-top:12px"><button type="button" id="refine">✨ Refine my note</button><button type="button" class="primary grow" id="go">Continue</button></div><p class="err" id="er"></p></div>
  <div id="confirm"></div>`;
  bindMics();
  if (window.__draft) {
    const id = window.__draft; window.__draft = null;
    try {
      const dr = await api(`/api/drafts/${encodeURIComponent(id)}`);
      $("#note").value = dr.text; if (dr.member_id && memberName(dr.member_id)) $("#who").value = dr.member_id;
      $("#refbox").innerHTML = `<div class="banner teal">Your AI assistant suggested this note. Check it, then press Continue — nothing is saved until you confirm.</div>`;
      api(`/api/drafts/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
    } catch (e) { toast(e.message); }
  }
  let chosen = null; // refined text chosen by the user
  $("#note").oninput = () => { chosen = null; $("#refbox").innerHTML = ""; };
  $("#refine").onclick = async () => {
    const text = $("#note").value.trim(); if (!text) return ($("#er").textContent = "Say or type a note first.");
    const done = busy($("#refine"), "Refining…");
    try {
      const r = await api("/api/ai/refine", { body: { text, member_id: $("#who").value || null, purpose: "log" } });
      refineChooser($("#refbox"), text, r, (t) => { chosen = t; });
    } catch (e) { $("#er").textContent = e.message; } finally { done(); }
  };
  $("#go").onclick = async () => {
    const text = $("#note").value.trim();
    $("#er").textContent = "";
    if (!text) return ($("#er").textContent = "Say or type a note first.");
    const done = busy($("#go"), "Reading your note…");
    try {
      const r = await api("/api/ai/structure", { body: { text: chosen || text, member_id: $("#who").value || null, now_local: nowLocalIso(), tz_minutes: new Date().getTimezoneOffset() } });
      confirmCard(r, text, chosen);
    } catch (e) { $("#er").textContent = e.message; } finally { done(); }
  };
}

function refineChooser(box, original, r, onPick, { purpose = "log" } = {}) {
  box.innerHTML = `<div class="side" style="margin-top:10px">
    <div class="opt" data-o="0" tabindex="0" role="button"><h4>Your words</h4><div>${esc(original)}</div></div>
    <div class="opt on" data-o="1" tabindex="0" role="button"><h4>Suggested</h4><div>${esc(r.refined_text)}</div></div></div>
    ${r.changes_made?.length ? `<p class="mute">What changed: ${esc(r.changes_made.join(", "))}</p>` : ""}
    ${r.missing_details?.length ? `<p class="mute">Optional details you could add:</p><div class="row">${r.missing_details.map((m) => `<button type="button" class="small ghost chipbtn">${esc(m)}</button>`).join("")}</div>` : ""}
    ${r.demo ? `<p class="ai-label">Demo mode: simple clean-up only (AI is off).</p>` : AI_LABEL}`;
  const pickO = (o) => { $$(".opt", box).forEach((x) => x.classList.toggle("on", x.dataset.o === o)); onPick(o === "1" ? r.refined_text : null); };
  $$(".opt", box).forEach((o) => { o.onclick = () => pickO(o.dataset.o); o.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pickO(o.dataset.o); } }; });
  $$(".chipbtn", box).forEach((b) => (b.onclick = () => { const ta = box.parentElement.querySelector("textarea"); if (ta) { ta.value = ta.value.trim() + `\n${b.textContent} `; ta.focus(); ta.dispatchEvent(new Event("input")); } }));
  onPick(r.refined_text);
  void purpose;
}

const LOG_TYPES = ["reading", "symptom", "medicine", "food", "note", "medicine_experience"];
function confirmCard(r, originalText, chosenText) {
  const box = $("#confirm");
  const entries = r.entries.map((e) => ({ ...e }));
  let member = r.member_id && r.member_confidence === "high" ? r.member_id : (r.member_id || "");
  let editing = false;
  let epChoice = r.episode_suggestion?.action === "attach" ? "attach:" + r.episode_suggestion.episode_id : r.episode_suggestion?.action === "new" ? "new" : "none";
  let newTitle = r.episode_suggestion?.new_title || "";
  const draw = () => {
    const eps = (r.active_episodes || {})[member] || [];
    if (epChoice.startsWith("attach:") && !eps.some((e) => "attach:" + e.id === epChoice)) epChoice = eps[0] ? "attach:" + eps[0].id : "new";
    const hot = entries.some((e) => /temp/i.test(e.reading_name || "") && +e.reading_value >= 103);
    box.innerHTML = `<div class="card" style="border:2px solid var(--teal)">
      <h2 style="margin-top:0">Check before saving</h2>
      ${r.member_confidence === "low" && !member ? `<p class="banner">Who is this for? Please pick the person.</p>` : ""}
      <label for="cwho">Person</label><select id="cwho"><option value="">Pick the person…</option>${ME.members.map((m) => `<option value="${m.id}" ${m.id === member ? "selected" : ""}>${esc(m.name)} (${esc(m.relation)})</option>`).join("")}</select>
      <h3>What will be saved</h3>
      ${entries.map((e, i) => editing ? entryEditor(e, i) : `<div class="row" style="padding:8px 0;border-bottom:1px solid var(--line)"><span style="font-size:22px">${ICON[e.log_type] || "📝"}</span><div class="grow"><b>${esc(entryTitle(e))}</b><div class="mute">${esc(e.event_time ? fmtDT(e.event_time) : "Time: now")}</div></div></div>`).join("")}
      ${editing ? `<button type="button" class="small" id="addent">+ Add another entry</button>` : ""}
      ${hot ? `<p class="banner red">Temperature 103°F or above. Consider consulting a doctor.</p>` : ""}
      <h3>Illness episode</h3>
      <select id="cep">${eps.map((e) => `<option value="attach:${e.id}" ${epChoice === "attach:" + e.id ? "selected" : ""}>Add to “${esc(e.title)}” (${esc(e.status)})</option>`).join("")}
        <option value="new" ${epChoice === "new" ? "selected" : ""}>Start a new episode</option><option value="none" ${epChoice === "none" ? "selected" : ""}>Not part of an illness</option></select>
      ${epChoice === "new" ? `<label for="cnt">New episode title</label><input id="cnt" value="${esc(newTitle)}" placeholder="e.g. Fever — Dec 2026">` : ""}
      <p class="mute" style="margin-top:10px">Your words: “${esc(originalText)}”${chosenText ? `<br>Saved wording: “${esc(chosenText)}”` : ""}</p>
      ${r.ai ? AI_LABEL : `<p class="ai-label">Demo mode (AI off): fields were filled by simple rules — please check them.</p>`}
      <div class="grid2" style="margin-top:12px"><button type="button" id="cedit">${editing ? "Done editing" : "Edit fields"}</button><button type="button" id="cchg">Change person</button></div>
      <div class="row" style="margin-top:10px"><button type="button" class="ghost" id="ccancel">Cancel</button><button type="button" class="primary grow" id="cok">Confirm &amp; save</button></div><p class="err" id="cer"></p></div>`;
    $("#cwho").onchange = (e) => { member = e.target.value; draw(); };
    $("#cep").onchange = (e) => { epChoice = e.target.value; draw(); };
    $("#cnt") && ($("#cnt").oninput = (e) => (newTitle = e.target.value));
    $("#cedit").onclick = () => { if (editing) readEditors(); editing = !editing; draw(); };
    $("#cchg").onclick = () => $("#cwho").focus();
    $("#ccancel").onclick = () => { box.innerHTML = ""; toast("Not saved."); };
    $("#addent") && ($("#addent").onclick = () => { readEditors(); entries.push({ log_type: "note", event_time: nowLocalIso() }); draw(); });
    $$("[data-rm]").forEach((b) => (b.onclick = () => { readEditors(); entries.splice(+b.dataset.rm, 1); draw(); }));
    $$(".etype").forEach((s) => (s.onchange = () => { readEditors(); draw(); }));
    $("#cok").onclick = async () => {
      if (editing) readEditors();
      if (!member) return ($("#cer").textContent = "Pick the person first.");
      if (!entries.length) return ($("#cer").textContent = "Nothing to save.");
      const done = busy($("#cok"), "Saving…");
      try {
        const res = await api("/api/logs/confirm", { body: { member_id: member, entries, episode: epChoice.startsWith("attach:") ? { action: "attach", episode_id: epChoice.slice(7) } : { action: epChoice, new_title: newTitle }, original_text: originalText, chosen_text: chosenText || originalText } });
        invalidate(member);
        toast(`Saved to ${memberName(member)}'s record${res.status_change ? ` · episode now ${res.status_change}` : ""}`);
        go(res.episode_id ? `episode/${member}/${res.episode_id}` : `member/${member}`);
      } catch (e) { done(); $("#cer").textContent = e.message + " Your entry is still here — tap Confirm to retry."; }
    };
  };
  const readEditors = () => {
    $$(".eedit", box).forEach((el) => {
      const i = +el.dataset.i, g = (k) => $(`[data-k="${k}"]`, el)?.value ?? "";
      const num = g("reading_value");
      entries[i] = { ...entries[i], log_type: g("log_type"), symptom: g("symptom") || null, reading_name: g("reading_name") || null, reading_value: num === "" ? null : +num, reading_unit: g("reading_unit") || null, medicine_name: g("medicine_name") || null, dose: g("dose") || null, experience_effect: g("experience_effect") || null, note: g("note") || null, event_time: fromLocalInput(g("event_time")) };
    });
  };
  draw();
  box.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}
function entryTitle(e) {
  switch (e.log_type) {
    case "reading": return /temp/i.test(e.reading_name || "") ? `Fever ${e.reading_value ?? "?"}${e.reading_unit || "°F"}` : `${e.reading_name || "Reading"} ${e.reading_value ?? e.note ?? ""} ${e.reading_unit || ""}`;
    case "medicine": return `Medicine: ${e.medicine_name || "?"}${e.dose ? " · " + e.dose : ""}`;
    case "food": return `Food: ${e.note || ""}`;
    case "symptom": return `Symptom: ${cap(e.symptom || e.note || "")}`;
    case "medicine_experience": return `${e.medicine_name || "Medicine"} — ${e.experience_effect || "Reaction"}${e.note ? ": " + e.note : ""}`;
    default: return e.note || "Note";
  }
}
function entryEditor(e, i) {
  const f = (k, label, type = "text") => `<div><label>${label}</label><input data-k="${k}" type="${type}" value="${esc(type === "datetime-local" ? toLocalInput(e[k]) : e[k] ?? "")}" ${type === "number" ? 'step="any" inputmode="decimal"' : ""}></div>`;
  const t = e.log_type;
  return `<div class="eedit card" data-i="${i}" style="background:var(--bg)"><div class="row"><select class="etype" data-k="log_type" aria-label="Type">${LOG_TYPES.map((x) => `<option ${x === t ? "selected" : ""} value="${x}">${x.replace("_", " ")}</option>`).join("")}</select><button type="button" class="small ghost" data-rm="${i}">Remove</button></div>
  <div class="grid2">${t === "reading" ? f("reading_name", "Reading") + f("reading_value", "Value", "number") + f("reading_unit", "Unit") : ""}${["symptom", "reading"].includes(t) ? f("symptom", "Symptom") : ""}
  ${["medicine", "medicine_experience"].includes(t) ? f("medicine_name", "Medicine") : ""}${t === "medicine" ? f("dose", "Dose") : ""}
  ${t === "medicine_experience" ? `<div><label>Effect</label><select data-k="experience_effect">${["Reaction", "Did not work", "Worked well"].map((x) => `<option ${x === e.experience_effect ? "selected" : ""}>${x}</option>`).join("")}</select></div>` : ""}
  ${f("event_time", "Date & time", "datetime-local")}</div>
  <label>Note</label><input data-k="note" value="${esc(e.note ?? "")}"></div>`;
}

// ====================================================================== member page (S5)
async function member(id, tab = "timeline") {
  const d = await loadMember(id, true);
  const rec = d.record, p = rec.profile;
  const tabs = [["timeline", "Timeline"], ["episodes", "Episodes"], ["visits", "Visits"], ["documents", "Documents"], ["medicines", "Medicines"], ["conditions", "Conditions"]];
  app.innerHTML = `<div class="card"><div class="row"><div class="avatar" aria-hidden="true">${esc(d.member.name[0])}</div><div class="grow"><h1>${esc(d.member.name)}</h1>
    <div class="mute">${esc([d.member.relation, ageOf(p.dob_or_age), p.gender, p.blood_group && "Blood " + p.blood_group].filter(Boolean).join(" · "))}</div></div>${d.is_admin ? `<a class="btn small" href="#profile/${id}">Edit</a>` : ""}</div>
    ${asList(p.allergies).length ? `<p style="margin-top:8px">${asList(p.allergies).map((a) => `<span class="chip red">Allergy: ${esc(a)}</span>`).join(" ")}</p>` : ""}</div>
  ${d.alerts.map((a) => `<p class="banner red">${esc(a.text)}</p>`).join("")}
  ${d.pattern ? `<p class="banner teal">${esc(d.pattern)}</p>` : ""}
  <div class="actions"><a class="btn primary" href="#log/${id}">🎤 Log</a><a class="btn" href="#upload/${id}">Upload</a><a class="btn" href="#ask/${id}">Ask</a>
    <a class="btn" href="#doctor/${id}">Doctor View</a><a class="btn" href="#visitnew/${id}">Plan visit</a><a class="btn" href="#insurance/${id}">Insurance &amp; IDs</a>
    <a class="btn emg" href="#emergency/${id}" style="grid-column:1/-1">Emergency</a></div>
  <nav class="tabs" aria-label="Record sections">${tabs.map(([k, l]) => `<a href="#member/${id}/${k}" class="${k === tab ? "on" : ""}">${l}</a>`).join("")}</nav>
  <div id="tab"></div>`;
  ({ timeline: tabTimeline, episodes: tabEpisodes, visits: tabVisits, documents: tabDocuments, medicines: tabMedicines, conditions: tabConditions }[tab] || tabTimeline)(id, d);
}

function timelineItems(id, rec) {
  const items = [];
  const epTitle = (eid) => rec.episodes.find((e) => e.id === eid)?.title;
  const epDay = (eid, t) => { const e = rec.episodes.find((x) => x.id === eid); return e ? Math.round((parseD(String(t).slice(0, 10)) - parseD(e.start_date)) / 864e5) + 1 : null; };
  for (const l of rec.logs) items.push({ kind: "log", type: l.log_type, at: l.event_time, icon: ICON[l.log_type] || "📝", title: lineOf(l), sub: [fmtDate(l.event_time), l.episode_id && `${epTitle(l.episode_id)}, day ${epDay(l.episode_id, l.event_time)}`].filter(Boolean).join(" · "), href: l.episode_id ? `#episode/${id}/${l.episode_id}` : null, del: ["logs", l.log_id] });
  for (const doc of rec.documents) items.push({ kind: "document", type: "document", at: doc.document_date || doc.captured_at, icon: ICON.document, title: `${doc.document_type} · ${doc.doctor_or_lab || ""}`, sub: [fmtDate(doc.document_date || doc.captured_at), doc.summary].filter(Boolean).join(" — "), href: doc.files?.[0] ? fileUrl(id, doc.files[0]) : null, ext: true, del: ["documents", doc.doc_id] });
  for (const e of rec.episodes) {
    items.push({ kind: "episode", type: "episode", at: e.start_date, icon: ICON.episode, title: `Started: ${e.title}`, sub: `${fmtDate(e.start_date)} · now ${e.status}`, href: `#episode/${id}/${e.id}` });
    if (e.end_date && e.status === "Resolved") items.push({ kind: "episode", type: "episode", at: e.end_date + "T23:59", icon: "✅", title: `Resolved: ${e.title}`, sub: fmtDate(e.end_date), href: `#episode/${id}/${e.id}` });
  }
  for (const m of rec.medicineExperiences) items.push({ kind: "medicine", type: "medicine", at: m.recorded_at, icon: ICON.medicine_experience, title: `${m.medicine_name} — ${m.effect}`, sub: [fmtDate(m.recorded_at), m.note].filter(Boolean).join(" · ") });
  for (const v of rec.visits) items.push({ kind: "visit", type: "visit", at: v.visit_date, icon: ICON.visit, title: `Visit: ${v.doctor_name || "Doctor"}${v.specialty ? " (" + v.specialty + ")" : ""}`, sub: `${fmtDate(v.visit_date)} · ${v.status}`, href: `#visit/${id}/${v.id}` });
  return items.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}
function renderItems(id, items, admin) {
  if (!items.length) return `<div class="card mute">No records yet — tap the mic to add one.</div>`;
  return `<div class="card"><ul class="tl">${items.map((it, i) => `<li><span class="ic" aria-hidden="true">${it.icon}</span><div class="grow">
    ${it.href ? `<a class="t" href="${esc(it.href)}" ${it.ext ? 'target="_blank" rel="noopener"' : ""}>${esc(it.title)}</a>` : `<div class="t">${esc(it.title)}</div>`}<div class="s">${esc(it.sub)}</div></div>
    ${admin && it.del ? `<button type="button" class="small ghost" data-del="${i}" aria-label="Delete">Delete</button>` : ""}</li>`).join("")}</ul></div>`;
}
function bindDeletes(id, items) {
  $$("[data-del]").forEach((b) => (b.onclick = async () => {
    const it = items[+b.dataset.del];
    if (!confirm(`Delete “${it.title}” from the record? This can't be undone.`)) return;
    try { await api(`/api/members/${id}/rows/${it.del[0]}/${it.del[1]}`, { method: "DELETE" }); invalidate(id); toast("Deleted."); router(); } catch (e) { toast(e.message); }
  }));
}
function tabTimeline(id, d) {
  const all = timelineItems(id, d.record);
  const filters = [["all", "All"], ["log", "Logs"], ["document", "Documents"], ["episode", "Episodes"], ["medicine", "Medicines"], ["visit", "Visits"]];
  const draw = (f, from, to) => {
    let items = f === "all" ? all : all.filter((x) => x.kind === f);
    if (from) items = items.filter((x) => String(x.at).slice(0, 10) >= from);
    if (to) items = items.filter((x) => String(x.at).slice(0, 10) <= to);
    $("#tlist").innerHTML = renderItems(id, items, d.is_admin); bindDeletes(id, items);
  };
  $("#tab").innerHTML = `<div class="row" style="gap:6px">${filters.map(([k, l]) => `<button type="button" class="small ${k === "all" ? "primary" : ""}" data-f="${k}">${l}</button>`).join("")}</div>
  <div class="grid2"><div><label for="fr">From</label><input type="date" id="fr"></div><div><label for="to">To</label><input type="date" id="to"></div></div><div id="tlist"></div>`;
  let f = "all";
  $$("[data-f]").forEach((b) => (b.onclick = () => { f = b.dataset.f; $$("[data-f]").forEach((x) => x.classList.toggle("primary", x === b)); draw(f, $("#fr").value, $("#to").value); }));
  $("#fr").onchange = $("#to").onchange = () => draw(f, $("#fr").value, $("#to").value);
  draw("all");
}
function tabEpisodes(id, d) {
  const eps = [...d.record.episodes].sort((a, b) => String(b.start_date).localeCompare(a.start_date));
  $("#tab").innerHTML = (eps.length ? eps.map((e) => `<a class="card" style="display:block;text-decoration:none;color:inherit" href="#episode/${id}/${e.id}"><div class="row"><b class="grow">${esc(e.title)}</b>${chip(e.status)}</div>
    <div class="mute">${esc(fmtDate(e.start_date))}${e.end_date ? " – " + esc(fmtDate(e.end_date)) : " – now"} · ${d.record.logs.filter((l) => l.episode_id === e.id).length} logs${e.doctor_name ? " · " + esc(e.doctor_name) : ""}</div></a>`).join("")
    : `<div class="card mute">No illness episodes yet. A new one starts when you log a symptom.</div>`) +
    `<details class="card"><summary><b>Start an episode manually</b></summary><label for="et">Title</label><input id="et" placeholder="e.g. Skin rash — Dec 2026"><label for="es">Main symptom</label><input id="es"><label for="ed">Start date</label><input id="ed" type="date" value="${todayStr()}"><button type="button" class="primary" id="eadd" style="margin-top:10px">Start episode</button></details>`;
  $("#eadd").onclick = async () => { try { const e = await api(`/api/members/${id}/episodes`, { body: { title: $("#et").value, main_symptom: $("#es").value, start_date: $("#ed").value } }); invalidate(id); go(`episode/${id}/${e.id}`); } catch (e) { toast(e.message); } };
}
function tabVisits(id, d) {
  const rec = d.record;
  const vs = [...rec.visits].sort((a, b) => String(b.visit_date).localeCompare(a.visit_date));
  const loose = rec.visitPoints.filter((p) => !p.visit_id && p.status === "Open");
  const nv = rec.visits.filter((v) => ["Planned", "Prepared"].includes(v.status) && v.visit_date >= todayStr()).sort((a, b) => a.visit_date.localeCompare(b.visit_date))[0];
  $("#tab").innerHTML = `<a class="btn primary" href="#visitnew/${id}" style="width:100%">+ Plan a doctor visit</a>
  <div class="card"><h3 style="margin-top:0">Note a point to discuss</h3><p class="mute">${nv ? `It will be added to the visit on ${esc(fmtDate(nv.visit_date))} with ${esc(nv.doctor_name || "the doctor")}.` : "No visit is planned yet — it will be kept for the next visit you plan."}</p><div id="pc"></div></div>
  ${loose.length ? `<div class="card"><h3 style="margin-top:0">Saved for the next visit</h3><ul>${loose.map((p) => `<li>${esc(p.chosen_text)}</li>`).join("")}</ul></div>` : ""}
  ${vs.length ? vs.map((v) => { const pts = rec.visitPoints.filter((p) => p.visit_id === v.id); const adv = rec.advice.filter((a) => a.visit_id === v.id);
    return `<a class="card" style="display:block;text-decoration:none;color:inherit" href="#visit/${id}/${v.id}"><div class="row"><b class="grow">${esc(v.doctor_name || "Doctor")}${v.specialty ? " · " + esc(v.specialty) : ""}</b>${chip(v.status)}</div>
    <div class="mute">${esc(fmtDate(v.visit_date))} · ${pts.length} point${pts.length === 1 ? "" : "s"}${adv.length ? ` · ${adv.length} advice notes` : ""}${v.reason ? " · " + esc(v.reason) : ""}</div>
    ${pts.filter((p) => p.doctor_answer).slice(0, 3).map((p) => `<p class="mute">Q: ${esc(p.chosen_text)}<br><b>A: ${esc(p.doctor_answer)}</b></p>`).join("")}</a>`; }).join("") : `<div class="card mute">No visits yet.</div>`}`;
  pointComposer($("#pc"), id, nv?.id || null, () => { invalidate(id); router(); });
}
function tabDocuments(id, d) {
  const docs = [...d.record.documents].sort((a, b) => String(b.document_date || b.captured_at).localeCompare(a.document_date || a.captured_at));
  $("#tab").innerHTML = `<div class="grid2"><a class="btn primary" href="#upload/${id}">Upload / photograph</a><a class="btn" href="#upload/${id}/batch">Digitise my old file</a></div>` +
    (docs.length ? docs.map((doc, i) => `<div class="card"><div class="row"><b class="grow">${esc(doc.document_type)} · ${esc(doc.doctor_or_lab || "")}</b>${chip(doc.status)}</div>
    <div class="mute">Document date ${esc(fmtDate(doc.document_date) || "not found")} · captured ${esc(fmtDate(doc.captured_at))}${doc.episode_id ? ` · <a href="#episode/${id}/${doc.episode_id}">${esc(d.record.episodes.find((e) => e.id === doc.episode_id)?.title || "episode")}</a>` : ""}</div>
    ${doc.summary ? `<p>${esc(doc.summary)}</p>${doc.ai_generated ? AI_LABEL : ""}` : ""}
    ${doc.medicines?.length ? `<p class="mute">Medicines: ${esc(doc.medicines.map((m) => [m.name, m.dose, m.frequency, m.duration].filter(Boolean).join(" ")).join("; "))}</p>` : ""}
    ${doc.tests?.length ? `<p class="mute">Tests: ${esc(doc.tests.map((t) => `${t.name} ${t.value ?? ""} ${t.unit ?? ""}${t.flag ? " (" + t.flag + ")" : ""}`).join("; "))}</p>` : ""}
    <div class="row">${(doc.files || []).map((f, j) => `<a class="btn small" target="_blank" rel="noopener" href="${fileUrl(id, f)}">Open original${doc.files.length > 1 ? " p" + (j + 1) : ""}</a>`).join("")}${(() => { const at = (doc.files || []).find((f) => f.startsWith("@")); return at ? `<span class="mute">Saved in ${esc(d.stores?.[at.slice(1).split("/")[0]] || "a family member")}'s own Google Drive</span>` : ""; })()}${d.is_admin ? `<button type="button" class="small ghost" data-deld="${i}">Delete</button>` : ""}</div></div>`).join("")
    : `<div class="card mute">No documents yet — photograph a prescription or report.</div>`);
  $$("[data-deld]").forEach((b) => (b.onclick = async () => { const doc = docs[+b.dataset.deld]; if (!confirm("Delete this document's record? The file stays in the folder.")) return; await api(`/api/members/${id}/rows/documents/${doc.doc_id}`, { method: "DELETE" }).catch((e) => toast(e.message)); invalidate(id); router(); }));
}
function tabMedicines(id, d) {
  const rec = d.record;
  const cur = Array.isArray(rec.profile.current_medicines) ? rec.profile.current_medicines : asList(rec.profile.current_medicines).map((n) => ({ name: n }));
  const hist = [...rec.medicationHistory].sort((a, b) => String(b.event_date).localeCompare(a.event_date));
  const logged = rec.logs.filter((l) => l.log_type === "medicine").sort((a, b) => String(b.event_time).localeCompare(a.event_time)).slice(0, 15);
  const effChip = { Reaction: "red", "Did not work": "amber", "Worked well": "green" };
  $("#tab").innerHTML = `<div class="card"><h3 style="margin-top:0">Current medicines</h3>${cur.length ? `<ul>${cur.map((m) => `<li><b>${esc([m.name, m.dose, m.frequency].filter(Boolean).join(" "))}</b>${m.since ? ` <span class="mute">since ${esc(fmtDate(m.since))}</span>` : ""}</li>`).join("")}</ul>` : `<p class="mute">None recorded.</p>`}${d.is_admin ? `<a class="btn small" href="#profile/${id}">Edit current medicines</a>` : ""}</div>
  <div class="card"><h3 style="margin-top:0">Medicine experiences</h3>${rec.medicineExperiences.length ? rec.medicineExperiences.map((m) => `<p><span class="chip ${effChip[m.effect]}">${esc(m.effect)}</span> <b>${esc(m.medicine_name)}</b> <span class="mute">${esc(m.note || "")} · ${esc(fmtDate(m.recorded_at))}</span></p>`).join("") : `<p class="mute">None yet. Log e.g. “Azithromycin gave acidity”.</p>`}</div>
  <div class="card"><h3 style="margin-top:0">Medicine history</h3>${hist.length ? `<ul class="tl">${hist.map((h) => `<li><span class="ic" aria-hidden="true">💊</span><div><div class="t">${esc(h.medicine_name)} — ${esc(h.event.replace("_", " "))}${h.dose_before || h.dose_after ? ` (${esc(h.dose_before || "—")} → ${esc(h.dose_after || "—")})` : ""}</div><div class="s">${esc(fmtDate(h.event_date))}${h.doctor_name ? " · " + esc(h.doctor_name) : ""}${h.source_doc_id ? " · from prescription" : ""}</div></div></li>`).join("")}</ul>` : `<p class="mute">Filing prescriptions builds this history.</p>`}</div>
  <div class="card"><h3 style="margin-top:0">Recently given (from logs)</h3>${logged.length ? `<ul>${logged.map((l) => `<li>${esc(l.medicine_name)} ${esc(l.dose || "")} <span class="mute">· ${esc(fmtDT(l.event_time))}</span></li>`).join("")}</ul>` : `<p class="mute">None.</p>`}</div>`;
}
const COMMON_CONDITIONS = ["Diabetes", "Hypertension", "Thyroid", "Asthma", "Cholesterol"];
const DEFAULT_PARAMS = { Diabetes: ["Fasting sugar", "Post-meal sugar", "HbA1c"], Hypertension: ["BP"], Thyroid: ["TSH"], Asthma: ["Peak flow"], Cholesterol: ["Total cholesterol", "LDL"] };
function tabConditions(id, d) {
  $("#tab").innerHTML = (d.conditions.length ? d.conditions.map((c) => `<a class="card" style="display:block;text-decoration:none;color:inherit" href="#condition/${id}/${c.condition_id}"><b style="font-size:19px">${esc(c.name)}</b>
    ${c.params.map((p) => `<div class="row" style="justify-content:space-between;border-top:1px solid var(--line);padding:6px 0;margin-top:6px"><span>${esc(p.parameter)}</span><span>${p.latest ? `<b>${esc(p.latest.value_text || p.latest.value)} ${esc(p.latest.unit || "")}</b> <span class="mute">${esc(fmtDate(p.latest.reading_date))}</span>` : `<span class="mute">no readings</span>`}</span></div>`).join("")}</a>`).join("")
    : `<div class="card mute">No tracked conditions. Add one to follow readings and medicine changes over time.</div>`) +
    `<details class="card" ${d.conditions.length ? "" : "open"}><summary><b>Track a long-term condition</b></summary>
    <label for="cn">Condition</label><input id="cn" list="cl" placeholder="e.g. Diabetes"><datalist id="cl">${COMMON_CONDITIONS.map((c) => `<option>${c}</option>`).join("")}</datalist>
    <label for="cp">Parameters to follow (comma separated)</label><input id="cp" placeholder="Filled in for common conditions — edit if needed">
    <div id="ct"></div><label for="cd">Diagnosed on (optional)</label><input id="cd" type="date">
    <button type="button" class="primary" id="cadd" style="margin-top:10px">Start tracking</button></details>`;
  const fillTargets = () => { $("#ct").innerHTML = asList($("#cp").value).map((p) => `<label>Target for ${esc(p)} (as given by your doctor, optional)</label><input data-tg="${esc(p)}" placeholder="e.g. below 7%">`).join(""); };
  $("#cn").oninput = () => { const k = COMMON_CONDITIONS.find((c) => c.toLowerCase() === $("#cn").value.trim().toLowerCase()); if (k) { $("#cp").value = DEFAULT_PARAMS[k].join(", "); fillTargets(); } };
  $("#cp").oninput = fillTargets;
  $("#cadd").onclick = async () => {
    const targets = Object.fromEntries($$("[data-tg]").filter((i) => i.value.trim()).map((i) => [i.dataset.tg, i.value.trim()]));
    try { const c = await api(`/api/members/${id}/conditions`, { body: { name: $("#cn").value, parameters: asList($("#cp").value), target_ranges: targets, diagnosed_on: $("#cd").value || null } }); invalidate(id); go(`condition/${id}/${c.condition_id}`); } catch (e) { toast(e.message); }
  };
}

// ====================================================================== episode page (S6)
const FLOW = ["Active", "Monitoring", "Doctor Consulted", "Recovering", "Resolved"];
async function episode(id, eid) {
  const d = await loadMember(id, true);
  const rec = d.record, ep = rec.episodes.find((e) => e.id === eid);
  if (!ep) throw new Error("Episode not found.");
  const idx = FLOW.indexOf(ep.status);
  const logs = rec.logs.filter((l) => l.episode_id === eid).sort((a, b) => String(a.event_time).localeCompare(b.event_time));
  const temps = logs.filter((l) => /temp/i.test(l.reading_name || "") && l.reading_value != null);
  const food = logs.filter((l) => l.log_type === "food");
  const diet = rec.advice.filter((a) => a.episode_id === eid && a.advice_type.startsWith("diet"));
  const otherAdvice = rec.advice.filter((a) => a.episode_id === eid && !a.advice_type.startsWith("diet"));
  const docs = rec.documents.filter((x) => x.episode_id === eid);
  const visits = rec.visits.filter((v) => v.episode_id === eid);
  const items = [
    ...logs.map((l) => ({ at: l.event_time, icon: ICON[l.log_type] || "📝", t: lineOf(l), s: fmtDT(l.event_time) + (l.logged_by_user ? "" : "") })),
    ...docs.map((x) => ({ at: x.document_date || x.captured_at, icon: ICON.document, t: `${x.document_type} filed · ${x.doctor_or_lab || ""}`, s: fmtDate(x.document_date || x.captured_at) + (x.summary ? " — " + x.summary : ""), href: x.files?.[0] ? fileUrl(id, x.files[0]) : null })),
    ...(ep.history || []).map((h) => ({ at: h.at, icon: ICON.status, t: `Status: ${h.status}${h.auto ? " (automatic)" : ""}`, s: fmtDT(h.at) })),
    ...rec.medicineExperiences.filter((m) => m.episode_id === eid).map((m) => ({ at: m.recorded_at, icon: "⚠", t: `${m.medicine_name} — ${m.effect}`, s: [fmtDT(m.recorded_at), m.note].filter(Boolean).join(" · ") })),
    ...visits.map((v) => ({ at: v.visit_date, icon: ICON.visit, t: `Visit: ${v.doctor_name || "Doctor"} (${v.status})`, s: fmtDate(v.visit_date), hash: `#visit/${id}/${v.id}` })),
  ].sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const next = d.next_status[eid] || [];
  const day = Math.round((parseD(ep.end_date || todayStr()) - parseD(ep.start_date)) / 864e5) + 1;
  app.innerHTML = `<p><a href="#member/${id}/episodes">← ${esc(d.member.name)}</a></p>
  <div class="card"><div class="row"><h1 class="grow">${esc(ep.title)}</h1>${chip(ep.status)}</div>
  <div class="mute">${esc(d.member.name)} · started ${esc(fmtDate(ep.start_date))}${ep.end_date ? ` · ended ${esc(fmtDate(ep.end_date))}` : ""} · day ${day}${ep.doctor_name ? " · " + esc(ep.doctor_name) : ""}</div>
  ${ep.status !== "Archived" ? `<div class="steps" aria-hidden="true">${FLOW.map((s, i) => `<span class="${i <= idx ? "done" : ""}"></span>`).join("")}</div><div class="steplabels">${FLOW.map((s, i) => (i === idx ? `<b>${s}</b>` : `<span>${s}</span>`)).join("")}</div>` : ""}
  ${next.length ? `<div class="row" style="margin-top:12px">${next.map((s) => `<button type="button" class="${s === "Archived" ? "ghost" : "primary"} small" data-st="${esc(s)}">${s === "Active" && ep.status === "Resolved" ? "Reopen (relapse)" : "Move to " + esc(s)}</button>`).join("")}</div>` : ""}</div>
  ${d.alerts.filter((a) => a.episode_id === eid).map((a) => `<p class="banner red">${esc(a.text)}</p>`).join("")}
  <div class="actions"><a class="btn primary" href="#log/${id}">🎤 Log</a><a class="btn" href="#upload/${id}">Upload</a><a class="btn" href="#visitnew/${id}/${eid}">Plan visit</a></div>
  ${temps.length ? `<div class="card"><h3 style="margin-top:0">Temperature</h3><svg class="chart" id="tchart" role="img" aria-label="Temperature over time"></svg><p class="mute">${esc(temps.map((t) => `${t.reading_value}${t.reading_unit || "°F"} ${fmtShort(t.event_time)} ${fmtTime(t.event_time)}`).join(" · "))}</p></div>` : ""}
  ${diet.length || food.length ? `<div class="card"><h3 style="margin-top:0">Food and diet</h3><div class="side"><div><b>Doctor's diet advice</b>${diet.length ? `<ul>${diet.map((a) => `<li><span class="chip ${a.advice_type === "diet_eat" ? "green" : "red"}">${a.advice_type === "diet_eat" ? "Eat" : "Avoid"}</span> ${esc(a.text)}</li>`).join("")}</ul>` : `<p class="mute">None recorded yet.</p>`}</div>
    <div><b>Food logs</b>${food.length ? `<ul>${food.map((l) => `<li>${esc(l.note || l.chosen_text)} <span class="mute">· ${esc(fmtDT(l.event_time))}</span></li>`).join("")}</ul>` : `<p class="mute">No food logs.</p>`}</div></div></div>` : ""}
  ${otherAdvice.length ? `<div class="card"><h3 style="margin-top:0">Doctor's other advice</h3><ul>${otherAdvice.map((a) => `<li><b>${esc({ medicine: "Medicine", care: "Care", watch_for: "Watch for", general: "Advice" }[a.advice_type] || a.advice_type)}:</b> ${esc(a.text)}</li>`).join("")}</ul></div>` : ""}
  ${ep.summary ? `<div class="card"><h3 style="margin-top:0">Episode summary</h3><p>${esc(ep.summary)}</p>${AI_LABEL}${ep.summary_doc ? `<a class="btn small" target="_blank" rel="noopener" href="${fileUrl(id, ep.summary_doc)}">Open saved summary</a>` : ""}</div>` : ""}
  <h2>Timeline</h2><div class="card">${items.length ? `<ul class="tl">${items.map((it) => `<li><span class="ic" aria-hidden="true">${it.icon}</span><div>${it.href ? `<a class="t" target="_blank" rel="noopener" href="${esc(it.href)}">${esc(it.t)}</a>` : it.hash ? `<a class="t" href="${esc(it.hash)}">${esc(it.t)}</a>` : `<div class="t">${esc(it.t)}</div>`}<div class="s">${esc(it.s)}</div></div></li>`).join("")}</ul>` : `<p class="mute">No logs yet.</p>`}</div>`;
  if (temps.length) lineChart($("#tchart"), temps.map((t) => ({ x: t.event_time, y: t.reading_value, hot: t.reading_value >= 103, xl: `${fmtShort(t.event_time)} ${fmtTime(t.event_time)}` })), { unit: "°F" });
  $$("[data-st]").forEach((b) => (b.onclick = async () => {
    const st = b.dataset.st; let extra = {};
    if (st === "Resolved") { const n = prompt("How did it end? (optional outcome note)", ""); if (n === null) return; extra.outcome_note = n; }
    if (st === "Archived" && !confirm("Archive this episode? It will be hidden from active views.")) return;
    const done = busy(b, st === "Resolved" ? "Saving & writing summary…" : "Saving…");
    try { await api(`/api/members/${id}/episodes/${eid}/status`, { body: { status: st, ...extra } }); invalidate(id); toast(`Episode moved to ${st}`); router(); } catch (e) { done(); toast(e.message); }
  }));
}

// ====================================================================== upload & extraction (S7, S15)
const DOC_TYPES = ["Prescription", "Lab Report", "Discharge Summary", "Insurance Card", "Insurance Policy", "Other"];
async function upload(preMember = "", mode = "") {
  if (preMember && !memberName(preMember)) preMember = "";
  const hintFromInsurance = sessionStorage.getItem("uploadType") || ""; sessionStorage.removeItem("uploadType");
  let files = [];
  const isBatch = mode === "batch";
  app.innerHTML = `<h1>${isBatch ? "Digitise my old file" : "Upload a document"}</h1>
  <p class="mute">${isBatch ? "Add many photos or PDFs at once — each file is read as a separate document and filed in date order." : "Photograph or upload a prescription, report, discharge summary or insurance card. Several photos = pages of one document."}</p>
  <div class="card"><div class="grid2"><button type="button" class="${isBatch ? "" : "primary"}" id="m1">One document</button><button type="button" class="${isBatch ? "primary" : ""}" id="m2">Many documents (old file)</button></div>
  <label for="th">Type (optional — AI will detect)</label><select id="th"><option value="">Detect automatically</option>${DOC_TYPES.map((t) => `<option ${t === hintFromInsurance ? "selected" : ""}>${t}</option>`).join("")}</select>
  <div class="grid2" style="margin-top:12px"><label class="btn" for="cam" style="margin:0">📷 Take photo</label><label class="btn" for="pick" style="margin:0">Choose files</label></div>
  <input id="cam" type="file" accept="image/*" capture="environment" multiple hidden><input id="pick" type="file" accept="image/*,application/pdf" multiple hidden>
  <div id="flist"></div>
  <p class="mute">Aadhaar or PAN? Use <a href="${preMember ? "#insurance/" + preMember : "#home"}">Insurance &amp; IDs</a> — ID cards are stored as images only and never sent to AI.</p>
  <button type="button" class="primary" id="read" style="width:100%;margin-top:6px" disabled>Read ${isBatch ? "documents" : "document"}</button><p class="err" id="er"></p></div>
  <div id="review"></div>`;
  $("#m1").onclick = () => go(`upload/${preMember || ""}`);
  $("#m2").onclick = () => go(`upload/${preMember || "-"}/batch`);
  const showFiles = () => {
    $("#flist").innerHTML = files.length ? `<ul>${files.map((f, i) => `<li>${esc(f.name)} <span class="mute">${Math.round(f.size / 1024)} KB</span> <button type="button" class="small ghost" data-rmf="${i}">Remove</button></li>`).join("")}</ul>` : "";
    $$("[data-rmf]").forEach((b) => (b.onclick = () => { files.splice(+b.dataset.rmf, 1); showFiles(); }));
    $("#read").disabled = !files.length;
  };
  const add = (e) => {
    for (const f of e.target.files) {
      // Camera photos usually share the same name: give each page a unique one.
      const named = files.some((x) => x.name === f.name) ? new File([f], `page-${files.length + 1}-${f.name}`, { type: f.type, lastModified: f.lastModified }) : f;
      files.push(named);
    }
    e.target.value = ""; showFiles();
  };
  $("#cam").onchange = add; $("#pick").onchange = add;
  $("#read").onclick = async () => {
    const fd = new FormData();
    files.forEach((f) => { fd.append("files", f, f.name); fd.append("lastModified_" + f.name, String(f.lastModified)); });
    fd.append("mode", isBatch ? "batch" : "single"); fd.append("type_hint", $("#th").value);
    const done = busy($("#read"), isBatch ? `Reading ${files.length} documents…` : "Reading the document…");
    $("#er").textContent = "";
    try {
      const r = await api("/api/docs/extract", { form: fd });
      files = []; showFiles();
      reviewDocs(r.items, preMember === "-" ? "" : preMember, isBatch, r.ai);
    } catch (e) { $("#er").textContent = e.message; } finally { done(); }
  };
}
function statusChips(cur) {
  const flow = ["Uploaded", "AI Extracted", "Confirmed", "Filed"];
  if (cur === "Needs Re-upload") return `<div class="row"><span class="chip">Uploaded</span> → <span class="chip red">Needs Re-upload</span></div>`;
  const i = flow.indexOf(cur);
  return `<div class="row" style="gap:4px">${flow.map((s, j) => `<span class="chip ${j < i ? "green" : j === i ? "" : "grey"}">${j < i ? "✓ " : ""}${s}</span>`).join("→")}</div>`;
}
function reviewDocs(items, preMember, isBatch, ai) {
  const box = $("#review");
  box.innerHTML = `<h2>Review ${items.length > 1 ? items.length + " documents" : "and confirm"}</h2>
  ${isBatch && items.length > 1 ? `<div class="card"><label for="allm">Set the person for all</label><select id="allm"><option value="">—</option>${ME.members.map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join("")}</select><button type="button" class="primary" id="acceptall" style="width:100%;margin-top:10px">Accept all &amp; file in date order</button></div>` : ""}
  ${items.map((it, i) => `<div class="card" id="doc${i}" data-i="${i}"></div>`).join("")}`;
  const forms = items.map((it, i) => docForm($(`#doc${i}`), it, preMember, ai));
  $("#allm") && ($("#allm").onchange = (e) => forms.forEach((f) => f.setMember(e.target.value)));
  $("#acceptall") && ($("#acceptall").onclick = async (e) => {
    const done = busy(e.target, "Filing…");
    const order = forms.map((f, i) => ({ f, d: f.sortDate(), i })).sort((a, b) => a.d.localeCompare(b.d));
    let ok = 0;
    for (const o of order) if (!o.f.filed) { if (await o.f.file()) ok++; }
    done(); toast(`Filed ${ok} of ${forms.length} documents.`);
  });
  box.scrollIntoView();
}
function docForm(el, it, preMember, ai) {
  const ex = it.extraction || {};
  const state = { member: it.suggested_member_id || preMember || "", filed: false, compare: null };
  const isIns = (t) => /Insurance/.test(t);
  const medRow = (m = {}) => `<div class="medrow"><input placeholder="Medicine" data-m="name" value="${esc(m.name || "")}"><input placeholder="Dose" data-m="dose" value="${esc(m.dose || "")}"><input placeholder="How often" data-m="frequency" value="${esc(m.frequency || "")}"><input placeholder="For how long" data-m="duration" value="${esc(m.duration || "")}"><button type="button" class="small ghost" data-rmrow>✕</button></div>`;
  const testRow = (t = {}) => `<div class="medrow"><input placeholder="Test" data-t="name" value="${esc(t.name || "")}"><input placeholder="Value" data-t="value" value="${esc(t.value ?? "")}"><input placeholder="Unit" data-t="unit" value="${esc(t.unit || "")}"><input placeholder="Reference range" data-t="reference_range" value="${esc(t.reference_range || "")}"><label class="check" style="grid-column:1/-1"><input type="checkbox" data-t="use" checked> Add to ${esc("readings history")}${t.flag ? ` <span class="chip ${t.flag === "normal" ? "green" : "red"}">${esc(t.flag)} (as printed)</span>` : ""}</label><input type="hidden" data-t="flag" value="${esc(t.flag || "")}"></div>`;
  const ins = ex.insurance || {};
  const render = () => {
    const nameMismatch = ex.patient_name_on_document && !it.suggested_member_id;
    el.innerHTML = `${statusChips(state.filed ? "Filed" : it.status)}
    <p class="mute" style="margin-top:6px">${esc(it.names.join(", "))}${it.pages > 1 ? ` · ${it.pages} pages` : ""} · captured ${esc(fmtDT(it.captured_at))}</p>
    ${it.status === "Needs Re-upload" ? `<p class="banner red">This document couldn't be read. Please take a clearer photo and upload again.</p>` : ""}
    ${ex.demo ? `<p class="banner">Demo mode: AI reading is off, so please fill in the details from the document yourself.</p>` : ""}
    ${ex.error ? `<p class="banner">${esc(ex.error)} You can fill in the details yourself.</p>` : ""}
    ${nameMismatch ? `<p class="banner">Name on document: “${esc(ex.patient_name_on_document)}” doesn't clearly match a profile. Please pick who this is for.</p>` : ""}
    <label>Person</label><select data-f="member"><option value="">Pick the person…</option>${ME.members.map((m) => `<option value="${m.id}" ${m.id === state.member ? "selected" : ""}>${esc(m.name)} (${esc(m.relation)})</option>`).join("")}</select>
    <div class="grid2"><div><label>Document type</label><select data-f="document_type">${DOC_TYPES.map((t) => `<option ${t === ex.document_type ? "selected" : ""}>${t}</option>`).join("")}</select></div>
    <div><label>Document date</label><input type="date" data-f="document_date" value="${esc(/^\d{4}-\d{2}-\d{2}$/.test(ex.document_date || "") ? ex.document_date : "")}"></div>
    <div><label>Doctor or lab</label><input data-f="doctor_or_lab" value="${esc(ex.doctor_or_lab || "")}"></div>
    <div><label>Patient name as printed</label><input data-f="patient_name_on_document" value="${esc(ex.patient_name_on_document || "")}"></div></div>
    <label>Diagnosis (as written)</label><input data-f="diagnosis_as_written" value="${esc(ex.diagnosis_as_written || "")}">
    <div data-sec="med"><h3>Medicines</h3><div data-list="med">${(ex.medicines || []).map(medRow).join("")}</div><button type="button" class="small" data-add="med">+ Add medicine</button><div data-cmp></div></div>
    <div data-sec="tests"><h3>Tests</h3><div data-list="tests">${(ex.tests || []).map(testRow).join("")}</div><button type="button" class="small" data-add="tests">+ Add test</button></div>
    <div data-sec="ins" ${isIns(ex.document_type) ? "" : "hidden"}><h3>Insurance details</h3><div class="grid2">${[["insurer", "Insurer"], ["policy_number", "Policy number"], ["card_member_id", "Card / member ID"], ["tpa_name", "TPA"], ["tpa_helpline", "TPA / cashless helpline"], ["sum_insured", "Sum insured"], ["valid_from", "Valid from"], ["valid_to", "Valid to"]].map(([k, l]) => `<div><label>${l}</label><input data-ins="${k}" ${/valid/.test(k) ? 'type="date"' : ""} value="${esc(ins[k] || "")}"></div>`).join("")}</div>
      <label>Policy type</label><select data-ins="policy_type"><option value="individual">Individual</option><option value="family_floater">Family floater</option></select></div>
    <label>Summary</label><textarea data-f="summary" rows="3">${esc(ex.summary || "")}</textarea>${ai && !ex.demo ? AI_LABEL : ""}
    <label>Link to illness episode (optional)</label><select data-f="episode_id"><option value="">None</option></select>
    <button type="button" class="primary" data-file style="width:100%;margin-top:12px" ${state.filed ? "disabled" : ""}>${state.filed ? "Filed ✓" : "Confirm &amp; file"}</button><p class="err" data-er></p><div data-after></div>`;
    bind();
  };
  const q = (s) => el.querySelector(s);
  const loadEpisodes = async () => {
    const sel = q('[data-f="episode_id"]'); if (!sel) return;
    sel.innerHTML = `<option value="">None</option>`;
    if (!state.member) return;
    const d = await loadMember(state.member).catch(() => null); if (!d) return;
    const open = d.record.episodes.filter((e) => ["Active", "Monitoring", "Doctor Consulted", "Recovering"].includes(e.status));
    sel.innerHTML += open.map((e) => `<option value="${e.id}">${esc(e.title)} (${esc(e.status)})</option>`).join("");
    if (open.length === 1 && q('[data-f="document_type"]').value === "Prescription") sel.value = open[0].id;
  };
  const meds = () => [...el.querySelectorAll('[data-list="med"] .medrow')].map((r) => Object.fromEntries(["name", "dose", "frequency", "duration"].map((k) => [k, r.querySelector(`[data-m="${k}"]`).value.trim() || null]))).filter((m) => m.name);
  const runCompare = async () => {
    // Keep the previous comparison on screen until the new one arrives, so the layout doesn't jump
    // under the user's finger (e.g. editing a dose, then tapping "Confirm & file" straight away).
    const box = q("[data-cmp]");
    if (!state.member || q('[data-f="document_type"]').value !== "Prescription" || !meds().length) { box.innerHTML = ""; state.compare = null; return; }
    try {
      const r = await api("/api/docs/compare", { body: { member_id: state.member, medicines: meds() } });
      state.compare = r.changes;
      const label = { added: "New", dose_changed: "Dose changed", frequency_changed: "How often changed", unchanged: "No change", "stopped?": "Stopped?" };
      box.innerHTML = `<div class="card" style="background:var(--bg)"><b>Compared with ${esc(memberName(state.member))}'s current medicines</b><p class="mute">Ticked changes are added to the medicine history when you file. Nothing is assumed stopped unless you tick it.</p>
      ${r.changes.map((c, i) => `<label class="check"><input type="checkbox" data-ch="${i}" ${c.apply ? "checked" : ""} ${c.change_type === "unchanged" ? "disabled" : ""}><span><span class="chip ${c.change_type === "stopped?" ? "amber" : c.change_type === "unchanged" ? "grey" : ""}">${label[c.change_type]}</span> ${esc(c.change_type === "dose_changed" || c.change_type === "frequency_changed" ? `${c.before} → ${c.after}` : c.change_type === "stopped?" ? `${c.before} — not on new prescription` : c.after)}</span></label>`).join("")}</div>`;
    } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  };
  function bind() {
    q('[data-f="member"]').onchange = (e) => { state.member = e.target.value; loadEpisodes(); runCompare(); };
    q('[data-f="document_type"]').onchange = (e) => { q('[data-sec="ins"]').hidden = !isIns(e.target.value); runCompare(); loadEpisodes(); };
    el.querySelectorAll("[data-add]").forEach((b) => (b.onclick = () => { q(`[data-list="${b.dataset.add}"]`).insertAdjacentHTML("beforeend", b.dataset.add === "med" ? medRow() : testRow()); bindRows(); }));
    bindRows();
    q('[data-list="med"]').addEventListener("change", runCompare);
    q('[data-ins="policy_type"]').value = ins.policy_type || "individual";
    q("[data-file]").onclick = () => fileIt();
    loadEpisodes(); runCompare();
  }
  function bindRows() { el.querySelectorAll("[data-rmrow]").forEach((b) => (b.onclick = () => { b.parentElement.remove(); runCompare(); })); }
  async function fileIt() {
    const er = q("[data-er]"); er.textContent = "";
    if (!state.member) { er.textContent = "Pick the person first."; return false; }
    const g = (k) => q(`[data-f="${k}"]`).value.trim();
    const tests = [...el.querySelectorAll('[data-list="tests"] .medrow')].map((r) => ({ ...Object.fromEntries(["name", "value", "unit", "reference_range", "flag"].map((k) => [k, r.querySelector(`[data-t="${k}"]`).value.trim() || null])), use: r.querySelector('[data-t="use"]').checked })).filter((t) => t.name);
    const type = g("document_type");
    const insurance = isIns(type) ? { ...Object.fromEntries([...el.querySelectorAll("[data-ins]")].map((i) => [i.dataset.ins, i.value.trim() || null])), covered_members: ins.covered_members || [] } : null;
    const changes = (state.compare || []).map((c, i) => ({ ...c, apply: !!q(`[data-ch="${i}"]`)?.checked }));
    const btn = q("[data-file]"); const done = busy(btn, "Filing…");
    try {
      const r = await api("/api/docs/file", { body: { upload_id: it.upload_id, member_id: state.member, captured_at: it.captured_at, episode_id: g("episode_id") || null, ai_generated: !!ai && !ex.demo,
        fields: { document_type: type, document_date: g("document_date"), doctor_or_lab: g("doctor_or_lab"), patient_name_on_document: g("patient_name_on_document"), diagnosis_as_written: g("diagnosis_as_written"), summary: g("summary"), medicines: meds(), tests: tests.map(({ use, ...t }) => t), insurance },
        readings: tests.filter((t) => t.use && t.value), med_changes: changes } });
      state.filed = true; invalidate(state.member);
      el.querySelector(".row").outerHTML = statusChips("Filed");
      btn.textContent = "Filed ✓";
      q("[data-after]").innerHTML = `<p class="banner teal">Saved in ${esc(r.folder)} as ${esc(r.files.map((f) => f.split("/").pop()).join(", "))}</p>
        ${r.suggest_doctor_consulted ? `<div class="card"><p>A prescription was filed for “${esc(r.suggest_doctor_consulted.title)}”. Move this episode to <b>Doctor Consulted</b>?</p><button type="button" class="primary small" data-dc>Yes, move it</button></div>` : ""}
        <a class="btn small" href="#member/${state.member}/documents">See ${esc(memberName(state.member))}'s documents</a>`;
      const dc = q("[data-dc]");
      if (dc) dc.onclick = async () => { try { await api(`/api/members/${state.member}/episodes/${r.suggest_doctor_consulted.episode_id}/status`, { body: { status: "Doctor Consulted", doctor_name: r.suggest_doctor_consulted.doctor } }); invalidate(state.member); dc.parentElement.innerHTML = `<p>Episode moved to Doctor Consulted ✓</p>`; } catch (e) { toast(e.message); } };
      return true;
    } catch (e) { done(); er.textContent = e.message; return false; }
  }
  render();
  return {
    get filed() { return state.filed; },
    setMember(m) { if (!m || state.filed) return; state.member = m; q('[data-f="member"]').value = m; loadEpisodes(); runCompare(); },
    sortDate() { return q('[data-f="document_date"]').value || String(it.captured_at).slice(0, 10); },
    file: fileIt,
  };
}

// ====================================================================== Ask (S8)
async function ask(mid = "") {
  if (mid && !memberName(mid)) mid = "";
  let sel = mid;
  const pre = sessionStorage.getItem("askq") || ""; sessionStorage.removeItem("askq");
  const sugg = async (m) => {
    if (!m) return [];
    const n = memberName(m), d = await loadMember(m).catch(() => null);
    const base = [`When was ${n} last sick?`, `Which medicines didn't suit ${n}?`, `Show ${n}'s last blood test`, `What did the doctor say at ${n}'s last visit?`];
    const cond = d?.conditions?.[0]?.params?.find((p) => p.count >= 2);
    if (cond) base[2] = `Compare ${n}'s last 3 ${cond.parameter} results`;
    if (d?.record?.visitPoints?.some((p) => /milk/i.test(p.chosen_text))) base[3] = `What did the paediatrician say about milk?`;
    return base;
  };
  app.innerHTML = `<h1>Ask</h1><p class="mute">Ask about history in plain words. Answers come only from your records.</p>
  <div class="row" style="gap:6px" id="who">${ME.members.map((m) => `<button type="button" class="small ${m.id === sel ? "primary" : ""}" data-m="${m.id}">${esc(m.name)}</button>`).join("")}</div>
  <div class="card">${micHtml("q", "e.g. When was Aarav last sick?", 2)}<button type="button" class="primary" id="go" style="width:100%;margin-top:10px">Ask</button><p class="err" id="er"></p><div id="sg"></div></div><div id="ans"></div>`;
  bindMics();
  $("#q").value = pre;
  const drawSugg = async () => { const s = await sugg(sel); $("#sg").innerHTML = s.length ? `<p class="mute">Try asking:</p>${s.map((x) => `<button type="button" class="small ghost" style="display:block;text-align:left" data-sq>${esc(x)}</button>`).join("")}` : `<p class="mute">Pick a family member above for suggestions.</p>`; $$("[data-sq]").forEach((b) => (b.onclick = () => { $("#q").value = b.textContent; doAsk(); })); };
  $$("[data-m]").forEach((b) => (b.onclick = () => { sel = sel === b.dataset.m ? "" : b.dataset.m; $$("[data-m]").forEach((x) => x.classList.toggle("primary", x.dataset.m === sel)); drawSugg(); }));
  const doAsk = async () => {
    const question = $("#q").value.trim(); if (!question) return ($("#er").textContent = "Type or say a question.");
    $("#er").textContent = ""; const done = busy($("#go"), "Looking through records…");
    try {
      const r = await api("/api/ask", { body: { question, member_id: sel || null } });
      if (r.need_member) { $("#ans").innerHTML = `<div class="card"><p>Who is this about?</p>${r.members.map((m) => `<button type="button" class="small" data-pm="${m.id}">${esc(m.name)}</button>`).join(" ")}</div>`; $$("[data-pm]").forEach((b) => (b.onclick = () => { sel = b.dataset.pm; $$("[data-m]").forEach((x) => x.classList.toggle("primary", x.dataset.m === sel)); doAsk(); })); return; }
      const link = (s) => { const [k, v] = s.ref.split(":"); const id = r.member.id;
        if (k === "ep") return `#episode/${id}/${v}`; if (k === "visit") return `#visit/${id}/${v}`; if (k === "cond") return `#condition/${id}/${v}`;
        if (k === "doc") { const doc = memberCache.get(id)?.record.documents.find((x) => x.doc_id === v); return doc?.files?.[0] ? fileUrl(id, doc.files[0]) : `#member/${id}/documents`; }
        if (k === "log") { const l = memberCache.get(id)?.record.logs.find((x) => x.log_id === v); return l?.episode_id ? `#episode/${id}/${l.episode_id}` : `#member/${id}`; }
        if (k === "reading") { const rd = memberCache.get(id)?.record.readings.find((x) => x.reading_id === v); return rd?.condition_id ? `#condition/${id}/${rd.condition_id}` : `#member/${id}`; }
        return `#member/${id}/medicines`; };
      await loadMember(r.member.id).catch(() => null);
      $("#ans").innerHTML = `<div class="card big"><p class="mute">About ${esc(r.member.name)}</p><p style="white-space:pre-wrap">${esc(r.answer)}</p>
        ${r.sources.length ? `<h3>Sources</h3><ul>${r.sources.map((s) => `<li><a href="${esc(link(s))}" ${link(s).startsWith("/api") ? 'target="_blank" rel="noopener"' : ""}>${esc(fmtDate(s.date))} · ${esc(s.type.replace("_", " "))} · ${esc(s.title)}</a></li>`).join("")}</ul>` : ""}
        ${r.ai ? AI_LABEL : `<p class="ai-label">Demo mode (AI off): matched by keywords.</p>`}<button type="button" id="ra">🔊 Read aloud</button></div>`;
      $("#ra").onclick = () => Speaker.start([r.answer.replace(/•/g, "")], "Answer");
    } catch (e) { $("#er").textContent = e.message; } finally { done(); }
  };
  $("#go").onclick = doAsk;
  drawSugg();
  if (pre) doAsk();
}

// ====================================================================== Doctor View (S9)
async function doctor(id) {
  const r = await api(`/api/members/${id}/doctor-view`);
  const v = r.view;
  const ul = (a, empty) => (a.length ? `<ul>${a.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : `<p class="mute">${esc(empty)}</p>`);
  app.innerHTML = `<p><a href="#member/${id}">← ${esc(v.name)}</a></p>
  <div class="big">
  <div class="card"><h1>${esc(v.name)}</h1><p>${esc([v.profile.age, v.profile.gender, v.profile.blood_group && "Blood group " + v.profile.blood_group].filter(Boolean).join(" · "))}</p>
  <div class="row"><button type="button" class="primary" id="ra">🔊 Read aloud</button></div></div>
  <div class="card watch"><h2>⚠ Watch out</h2>${ul([...v.watch_out.allergies.map((a) => "Allergy: " + a), ...v.watch_out.reactions], "No known allergies or reactions")}</div>
  ${v.points.length ? `<div class="card"><h2>Points to discuss today</h2>${v.visit ? `<p class="mute">${esc(v.visit.doctor || "")} ${esc(v.visit.specialty || "")} · ${esc(v.visit.date)}</p>` : ""}${ul(v.points)}</div>` : ""}
  <div class="card"><h2>Current issue</h2>${v.current.length ? v.current.map((c) => `<p><b>${esc(c.title)}</b> — day ${c.day}, ${esc(c.status)}</p>${ul(c.lines.concat(c.diet), "")}`).join("") : `<p class="mute">No active illness.</p>`}</div>
  <div class="card"><h2>Recent history</h2>${ul(v.recent, "No resolved episodes recorded.")}</div>
  ${v.conditions.length ? `<div class="card"><h2>Long-term conditions</h2>${v.conditions.map((c) => `<p><b>${esc(c.name)}</b></p>${ul(c.readings, "No readings yet")}`).join("")}</div>` : ""}
  <div class="card"><h2>Current / recent medicines</h2>${ul(v.medicines.map((m) => m.text + (m.changed ? ` (last change ${m.changed})` : "")).concat(v.recent_medicines), "None recorded")}</div>
  <div class="card"><h2>Latest reports</h2>${v.reports.length ? `<ul>${v.reports.map((x) => `<li><b>${esc(x.title)}</b><br>${esc(x.summary || "")}${x.file ? ` <a target="_blank" rel="noopener" href="${fileUrl(id, x.file)}">Open original</a>` : ""}</li>`).join("")}</ul>${AI_LABEL}` : `<p class="mute">No reports filed.</p>`}</div>
  </div>
  <div class="card"><h2 style="margin-top:0">Share with doctor</h2><div id="share"></div></div>`;
  $("#ra").onclick = () => Speaker.start(r.speech, `Doctor brief for ${v.name}`);
  shareBox($("#share"), id, "brief", r.share);
}
function shareBox(box, id, kind, share) {
  const label = kind === "brief" ? "Doctor Brief" : "Emergency Card";
  const draw = (s, url, qr) => {
    box.innerHTML = `${s ? `<p>Status: ${chip(s.status)} <span class="mute">${esc(fmtDT(s.created_at))}</span></p>` : `<p class="mute">Create a read-only ${label} saved in this member's Summaries folder, then share a link or QR code. You can revoke it any time.</p>`}
    ${url ? `<p style="overflow-wrap:anywhere"><a href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a></p><div class="qr">${qr}</div><p class="mute">Anyone with this link or QR can view it while it's shared. It works for devices that can reach this computer (same Wi-Fi when SehatKatha runs with HOST=0.0.0.0).</p>` : ""}
    <div class="row"><button type="button" class="${s ? "" : "primary"}" data-a="generate">${s ? "Generate a fresh copy" : "Generate " + label}</button>
    ${s && s.status === "Generated" ? `<button type="button" class="primary" data-a="share">Share with ${kind === "brief" ? "doctor" : "link / QR"}</button>` : ""}
    ${s && s.status === "Shared" ? `<button type="button" data-copy>Copy link</button><button type="button" class="danger" data-a="revoke">Revoke</button>` : ""}
    ${s?.file ? `<a class="btn" href="${fileUrl(id, s.file, true)}">Download (works offline)</a>` : ""}</div>`;
    $$("[data-a]", box).forEach((b) => (b.onclick = async () => {
      if (b.dataset.a === "revoke" && !confirm("Revoke this link? It will stop working immediately.")) return;
      const done = busy(b, "Working…");
      try { const r = await api(`/api/members/${id}/share/${kind}/${b.dataset.a}`, { body: { share_id: s?.share_id } }); draw(r.share, r.url, r.qr); toast(`${label} ${r.share.status.toLowerCase()}`); } catch (e) { done(); toast(e.message); }
    }));
    const cp = $("[data-copy]", box); if (cp) cp.onclick = async () => { try { await navigator.clipboard.writeText(url); toast("Link copied"); } catch { toast("Couldn't copy — select the link instead."); } };
  };
  if (share?.status === "Shared") api(`/api/members/${id}/share/${kind}/share`, { body: { share_id: share.share_id } }).then((r) => draw(r.share, r.url, r.qr)).catch(() => draw(share));
  else draw(share);
}

// ====================================================================== Emergency View (S13)
async function emergency(id) {
  const r = await api(`/api/members/${id}/emergency`);
  const e = r.view;
  const tel = (n) => `tel:${String(n).replace(/[^+0-9]/g, "")}`;
  const ul = (a, empty) => (a.length ? `<ul>${a.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : `<p class="mute">${esc(empty)}</p>`);
  app.innerHTML = `<div class="huge">
  <p class="banner red">For information only. Call 108 / 112 in an emergency.</p>
  <div class="callbar"><a class="btn danger" href="tel:108">Call 108</a><a class="btn danger" href="tel:112">Call 112</a></div>
  <div class="card"><h1>${esc(e.name)}</h1><p><b>${esc([e.age, e.gender].filter(Boolean).join(" · "))}</b>${e.blood_group ? ` · Blood group <b>${esc(e.blood_group)}</b>` : ""}</p>
  <button type="button" class="primary" id="ra">🔊 Read aloud</button> <span class="mute">Last updated ${esc(e.updated || "—")}</span></div>
  <div class="card" style="border:3px solid var(--red)"><h2 style="color:var(--red);margin-top:0">Allergies &amp; medicine reactions</h2>${ul([...e.allergies, ...e.reactions], "None recorded")}</div>
  <div class="card"><h2 style="margin-top:0">Long-term conditions</h2>${ul(e.conditions, "None recorded")}</div>
  <div class="card"><h2 style="margin-top:0">Current medicines</h2>${ul(e.medicines.map((m) => m.text + (m.changed ? ` (changed ${m.changed})` : "")), "None recorded")}</div>
  <div class="card"><h2 style="margin-top:0">Emergency contacts</h2>${e.contacts.length ? e.contacts.map((c) => `<p><b>${esc(c.name)}</b> (${esc(c.relation)})<br><a class="btn" href="${esc(tel(c.phone))}">📞 ${esc(c.phone)}</a></p>`).join("") : `<p class="mute">None recorded.</p>`}</div>
  <div class="card"><h2 style="margin-top:0">Recent key readings</h2>${ul(e.readings, "None in the last 6 months")}</div>
  <div class="card"><h2 style="margin-top:0">Recent hospital visits</h2>${ul(e.hospital, "None recorded")}</div>
  <div class="card"><h2 style="margin-top:0">Family doctor</h2>${e.doctor?.name ? `<p>${esc(e.doctor.name)}</p>${e.doctor.phone ? `<a class="btn" href="${esc(tel(e.doctor.phone))}">📞 ${esc(e.doctor.phone)}</a>` : ""}` : `<p class="mute">Not recorded.</p>`}</div>
  <div class="card"><h2 style="margin-top:0">Insurance</h2>${e.insurance.length ? e.insurance.map((i) => `<p><b>${esc(i.insurer)}</b><br>Policy ${esc(i.policy_number || "—")} · Card ${esc(i.card_member_id || "—")}<br>TPA ${esc(i.tpa_name || "—")} · valid ${esc(fmtDate(i.valid_from))} – ${esc(fmtDate(i.valid_to))}</p>${i.tpa_helpline ? `<a class="btn" href="${esc(tel(i.tpa_helpline))}">📞 Cashless helpline ${esc(i.tpa_helpline)}</a>` : ""}`).join("<hr>") : `<p class="mute">No insurance saved. <a href="#insurance/${id}">Add it</a>.</p>`}
  <button type="button" class="primary" id="send" style="width:100%;margin-top:12px">Send documents</button></div>
  </div>
  <div class="card"><h2 style="margin-top:0">Emergency Card</h2>
  <label class="check"><input type="checkbox" id="optin" ${r.card_enabled ? "checked" : ""}> Allow an Emergency Card for ${esc(e.name)}</label>
  <p class="mute">The card holds only the information above (not insurance). Anyone with its link or QR can see it. Download it to keep it on your phone for use without internet.</p><div id="card"></div></div>
  <p><a href="#member/${id}">← Back to ${esc(e.name)}</a></p>`;
  $("#ra").onclick = () => Speaker.start(r.speech, `Emergency information for ${e.name}`);
  $("#send").onclick = () => sendDocs(id);
  const cardBox = () => { if ($("#optin").checked) shareBox($("#card"), id, "card", r.card); else $("#card").innerHTML = ""; };
  $("#optin").onchange = async (ev) => { try { await api(`/api/members/${id}/emergency-card-optin`, { body: { enabled: ev.target.checked } }); cardBox(); } catch (er) { toast(er.message); } };
  cardBox();
}

async function sendDocs(id) {
  const r = await api(`/api/members/${id}/send-docs`);
  const m = document.createElement("div"); m.className = "modal"; m.setAttribute("role", "dialog"); m.setAttribute("aria-modal", "true");
  m.innerHTML = `<div><h2 style="margin-top:0">Send documents — ${esc(memberName(id))}</h2>
  ${r.files.length ? r.files.map((f, i) => `<label class="check"><input type="checkbox" data-sf="${i}" ${f.selected ? "checked" : ""}> ${esc(f.label)}</label>`).join("") : `<p class="mute">No insurance or ID documents saved yet. <a href="#insurance/${id}">Add them</a>.</p>`}
  <label for="sdsub">Subject</label><input id="sdsub" value="${esc(r.subject)}"><label for="sdbody">Message</label><textarea id="sdbody" rows="8">${esc(r.body)}</textarea>
  <p class="mute">SehatKatha never sends anything by itself. You choose who receives it.</p>
  ${ME.google?.gmail ? `<div class="card" style="background:var(--teal-l);border:0"><label for="sdto" style="margin-top:0">Send to (optional)</label><input id="sdto" type="email" placeholder="e.g. claims@insurer.example" autocomplete="email">
    <button type="button" class="primary" id="sdgm" style="width:100%;margin-top:10px">Create Gmail draft with files attached</button><p class="mute" style="margin:6px 0 0">The draft waits in your Gmail. Check it, then press Send there.</p></div>` : ME.google?.configured ? `<p class="mute"><a href="#settings">Connect Gmail</a> to create a ready-to-send draft with the files attached.</p>` : ""}
  <div class="stack"><button type="button" class="${ME.google?.gmail ? "" : "primary"}" id="sdshare" style="width:100%">Share to WhatsApp / other apps</button>
  <a class="btn" id="sdmail" style="width:100%">Email draft (attach the downloaded files)</a>
  <button type="button" id="sddl" style="width:100%">Download selected files</button>
  <button type="button" class="ghost" id="sdclose" style="width:100%">Close</button></div></div>`;
  document.body.append(m);
  const chosen = () => r.files.filter((f, i) => $(`[data-sf="${i}"]`, m)?.checked);
  const blobs = async () => Promise.all(chosen().map(async (f) => { const b = await (await fetch(fileUrl(id, f.path))).blob(); return new File([b], f.path.split("/").pop(), { type: b.type }); }));
  const close = () => m.remove();
  $("#sdclose", m).onclick = close; m.onclick = (e) => { if (e.target === m) close(); };
  $("#sdmail", m).onclick = () => { $("#sdmail", m).href = `mailto:?subject=${encodeURIComponent($("#sdsub", m).value)}&body=${encodeURIComponent($("#sdbody", m).value)}`; api(`/api/members/${id}/docs-shared`, { body: { method: "email", types: chosen().map((f) => f.type) } }); };
  $("#sdgm", m) && ($("#sdgm", m).onclick = async (e) => {
    const sel = chosen(); if (!sel.length && !confirm("No files selected. Create the draft without attachments?")) return;
    const done = busy(e.target, "Creating draft…");
    try {
      const r2 = await api(`/api/members/${id}/gmail-draft`, { body: { to: $("#sdto", m).value, subject: $("#sdsub", m).value, body: $("#sdbody", m).value, paths: sel.map((f) => f.path), types: sel.map((f) => f.type) } });
      done(); e.target.outerHTML = `<p><span class="chip green">Draft created ✓</span> <a class="btn small" href="${esc(r2.url)}" target="_blank" rel="noopener">Open Gmail drafts</a></p>`;
    } catch (er) { done(); toast(er.message); }
  });
  $("#sddl", m).onclick = () => { for (const f of chosen()) { const a = document.createElement("a"); a.href = fileUrl(id, f.path, true); a.download = ""; document.body.append(a); a.click(); a.remove(); } };
  $("#sdshare", m).onclick = async () => {
    try {
      const files = await blobs();
      const data = { title: $("#sdsub", m).value, text: `${$("#sdsub", m).value}\n\n${$("#sdbody", m).value}`, files };
      if (!navigator.canShare || !navigator.canShare(data)) { toast("This browser can't share files. Use Download, then attach them."); return; }
      await navigator.share(data);
      api(`/api/members/${id}/docs-shared`, { body: { method: "share", types: chosen().map((f) => f.type) } });
      toast("Shared."); close();
    } catch (e) { if (e.name !== "AbortError") toast("Sharing didn't work here. Use Download instead."); }
  };
}

// ====================================================================== Visits (S12)
function pointComposer(box, id, visitId, onSaved) {
  const tid = "pt" + Math.random().toString(36).slice(2, 7);
  box.innerHTML = `${micHtml(tid, "e.g. he coughs more at night, can he have milk?", 2)}<div class="row" style="margin-top:8px"><button type="button" class="primary grow" data-pr>✨ Refine &amp; add</button><button type="button" data-pplain>Add as is</button></div><div data-pc></div><p class="err" data-pe></p>`;
  bindMics(box);
  const ta = $("#" + tid);
  const save = async (orig, refined, chosen) => {
    try { await api(`/api/members/${id}/points`, { body: { visit_id: visitId, original_text: orig, refined_text: refined, chosen_text: chosen } }); toast("Point saved"); onSaved(); }
    catch (e) { $("[data-pe]", box).textContent = e.message; }
  };
  $("[data-pplain]", box).onclick = () => { const t = ta.value.trim(); if (!t) return; save(t, null, t); };
  $("[data-pr]", box).onclick = async (ev) => {
    const t = ta.value.trim(); if (!t) return ($("[data-pe]", box).textContent = "Say or type the point first.");
    const done = busy(ev.target, "Refining…");
    try {
      const r = await api("/api/ai/refine", { body: { text: t, member_id: id, purpose: "point" } });
      let chosen = r.refined_text;
      const pc = $("[data-pc]", box);
      pc.innerHTML = `<div></div><label>Edit the wording if you like</label><textarea data-final rows="2"></textarea><button type="button" class="primary" data-ps style="width:100%;margin-top:8px">Save point</button>`;
      const fin = $("[data-final]", pc);
      refineChooser(pc.firstElementChild, t, r, (c) => { chosen = c; fin.value = c || t; }, { purpose: "point" });
      $("[data-ps]", pc).onclick = () => save(t, r.refined_text, fin.value.trim() || chosen || t);
    } catch (e) { $("[data-pe]", box).textContent = e.message; } finally { done(); }
  };
}
async function visitnew(id, epId = "") {
  const d = await loadMember(id, true);
  const open = d.record.episodes.filter((e) => ["Active", "Monitoring", "Doctor Consulted", "Recovering"].includes(e.status));
  app.innerHTML = `<p><a href="#member/${id}/visits">← ${esc(d.member.name)}</a></p><h1>Plan a doctor visit</h1>
  <form class="card" id="f"><label for="vd">Date</label><input type="date" id="vd" required value="${todayStr()}">
  <label for="vdoc">Doctor</label><input id="vdoc" placeholder="e.g. Dr. Kapoor">
  <label for="vsp">Specialty</label><input id="vsp" list="sps" placeholder="e.g. Paediatrician"><datalist id="sps">${["General physician", "Paediatrician", "Diabetologist", "Cardiologist", "Dermatologist", "ENT", "Gynaecologist"].map((s) => `<option>${s}</option>`).join("")}</datalist>
  <label for="vr">Reason</label><input id="vr" placeholder="e.g. Fever for 3 days">
  <label for="ve">Linked illness episode</label><select id="ve"><option value="">None</option>${open.map((e) => `<option value="${e.id}" ${e.id === epId || (!epId && open.length === 1) ? "selected" : ""}>${esc(e.title)}</option>`).join("")}</select>
  <p class="err" id="er"></p><button class="primary" style="width:100%;margin-top:12px">Create visit</button></form>`;
  $("#f").onsubmit = async (e) => {
    e.preventDefault();
    try { const v = await api(`/api/members/${id}/visits`, { body: { visit_date: $("#vd").value, doctor_name: $("#vdoc").value, specialty: $("#vsp").value, reason: $("#vr").value, episode_id: $("#ve").value || null } }); invalidate(id); toast("Visit planned"); go(`visit/${id}/${v.id}`); }
    catch (er) { $("#er").textContent = er.message; }
  };
}
async function visit(id, vid, mode = "") {
  const d = await loadMember(id, true);
  const rec = d.record, v = rec.visits.find((x) => x.id === vid);
  if (!v) throw new Error("Visit not found.");
  const pts = rec.visitPoints.filter((p) => p.visit_id === vid);
  const open = pts.filter((p) => p.status === "Open");
  const adv = rec.advice.filter((a) => a.visit_id === vid);
  const isOpen = ["Planned", "Prepared"].includes(v.status);
  const ep = rec.episodes.find((e) => e.id === v.episode_id);
  if (mode === "checklist") return checklist(id, d, v, pts);
  const ADV = { diet_eat: "Eat", diet_avoid: "Avoid", medicine: "Medicine", care: "Care", watch_for: "Watch for", general: "Advice" };
  app.innerHTML = `<p><a href="#member/${id}/visits">← ${esc(d.member.name)}</a></p>
  <div class="card"><div class="row"><h1 class="grow">${esc(v.doctor_name || "Doctor visit")}</h1>${chip(v.status)}</div>
  <p class="mute">${esc([v.specialty, fmtDate(v.visit_date), v.reason].filter(Boolean).join(" · "))}${ep ? ` · <a href="#episode/${id}/${ep.id}">${esc(ep.title)}</a>` : ""}${v.follow_up_date ? ` · follow-up ${esc(fmtDate(v.follow_up_date))}` : ""}</p>
  ${isOpen ? `<div class="grid2" style="margin-top:10px"><a class="btn primary" href="#visit/${id}/${vid}/checklist">✓ Checklist mode</a><button type="button" id="rec">🎙 Record doctor's advice</button></div>` : ""}</div>
  <h2>Points to discuss (${pts.length})</h2>
  <div class="card">${pts.length ? pts.map((p) => `<div style="padding:8px 0;border-bottom:1px solid var(--line)"><div class="row">${isOpen && p.status === "Open" ? `<input type="checkbox" data-mg="${p.point_id}" aria-label="Select to merge" style="width:22px;height:22px;min-height:0">` : ""}<div class="grow"><b>${esc(p.chosen_text)}</b>${p.original_text !== p.chosen_text ? `<div class="mute">Your words: ${esc(p.original_text)}</div>` : ""}<div class="mute">Noted ${esc(fmtDT(p.noted_at))}</div></div>${chip(p.status)}</div>${p.doctor_answer ? `<p>Doctor: <b>${esc(p.doctor_answer)}</b></p>` : ""}</div>`).join("") : `<p class="mute">No points yet. Add things you want to ask, whenever you think of them.</p>`}
  ${isOpen && open.length > 1 ? `<button type="button" class="small" id="merge" style="margin-top:8px">Merge selected points</button>` : ""}</div>
  ${isOpen ? `<div class="card"><h3 style="margin-top:0">Add a point</h3><div id="pc"></div></div>` : ""}
  <div id="advbox"></div>
  ${adv.length ? `<h2>Doctor's advice</h2><div class="card"><ul>${adv.map((a) => `<li><span class="chip ${a.advice_type === "diet_avoid" || a.advice_type === "watch_for" ? "red" : a.advice_type === "diet_eat" ? "green" : ""}">${ADV[a.advice_type]}</span> ${esc(a.text)}</li>`).join("")}</ul>${v.advice_original_text ? `<p class="mute">Your note: “${esc(v.advice_original_text)}”</p>` : ""}</div>` : ""}
  ${isOpen ? `<div class="grid2"><button type="button" class="primary" id="done">Complete visit</button><button type="button" class="ghost" id="cancel">Cancel visit</button></div>` : ""}`;
  if (isOpen) {
    pointComposer($("#pc"), id, vid, () => { invalidate(id); router(); });
    $("#rec").onclick = () => adviceRecorder(id, v);
    $("#done").onclick = () => completeVisit(id, v, pts);
    $("#cancel").onclick = async () => { if (!confirm("Cancel this visit? Open points move to the next visit.")) return; try { await api(`/api/members/${id}/visits/${vid}/cancel`, { body: {} }); invalidate(id); router(); } catch (e) { toast(e.message); } };
    $("#merge") && ($("#merge").onclick = async () => {
      const ids = $$("[data-mg]").filter((c) => c.checked).map((c) => c.dataset.mg);
      if (ids.length < 2) return toast("Tick two or more points to merge.");
      const texts = pts.filter((p) => ids.includes(p.point_id)).map((p) => p.chosen_text).join(" ");
      const text = prompt("Merged wording (edit as you like):", texts); if (!text) return;
      try { await api(`/api/members/${id}/points/merge`, { body: { point_ids: ids, text } }); invalidate(id); router(); } catch (e) { toast(e.message); }
    });
  }
}
function checklist(id, d, v, pts) {
  const list = pts.filter((p) => p.status !== "Carried forward");
  app.innerHTML = `<p><a href="#visit/${id}/${v.id}">← Visit details</a></p><div class="big"><h1>Checklist — ${esc(d.member.name)}</h1><p class="mute">${esc([v.doctor_name, v.specialty, fmtDate(v.visit_date)].filter(Boolean).join(" · "))}</p>
  <button type="button" class="primary" id="raall" style="width:100%">🔊 Read all points</button>
  ${list.map((p, i) => `<div class="card" data-p="${p.point_id}"><p style="font-size:22px;font-weight:700">${i + 1}. ${esc(p.chosen_text)}</p>
    <div class="row"><label class="check grow"><input type="checkbox" data-asked ${p.status !== "Open" ? "checked" : ""}> Asked</label><button type="button" class="small" data-say="${i}">🔊</button></div>
    <label>Doctor's answer</label>${micHtml("ans" + i, "What did the doctor say?", 2)}<button type="button" class="small primary" data-save style="margin-top:6px">Save answer</button></div>`).join("") || `<p class="mute">No points for this visit.</p>`}</div>
  <button type="button" id="rec" style="width:100%">🎙 Record the doctor's advice in one note</button>`;
  list.forEach((p, i) => { $("#ans" + i).value = p.doctor_answer || ""; });
  bindMics();
  $("#raall").onclick = () => Speaker.start(list.map((p, i) => `Point ${i + 1}. ${p.chosen_text}`), "Points to discuss");
  $$("[data-say]").forEach((b) => (b.onclick = () => Speaker.start([list[+b.dataset.say].chosen_text], "Point " + (+b.dataset.say + 1))));
  $$("[data-p]").forEach((card) => {
    const pid = card.dataset.p;
    $("[data-asked]", card).onchange = async (e) => { try { await api(`/api/members/${id}/points/${pid}`, { method: "PUT", body: { status: e.target.checked ? "Asked" : "Open" } }); invalidate(id); toast(e.target.checked ? "Marked as asked" : "Marked open"); } catch (er) { toast(er.message); } };
    $("[data-save]", card).onclick = async () => { const a = $("textarea", card).value.trim(); try { await api(`/api/members/${id}/points/${pid}`, { method: "PUT", body: { doctor_answer: a } }); $("[data-asked]", card).checked = !!a; invalidate(id); toast("Answer saved"); } catch (er) { toast(er.message); } };
  });
  $("#rec").onclick = () => { go(`visit/${id}/${v.id}`); setTimeout(() => $("#rec")?.click(), 400); };
}
function adviceRecorder(id, v) {
  const box = $("#advbox");
  box.innerHTML = `<div class="card" style="border:2px solid var(--teal)"><h2 style="margin-top:0">Record doctor's advice</h2><p class="mute">One note about what the doctor said: food, medicines, care, warning signs, next visit.</p>
  ${micHtml("advtext", "e.g. give curd rice and fruits, avoid cold drinks and fried food, syrup 5 ml twice for 5 days, come back if fever comes again", 4)}
  <button type="button" class="primary" id="split" style="width:100%;margin-top:10px">Split into parts</button><p class="err" id="ae"></p><div id="aconf"></div></div>`;
  bindMics(box);
  box.scrollIntoView();
  $("#split").onclick = async () => {
    const text = $("#advtext").value.trim(); if (!text) return ($("#ae").textContent = "Record or type what the doctor said.");
    const done = busy($("#split"), "Reading the advice…");
    try {
      const r = await api(`/api/members/${id}/visits/${v.id}/advice/parse`, { body: { text } });
      const lines = (a) => (a || []).join("\n");
      const ans = Object.fromEntries((r.point_answers || []).map((a) => [a.point_id, a.answer]));
      $("#aconf").innerHTML = `<hr><h3>Check before saving</h3>
      ${r.points.length ? r.points.map((p) => `<label>Answer to: ${esc(p.text)}</label><input data-pa="${p.id}" value="${esc(ans[p.id] || "")}" placeholder="Not answered">`).join("") : ""}
      <div class="grid2"><div><label>Eat (one per line)</label><textarea id="aeat" rows="3">${esc(lines(r.diet?.eat))}</textarea></div><div><label>Avoid (one per line)</label><textarea id="aavoid" rows="3">${esc(lines(r.diet?.avoid))}</textarea></div></div>
      <label>Medicines (one per line)</label><textarea id="amed" rows="2">${esc((r.medicines || []).map((m) => [m.name, m.dose, m.frequency, m.duration].filter(Boolean).join(" ")).join("\n"))}</textarea>
      <label>Care advice</label><textarea id="acare" rows="2">${esc(lines(r.care_advice))}</textarea>
      <label>Watch for (warning signs)</label><textarea id="awatch" rows="2">${esc(lines(r.watch_for))}</textarea>
      <label>Other advice</label><textarea id="agen" rows="2">${esc(lines(r.general_advice))}</textarea>
      <label>Follow-up date</label><input type="date" id="afu" value="${esc(/^\d{4}-\d{2}-\d{2}$/.test(r.follow_up_date || "") ? r.follow_up_date : "")}">
      ${r.ai ? AI_LABEL : `<p class="ai-label">Demo mode (AI off): split by simple rules — please check.</p>`}
      <button type="button" class="primary" id="asave" style="width:100%;margin-top:10px">Confirm &amp; save advice</button>`;
      $("#asave").onclick = async () => {
        const L = (id_) => $(id_).value.split("\n").map((s) => s.trim()).filter(Boolean);
        const body = { original_text: text, point_answers: $$("[data-pa]").filter((i) => i.value.trim()).map((i) => ({ point_id: i.dataset.pa, answer: i.value.trim() })), diet: { eat: L("#aeat"), avoid: L("#aavoid") }, medicines: L("#amed").map((n) => ({ name: n })), care_advice: L("#acare"), watch_for: L("#awatch"), general_advice: L("#agen"), follow_up_date: $("#afu").value || null };
        try { await api(`/api/members/${id}/visits/${v.id}/advice/confirm`, { body }); invalidate(id); toast("Advice saved"); router(); } catch (e) { toast(e.message); }
      };
    } catch (e) { $("#ae").textContent = e.message; } finally { done(); }
  };
}
function completeVisit(id, v, pts) {
  const unasked = pts.filter((p) => p.status === "Open");
  const m = document.createElement("div"); m.className = "modal"; m.setAttribute("role", "dialog"); m.setAttribute("aria-modal", "true");
  m.innerHTML = `<div><h2 style="margin-top:0">Complete this visit?</h2>
  ${unasked.length ? `<p>These points weren't asked. Carry them forward to the next visit?</p>${unasked.map((p) => `<label class="check"><input type="checkbox" data-cf="${p.point_id}" checked> ${esc(p.chosen_text)}</label>`).join("")}` : `<p class="mute">All points were asked.</p>`}
  ${v.episode_id ? `<p class="mute">A linked Active or Monitoring episode moves to Doctor Consulted.</p>` : ""}
  <div class="grid2" style="margin-top:12px"><button type="button" class="ghost" id="cx">Not yet</button><button type="button" class="primary" id="ok">Complete visit</button></div></div>`;
  document.body.append(m);
  $("#cx", m).onclick = () => m.remove();
  $("#ok", m).onclick = async () => {
    try {
      const r = await api(`/api/members/${id}/visits/${v.id}/complete`, { body: { carry_forward_ids: $$("[data-cf]", m).filter((c) => c.checked).map((c) => c.dataset.cf) } });
      m.remove(); invalidate(id);
      toast(`Visit completed${r.episode_moved ? " · episode moved to Doctor Consulted" : ""}`, 4000);
      await router();
      app.insertAdjacentHTML("afterbegin", `<p class="banner teal">Please review ${esc(memberName(id))}'s current medicines after this visit. ${ME.role === "family_admin" ? `<a href="#profile/${id}">Review now</a>` : ""}</p>`);
    } catch (e) { toast(e.message); }
  };
}

// ====================================================================== Condition page (S14)
async function condition(id, cid) {
  const d = await loadMember(id, true);
  const c = d.conditions.find((x) => x.condition_id === cid);
  if (!c) throw new Error("Condition not found.");
  const rec = d.record;
  const cur = Array.isArray(rec.profile.current_medicines) ? rec.profile.current_medicines : [];
  const hist = [...rec.medicationHistory].sort((a, b) => String(b.event_date).localeCompare(a.event_date));
  const docIds = new Set(rec.readings.filter((r) => c.params.some((p) => p.parameter === r.parameter) && r.source === "report").map((r) => r.source_ref));
  const reports = rec.documents.filter((x) => docIds.has(x.doc_id)).sort((a, b) => String(b.document_date).localeCompare(a.document_date));
  app.innerHTML = `<p><a href="#member/${id}/conditions">← ${esc(d.member.name)}</a></p>
  <div class="card"><h1>${esc(c.name)}</h1><p class="mute">${esc(d.member.name)}${c.diagnosed_on ? " · since " + esc(fmtDate(c.diagnosed_on)) : ""}</p>
  <p class="mute">Targets are as given by your doctor. SehatKatha never sets targets or judges trends.</p></div>
  <div class="row" style="gap:6px">${[["3m", "3 months"], ["1y", "1 year"], ["5y", "5 years"], ["all", "All"]].map(([k, l]) => `<button type="button" class="small ${k === "1y" ? "primary" : ""}" data-per="${k}">${l}</button>`).join("")}</div>
  ${c.params.map((p, i) => `<div class="card"><div class="row"><h3 class="grow" style="margin:0">${esc(p.parameter)}</h3>${p.target ? `<span class="chip green">Target ${esc(p.target)}</span>` : ""}</div>
    ${p.latest ? `<p>Latest <b>${esc(p.latest.value_text || p.latest.value)} ${esc(p.latest.unit || "")}</b> (${esc(fmtDate(p.latest.reading_date))})${p.previous ? ` · previous ${esc(p.previous.value_text || p.previous.value)} ${esc(p.previous.unit || "")} (${esc(fmtDate(p.previous.reading_date))})` : ""}</p>` : `<p class="mute">No readings yet.</p>`}
    <svg class="chart" id="ch${i}" role="img" aria-label="${esc(p.parameter)} over time"></svg><div id="src${i}" class="mute"></div></div>`).join("")}
  <details class="card"><summary><b>Add a reading</b></summary><div class="grid2"><div><label for="rp">Parameter</label><select id="rp">${c.params.map((p) => `<option>${esc(p.parameter)}</option>`).join("")}</select></div><div><label for="rv">Value</label><input id="rv" placeholder="e.g. 132 or 130/85"></div><div><label for="ru">Unit</label><input id="ru" placeholder="mg/dL, %, mmHg"></div><div><label for="rd">Date</label><input type="date" id="rd" value="${todayStr()}"></div></div>
  <label class="check"><input type="checkbox" id="rdoc"> Reading given by the doctor</label><button type="button" class="primary" id="radd">Save reading</button></details>
  <div class="card"><h3 style="margin-top:0">Current medicines</h3>${cur.length ? `<ul>${cur.map((m) => `<li><b>${esc([m.name, m.dose, m.frequency].filter(Boolean).join(" "))}</b>${m.since ? ` <span class="mute">since ${esc(fmtDate(m.since))}</span>` : ""}</li>`).join("")}</ul>` : `<p class="mute">None recorded.</p>`}</div>
  <div class="card"><h3 style="margin-top:0">Medicine history</h3>${hist.length ? `<ul class="tl">${hist.map((h) => `<li><span class="ic" aria-hidden="true">💊</span><div><div class="t">${esc(h.medicine_name)} — ${esc(h.event.replace("_", " "))}${h.dose_before || h.dose_after ? ` (${esc(h.dose_before || "—")} → ${esc(h.dose_after || "—")})` : ""}</div><div class="s">${esc(fmtDate(h.event_date))}${h.doctor_name ? " · " + esc(h.doctor_name) : ""}</div></div></li>`).join("")}</ul>` : `<p class="mute">No changes recorded.</p>`}</div>
  <div class="card"><h3 style="margin-top:0">Latest reports</h3>${reports.length ? `<ul>${reports.slice(0, 6).map((x) => `<li><a target="_blank" rel="noopener" href="${x.files?.[0] ? fileUrl(id, x.files[0]) : "#"}">${esc(fmtDate(x.document_date))} · ${esc(x.doctor_or_lab)}</a> <span class="mute">${esc(x.summary || "")}</span></li>`).join("")}</ul>` : `<p class="mute">No reports linked yet.</p>`}</div>
  <div class="card"><h3 style="margin-top:0">Visits</h3>${rec.visits.length ? `<ul>${[...rec.visits].sort((a, b) => b.visit_date.localeCompare(a.visit_date)).slice(0, 6).map((x) => `<li><a href="#visit/${id}/${x.id}">${esc(fmtDate(x.visit_date))} · ${esc(x.doctor_name || "Doctor")} ${esc(x.specialty || "")}</a></li>`).join("")}</ul>` : `<p class="mute">No visits recorded.</p>`}</div>
  <p class="ai-label">Ask “Compare ${esc(d.member.name)}'s last 3 HbA1c results” on the Ask screen for a plain-language comparison.</p>`;
  const drawCharts = (per) => {
    const cutoff = new Date(); if (per === "3m") cutoff.setMonth(cutoff.getMonth() - 3); else if (per === "1y") cutoff.setFullYear(cutoff.getFullYear() - 1); else if (per === "5y") cutoff.setFullYear(cutoff.getFullYear() - 5); else cutoff.setFullYear(1900);
    c.params.forEach((p, i) => {
      const rs = rec.readings.filter((r) => r.parameter === p.parameter && r.value != null && parseD(r.reading_date) >= cutoff).sort((a, b) => String(a.reading_date).localeCompare(b.reading_date));
      const svg = $("#ch" + i);
      svg.style.display = rs.length ? "" : "none";
      lineChart(svg, rs.map((r) => ({ x: r.reading_date, y: r.value, label: `${r.value_text || r.value} ${r.unit || ""} · ${fmtDate(r.reading_date)} · ${r.source}` })), { unit: rs[0]?.unit || "", target: p.target });
      $("#src" + i).innerHTML = rs.length ? rs.map((r) => { const doc = rec.documents.find((x) => x.doc_id === r.source_ref); return doc?.files?.[0] ? `<a target="_blank" rel="noopener" href="${fileUrl(id, doc.files[0])}">${esc(fmtShort(r.reading_date))} ${esc(r.value_text || r.value)}</a>` : `${esc(fmtShort(r.reading_date))} ${esc(r.value_text || r.value)} (${esc(r.source)})`; }).join(" · ") : "No readings in this period.";
    });
  };
  $$("[data-per]").forEach((b) => (b.onclick = () => { $$("[data-per]").forEach((x) => x.classList.toggle("primary", x === b)); drawCharts(b.dataset.per); }));
  drawCharts("1y");
  $("#radd").onclick = async () => { try { await api(`/api/members/${id}/readings`, { body: { parameter: $("#rp").value, value: $("#rv").value, unit: $("#ru").value, reading_date: $("#rd").value, source: $("#rdoc").checked ? "doctor" : "log", condition_id: cid } }); invalidate(id); toast("Reading saved"); router(); } catch (e) { toast(e.message); } };
}

// ====================================================================== Insurance & IDs (S16)
async function insurance(id) {
  const r = await api(`/api/members/${id}/send-docs`);
  const d = await loadMember(id, true);
  app.innerHTML = `<p><a href="#member/${id}">← ${esc(d.member.name)}</a></p><h1>Insurance &amp; IDs</h1>
  <div class="card"><h3 style="margin-top:0">Ready for hospital</h3>${r.checklist.map(([k, ok]) => `<p>${ok ? `<span class="chip green">✓</span>` : `<span class="chip red">✗</span>`} ${esc(k)}</p>`).join("")}
  <button type="button" class="primary" id="send" style="width:100%">Send documents</button></div>
  <h2>Policies</h2>${r.insurance.length ? r.insurance.map((i) => `<div class="card"><b>${esc(i.insurer)}</b> <span class="chip">${esc(i.policy_type === "family_floater" ? "Family floater" : "Individual")}</span>
    <p>Policy ${esc(i.policy_number || "—")} · Card ${esc(i.card_member_id || "—")}<br>TPA ${esc(i.tpa_name || "—")}${i.tpa_helpline ? ` · <a href="tel:${esc(String(i.tpa_helpline).replace(/[^+0-9]/g, ""))}">${esc(i.tpa_helpline)}</a>` : ""}<br>Sum insured ${esc(i.sum_insured || "—")} · valid ${esc(fmtDate(i.valid_from))} – ${esc(fmtDate(i.valid_to))}</p>
    <div class="row">${[...(i.card_file_ids || []), ...(i.policy_file_ids || [])].map((f) => `<a class="btn small" target="_blank" rel="noopener" href="${fileUrl(id, f)}">Open ${esc(f.split("/").pop())}</a>`).join("")}</div></div>`).join("") : `<div class="card mute">No policy saved yet.</div>`}
  <div class="grid2"><button type="button" id="upcard">Add insurance card</button><button type="button" id="uppol">Add policy document</button></div>
  <h2>ID documents</h2><div class="card">${d.record.idDocuments.length ? d.record.idDocuments.map((x) => `<p><b>${esc(x.id_type)}</b>${x.masked === "yes" ? ` <span class="chip green">masked</span>` : ""} <span class="mute">${esc(fmtDate(x.uploaded_at))}</span> ${x.files.map((f) => `<a class="btn small" target="_blank" rel="noopener" href="${fileUrl(id, f)}">Open</a>`).join(" ")}</p>`).join("") : `<p class="mute">No ID documents yet.</p>`}
  <hr><h3 style="margin-top:0">Add Aadhaar, PAN or other ID</h3><p class="mute">Stored as an image in ${esc(d.member.name)}'s “Insurance &amp; IDs” folder only. The number is never read, saved as text or sent to AI. We recommend a <b>masked Aadhaar</b> (only the last 4 digits visible).</p>
  <label for="idt">Type</label><select id="idt"><option>Aadhaar</option><option>PAN</option><option>Other</option></select>
  <label class="check"><input type="checkbox" id="idm"> This is a masked copy</label>
  <label class="btn" for="idf" style="margin-top:6px">Choose photo or PDF</label><input id="idf" type="file" accept="image/*,application/pdf" multiple hidden><span class="mute" id="idn"></span>
  <button type="button" class="primary" id="idsave" style="width:100%;margin-top:10px">Save ID document</button></div>`;
  $("#send").onclick = () => sendDocs(id);
  $("#upcard").onclick = () => { sessionStorage.setItem("uploadType", "Insurance Card"); go(`upload/${id}`); };
  $("#uppol").onclick = () => { sessionStorage.setItem("uploadType", "Insurance Policy"); go(`upload/${id}`); };
  $("#idf").onchange = () => ($("#idn").textContent = [...$("#idf").files].map((f) => f.name).join(", "));
  $("#idsave").onclick = async () => {
    if (!$("#idf").files.length) return toast("Choose the file first.");
    const fd = new FormData(); [...$("#idf").files].forEach((f) => fd.append("files", f)); fd.append("id_type", $("#idt").value); fd.append("masked", $("#idm").checked ? "yes" : "no");
    try { await api(`/api/members/${id}/ids`, { form: fd }); invalidate(id); toast("ID document saved"); router(); } catch (e) { toast(e.message); }
  };
}

// ====================================================================== Family & Access (S10), profile edit
const RELATIONS = ["Self", "Spouse", "Son", "Daughter", "Child", "Father", "Mother", "Brother", "Sister", "Grandfather", "Grandmother", "Other"];
async function copyLink(link) {
  try { await navigator.clipboard.writeText(link); toast("Invite link copied. Send it on WhatsApp or anywhere.", 5000); }
  catch { prompt("Copy this invite link and send it:", link); }
}
// Email an invite and/or copy its link. `url` is the route that creates it for a member profile or a pending person.
async function sendInviteTo(url, email) {
  const r = await api(url, { body: { send_email: email } });
  if (email && r.emailed) toast(`Invite emailed to ${r.email}.`, 5000);
  else { if (email) toast((r.email_error || "The email couldn't be sent.") + " The link is copied instead.", 6000); await copyLink(r.link); }
}
const EMAIL_CHIP = { joined: `<span class="chip green">Joined ✓</span>`, pending_accept: `<span class="chip amber">Invited — waiting for them to accept</span>`, not_registered: `<span class="chip amber">Not registered yet</span>`, none: "" };
async function family() {
  if (ME.role !== "family_admin") { app.innerHTML = `<div class="card"><p class="err">Only the Family Admin can manage family and access.</p></div>`; return; }
  const a = await api("/api/access");
  const inviteBtns = (attr, id, label) => `<div class="row"><button type="button" class="small primary" data-${attr}-email="${id}">✉ Email invite</button><button type="button" class="small" data-${attr}-link="${id}">Copy invite link</button></div>${label}`;
  app.innerHTML = `<h1>Family &amp; Access</h1>
  <p class="mute">Adding family is optional: SehatKatha works just for you. Add a person's email to give them their own login to the same records.</p>
  <h2>Family members</h2>${a.profiles.map((p) => `<div class="card"><div class="row"><div class="grow"><b>${esc(p.name)}</b> <span class="mute">${esc(p.relation)}</span> ${p.archived ? `<span class="chip grey">Archived</span>` : ""}</div>${p.archived ? "" : `<a class="btn small" href="#profile/${p.id}">Edit</a><button type="button" class="small ghost" data-arch="${p.id}">Archive</button>`}</div>
    ${p.email ? `<p class="mute" style="margin:4px 0">${esc(p.email)} ${EMAIL_CHIP[p.email_state] || ""}</p>` : p.relation === "Self" ? "" : `<p class="mute" style="margin:4px 0">No email: you keep their records for them.</p>`}
    ${!p.archived && (p.email_state === "not_registered" || p.email_state === "pending_accept") ? inviteBtns("pi", p.id, p.email_state === "not_registered" ? `<p class="mute">${esc(p.email)} isn't registered on SehatKatha yet. Send them an invite; when they sign up with this email they join automatically.</p>` : `<p class="mute">They already have an account, so they'll see an invitation to accept the next time they open SehatKatha.</p>`) : ""}</div>`).join("")}
  <details class="card" ${a.profiles.length > 1 ? "" : "open"}><summary><b>+ Add a family member</b></summary><form id="addm">
  <div class="grid2"><div><label for="an">Name</label><input id="an" required></div><div><label for="ar">Relationship to you</label><select id="ar">${RELATIONS.filter((r) => r !== "Self").map((r) => `<option>${r}</option>`).join("")}</select></div></div>
  <label for="aem">Email (optional)</label><input id="aem" type="email" autocomplete="off" placeholder="Their email, if they'll log in themselves"><p class="mute" id="aes">Leave it empty for a young child or a parent who won't use the app: you log everything for them. You can add an email later.</p>
  <div class="grid2"><div><label for="aa">Date of birth or age</label><input id="aa" placeholder="YYYY-MM-DD or age"></div><div><label for="ag">Gender</label><select id="ag"><option value="">—</option><option>Female</option><option>Male</option><option>Other</option></select></div>
  <div><label for="ab">Blood group (optional)</label><input id="ab" placeholder="e.g. B+"></div></div>
  <label for="al">Known allergies (optional)</label><input id="al" placeholder="comma separated"><label for="ac">Long-term conditions (optional)</label><input id="ac" placeholder="e.g. Diabetes">
  <p class="err" id="ae"></p><button class="primary" style="width:100%;margin-top:10px">Add member &amp; create their folder</button></form></details>
  <h2>People who can log in</h2>${a.users.filter((u) => u.status !== "removed").map((u) => `<div class="card"><div class="row"><b class="grow">${esc(u.name || u.email)}</b><span class="chip ${u.role === "family_admin" ? "" : "grey"}">${u.role === "family_admin" ? "Family Admin" : "Family Member"}</span>${u.status === "invited" ? `<span class="chip amber">Invited</span>` : ""}</div>
    <p class="mute" style="margin:2px 0">${esc(u.email)}</p>
    ${u.role === "family_admin" ? `<p class="mute">Can see and manage everyone.</p>` : `${u.status === "invited" ? inviteBtns("mi", u.membership_id, "") : ""}<p class="mute">Can see:</p>${a.profiles.filter((p) => !p.archived).map((p) => `<label class="check"><input type="checkbox" data-acc="${u.membership_id}" value="${p.id}" ${u.profile_ids.includes(p.id) ? "checked" : ""}> ${esc(p.name)}</label>`).join("")}<div class="row"><button type="button" class="small" data-save="${u.membership_id}">Save access</button><button type="button" class="small danger" data-rm="${u.membership_id}">Remove</button></div>`}</div>`).join("")}
  <details class="card"><summary><b>+ Invite someone by email</b></summary><label for="ie">Their email</label><input id="ie" type="email"><p class="mute">Profiles they can see:</p>
  ${a.profiles.filter((p) => !p.archived).map((p) => `<label class="check"><input type="checkbox" data-inv value="${p.id}" checked> ${esc(p.name)}</label>`).join("")}
  <div class="row"><button type="button" class="primary" id="inv" style="flex:1">✉ Email invite</button><button type="button" id="invl" style="flex:1">Copy invite link</button></div>
  <p class="mute">${a.email_sending ? "The invite is emailed with a link to sign up." : "Email sending isn't set up on this server, so use the link and send it yourself."} They sign up with this email and join your family. Access changes apply on their next action.</p></details>`;
  // live check of the email while typing: registered, or not yet
  let tm;
  $("#aem").oninput = () => {
    clearTimeout(tm);
    const em = $("#aem").value.trim();
    if (!em) { $("#aes").textContent = "Leave it empty for a young child or a parent who won't use the app: you log everything for them. You can add an email later."; return; }
    tm = setTimeout(async () => {
      const r = await api(`/api/email-status?email=${encodeURIComponent(em)}`).catch(() => null);
      if (!r || !r.valid) { $("#aes").textContent = "Keep typing a full email address…"; return; }
      $("#aes").innerHTML = r.own ? `<span class="err">That's your own email.</span>` : r.in_family ? "Already in your family." : r.registered ? "✓ Registered on SehatKatha. They'll be linked to your family and see the same records." : "Not registered on SehatKatha yet. After you add them, send an invite by email or copy the link.";
    }, 350);
  };
  $("#addm").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api("/api/members", { body: { display_name: $("#an").value, relation: $("#ar").value, email: $("#aem").value, dob_or_age: $("#aa").value, gender: $("#ag").value, blood_group: $("#ab").value, allergies: $("#al").value, long_term_conditions: $("#ac").value, current_medicines: [], emergency_contacts: [] } });
      await refreshMe();
      toast({ joined: "Added · they're linked to your family ✓", pending_accept: "Added · they'll be asked to accept your invitation", not_registered: "Added · not registered yet: send them an invite below" }[r.email_state] || "Member added · folder created", 5000);
      router();
    } catch (er) { $("#ae").textContent = er.message; }
  };
  const run = (fn) => async (ev) => { const b = ev.currentTarget; b.disabled = true; try { await fn(b); router(); } catch (er) { toast(er.message); b.disabled = false; } };
  $$("[data-pi-email]").forEach((b) => (b.onclick = run((x) => sendInviteTo(`/api/members/${x.dataset.piEmail}/invite`, true))));
  $$("[data-pi-link]").forEach((b) => (b.onclick = run((x) => sendInviteTo(`/api/members/${x.dataset.piLink}/invite`, false))));
  $$("[data-mi-email]").forEach((b) => (b.onclick = run((x) => sendInviteTo(`/api/access/${x.dataset.miEmail}/invite`, true))));
  $$("[data-mi-link]").forEach((b) => (b.onclick = run((x) => sendInviteTo(`/api/access/${x.dataset.miLink}/invite`, false))));
  $$("[data-arch]").forEach((b) => (b.onclick = async () => { if (!confirm("Archive this member? Their folder stays in your Drive.")) return; try { await api(`/api/members/${b.dataset.arch}/archive`, { body: {} }); await refreshMe(); router(); } catch (e) { toast(e.message); } }));
  $$("[data-save]").forEach((b) => (b.onclick = async () => { const ids = $$(`[data-acc="${b.dataset.save}"]`).filter((c) => c.checked).map((c) => c.value); try { await api(`/api/access/${b.dataset.save}`, { method: "PUT", body: { profile_ids: ids } }); toast("Access saved"); } catch (e) { toast(e.message); } }));
  $$("[data-rm]").forEach((b) => (b.onclick = async () => { if (!confirm("Remove this person's access to your family?")) return; try { await api(`/api/access/${b.dataset.rm}`, { method: "PUT", body: { remove: true } }); router(); } catch (e) { toast(e.message); } }));
  const invBody = (send) => ({ email: $("#ie").value, send_email: send, profile_ids: $$("[data-inv]").filter((c) => c.checked).map((c) => c.value) });
  $("#inv").onclick = async () => { try { const r = await api("/api/invite", { body: invBody(true) }); toast(r.emailed ? r.note : (r.email_error || r.note), 6000); if (!r.emailed) await copyLink(r.link); router(); } catch (e) { toast(e.message); } };
  $("#invl").onclick = async () => { try { const r = await api("/api/invite", { body: invBody(false) }); await copyLink(r.link); router(); } catch (e) { toast(e.message); } };
}
async function profile(id) {
  if (ME.role !== "family_admin") { app.innerHTML = `<div class="card"><p class="err">Only the Family Admin can edit profiles.</p></div>`; return; }
  const d = await loadMember(id, true);
  const p = d.record.profile;
  const meds = Array.isArray(p.current_medicines) ? p.current_medicines : asList(p.current_medicines).map((n) => ({ name: n }));
  const contacts = p.emergency_contacts || [];
  const medRow = (m = {}) => `<div class="medrow" data-mr><input placeholder="Medicine" data-k="name" value="${esc(m.name || "")}"><input placeholder="Dose" data-k="dose" value="${esc(m.dose || "")}"><input placeholder="How often" data-k="frequency" value="${esc(m.frequency || "")}"><input type="date" title="Since" data-k="since" value="${esc(m.since || "")}"><button type="button" class="small ghost" data-x>✕</button></div>`;
  const cRow = (c = {}) => `<div class="medrow" data-cr style="grid-template-columns:2fr 1fr 2fr auto"><input placeholder="Name" data-k="name" value="${esc(c.name || "")}"><input placeholder="Relation" data-k="relation" value="${esc(c.relation || "")}"><input placeholder="Phone" type="tel" data-k="phone" value="${esc(c.phone || "")}"><button type="button" class="small ghost" data-x>✕</button></div>`;
  app.innerHTML = `<p><a href="#member/${id}">← ${esc(d.member.name)}</a></p><h1>Edit ${esc(d.member.name)}</h1>
  <form class="card" id="f"><div class="grid2"><div><label for="pn">Name</label><input id="pn" value="${esc(d.member.name)}"></div><div><label for="prl">Relation</label><select id="prl">${RELATIONS.map((r) => `<option ${r === d.member.relation ? "selected" : ""}>${r}</option>`).join("")}</select></div>
  <div style="grid-column:1/-1"><label for="pem">Email (optional: lets this person log in to the same family records)</label><input id="pem" type="email" value="${esc(d.member.email || "")}">${d.member.email ? `<p class="mute">${({ joined: "Joined ✓", pending_accept: "Invited. Waiting for them to accept.", not_registered: "Not registered yet. Send an invite from Family & Access.", none: "" })[d.member.email_state] || ""}</p>` : ""}</div>
  <div><label for="pa">Date of birth or age</label><input id="pa" value="${esc(p.dob_or_age || "")}"></div><div><label for="pg">Gender</label><input id="pg" value="${esc(p.gender || "")}"></div><div><label for="pb">Blood group</label><input id="pb" value="${esc(p.blood_group || "")}"></div></div>
  <label for="pal">Allergies</label><input id="pal" value="${esc(p.allergies || "")}"><label for="plt">Long-term conditions</label><input id="plt" value="${esc(p.long_term_conditions || "")}">
  <h3>Current medicines</h3><div id="ml">${meds.map(medRow).join("")}</div><button type="button" class="small" id="am">+ Add medicine</button>
  <h3>Emergency contacts</h3><div id="cl">${contacts.map(cRow).join("")}</div><button type="button" class="small" id="ac">+ Add contact</button>
  <h3>Family doctor</h3><div class="grid2"><div><label for="fdn">Name</label><input id="fdn" value="${esc(p.family_doctor?.name || "")}"></div><div><label for="fdp">Phone</label><input id="fdp" type="tel" value="${esc(p.family_doctor?.phone || "")}"></div></div>
  <label class="check" style="margin-top:10px"><input type="checkbox" id="ecard" ${p.emergency_card_enabled ? "checked" : ""}> Allow an Emergency Card (anyone with its link or QR can see it)</label>
  <p class="err" id="er"></p><button class="primary" style="width:100%;margin-top:10px">Save to ${esc(d.member.name)}'s record</button></form>`;
  const bindX = () => $$("[data-x]").forEach((b) => (b.onclick = () => b.parentElement.remove()));
  $("#am").onclick = () => { $("#ml").insertAdjacentHTML("beforeend", medRow()); bindX(); };
  $("#ac").onclick = () => { $("#cl").insertAdjacentHTML("beforeend", cRow()); bindX(); };
  bindX();
  const rows = (sel) => $$(sel).map((r) => Object.fromEntries($$("[data-k]", r).map((i) => [i.dataset.k, i.value.trim()]))).filter((x) => x.name);
  $("#f").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api(`/api/members/${id}`, { method: "PUT", body: { display_name: $("#pn").value, relation: $("#prl").value, email: $("#pem").value, profile: { dob_or_age: $("#pa").value, gender: $("#pg").value, blood_group: $("#pb").value, allergies: $("#pal").value, long_term_conditions: $("#plt").value, current_medicines: rows("[data-mr]"), emergency_contacts: rows("[data-cr]"), family_doctor: { name: $("#fdn").value, phone: $("#fdp").value }, emergency_card_enabled: $("#ecard").checked } } });
      invalidate(id); await refreshMe(); toast(r.email_state === "not_registered" ? "Saved. That email isn't registered yet: send an invite from Family & Access." : "Saved", 5000); go(`member/${id}`);
    } catch (er) { $("#er").textContent = er.message; }
  };
}

// ====================================================================== Settings (S11)
async function settings() {
  await refreshMe();
  const admin = ME.role === "family_admin";
  app.innerHTML = `<h1>Settings</h1>
  ${(() => { const gd = ME.google?.drive_mode === "google"; return `<div class="card"><h3 style="margin-top:0">Storage</h3>${ME.family?.drive_connected ? `<p><span class="chip green">${gd ? "Google Drive ✓" : "Folder on this computer ✓"}</span></p>${admin && !gd ? `<p class="mute" style="overflow-wrap:anywhere">Folder: <code>${esc(ME.family.drive_root)}</code></p>` : ""}${gd ? `<p class="mute">Records sync to the SehatKatha folder in your Google Drive. Manage it under Google account below.</p>` : ""}` : `<p><span class="chip red">Not connected</span></p>`}
  ${admin && !gd ? (ME.family?.drive_connected ? `<button type="button" class="danger" id="disc">Disconnect storage</button><p class="mute">Disconnecting stops all access. Your files stay in the folder.</p>` : `<button type="button" class="primary" id="conn">Connect storage</button>`) : ""}</div>`; })()}
  ${invitationsHtml()}
  ${ME.families?.length > 1 ? `<div class="card"><h3 style="margin-top:0">Your families</h3><p class="mute">You belong to more than one family space. Pick which one is open.</p>${ME.families.map((f) => `<div class="row" style="margin:6px 0"><b class="grow">${esc(f.name)}</b>${f.current ? `<span class="chip green">Open now</span>` : `<button type="button" class="small" data-sw="${f.membership_id}">Open</button>`}</div>`).join("")}</div>` : ""}
  ${ME.storage?.can_choose ? `<div class="card" id="stcard"><h3 style="margin-top:0">Where your documents are saved</h3>
    <p class="mute">This is for photos and files you upload (prescriptions, reports, insurance). The family's health record itself always stays in the family folder.</p>
    <label class="check"><input type="radio" name="stp" value="family" ${ME.storage.pref === "family" ? "checked" : ""}><span><b>Family Drive</b> <span class="chip green">Recommended</span><br><span class="mute">${esc(ME.storage.family_owner)}'s Google Drive. Keeping everything in one place makes it easy to find and share.</span></span></label>
    <label class="check"><input type="radio" name="stp" value="own" ${ME.storage.pref === "own" ? "checked" : ""}><span><b>My own Google Drive</b><br><span class="mute">${ME.storage.own?.connected ? `Connected: ${esc(ME.storage.own.email || "")}` : "You'll sign in with Google. SehatKatha can only touch files it creates."}</span></span></label>
    <p class="mute">A change applies to <b>new</b> uploads only. Files already saved stay where they are, and the app keeps showing them all, each from its own Drive.</p>
    ${ME.storage.own?.connected ? `<button type="button" class="small ghost" id="odd">Disconnect my Drive</button>` : ""}</div>` : ""}
  <div class="card" id="gcard"><h3 style="margin-top:0">Google account</h3>${googleRows(admin)}</div>
  <div class="card installcard" id="inst" hidden><div class="grow"><b>Install SehatKatha</b><p class="mute">Add it to your phone's home screen or your computer's dock. It opens like an app.</p></div><button type="button" class="primary small" id="instb">Install</button></div>
  <div class="card"><h3 style="margin-top:0">AI</h3><p>${ME.ai.enabled ? `On · model <code>${esc(ME.ai.model)}</code> (lowest-cost Claude model)` : `Demo mode — AI is off. Set ANTHROPIC_API_KEY and restart to turn it on.`}</p></div>
  <div class="card" id="tokcard" hidden></div>
  <div class="card"><h3 style="margin-top:0">Privacy</h3>${PRIVACY}</div>
  ${ME.platform_admin ? `<a class="btn primary" href="/admin" style="width:100%;margin-bottom:10px">Open the admin console</a>` : ""}
  ${admin ? `<a class="btn" href="#family" style="width:100%">Family &amp; Access</a>` : ""}
  ${admin ? `<h2>Activity log</h2><div class="card scroll" id="act"><p class="mute">Loading…</p></div>` : ""}
  <p class="mute">Signed in as ${esc(ME.user.email)} · ${admin ? "Family Admin" : "Family Member"}</p><button type="button" id="lo" style="width:100%">Log out</button>`;
  $("#lo").onclick = logout;
  bindInvitations();
  $$("[data-sw]").forEach((b) => (b.onclick = async () => { try { await api("/api/switch-family", { body: { membership_id: b.dataset.sw } }); invalidate(); await refreshMe(); go("home"); } catch (e) { toast(e.message); } }));
  $$('input[name="stp"]').forEach((r) => (r.onchange = async () => {
    try {
      if (r.value === "own" && !ME.storage.own?.connected) { if (!(await config()).google_configured) { toast("Google isn't set up on this server, so your own Drive can't be connected."); return settings(); } location.href = "/api/google/start?purpose=owndrive"; return; }
      await api("/api/storage", { body: { pref: r.value } }); toast(r.value === "own" ? "New documents will go to your own Drive." : "New documents will go to the family Drive."); await refreshMe();
    } catch (e) { toast(e.message); settings(); }
  }));
  $("#odd") && ($("#odd").onclick = async () => { if (!confirm("Disconnect your Drive? New documents go to the family Drive. Documents already in your Drive stay there and still show in the app.")) return; try { await api("/api/google/disconnect", { body: { service: "owndrive" } }); await refreshMe(); settings(); } catch (e) { toast(e.message); } });
  $("#disc") && ($("#disc").onclick = async () => { if (!confirm("Disconnect storage? Logging stops until you reconnect. Files stay in the folder.")) return; await api("/api/drive/disconnect", { body: {} }); invalidate(); router(); });
  $("#conn") && ($("#conn").onclick = () => go("setup"));
  bindGoogle();
  tokensCard();
  if (window.__installPrompt) { $("#inst").hidden = false; $("#instb").onclick = async () => { const p = window.__installPrompt; window.__installPrompt = null; p.prompt(); await p.userChoice.catch(() => {}); $("#inst").hidden = true; }; }
  if (admin) {
    const acts = await api("/api/activity").catch(() => []);
    $("#act").innerHTML = acts.length ? `<table><thead><tr><th>When</th><th>Action</th><th>Member</th><th>By</th></tr></thead><tbody>${acts.map((a) => `<tr><td>${esc(fmtDT(a.created_at))}</td><td>${esc(a.action)}${a.doc_type ? " · " + esc(a.doc_type) : ""}${a.doc_types?.length ? " · " + esc(a.doc_types.join(", ")) : ""}</td><td>${esc(a.member)}</td><td>${esc(a.user)}</td></tr>`).join("")}</tbody></table>` : `<p class="mute">No activity yet.</p>`;
  }
}

// Personal tokens for AI assistants (MCP / REST). Shown only when the platform owner turned them on.
async function tokensCard() {
  const box = $("#tokcard"); if (!box) return;
  const t = await api("/api/tokens").catch(() => null);
  if (!t || (!t.api_enabled && !t.mcp_enabled)) return;
  box.hidden = false;
  box.innerHTML = `<h3 style="margin-top:0">AI assistants</h3>
  <p class="mute">Connect Claude or another assistant to your records. It sees only the profiles you can see, can't delete anything, and any note it suggests waits for you to confirm here. Not medical advice.</p>
  ${t.tokens.length ? `<ul class="tl">${t.tokens.map((k) => `<li><div class="grow"><div class="t">${esc(k.name)}</div><div class="s"><code>${esc(k.prefix)}…</code> · used ${esc(k.last_used_at ? ago(k.last_used_at) : "never")} · expires ${esc(fmtDate(k.expires_at))}</div></div><button type="button" class="small ghost" data-rt="${k.id}">Revoke</button></li>`).join("")}</ul>` : ""}
  <div id="newtok"></div>
  <div class="row"><input id="tokname" class="grow" placeholder="Name, e.g. Claude on my laptop" aria-label="Token name"><button type="button" class="small" id="mktok">Create token</button></div>
  ${t.mcp_enabled ? `<p class="mute" style="overflow-wrap:anywhere">MCP address: <code>${esc(t.mcp_url)}</code></p>` : ""}`;
  $$("[data-rt]", box).forEach((b) => (b.onclick = async () => { if (!confirm("Revoke this token? The assistant using it stops working.")) return; await api(`/api/tokens/${b.dataset.rt}`, { method: "DELETE" }).catch((e) => toast(e.message)); tokensCard(); }));
  $("#mktok").onclick = async (e) => {
    const done = busy(e.target, "Creating…");
    try {
      const r = await api("/api/tokens", { body: { name: $("#tokname").value } });
      await tokensCard();
      $("#newtok").innerHTML = `<div class="banner teal"><p>Copy this token now — it won't be shown again. Treat it like a password.</p><p style="overflow-wrap:anywhere"><code id="tokv">${esc(r.token)}</code></p>
        ${t.mcp_enabled ? `<p class="mute" style="overflow-wrap:anywhere">Claude Code: <code>claude mcp add --transport http sehatkatha ${esc(t.mcp_url)} --header "Authorization: Bearer ${esc(r.token)}"</code></p>` : ""}
        <button type="button" class="small" id="cpt">Copy token</button></div>`;
      $("#cpt").onclick = () => navigator.clipboard?.writeText(r.token).then(() => toast("Copied."), () => toast("Select the token and copy it."));
    } catch (er) { done(); toast(er.message); }
  };
}

function googleRows(admin) {
  const g = ME.google || {};
  if (!g.configured) return `<p class="mute">Google sign-in, Drive and Gmail aren't set up on this server yet. The person running SehatKatha adds a Google OAuth client ID and secret (README → Google setup), then restarts.</p>`;
  const d = g.drive, gm = g.gmail;
  const drive = d ? `<span class="chip ${d.state === "error" ? "amber" : "green"}">${d.state === "error" ? "Sync problem" : "Connected"}</span> <span class="mute">${esc(d.email || "")}</span>
      <p class="mute">${d.pending ? `Uploading ${d.pending} change${d.pending > 1 ? "s" : ""}…` : d.last_synced ? `Last synced ${esc(ago(d.last_synced))}` : "Waiting for first sync"}${d.last_error ? ` · <span class="err">${esc(d.last_error)}</span>` : ""}</p>
      ${admin ? `<div class="row">${d.folder_url ? `<a class="btn small" href="${esc(d.folder_url)}" target="_blank" rel="noopener">Open in Drive</a>` : ""}<button type="button" class="small" id="gsync">Sync now</button><button type="button" class="small ghost" id="gdd">Disconnect</button></div>` : ""}`
    : admin ? `<p class="mute">Keep the SehatKatha folder in your Google Drive. Google asks you to allow access only to files this app creates.</p><a class="btn primary small" href="/api/google/start?purpose=drive">Connect Google Drive</a>`
      : `<p class="mute">Your Family Admin decides where records are kept.</p>`;
  const mail = gm ? `<span class="chip green">Connected</span> <span class="mute">${esc(gm.email || "")}</span><p class="mute">SehatKatha can create email drafts with documents attached. It never sends; you press Send in Gmail.</p><button type="button" class="small ghost" id="gmd">Disconnect</button>`
    : `<p class="mute">Create email drafts with insurance or ID documents attached. SehatKatha only creates drafts; it can't read or send your mail.</p><a class="btn small" href="/api/google/start?purpose=gmail">Connect Gmail</a>`;
  return `${g.signed_in_with_google ? `<p class="mute">Signed in with Google.</p>` : ""}
    <div class="connrow"><div class="ic" aria-hidden="true">📁</div><div class="grow"><b>Google Drive</b><br>${drive}</div></div>
    <div class="connrow"><div class="ic" aria-hidden="true">✉️</div><div class="grow"><b>Gmail</b><br>${mail}</div></div>`;
}
function bindGoogle() {
  $("#gsync") && ($("#gsync").onclick = async (e) => { const done = busy(e.target, "Syncing…"); try { await api("/api/google/sync", { body: {} }); toast("Synced with Google Drive ✓"); settings(); } catch (er) { done(); toast(er.message); } });
  $("#gdd") && ($("#gdd").onclick = async () => { if (!confirm("Disconnect Google Drive? SehatKatha uploads any last changes, then stops. Your files stay in your Drive. Logging stops until you connect storage again.")) return; try { await api("/api/google/disconnect", { body: { service: "drive" } }); invalidate(); router(); } catch (er) { toast(er.message); } });
  $("#gmd") && ($("#gmd").onclick = async () => { try { await api("/api/google/disconnect", { body: { service: "gmail" } }); toast("Gmail disconnected."); settings(); } catch (er) { toast(er.message); } });
}

window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); window.__installPrompt = e; const i = $("#inst"); if (i) { i.hidden = false; } });
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) navigator.serviceWorker.register("/sw.js").catch(() => {});
router();
}

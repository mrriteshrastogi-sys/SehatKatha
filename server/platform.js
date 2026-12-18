// Platform (owner) settings, platform-admin checks and the platform event log.
// Nothing here holds health content: settings are flags, the log keeps event type, route and time.
import fs from "node:fs";
import path from "node:path";
import * as S from "./store.js";

export const EMAIL_PLACEHOLDERS = ["{user_name}", "{admin_name}", "{family_name}", "{app_url}", "{invite_link}"];
export const DEFAULTS = {
  signup_mode: "open", // "open" | "approval"
  login_password: true,
  login_google: true,
  share_expiry_days: 30, // doctor briefs and emergency cards stop opening after 30 days; 0 = until revoked
  api_enabled: false,
  mcp_enabled: false,
  support_email: "",
  email_templates: {
    invite: { subject: "{admin_name} invited you to {family_name} on SehatKatha", body: "Hi,\n\n{admin_name} invited you to join {family_name} on SehatKatha, a private family health diary.\n\nOpen this link to join (sign up with this email address): {invite_link}\n\nThe SehatKatha team" },
    access_approved: { subject: "Your SehatKatha account is ready", body: "Hi {user_name},\n\nYour SehatKatha account is approved. Log in at {app_url}.\n\nThe SehatKatha team" },
    visit_reminder: { subject: "A reminder from SehatKatha", body: "Hi {user_name},\n\nYou have a doctor's visit tomorrow. Open SehatKatha to see the points you planned to discuss: {app_url}\n\nThe SehatKatha team" },
  },
};

export function settings(d = S.db()) {
  const s = d.settings || {};
  return { ...DEFAULTS, ...s, email_templates: { ...DEFAULTS.email_templates, ...(s.email_templates || {}) } };
}

export const envAdmins = () => String(process.env.PLATFORM_ADMIN_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
export const isPlatformAdmin = (u) => !!u && !u.deactivated && !u.pending && (u.platform_role === "admin" || envAdmins().includes(u.email));

// ---------- platform event log (last 2000 events) ----------
const LOG_FILE = () => path.join(S.DATA_DIR, "platform_log.json");
let cache = null;
function load() { if (!cache) { try { cache = JSON.parse(fs.readFileSync(LOG_FILE(), "utf8")); } catch { cache = []; } } return cache; }
let timer = null;
export function plog(type, event, extra = {}) {
  const l = load();
  l.push({ id: S.id("ev_"), type, event, ...extra, at: S.now() });
  if (l.length > 2000) l.splice(0, l.length - 2000);
  clearTimeout(timer);
  timer = setTimeout(() => { try { fs.mkdirSync(S.DATA_DIR, { recursive: true }); fs.writeFileSync(LOG_FILE(), JSON.stringify(l)); } catch { /* ignore */ } }, 200);
}
export const events = () => load();

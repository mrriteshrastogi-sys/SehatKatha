// Deterministic (non-AI) product rules: status flows, safety alerts, Doctor View,
// Emergency View, medicine comparison, pattern notes.

export const EPISODE_FLOW = {
  Active: ["Monitoring", "Doctor Consulted"],
  Monitoring: ["Doctor Consulted"],
  "Doctor Consulted": ["Recovering"],
  Recovering: ["Resolved"],
  Resolved: ["Active"], // reopen within 7 days
  Archived: [],
};
export const OPEN_STATUSES = ["Active", "Monitoring", "Doctor Consulted", "Recovering"];

export function allowedNext(ep, isAdmin) {
  let next = [...(EPISODE_FLOW[ep.status] || [])];
  if (ep.status === "Resolved" && (!ep.end_date || daysBetween(ep.end_date, today()) > 7)) next = [];
  if (isAdmin && ep.status !== "Archived") next.push("Archived");
  return next;
}

export const DEFAULT_PARAMS = {
  Diabetes: ["Fasting sugar", "Post-meal sugar", "HbA1c"],
  Hypertension: ["BP"],
  Thyroid: ["TSH"],
  Asthma: ["Peak flow"],
  Cholesterol: ["Total cholesterol", "LDL"],
};

// ---------- dates ----------
const pad = (n) => String(n).padStart(2, "0");
export function today() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
export function daysBetween(a, b) { return Math.round((new Date(String(b).slice(0, 10)) - new Date(String(a).slice(0, 10))) / 86400000); }
export function fmtDate(s) {
  if (!s) return "";
  const d = new Date(String(s).length <= 10 ? s + "T00:00:00" : s);
  return isNaN(d) ? String(s) : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}
export function fmtTime(s) {
  if (!s || String(s).length <= 10) return "";
  const d = new Date(s);
  return isNaN(d) ? "" : d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).toLowerCase();
}
export function ageOf(v) {
  if (!v) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const b = new Date(v), n = new Date();
    let y = n.getFullYear() - b.getFullYear();
    if (n < new Date(n.getFullYear(), b.getMonth(), b.getDate())) y--;
    if (y < 2) { const m = (n.getFullYear() - b.getFullYear()) * 12 + n.getMonth() - b.getMonth(); return `${m} months`; }
    return `${y} years`;
  }
  return /^\d+$/.test(String(v)) ? `${v} years` : String(v);
}
export const asList = (v) => (Array.isArray(v) ? v : String(v || "").split(/[,;\n]/)).map((s) => String(s).trim()).filter(Boolean);
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// ---------- logs ----------
export function logLine(l) {
  const t = fmtTime(l.event_time);
  const parts = [];
  if (l.reading_name) {
    const v = l.reading_value != null ? `${l.reading_value}${l.reading_unit ? (l.reading_unit.startsWith("°") ? l.reading_unit : " " + l.reading_unit) : ""}` : l.note || "";
    parts.push(/temp/i.test(l.reading_name) ? `Temperature ${v}` : `${l.reading_name} ${v}`);
  } else if (l.symptom && l.log_type === "symptom") parts.push(cap(l.symptom));
  if (l.medicine_name) parts.push(`${l.log_type === "medicine_experience" ? "" : "Gave "}${l.medicine_name}${l.dose ? " " + l.dose : ""}`);
  if (l.log_type === "food") parts.push(`Food: ${l.note || l.chosen_text || ""}`);
  if (!parts.length) parts.push(l.chosen_text || l.note || l.original_text || "");
  return parts.filter(Boolean).join(" · ") + (t ? ` · ${t}` : "");
}
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

// Fixed, rule-based safety message (FR-LOG-10) — not AI generated.
export function alertsFor(rec) {
  const out = [];
  for (const ep of rec.episodes.filter((e) => OPEN_STATUSES.includes(e.status))) {
    const temps = rec.logs.filter((l) => l.episode_id === ep.id && /temp/i.test(l.reading_name || "") && l.reading_value != null);
    const hi = temps.find((l) => toF(l) >= 103);
    const isFever = /fever/i.test(ep.main_symptom + " " + ep.title) || temps.length;
    const days = daysBetween(ep.start_date, today());
    if (hi) out.push({ episode_id: ep.id, text: `Temperature ${hi.reading_value}${hi.reading_unit || "°F"} recorded. Consider consulting a doctor.` });
    else if (isFever && days > 3) out.push({ episode_id: ep.id, text: `Fever episode has lasted ${days} days. Consider consulting a doctor.` });
  }
  return out;
}
function toF(l) { return /c/i.test(l.reading_unit || "") && !/f/i.test(l.reading_unit || "") ? l.reading_value * 9 / 5 + 32 : l.reading_value; }

export function patternNote(rec) {
  const since = new Date(); since.setMonth(since.getMonth() - 4);
  const eps = rec.episodes.filter((e) => e.status !== "Archived" && new Date(e.start_date) >= since);
  if (eps.length < 2) return null;
  const by = {};
  for (const e of eps) (by[(e.main_symptom || e.title.split(/[—-]/)[0]).trim().toLowerCase()] ||= []).push(e);
  const [sym, list] = Object.entries(by).sort((a, b) => b[1].length - a[1].length)[0];
  const durs = list.filter((e) => e.end_date).map((e) => daysBetween(e.start_date, e.end_date) + 1);
  const d = durs.length ? `, each lasting ${Math.min(...durs) === Math.max(...durs) ? Math.min(...durs) : `${Math.min(...durs)}–${Math.max(...durs)}`} days` : "";
  return list.length >= 2 ? `${list.length} ${sym} episodes in the last 4 months${d}.` : `${eps.length} illness episodes in the last 4 months.`;
}

// ---------- conditions & readings ----------
export function paramMatches(param, name) {
  const a = norm(param), b = norm(name);
  if (!a || !b) return false;
  if (a === b || b.includes(a) || a.includes(b)) return true;
  const alias = { hba1c: ["glycatedhaemoglobin", "glycatedhemoglobin", "a1c"], fastingsugar: ["fbs", "fastingbloodsugar", "fastingglucose", "fastingplasmaglucose", "glucosefasting"], postmealsugar: ["ppbs", "postprandial", "ppglucose", "glucosepp"], tsh: ["thyroidstimulating"], bp: ["bloodpressure"] };
  return (alias[a] || []).some((x) => b.includes(x));
}
export function conditionSummary(rec, cond) {
  const params = asList(cond.parameters).map((p) => {
    const rs = rec.readings.filter((r) => paramMatches(p, r.parameter)).sort((x, y) => String(y.reading_date).localeCompare(x.reading_date));
    return { parameter: p, target: (cond.target_ranges || {})[p] || "", latest: rs[0] || null, previous: rs[1] || null, count: rs.length };
  });
  return { ...cond, params };
}
export function currentMeds(rec) {
  return asList([]).concat(Array.isArray(rec.profile.current_medicines) ? rec.profile.current_medicines : asList(rec.profile.current_medicines).map((n) => ({ name: n })));
}
function lastChange(rec, name) {
  const h = rec.medicationHistory.filter((m) => norm(m.medicine_name).startsWith(norm(name).slice(0, 6))).sort((a, b) => String(b.event_date).localeCompare(a.event_date));
  return h[0]?.event_date || null;
}

// FR-CHR-06 / AI-8 prescription comparison — done deterministically: medicines
// missing from the new prescription are offered as "stopped?" and never assumed.
export function compareMeds(current, incoming) {
  const key = (n) => norm(String(n).replace(/^(tab|cap|syp|syrup|inj|tablet|capsule)\.?\s+/i, "").split(/\s+\d/)[0]);
  const changes = [];
  const seen = new Set();
  for (const m of incoming) {
    const k = key(m.name);
    const cur = current.find((c) => key(c.name) === k || (k.length > 4 && (key(c.name).startsWith(k) || k.startsWith(key(c.name)))));
    if (!cur) { changes.push({ medicine: m.name, change_type: "added", before: null, after: fmtMed(m), apply: true, med: m }); continue; }
    seen.add(cur);
    if (norm(cur.dose) !== norm(m.dose) && m.dose) changes.push({ medicine: m.name, change_type: "dose_changed", before: fmtMed(cur), after: fmtMed(m), apply: true, med: m, prev: cur });
    else if (norm(cur.frequency) !== norm(m.frequency) && m.frequency) changes.push({ medicine: m.name, change_type: "frequency_changed", before: fmtMed(cur), after: fmtMed(m), apply: true, med: m, prev: cur });
    else changes.push({ medicine: m.name, change_type: "unchanged", before: fmtMed(cur), after: fmtMed(m), apply: false, med: m, prev: cur });
  }
  for (const c of current) if (!seen.has(c)) changes.push({ medicine: c.name, change_type: "stopped?", before: fmtMed(c), after: "not on new prescription — stopped?", apply: false, prev: c });
  return changes;
}
export const fmtMed = (m) => [m.name, m.dose, m.frequency].filter(Boolean).join(" ");

// ---------- visits ----------
export function nextVisit(rec) {
  return rec.visits.filter((v) => ["Planned", "Prepared"].includes(v.status) && v.visit_date >= today()).sort((a, b) => a.visit_date.localeCompare(b.visit_date))[0] || null;
}
export function openPointsFor(rec, visit) {
  return rec.visitPoints.filter((p) => p.status === "Open" && (visit ? p.visit_id === visit.id : !p.visit_id));
}

// ---------- Doctor View (FR-DOC-02) ----------
export function doctorView(name, rec) {
  const p = rec.profile;
  const reactions = rec.medicineExperiences.filter((m) => m.effect !== "Worked well");
  const v = nextVisit(rec);
  const points = v && v.visit_date === today() ? openPointsFor(rec, v) : v ? openPointsFor(rec, v) : openPointsFor(rec, null);
  const active = rec.episodes.filter((e) => OPEN_STATUSES.includes(e.status));
  const current = active.map((e) => {
    const lines = rec.logs.filter((l) => l.episode_id === e.id).sort((a, b) => String(a.event_time).localeCompare(b.event_time))
      .map((l) => `${fmtDate(l.event_time)}${fmtTime(l.event_time) ? "" : ""}: ${logLine(l)}`);
    const diet = rec.advice.filter((a) => a.episode_id === e.id && a.advice_type.startsWith("diet"));
    return { title: e.title, status: e.status, start: fmtDate(e.start_date), day: daysBetween(e.start_date, today()) + 1, lines, diet: diet.map((a) => (a.advice_type === "diet_eat" ? "Eat: " : "Avoid: ") + a.text) };
  });
  const recent = rec.episodes.filter((e) => e.status === "Resolved").sort((a, b) => String(b.start_date).localeCompare(a.start_date)).slice(0, 5)
    .map((e) => `${fmtDate(e.start_date)} — ${e.title} (${e.end_date ? daysBetween(e.start_date, e.end_date) + 1 + " days" : "resolved"})${e.outcome_note ? ": " + e.outcome_note : ""}`);
  const meds = currentMeds(rec).map((m) => ({ text: fmtMed(m), since: m.since ? fmtDate(m.since) : "", changed: lastChange(rec, m.name) ? fmtDate(lastChange(rec, m.name)) : "" }));
  const recentMeds = [...new Map(rec.logs.filter((l) => l.medicine_name && l.log_type === "medicine" && daysBetween(String(l.event_time).slice(0, 10), today()) <= 30).map((l) => [norm(l.medicine_name), `${l.medicine_name}${l.dose ? " " + l.dose : ""} (${fmtDate(l.event_time)})`])).values()];
  const reports = rec.documents.filter((d) => d.status === "Filed").sort((a, b) => String(b.document_date || b.captured_at).localeCompare(a.document_date || a.captured_at)).slice(0, 5)
    .map((d) => ({ id: d.doc_id, title: `${d.document_type} · ${d.doctor_or_lab || ""} · ${fmtDate(d.document_date || d.captured_at)}`, summary: d.summary, file: d.files?.[0] }));
  const conditions = rec.conditions.map((c) => conditionSummary(rec, c)).map((c) => ({ name: c.name, readings: c.params.filter((x) => x.latest).map((x) => `${x.parameter}: ${x.latest.value_text || x.latest.value} ${x.latest.unit || ""} (${fmtDate(x.latest.reading_date)})${x.target ? ` · target ${x.target}` : ""}`) }));
  return {
    name, profile: { age: ageOf(p.dob_or_age), gender: p.gender || "", blood_group: p.blood_group || "" },
    watch_out: { allergies: asList(p.allergies), reactions: reactions.map((r) => `${r.medicine_name} — ${r.effect}${r.note ? ": " + r.note : ""}`) },
    visit: v ? { date: fmtDate(v.visit_date), doctor: v.doctor_name, specialty: v.specialty } : null,
    points: points.map((x) => x.chosen_text),
    current, recent, conditions,
    medicines: meds, recent_medicines: recentMeds,
    long_term: asList(p.long_term_conditions),
    reports,
  };
}

export function briefText(dv) {
  const s = [];
  s.push(`Doctor brief for ${dv.name}. ${[dv.profile.age, dv.profile.gender, dv.profile.blood_group && "blood group " + dv.profile.blood_group].filter(Boolean).join(", ")}.`);
  s.push("Watch out. " + (dv.watch_out.allergies.length || dv.watch_out.reactions.length ? [...dv.watch_out.allergies.map((a) => "Allergy: " + a), ...dv.watch_out.reactions].join(". ") : "No known allergies or reactions") + ".");
  if (dv.points.length) s.push("Points to discuss today. " + dv.points.join(" "));
  for (const c of dv.current) s.push(`Current issue: ${c.title}, day ${c.day}, status ${c.status}. ` + c.lines.join(". "));
  if (dv.recent.length) s.push("Recent history. " + dv.recent.join(". "));
  if (dv.conditions.length) s.push("Long-term conditions. " + dv.conditions.map((c) => `${c.name}: ${c.readings.join("; ") || "no readings yet"}`).join(". "));
  if (dv.medicines.length || dv.recent_medicines.length) s.push("Medicines. " + [...dv.medicines.map((m) => m.text), ...dv.recent_medicines].join(". "));
  if (dv.reports.length) s.push("Latest reports. " + dv.reports.map((r) => `${r.title}. ${r.summary || ""}`).join(" "));
  return s;
}

// ---------- Emergency View (FR-EMG-02) ----------
export function emergencyView(name, rec, updatedAt) {
  const p = rec.profile;
  const sixMo = new Date(); sixMo.setMonth(sixMo.getMonth() - 6);
  const readings = rec.readings.filter((r) => new Date(r.reading_date) >= sixMo).sort((a, b) => String(b.reading_date).localeCompare(a.reading_date));
  const byParam = {};
  for (const r of readings) (byParam[r.parameter] ||= []).push(r);
  const temps = rec.logs.filter((l) => /temp/i.test(l.reading_name || "") && new Date(l.event_time) >= sixMo).sort((a, b) => String(b.event_time).localeCompare(a.event_time));
  const keyReadings = Object.entries(byParam).map(([k, v]) => `${k}: ${v.slice(0, 3).map((r) => `${r.value_text || r.value}${r.unit ? " " + r.unit : ""} (${fmtDate(r.reading_date)})`).join(", ")}`);
  if (temps.length) keyReadings.push(`Temperature: ${temps.slice(0, 3).map((l) => `${l.reading_value}${l.reading_unit || ""} (${fmtDate(l.event_time)})`).join(", ")}`);
  const hosp = rec.documents.filter((d) => d.document_type === "Discharge Summary").map((d) => `${fmtDate(d.document_date)} — ${d.doctor_or_lab || "Hospital"}: ${d.summary || ""}`);
  const ins = rec.insurance.filter((i) => !i.valid_to || i.valid_to >= today());
  return {
    name, age: ageOf(p.dob_or_age), blood_group: p.blood_group || "", gender: p.gender || "",
    allergies: asList(p.allergies),
    reactions: rec.medicineExperiences.filter((m) => m.effect === "Reaction").map((m) => `${m.medicine_name}${m.note ? " — " + m.note : ""}`),
    conditions: asList(p.long_term_conditions).concat(rec.conditions.map((c) => c.name).filter((n) => !asList(p.long_term_conditions).some((x) => norm(x) === norm(n)))),
    medicines: currentMeds(rec).map((m) => ({ text: fmtMed(m), changed: lastChange(rec, m.name) ? fmtDate(lastChange(rec, m.name)) : "" })),
    contacts: p.emergency_contacts || [],
    readings: keyReadings,
    hospital: hosp,
    doctor: p.family_doctor || null,
    insurance: ins.map((i) => ({ insurer: i.insurer, policy_number: i.policy_number, card_member_id: i.card_member_id, tpa_name: i.tpa_name, tpa_helpline: i.tpa_helpline, valid_from: i.valid_from, valid_to: i.valid_to, sum_insured: i.sum_insured })),
    updated: fmtDate(updatedAt || p.updated_at),
  };
}
export function emergencyText(e) {
  const s = [`Emergency information for ${e.name}. ${[e.age, e.gender, e.blood_group && "blood group " + e.blood_group].filter(Boolean).join(", ")}.`];
  s.push("Allergies and reactions: " + ([...e.allergies, ...e.reactions].join(", ") || "none recorded") + ".");
  s.push("Long-term conditions: " + (e.conditions.join(", ") || "none recorded") + ".");
  s.push("Current medicines: " + (e.medicines.map((m) => m.text).join(", ") || "none recorded") + ".");
  if (e.contacts.length) s.push("Emergency contacts: " + e.contacts.map((c) => `${c.name}, ${c.relation}, ${c.phone}`).join("; ") + ".");
  if (e.readings.length) s.push("Recent readings: " + e.readings.join("; ") + ".");
  if (e.hospital.length) s.push("Recent hospital visits: " + e.hospital.join("; ") + ".");
  if (e.doctor?.name) s.push(`Family doctor: ${e.doctor.name}, ${e.doctor.phone || ""}.`);
  for (const i of e.insurance) s.push(`Insurance: ${i.insurer}, policy ${i.policy_number}, card ${i.card_member_id}, helpline ${i.tpa_helpline}.`);
  return s;
}

// ---------- static HTML for briefs and emergency cards (saved into Summaries) ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const page = (title, body) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font:20px/1.5 system-ui,sans-serif;max-width:760px;margin:0 auto;padding:20px;color:#0b1f1d;background:#fff}h1{font-size:30px;margin:0 0 4px}h2{font-size:21px;margin:22px 0 6px;border-bottom:2px solid #0f766e;padding-bottom:2px}ul{margin:0;padding-left:22px}.warn h2{color:#b42318;border-color:#b42318}.muted{color:#475467;font-size:16px}.ban{background:#fef3f2;border:2px solid #b42318;border-radius:10px;padding:10px 14px;font-weight:700;color:#b42318}</style></head><body>${body}</body></html>`;
const ul = (a, empty) => (a.length ? `<ul>${a.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : `<p>${esc(empty)}</p>`);

export function briefHtml(dv, generatedAt) {
  return page(`Doctor Brief — ${dv.name}`, `<h1>${esc(dv.name)}</h1><p>${esc([dv.profile.age, dv.profile.gender, dv.profile.blood_group && "Blood group " + dv.profile.blood_group].filter(Boolean).join(" · "))}</p>
<section class="warn"><h2>⚠ Watch out</h2>${ul([...dv.watch_out.allergies.map((a) => "Allergy: " + a), ...dv.watch_out.reactions], "No known allergies or reactions")}</section>
${dv.points.length ? `<h2>Points to discuss</h2>${ul(dv.points)}` : ""}
<h2>Current issue</h2>${dv.current.length ? dv.current.map((c) => `<p><b>${esc(c.title)}</b> — day ${c.day}, ${esc(c.status)}</p>${ul(c.lines.concat(c.diet), "")}`).join("") : "<p>No active illness.</p>"}
<h2>Recent history</h2>${ul(dv.recent, "No resolved episodes recorded.")}
${dv.conditions.length ? `<h2>Long-term conditions</h2>${dv.conditions.map((c) => `<p><b>${esc(c.name)}</b></p>${ul(c.readings, "No readings yet")}`).join("")}` : ""}
<h2>Current / recent medicines</h2>${ul(dv.medicines.map((m) => m.text + (m.changed ? ` (last change ${m.changed})` : "")).concat(dv.recent_medicines), "None recorded")}
<h2>Latest reports</h2>${ul(dv.reports.map((r) => `${r.title}: ${r.summary || ""}`), "No reports filed")}
<p class="muted">Prepared by the family with SehatKatha on ${esc(fmtDate(generatedAt))}. Summaries were AI-generated from the family's records — check against the originals. Not a clinical record.</p>`);
}
export function cardHtml(e) {
  return page(`Emergency Card — ${e.name}`, `<p class="ban">For information only. Call 108 / 112 in an emergency.</p><h1>${esc(e.name)}</h1><p>${esc([e.age, e.gender, e.blood_group && "Blood group " + e.blood_group].filter(Boolean).join(" · "))}</p>
<section class="warn"><h2>Allergies &amp; medicine reactions</h2>${ul([...e.allergies, ...e.reactions], "None recorded")}</section>
<h2>Long-term conditions</h2>${ul(e.conditions, "None recorded")}
<h2>Current medicines</h2>${ul(e.medicines.map((m) => m.text), "None recorded")}
<h2>Emergency contacts</h2>${ul(e.contacts.map((c) => `${c.name} (${c.relation}) — ${c.phone}`), "None recorded")}
<h2>Recent key readings</h2>${ul(e.readings, "None in the last 6 months")}
<h2>Recent hospital visits</h2>${ul(e.hospital, "None recorded")}
<h2>Family doctor</h2><p>${esc(e.doctor?.name ? `${e.doctor.name} — ${e.doctor.phone || ""}` : "Not recorded")}</p>
<p class="muted">Last updated ${esc(e.updated)}. Made with SehatKatha.</p>`);
}

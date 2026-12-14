// AI features (Claude Haiku 5.5 — the lowest-cost current Claude model).
// Every output is a suggestion the user confirms. Text/images are sent to the
// Claude API only for processing; nothing is stored by SehatKatha outside the
// family's own storage folder.
// Without credentials the app runs in DEMO MODE with simple rule-based fallbacks.
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";

export const MODEL = process.env.SEHATKATHA_MODEL || "claude-haiku-5-5";
const SAFETY = "Only structure, extract or summarise the information given. Never diagnose, assess severity, or recommend treatment.";
export const ADVICE_DECLINE = "I can only tell you what's in your records. Please ask your doctor.";

let client = null;
export const aiEnabled = () => !!client;
export function initAI() {
  if (process.env.SEHATKATHA_DEMO_AI === "1") return false;
  try {
    // Zero-arg client: ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN or an `ant auth login` profile.
    if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.SEHATKATHA_USE_PROFILE === "1") {
      client = new Anthropic();
    }
  } catch { client = null; }
  return !!client;
}

async function call({ system, content, schema, effort = "low", maxTokens = 4000 }) {
  let res;
  try {
    res = await client.messages.parse({
      model: MODEL,
      max_tokens: maxTokens,
      system: `${SAFETY}\n\n${system}`,
      messages: [{ role: "user", content }],
      output_config: { format: zodOutputFormat(schema), effort },
    });
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) throw Object.assign(new Error("The AI service is busy. Please try again in a minute."), { status: 429 });
    if (e instanceof Anthropic.AuthenticationError) throw Object.assign(new Error("AI credentials were rejected. Check ANTHROPIC_API_KEY."), { status: 502 });
    if (e instanceof Anthropic.APIError) throw Object.assign(new Error("The AI service returned an error: " + e.message), { status: 502 });
    throw Object.assign(new Error("Couldn't reach the AI service."), { status: 502 });
  }
  if (res.stop_reason === "refusal") throw Object.assign(new Error("The AI declined to process this. Please enter the details yourself."), { status: 422 });
  if (!res.parsed_output) throw Object.assign(new Error("The AI reply couldn't be read. Please try again or enter the details yourself."), { status: 502 });
  return res.parsed_output;
}

// ---------------------------------------------------------------- A. Log structuring
const LogEntry = z.object({
  log_type: z.enum(["symptom", "reading", "medicine", "food", "note", "medicine_experience"]),
  symptom: z.string().nullable(),
  reading_name: z.string().nullable(),
  reading_value: z.number().nullable(),
  reading_unit: z.string().nullable(),
  medicine_name: z.string().nullable(),
  dose: z.string().nullable(),
  event_time: z.string().nullable().describe("ISO 8601 with offset, resolved from the note and the current time; null if not stated"),
  experience_effect: z.enum(["Reaction", "Did not work", "Worked well"]).nullable(),
  note: z.string().nullable(),
});
const LogResult = z.object({
  member_id: z.string().nullable(),
  member_confidence: z.enum(["high", "low"]),
  entries: z.array(LogEntry),
  episode_suggestion: z.object({
    action: z.enum(["attach", "new", "none"]),
    episode_id: z.string().nullable(),
    new_title: z.string().nullable(),
  }),
});

export async function structureLog({ text, nowLocal, tzOffset, members, preselectedId, activeEpisodes }) {
  if (!client) return demoStructureLog({ text, nowLocal, tzOffset, members, preselectedId, activeEpisodes });
  return call({
    system: `You turn a family member's quick health note into structured log entries for a family health diary.
Rules:
- Pick member_id from the members list only. If the note names a person or relation (e.g. "my father", "Aarav"), use it. If a member is preselected and the note does not name someone else, use the preselected member with high confidence. Otherwise use low confidence.
- One note may produce several entries (e.g. a temperature reading AND a medicine given). A fever temperature is log_type "reading" with reading_name "temperature" and symptom "fever".
- Food or diet eaten is log_type "food" (put what was eaten in note). "X caused acidity" / "didn't help" / "worked" is log_type "medicine_experience" with experience_effect.
- Readings like sugar, BP, HbA1c, weight: log_type "reading"; BP as reading_name "BP" with value null and note "130/85".
- Resolve relative times ("last night 9 pm", "since morning") using the current local time given. If no time is stated, use null.
- Leave unknown fields null. Never guess values that were not said.
- episode_suggestion: "attach" to one of that member's active episodes when the note is about the same illness (match symptoms), else "new" with a short title like "Fever — Dec 2026" for a new symptom, or "none" for routine readings/notes unrelated to an illness.`,
    content: JSON.stringify({ note: text, current_local_time: nowLocal, utc_offset: tzOffset, members, preselected_member_id: preselectedId || null, active_episodes_by_member: activeEpisodes }),
  });
}

// ---------------------------------------------------------------- E. Refine my note
const Refined = z.object({
  refined_text: z.string(),
  changes_made: z.array(z.string()),
  missing_details: z.array(z.string()),
});
export async function refineNote({ text, memberName, age, purpose }) {
  if (!client) return demoRefine(text, purpose);
  return call({
    system: `Rewrite the user's rough note (English or Hinglish) into clear, specific English that a doctor can read quickly.
- Keep the user's meaning exactly. NEVER add symptoms, durations, readings, frequencies or facts that the user did not say.
- Remove filler words and repetition from speech; fix grammar.
- If purpose is "point", phrase it as a clear question (or observation plus question) for the doctor.
- changes_made: 1-3 short phrases like "made it a question", "removed filler words".
- missing_details: up to 3 optional short questions the user could answer to add detail (e.g. "Since when?", "How often?"). Do not answer them yourself.`,
    content: JSON.stringify({ note: text, member_name: memberName, member_age: age, purpose }),
  });
}

// ---------------------------------------------------------------- B. Document extraction
const Extracted = z.object({
  readable: z.boolean(),
  document_type: z.enum(["Prescription", "Lab Report", "Discharge Summary", "Insurance Card", "Insurance Policy", "Other"]),
  patient_name_on_document: z.string().nullable(),
  document_date: z.string().nullable().describe("YYYY-MM-DD as printed, null if none"),
  doctor_or_lab: z.string().nullable(),
  diagnosis_as_written: z.string().nullable(),
  medicines: z.array(z.object({ name: z.string(), dose: z.string().nullable(), frequency: z.string().nullable(), duration: z.string().nullable() })),
  tests: z.array(z.object({ name: z.string(), value: z.string().nullable(), unit: z.string().nullable(), reference_range: z.string().nullable(), flag: z.enum(["high", "low", "normal"]).nullable() })),
  insurance: z.object({
    insurer: z.string().nullable(), policy_number: z.string().nullable(), card_member_id: z.string().nullable(),
    tpa_name: z.string().nullable(), tpa_helpline: z.string().nullable(), sum_insured: z.string().nullable(),
    valid_from: z.string().nullable(), valid_to: z.string().nullable(), covered_members: z.array(z.string()),
  }).nullable(),
  summary: z.string().describe("2-3 plain-language lines describing what the document says, without interpreting it"),
});
export async function extractDocument({ files, members, typeHint }) {
  if (!client) return demoExtract(typeHint);
  const content = [];
  for (const f of files) {
    if (f.mime === "application/pdf") content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: f.b64 } });
    else content.push({ type: "image", source: { type: "base64", media_type: f.mime, data: f.b64 } });
  }
  content.push({ type: "text", text: JSON.stringify({ family_members: members, user_selected_type: typeHint || null, instruction: "Extract the fields from this medical or insurance document. All pages belong to one document." }) });
  return call({
    effort: "medium",
    system: `You read photos/PDFs of Indian medical documents (prescriptions, lab reports, discharge summaries) and health insurance cards/policies.
- Copy names, values, units, doses and reference ranges exactly as printed. Do not correct or interpret them.
- flag a test high/low only if the document itself marks it or the value is outside the printed reference range; else null.
- Fill "insurance" only for insurance cards/policies; otherwise null.
- Never extract or repeat Aadhaar, PAN or other government ID numbers.
- If the document is unreadable, set readable=false and leave other fields empty/null.`,
    content,
  });
}

// ---------------------------------------------------------------- C. Ask
const Answer = z.object({
  is_advice_request: z.boolean().describe("true if the user asks what to take/do, a diagnosis, or whether something is dangerous"),
  found: z.boolean(),
  answer_text: z.string(),
  source_refs: z.array(z.string()).describe("refs of the records actually used"),
});
export async function ask({ question, memberName, today, records }) {
  if (!client) return demoAsk(question, memberName, records);
  const out = await call({
    system: `You answer questions about one family member's health records, in plain friendly language, using ONLY the records given.
- Never invent details. If the records don't answer the question, set found=false and say plainly that you couldn't find records for that (mention the member and time asked about).
- For trend or comparison questions, state values, dates and the direction of change only; never judge whether it is good, bad or dangerous, and end with "Ask your doctor what this means for treatment."
- You may repeat a report's own high/low flag or a target the user recorded from their doctor.
- If the question asks for medical advice, a diagnosis, or what to take, set is_advice_request=true.
- Dates: write them like "13 Dec 2026". Keep it under 120 words.`,
    content: JSON.stringify({ today, member: memberName, question, records }),
  });
  if (out.is_advice_request) return { found: false, answer_text: ADVICE_DECLINE, source_refs: [] };
  return out;
}

// ---------------------------------------------------------------- F. Doctor's advice capture
const AdviceOut = z.object({
  point_answers: z.array(z.object({ point_id: z.string(), answer: z.string() })),
  general_advice: z.array(z.string()),
  diet: z.object({ eat: z.array(z.string()), avoid: z.array(z.string()) }),
  medicines: z.array(z.object({ name: z.string(), dose: z.string().nullable(), frequency: z.string().nullable(), duration: z.string().nullable() })),
  care_advice: z.array(z.string()),
  watch_for: z.array(z.string()),
  follow_up_date: z.string().nullable().describe("YYYY-MM-DD if a follow-up date or interval was given, resolved from visit_date"),
});
export async function adviceCapture({ text, points, visitDate }) {
  if (!client) return demoAdvice(text, points);
  return call({
    system: `Split the user's note of what the doctor said into structured parts.
- Record only what the user says the doctor said. Do not add standard or extra advice.
- Match an answer to an open point only when it clearly answers that point; otherwise put it in general_advice. Never attach an answer to the wrong point.
- diet.eat / diet.avoid: foods as short items. watch_for: warning signs to watch for. care_advice: rest, activity, hygiene etc.`,
    content: JSON.stringify({ doctor_note: text, open_points: points, visit_date: visitDate }),
  });
}

// ---------------------------------------------------------------- Episode summary
const Summary = z.object({ summary: z.string() });
export async function episodeSummary({ memberName, episode, items }) {
  if (!client) return { summary: demoEpisodeSummary(memberName, episode, items) };
  return call({
    system: "Write a short factual summary (max 120 words) of this illness episode from the records: when it started and ended, readings with times, medicines given, doctor visits and advice, food notes, and outcome. Facts only, no interpretation.",
    content: JSON.stringify({ member: memberName, episode, records: items }),
  });
}

// ====================================================================== DEMO MODE
const lc = (s) => String(s || "").toLowerCase();
function pad(n) { return String(n).padStart(2, "0"); }
function localIso(d, tz) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:00${tz}`; }

function demoStructureLog({ text, nowLocal, tzOffset, members, preselectedId, activeEpisodes }) {
  const t = lc(text);
  let member = null;
  for (const m of members) {
    if (t.includes(lc(m.name)) || (m.relation !== "Self" && m.relation !== "Other" && new RegExp(`\\b(my )?${lc(m.relation)}\\b`).test(t))) { member = m; break; }
    if (m.relation === "Self" && /\b(i|me|my)\b/.test(t) && !members.some((o) => o !== m && t.includes(lc(o.name)))) member ||= null;
  }
  const member_id = member?.id || preselectedId || null;
  const member_confidence = member || preselectedId ? "high" : "low";

  // time
  const base = new Date(nowLocal);
  let when = null;
  const tm = t.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/);
  if (tm) {
    let h = +tm[1] % 12; if (tm[3] === "pm") h += 12;
    when = new Date(base); when.setHours(h, +(tm[2] || 0), 0, 0);
    if (/last night|yesterday/.test(t)) when.setDate(when.getDate() - 1);
  } else if (/last night|yesterday/.test(t)) { when = new Date(base); when.setDate(when.getDate() - 1); when.setHours(21, 0, 0, 0); }
  else if (/this morning|since morning/.test(t)) { when = new Date(base); when.setHours(8, 0, 0, 0); }
  const event_time = when ? localIso(when, tzOffset) : null;

  const blank = { symptom: null, reading_name: null, reading_value: null, reading_unit: null, medicine_name: null, dose: null, event_time, experience_effect: null, note: null };
  const entries = [];
  const temp = t.match(/(?:fever|temp(?:erature)?)\D{0,12}(\d{2,3}(?:\.\d)?)|\b(9[5-9](?:\.\d)?|10[0-6](?:\.\d)?)\b/);
  if (temp) entries.push({ ...blank, log_type: "reading", symptom: "fever", reading_name: "temperature", reading_value: +(temp[1] || temp[2]), reading_unit: "°F" });
  else if (/fever/.test(t)) entries.push({ ...blank, log_type: "symptom", symptom: "fever" });
  const sugar = t.match(/(fasting|post[- ]?meal|pp|random)?\s*sugar\D{0,10}(\d{2,3})/);
  if (sugar) entries.push({ ...blank, log_type: "reading", reading_name: (sugar[1] ? (sugar[1].startsWith("fast") ? "Fasting sugar" : "Post-meal sugar") : "Blood sugar"), reading_value: +sugar[2], reading_unit: "mg/dL" });
  const bp = t.match(/\bbp\D{0,8}(\d{2,3})\s*\/\s*(\d{2,3})/);
  if (bp) entries.push({ ...blank, log_type: "reading", reading_name: "BP", note: `${bp[1]}/${bp[2]}` });
  for (const s of ["cough", "cold", "body ache", "headache", "vomiting", "rash", "diarrhoea", "loose motion", "sore throat"]) {
    if (t.includes(s)) entries.push({ ...blank, log_type: "symptom", symptom: s });
  }
  const exp = t.match(/([a-z][a-z0-9 ]{2,30}?)\s+(caused|gave|giving)\s+(acidity|rash|vomiting|reaction|nausea|loose motions?)/);
  const nohelp = t.match(/([a-z][a-z0-9 ]{2,30}?)\s+(didn'?t|did not|doesn'?t)\s+(help|work)/);
  if (exp || nohelp) {
    const m = exp || nohelp;
    entries.push({ ...blank, log_type: "medicine_experience", medicine_name: cap(m[1].replace(/^(the|this|that)\s+/, "")), experience_effect: exp ? "Reaction" : "Did not work", note: text });
  } else {
    const med = t.match(/(?:gave|given|took|taken|give)\s+([a-z][a-z0-9 ]{1,30}?)(?:\s+(\d+(?:\.\d+)?\s*(?:ml|mg|tab(?:let)?s?)))?(?:[,.]|$|\s+(?:at|and|for))/);
    if (med) entries.push({ ...blank, log_type: "medicine", medicine_name: cap(med[1].trim()), dose: med[2] || null });
  }
  if (/\b(ate|eat|had|lunch|dinner|breakfast|appetite|khichdi|curd|rice|dal|milk|fruit)\b/.test(t) && !temp && !sugar) entries.push({ ...blank, log_type: "food", note: text });
  if (!entries.length) entries.push({ ...blank, log_type: "note", note: text });

  const eps = (member_id && activeEpisodes[member_id]) || [];
  const symptoms = entries.map((e) => e.symptom).filter(Boolean);
  const match = eps.find((e) => symptoms.some((s) => lc(e.main_symptom).includes(s) || lc(e.title).includes(s))) || (entries.some((e) => e.log_type === "food" || e.log_type === "medicine" || e.log_type === "medicine_experience") ? eps[0] : null);
  const mon = base.toLocaleString("en-GB", { month: "short" }) + " " + base.getFullYear();
  const episode_suggestion = match ? { action: "attach", episode_id: match.id, new_title: null }
    : symptoms.length ? { action: "new", episode_id: null, new_title: `${cap(symptoms[0])} — ${mon}` }
    : { action: "none", episode_id: null, new_title: null };
  return { member_id, member_confidence, entries, episode_suggestion };
}
function cap(s) { s = String(s || "").trim(); return s ? s[0].toUpperCase() + s.slice(1) : s; }

function demoRefine(text, purpose) {
  let r = String(text).replace(/\b(uh+|um+|like|you know|basically|actually)\b[,]?\s*/gi, "").replace(/\b(\w+)( \1\b)+/gi, "$1").replace(/\s+/g, " ").trim();
  r = cap(r).replace(/[.?!]*$/, "");
  const q = purpose === "point" && !/\?$/.test(r);
  r = q ? `${r}. Is this normal, and should we do anything about it?` : r + ".";
  return { refined_text: r, changes_made: ["removed filler words", ...(q ? ["made it a question"] : [])], missing_details: ["Since when?", "How often?"] , demo: true };
}

function demoExtract(typeHint) {
  return { readable: true, document_type: typeHint || "Other", patient_name_on_document: null, document_date: null, doctor_or_lab: null, diagnosis_as_written: null, medicines: [], tests: [], insurance: null, summary: "", demo: true };
}

function demoAsk(question, memberName, records) {
  const q = lc(question);
  if (/what should|should i (give|take)|which medicine (to|should)|is it (dangerous|serious)/.test(q)) return { found: false, answer_text: ADVICE_DECLINE, source_refs: [] };
  const words = q.split(/\W+/).filter((w) => w.length > 3 && !["what", "when", "which", "with", "show", "last", "time", "about", "have", "that", "does", "were", "there"].includes(w) && !lc(memberName).includes(w));
  const hits = records.filter((r) => words.some((w) => lc(JSON.stringify(r)).includes(w)));
  const use = (hits.length ? hits : /last|recent|sick|ill/.test(q) ? records.filter((r) => r.type === "episode") : []).slice(0, 6);
  if (!use.length) return { found: false, answer_text: `I couldn't find records for ${memberName} about that.`, source_refs: [] };
  return { found: true, answer_text: `Here is what ${memberName}'s records show (demo mode, matched by keywords):\n` + use.map((r) => `• ${r.date || ""} — ${r.title}`).join("\n"), source_refs: use.map((r) => r.ref) };
}

function demoAdvice(text, points) {
  const parts = String(text).split(/[,.;]|\band\b/i).map((s) => s.trim()).filter(Boolean);
  const out = { point_answers: [], general_advice: [], diet: { eat: [], avoid: [] }, medicines: [], care_advice: [], watch_for: [], follow_up_date: null, demo: true };
  for (const p of parts) {
    const l = lc(p);
    if (/^(avoid|no|don'?t give|stop)\b/.test(l)) out.diet.avoid.push(p.replace(/^(avoid|no|don'?t give|stop)\s*/i, ""));
    else if (/\d+\s*(ml|mg|tab)/.test(l)) out.medicines.push({ name: p.replace(/\s*\d.*$/, "") || p, dose: (l.match(/\d+\s*(ml|mg|tab\w*)/) || [])[0] || null, frequency: (l.match(/\b(once|twice|thrice|\d+ times)\b[^,]*/) || [])[0] || null, duration: (l.match(/for \d+ days?/) || [])[0] || null });
    else if (/come back|if .*(again|returns)|watch/.test(l)) out.watch_for.push(p);
    else if (/^(give|eat|have)\b/.test(l)) out.diet.eat.push(...p.replace(/^(give|eat|have)\s*/i, "").split(/\s+and\s+/));
    else if (/rest|sleep|water|fluids|steam/.test(l)) out.care_advice.push(p);
    else {
      const pt = points.find((x) => lc(x.text).split(/\W+/).some((w) => w.length > 3 && l.includes(w)));
      if (pt && !out.point_answers.some((a) => a.point_id === pt.id)) out.point_answers.push({ point_id: pt.id, answer: p });
      else out.general_advice.push(p);
    }
  }
  return out;
}

function demoEpisodeSummary(name, ep, items) {
  const readings = items.filter((i) => i.reading_value != null).map((i) => `${i.reading_value}${i.reading_unit || ""} (${String(i.event_time).slice(0, 10)})`);
  const meds = [...new Set(items.filter((i) => i.medicine_name).map((i) => i.medicine_name))];
  return `${name}: ${ep.title}, ${ep.start_date} to ${ep.end_date || "now"}. ` +
    (readings.length ? `Readings: ${readings.join(", ")}. ` : "") + (meds.length ? `Medicines: ${meds.join(", ")}. ` : "") +
    (ep.doctor_name ? `Seen by ${ep.doctor_name}. ` : "") + (ep.outcome_note ? `Outcome: ${ep.outcome_note}.` : "");
}

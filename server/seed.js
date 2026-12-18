// Fictional demo family (PR6: no real patient data, IDs or policy numbers).
import * as S from "./store.js";
import { today } from "./logic.js";

const pad = (n) => String(n).padStart(2, "0");
function dayOffset(n, h = null, m = 0) {
  const d = new Date(); d.setDate(d.getDate() + n);
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  if (h === null) return date;
  const off = -d.getTimezoneOffset(), sign = off >= 0 ? "+" : "-";
  return `${date}T${pad(h)}:${pad(m)}:00${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}
const year = new Date().getFullYear();

function sampleImage(title, lines) {
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const body = lines.map((l, i) => `<text x="40" y="${150 + i * 38}" font-size="24" font-family="Georgia,serif" fill="#1d2939">${esc(l)}</text>`).join("");
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="${220 + lines.length * 38}" viewBox="0 0 800 ${220 + lines.length * 38}"><rect width="100%" height="100%" fill="#fffdf7"/><rect x="16" y="16" width="768" height="${188 + lines.length * 38}" fill="none" stroke="#98a2b3" stroke-width="2"/><text x="40" y="70" font-size="30" font-weight="700" font-family="Georgia,serif" fill="#0f3d3a">${esc(title)}</text><text x="40" y="105" font-size="18" fill="#b42318" font-family="sans-serif">SAMPLE DOCUMENT — FICTIONAL DEMO DATA</text>${body}</svg>`);
}

export function seedDemo() {
  const d = S.db();
  if (d.users.length) return;
  const mk = (name, email) => { const { salt, hash } = S.hashPassword("demo1234"); return { id: S.id("u_"), email, name, salt, pass_hash: hash, created_at: S.now() }; };
  const admin = mk("Subham Singh", "subham@demo.local"), priya = mk("Priya", "priya@demo.local");
  const fam = { id: S.id("f_"), name: "Subham's family", admin_user_id: admin.id, drive_root: null, drive_connected: true, created_at: S.now() };
  fam.drive_root = S.connectDrive(fam).root;
  const msA = { id: S.id("ms_"), family_id: fam.id, user_id: admin.id, email: admin.email, role: "family_admin", status: "active", linked_member_profile_id: null };
  const msP = { id: S.id("ms_"), family_id: fam.id, user_id: priya.id, email: priya.email, role: "family_member", status: "active", linked_member_profile_id: null };
  const prof = (name, relation) => ({ id: S.id("m_"), family_id: fam.id, display_name: name, relation, folder: name, is_archived: false });
  const R = prof("Subham Singh", "Self"), P = prof("Priya", "Spouse"), A = prof("Aarav", "Child"), Su = prof("Suresh", "Father");
  // Priya logs in herself, so her profile carries her email and her login is linked to it; she sees her own records and Aarav's.
  P.email = priya.email; msP.linked_member_profile_id = P.id;
  const acc = (pid) => ({ id: S.id("pa_"), membership_id: msP.id, member_profile_id: pid });
  Object.assign(d, { users: [admin, priya], families: [fam], memberships: [msA, msP], profiles: [R, P, A, Su], access: [acc(P.id), acc(A.id)], activity: [], shares: [] });
  S.saveDb(d);
  msA.linked_member_profile_id = R.id;

  const contacts = [{ name: "Subham Singh", relation: "Son", phone: "+91 90000 00001" }, { name: "Priya", relation: "Daughter-in-law", phone: "+91 90000 00002" }];
  S.createMemberFolder(fam, R, { dob_or_age: "38", gender: "Male", blood_group: "B+", allergies: "", long_term_conditions: "", current_medicines: [], emergency_contacts: [{ name: "Priya", relation: "Spouse", phone: "+91 90000 00002" }], family_doctor: { name: "Dr. Mehta (sample)", phone: "+91 90000 00010" } });
  S.createMemberFolder(fam, P, { dob_or_age: "35", gender: "Female", blood_group: "O+", allergies: "", long_term_conditions: "", current_medicines: [], emergency_contacts: [{ name: "Subham Singh", relation: "Spouse", phone: "+91 90000 00001" }] });
  S.createMemberFolder(fam, A, { dob_or_age: `${year - 5}-03-12`, gender: "Male", blood_group: "B+", allergies: "", long_term_conditions: "", current_medicines: [], emergency_contacts: contacts.map((c) => ({ ...c, relation: c.name === "Subham Singh" ? "Father" : "Mother" })), family_doctor: { name: "Dr. Kapoor (sample), Paediatrician", phone: "+91 90000 00011" } });
  S.createMemberFolder(fam, Su, { dob_or_age: "66", gender: "Male", blood_group: "A+", allergies: "Penicillin", long_term_conditions: "Diabetes", current_medicines: [{ name: "Metformin", dose: "1000 mg", frequency: "twice daily", since: `${year}-05-14` }, { name: "Amlodipine", dose: "5 mg", frequency: "once daily", since: `${year - 2}-08-01` }], emergency_contacts: contacts, family_doctor: { name: "Dr. Mehta (sample)", phone: "+91 90000 00010" } });

  // ---- Aarav: active fever episode, 4 logs, 2 food logs, a prescription, a planned visit with 2 points
  S.mutateRecord(fam, A, (rec) => {
    const ep = { id: "ep_aarav_fever", title: `Fever — ${new Date().toLocaleString("en-GB", { month: "short" })} ${year}`, main_symptom: "fever", status: "Monitoring", start_date: dayOffset(-2), end_date: null, doctor_name: null, doctor_visit_date: null, outcome_note: null, history: [{ status: "Active", at: dayOffset(-2, 21) }, { status: "Monitoring", at: dayOffset(-1, 22), auto: true }] };
    rec.episodes.push(ep);
    const log = (t, o) => rec.logs.push({ log_id: S.id("l_"), episode_id: ep.id, event_time: t, log_type: "reading", symptom: "fever", reading_name: null, reading_value: null, reading_unit: null, medicine_name: null, dose: null, note: null, original_text: "", chosen_text: "", logged_by_user: admin.id, created_at: t, ...o });
    log(dayOffset(-2, 21), { reading_name: "temperature", reading_value: 101, reading_unit: "°F", original_text: "Aarav had fever 101 at 9 pm" });
    log(dayOffset(-2, 21, 10), { log_type: "medicine", symptom: null, medicine_name: "Crocin syrup", dose: "5 ml", original_text: "gave Crocin syrup 5 ml" });
    log(dayOffset(-1, 22), { reading_name: "temperature", reading_value: 102, reading_unit: "°F", original_text: "Aarav 102 at night, body ache", logged_by_user: priya.id });
    log(dayOffset(0, 8), { reading_name: "temperature", reading_value: 100.2, reading_unit: "°F", original_text: "100.2 this morning" });
    log(dayOffset(-1, 13), { log_type: "food", symptom: null, note: "Khichdi and curd at lunch", original_text: "had khichdi and curd at lunch" });
    log(dayOffset(-1, 20), { log_type: "food", symptom: null, note: "No appetite at night, only a little milk", original_text: "no appetite at night, just little milk" });
    const rel = S.saveFile(fam, A, "Prescriptions", `${dayOffset(-1)}_Prescription_Dr-Kapoor.svg`, sampleImage("Dr. Kapoor — Child Clinic (sample)", [`Patient: Aarav   Age: 5 y   Date: ${dayOffset(-1)}`, "Fever x 2 days", "1. Syp. Paracetamol 250mg/5ml — 5 ml SOS (fever > 100)", "2. Syp. Azee 100 — 2.5 ml once daily x 3 days", "Review if fever persists after 3 days"]));
    rec.documents.push({ doc_id: "d_aarav_rx", files: [rel], episode_id: ep.id, document_type: "Prescription", document_date: dayOffset(-1), captured_at: dayOffset(-1, 18), doctor_or_lab: "Dr. Kapoor", patient_name_on_document: "Aarav", diagnosis_as_written: "Fever x 2 days", medicines: [{ name: "Syp. Paracetamol 250mg/5ml", dose: "5 ml", frequency: "SOS (fever > 100)", duration: null }, { name: "Syp. Azee 100", dose: "2.5 ml", frequency: "once daily", duration: "3 days" }], tests: [], summary: "Prescription from Dr. Kapoor for fever for 2 days. Paracetamol syrup as needed and Azee syrup once daily for 3 days. Review if fever continues after 3 days.", ai_generated: true, status: "Filed", uploaded_by_user: admin.id, created_at: dayOffset(-1, 18) });
    const v = { id: "v_aarav_paed", episode_id: ep.id, visit_date: dayOffset(2), doctor_name: "Dr. Kapoor", specialty: "Paediatrician", reason: "Follow-up for fever", status: "Prepared", follow_up_date: null, completed_at: null, created_at: dayOffset(-1, 19) };
    rec.visits.push(v);
    rec.visitPoints.push(
      { point_id: S.id("pt_"), visit_id: v.id, noted_at: dayOffset(-1, 23), original_text: "he coughs more at night and sometimes vomits after coughing, want to check if normal", refined_text: "Aarav's cough is worse at night and he sometimes vomits after coughing. Is this normal, and should we be concerned?", chosen_text: "Aarav's cough is worse at night and he sometimes vomits after coughing. Is this normal, and should we be concerned?", status: "Open", doctor_answer: null, answered_at: null },
      { point_id: S.id("pt_"), visit_id: v.id, noted_at: dayOffset(0, 9), original_text: "can he have milk during cough", refined_text: "Is it okay to give Aarav milk while he has a cough?", chosen_text: "Is it okay to give Aarav milk while he has a cough?", status: "Open", doctor_answer: null, answered_at: null },
    );
  });

  // ---- Subham Singh: resolved episode with an Azithromycin reaction
  S.mutateRecord(fam, R, (rec) => {
    const ep = { id: "ep_subham_cough", title: `Cough and cold — Oct ${year}`, main_symptom: "cough", status: "Resolved", start_date: `${year}-10-06`, end_date: `${year}-10-12`, doctor_name: "Dr. Mehta", doctor_visit_date: `${year}-10-08`, outcome_note: "Recovered after antibiotic course", history: [] };
    rec.episodes.push(ep);
    rec.logs.push({ log_id: S.id("l_"), episode_id: ep.id, event_time: `${year}-10-06T20:00:00+05:30`, log_type: "symptom", symptom: "cough", reading_name: null, reading_value: null, reading_unit: null, medicine_name: null, dose: null, note: "Dry cough and sore throat since morning", original_text: "dry cough and sore throat since morning", chosen_text: "Dry cough and sore throat since morning", logged_by_user: admin.id, created_at: `${year}-10-06T20:00:00+05:30` });
    rec.medicineExperiences.push({ exp_id: S.id("x_"), medicine_name: "Azithromycin", effect: "Reaction", note: "Caused acidity", episode_id: ep.id, recorded_at: `${year}-10-09T10:00:00+05:30` });
  });

  // ---- Suresh: diabetes, 3 HbA1c reports, Metformin dose change in May, insurance
  S.mutateRecord(fam, Su, (rec) => {
    rec.conditions.push({ condition_id: "c_suresh_dm", name: "Diabetes", parameters: ["Fasting sugar", "Post-meal sugar", "HbA1c"], target_ranges: { HbA1c: "below 7%", "Fasting sugar": "80–130 mg/dL" }, diagnosed_on: `${year - 6}-01-01`, notes: "" });
    const reports = [["01-18", "8.4", "142"], ["05-12", "7.9", "131"], ["11-20", "7.1", "118"]];
    for (const [md, a1c, fbs] of reports) {
      const date = `${year}-${md}`, docId = S.id("d_");
      const rel = S.saveFile(fam, Su, "Reports", `${date}_Lab-Report_City-Diagnostics.svg`, sampleImage("City Diagnostics (sample lab)", [`Patient: Suresh   Age: 66 y   Date: ${date}`, `HbA1c: ${a1c} %        (Ref: 4.0 – 5.6)`, `Fasting Blood Sugar: ${fbs} mg/dL   (Ref: 70 – 100)`]));
      rec.documents.push({ doc_id: docId, files: [rel], episode_id: null, document_type: "Lab Report", document_date: date, captured_at: `${date}T12:00:00+05:30`, doctor_or_lab: "City Diagnostics", patient_name_on_document: "Suresh", diagnosis_as_written: "", medicines: [], tests: [{ name: "HbA1c", value: a1c, unit: "%", reference_range: "4.0 – 5.6", flag: "high" }, { name: "Fasting Blood Sugar", value: fbs, unit: "mg/dL", reference_range: "70 – 100", flag: "high" }], summary: `Lab report from City Diagnostics. HbA1c ${a1c}% and fasting blood sugar ${fbs} mg/dL; both marked above the printed reference range.`, ai_generated: true, status: "Filed", uploaded_by_user: admin.id, created_at: `${date}T12:00:00+05:30` });
      rec.readings.push({ reading_id: S.id("r_"), parameter: "HbA1c", value: +a1c, value_text: a1c, unit: "%", reference_range: "4.0 – 5.6", flag: "high", reading_date: date, source: "report", source_ref: docId, condition_id: "c_suresh_dm" });
      rec.readings.push({ reading_id: S.id("r_"), parameter: "Fasting sugar", value: +fbs, value_text: fbs, unit: "mg/dL", reference_range: "70 – 100", flag: "high", reading_date: date, source: "report", source_ref: docId, condition_id: "c_suresh_dm" });
    }
    rec.readings.push({ reading_id: S.id("r_"), parameter: "Fasting sugar", value: 126, value_text: "126", unit: "mg/dL", reading_date: dayOffset(-3), source: "log", source_ref: null, condition_id: "c_suresh_dm" });
    rec.medicationHistory.push(
      { med_event_id: S.id("mh_"), medicine_name: "Metformin", event: "started", dose_before: null, dose_after: "500 mg", frequency: "twice daily", event_date: `${year - 6}-01-10`, doctor_name: "Dr. Mehta", source_doc_id: null },
      { med_event_id: S.id("mh_"), medicine_name: "Amlodipine", event: "started", dose_before: null, dose_after: "5 mg", frequency: "once daily", event_date: `${year - 2}-08-01`, doctor_name: "Dr. Mehta", source_doc_id: null },
      { med_event_id: S.id("mh_"), medicine_name: "Metformin", event: "dose_changed", dose_before: "500 mg", dose_after: "1000 mg", frequency: "twice daily", event_date: `${year}-05-14`, doctor_name: "Dr. Mehta", source_doc_id: null },
    );
    const card = S.saveFile(fam, Su, "Insurance & IDs", "Insurance-Card_Suraksha-Health.svg", sampleImage("Suraksha Health Insurance (fictional)", ["Member: Suresh        Card ID: SK-DEMO-0042", "Policy No: DEMO-POL-2026-0001", "TPA: Demo TPA Services   Helpline: 1800-000-0000", `Valid: ${year}-04-01 to ${year + 1}-03-31`]));
    rec.insurance.push({ policy_id: "ins_suresh", insurer: "Suraksha Health Insurance (fictional)", policy_number: "DEMO-POL-2026-0001", card_member_id: "SK-DEMO-0042", tpa_name: "Demo TPA Services", tpa_helpline: "1800-000-0000", sum_insured: "₹5,00,000", valid_from: `${year}-04-01`, valid_to: `${year + 1}-03-31`, policy_type: "individual", covered_members: ["Suresh"], card_file_ids: [card], policy_file_ids: [] });
  });
  S.writeFamilyIndex(fam);
  S.mutateDb((x) => { x.memberships.find((m) => m.id === msA.id).linked_member_profile_id = R.id; });
  console.log(`Seeded fictional demo family (${today()}). Log in as subham@demo.local / demo1234 (Admin) or priya@demo.local / demo1234 (Family Member, herself and Aarav).`);
}

// Fictional platform owner for the admin console (only with demo seeding). Real deployments set
// PLATFORM_ADMIN_EMAILS in .env instead, or promote a user from the admin console.
// The fictional platform owner. On a public demo (SEHATKATHA_PUBLIC_DEMO=1) its password must come from
// SEHATKATHA_ADMIN_PASSWORD, never the published demo1234; without one the account isn't created.
export function ensureDemoOwner() {
  const pub = process.env.SEHATKATHA_PUBLIC_DEMO === "1";
  const pw = pub ? process.env.SEHATKATHA_ADMIN_PASSWORD || "" : "demo1234";
  if (pub && pw.length < 12) { console.warn("Public demo: set SEHATKATHA_ADMIN_PASSWORD (12+ characters) to create the admin login."); return; }
  S.mutateDb((d) => {
    const ex = d.users.find((u) => u.email === "owner@sehatkatha.example");
    if (ex) { if (pub) Object.assign(ex, (({ salt, hash }) => ({ salt, pass_hash: hash }))(S.hashPassword(pw))); return; }
    const { salt, hash } = S.hashPassword(pw);
    d.users.push({ id: S.id("u_"), email: "owner@sehatkatha.example", name: "Owner", salt, pass_hash: hash, platform_role: "admin", created_at: S.now() });
  });
}

// Outgoing email (family invites). Uses SMTP, configured with environment variables:
//   SMTP_URL=smtps://user:password@smtp.example.com:465     (or SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS)
//   SEHATKATHA_EMAIL_FROM="SehatKatha <noreply@example.com>"
// Without SMTP the app still works: invites show a link to copy and send yourself (WhatsApp etc.).
import nodemailer from "nodemailer";

let transport = null;
export const from = () => process.env.SEHATKATHA_EMAIL_FROM || process.env.SMTP_USER || "SehatKatha <noreply@localhost>";
export const configured = () => !!(process.env.SMTP_URL || process.env.SMTP_HOST);
function get() {
  if (!transport) {
    transport = process.env.SMTP_URL
      ? nodemailer.createTransport(process.env.SMTP_URL)
      : nodemailer.createTransport({
          host: process.env.SMTP_HOST, port: +process.env.SMTP_PORT || 587, secure: process.env.SMTP_SECURE === "1" || +process.env.SMTP_PORT === 465,
          ...(process.env.SMTP_USER ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || "" } } : {}),
        });
  }
  return transport;
}
// Resolves { sent: true } or { sent: false, reason }. Never throws, so a mail problem can't break an invite.
export async function send({ to, subject, text }) {
  if (!configured()) return { sent: false, reason: "Email isn't set up on this server (see README → Email). Copy the invite link instead." };
  try { await get().sendMail({ from: from(), to, subject, text }); return { sent: true }; }
  catch (e) { console.warn("Email:", e.message); return { sent: false, reason: "The email couldn't be sent. Copy the invite link instead." }; }
}

// Loaded first. On hosts that publish their own URL (Render), use it as APP_URL so share links,
// Google redirects and the HTTPS security check use the public address.
if (!process.env.APP_URL && process.env.RENDER_EXTERNAL_URL) process.env.APP_URL = process.env.RENDER_EXTERNAL_URL;
export const PUBLIC_DEMO = process.env.SEHATKATHA_PUBLIC_DEMO === "1";
export const HTTPS = /^https:/.test(process.env.APP_URL || "");

# SehatKatha

Voice-first family health diary. Speak or type what happened, and SehatKatha turns it into a clean record for each family member: illness episodes, readings, medicines, reports, doctor visits, long-term conditions, insurance, a Doctor View and an Emergency View.

**Your data, your Drive.** Health records are saved as files in a `SehatKatha/` folder in storage you choose. The app's own database keeps only accounts, roles, access, folder pointers and an activity log (action and time, no health details).

## Features

**Accounts and family** (details in [Accounts, family and invites](#accounts-family-and-invites))
- Register with email or Google. A family is optional: use it just for yourself, or add family members any time.
- Add a member with name, relationship (spouse, son, daughter, father, mother, sister…) and an optional email.
- A registered email links that person to the family, so they see the same records. An unregistered email is flagged, with **Email invite** and **Copy invite link** buttons.
- Someone who already has their own space gets an invitation to accept, and can switch between families.
- Family Admin and Family Member roles, with per-person control of which profiles each can see.

**Storage** (see [Where documents are saved](#where-documents-are-saved))
- Records are plain files in a `SehatKatha` folder in the Family Admin's Google Drive or a local folder, synced both ways.
- A family member can keep their new uploads in their own Google Drive. Old and new files all show in the app, each from its own Drive.

**Logging and records**
- Speak or type a note; AI turns it into structured entries you confirm before saving.
- Per-member timeline, illness episodes, medicines (with history and experiences), long-term conditions with reading charts, and doctor visits with points to discuss and the doctor's advice.
- Upload or photograph documents, with AI reading, prescription comparison and bulk "digitise my old file".
- Ask questions answered only from your own records.

**Sharing and emergencies**
- Doctor Brief and Emergency Card as read-only links with QR codes, revocable at any time.
- Insurance policies and a "ready for hospital" checklist; Aadhaar/PAN images are stored but never sent to AI.
- Send documents as a Gmail draft (never sent for you).

**For the person running it**
- Installable app (PWA) for phone and computer; demo mode works with no AI key or Google setup.
- Admin console, AI assistant access (MCP and REST) and a public-demo mode for Render.

## Run it on your computer

1. Install **Node.js 22.9 or newer** (LTS from nodejs.org). Check it with `node -v`.
2. Get the code: on GitHub press **Code → Download ZIP** and unzip it, or clone it:

```bash
git clone https://github.com/mrriteshrastogi-sys/sehatkatha.git
```

3. Open the `sehatkatha` folder in your IDE (VS Code: **File → Open Folder**), then open its terminal (**Terminal → New Terminal**).
4. Install the dependencies, then start the app with the two commands below. Nothing else is required: without a `.env` file the app runs in demo mode, with no AI calls and storage in a local `data/` folder.
   Optional settings, such as an AI key or Google sign-in, go in a `.env` file next to `package.json`; copy `.env.example` to start one.
5. To stop the app, press `Ctrl+C` in that terminal. To start again with fresh demo data, delete the `data/` folder before `npm start`.

```bash
npm install
```

```bash
npm start
```

Open http://localhost:3000. On first run, a **fictional** demo family is created:

| Login | Password | Role |
|---|---|---|
| subham@demo.local | demo1234 | Family Admin (sees everyone) |
| priya@demo.local | demo1234 | Family Member (sees and logs for everyone; can't manage the family) |
| owner@sehatkatha.example | demo1234 | Platform owner: opens the admin console at http://localhost:3000/admin |

If port 3000 is busy, start with another port, e.g. `PORT=3001 npm start` (Windows PowerShell: `$env:PORT=3001; npm start`).

## Accounts, family and invites

- **Anyone can register** with their email (or Google). A family is **optional**: choose *Just for me* and SehatKatha works as your personal health diary, or *Me and my family*. You can add family members at any time, from **Family**.
- **Add a family member:** give their name and your relationship (spouse, son, daughter, father, mother, sister…). Their **email is optional**.
  - **No email** (a young child, or a parent who won't use the app): you log everything for them.
  - **Email already registered:** that person is linked to your family and sees the same records. If they already run a family space of their own, they get an invitation to accept first (their own space stays available; switch under *Settings → Your families*).
  - **Email not registered yet:** it's flagged *Not registered yet* with **Email invite** and **Copy invite link** buttons (paste the link into WhatsApp or anything else). When they sign up or log in with that email they join automatically.
  - You can add or change a member's email later under **Edit**.
- Linked people see **all** family profiles by default. The Family Admin can narrow this per person under *Family & Access*.
- **Email invites** need SMTP. Set `SMTP_URL` (or `SMTP_HOST`/`SMTP_PORT`/`SMTP_USER`/`SMTP_PASS`) and `SEHATKATHA_EMAIL_FROM` in `.env`. Without it, the invite link is copied for you to send yourself. The wording is editable in *Admin → Integrations & email*.

### Where documents are saved

The Family Admin's Drive (or folder) is the family's storage and the recommended place for everything. A family member who has an account can choose, under *Settings → Where your documents are saved*, to keep the files they upload (prescriptions, reports, insurance, IDs) in **their own Google Drive** instead (the app asks only for files it creates, in a folder called `SehatKatha Documents`).

- Only **new** uploads follow the choice. Files already saved stay where they are, and the app shows **both**, each opened from its own Drive. Documents saved in a member's own Drive are labelled.
- The health record itself (logs, episodes, visits…) always stays in the family folder.
- If a member leaves the family, their personal Drive is no longer served by the app.
- Disconnecting your own Drive keeps a local copy of what was saved there, so those documents stay viewable.

## Web app and mobile app

It's one app that adapts to the screen (design: Figma file "SehatKatha — Web & Mobile UX").

- **Phone:** bottom tab bar (Home, Ask, a big centre mic for logging, Docs, Family).
- **Computer:** left sidebar with Google Drive and Gmail status.

It is an installable app (PWA):

- **Android, Chrome:** menu → *Install app*.
- **iPhone, Safari:** Share → *Add to Home Screen*.
- **Computer, Chrome or Edge:** the install icon in the address bar, or *Settings → Install SehatKatha*.

Only the app's code and styles are cached on the device. Health records and API responses are never cached.

To try it on your phone, see "Use it from your phone" below.

## AI (lowest-cost model)

AI features use **Claude Haiku 5.5** (`claude-haiku-5-5`, $0.10 / $0.50 per million tokens): note structuring, Refine, document reading, Ask, doctor's-advice splitting and episode summaries. To turn them on, sign in once and restart with the profile flag:

```bash
ant auth login
```

```bash
SEHATKATHA_USE_PROFILE=1 npm start
```

Alternatively, set an API key:

```bash
ANTHROPIC_API_KEY=sk-ant-... npm start
```

**Without credentials, the app runs in demo mode.** Simple rules stand in for the AI, so every screen still works. Document fields are filled in by hand in this mode.

Every AI prompt says: *only structure, extract or summarise; never diagnose, assess severity or recommend treatment*. Advice questions get "I can only tell you what's in your records. Please ask your doctor." AI output is labelled and nothing is saved until you confirm. Aadhaar and PAN images are never sent to AI.

## Google sign-in, Google Drive and Gmail

With a Google OAuth client, SehatKatha offers:

- **Continue with Google** on the log-in page (name and email only).
- **Connect Google Drive.** Records live in a `SehatKatha` folder in your own Drive. The app asks only for the `drive.file` permission, so it can see only files it created, not the rest of your Drive.
- **Connect Gmail.** "Send documents" can create a Gmail draft with the insurance or ID files attached. The app asks only for `gmail.compose`. It creates drafts and never sends; you press Send in Gmail.

### One-time setup (about 10 minutes)

1. Go to https://console.cloud.google.com, then create or pick a project.
2. **APIs & Services → Library:** enable **Google Drive API** and **Gmail API**.
3. **Google Auth Platform (OAuth consent screen):**
   - App name: SehatKatha. User type: **External**.
   - Add your support email.
   - Under **Audience → Test users**, add every Google account that will use the app, including your own. While the app is in "Testing", only these accounts can sign in.
4. **Data access (scopes):** add `openid`, `email`, `profile`, `.../auth/drive.file` and `.../auth/gmail.compose`.
5. **Clients → Create client → Web application:**
   - **Authorised redirect URI:** `http://localhost:3000/api/google/callback`
   - If you also open the app another way, add that address's redirect URI too, for example `https://your-tunnel.example/api/google/callback`.
6. Copy the client ID and client secret into `.env` (never into a chat or a commit):

   ```bash
   GOOGLE_CLIENT_ID=1234-abc.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=GOCSPX-...
   APP_URL=http://localhost:3000
   ```

7. Run `npm start`. The startup log should say `Google: sign-in, Drive and Gmail available`.

Google shows an "app isn't verified" warning while the app is in Testing. Click **Continue**; this is expected for your own client.

### How Drive sync works

SehatKatha keeps a working copy under `data/drive-cache/` and syncs it with `My Drive/SehatKatha`:

- each change uploads within a second;
- a full two-way sync runs on connect, at startup and every 3 minutes;
- for conflicts, the newer file wins.

If you already used a local folder, its records are uploaded when you connect Drive. *Settings → Google account* shows the sync state and has **Sync now**, **Open in Drive** and **Disconnect**. Disconnecting does a final upload, then revokes the app's access. Your files stay in your Drive.

### Without Google

The app still works. Pick **Use a folder on this computer** at setup. To keep that folder in Drive anyway, install Google Drive for desktop and run:

```bash
SEHATKATHA_DRIVE_DIR="/path/to/Google Drive/My Drive" npm start
```

Each family gets its own folder, `SehatKatha/<Family name> (<id>)/`, so families sharing one server never share files. In it, each member gets `<Name>/` with `health_record.json` plus `Reports`, `Prescriptions`, `Other`, `Insurance & IDs` and `Summaries` folders. There is also a `Family Insurance` folder and a `_family.json` index. (Families created before this used `SehatKatha/` directly and keep it; the app refuses a member name another family already uses there.)

## Admin console (for the person running SehatKatha)

Open **http://localhost:3000/admin** and log in with a platform-admin account. In the demo that is the fictional
`owner@sehatkatha.example` / `demo1234`. To make your own account an admin, add it to `PLATFORM_ADMIN_EMAILS` in `.env`.
You can also promote an existing user from **Users**.

The console shows accounts, families, roles, access, share links (tokens hidden), logs and system health.
**It never shows health content.** Symptoms, readings, medicines, documents and AI answers stay in each family's Drive.

| Screen | What you can do |
|---|---|
| Overview | Counts, alerts, system status, recent events |
| Users | Search; make or remove a platform admin; deactivate or reactivate; approve or reject sign-ups |
| Families | Directory; people and roles; transfer Family Admin; revoke a family's links; activity CSV |
| Data | Read-only tables of the app database, with secrets hidden |
| Activity & logs | Family activity with filters; sign-ins, admin actions, API/MCP calls, errors |
| Security | Live checks (sign-in walls, admin-only areas, isolation, revoked links, path traversal, headers…); revoke every link; sign everyone out |
| Backup & restore | Back up, verify, download and restore the app database (restore needs you to type RESTORE and saves a safety backup first) |
| API & MCP | Tools offered, tokens (and revoke), recent calls, connection examples |
| Integrations & email | Google status, redirect URI and scopes, Drive sync per family, email templates with a preview |
| Settings | Sign-up open or by approval, sign-in methods, share-link expiry, REST API and MCP switches, support email |

Screen designs: [docs/design/admin-console](docs/design/admin-console/README.md).

### Connect an AI assistant (MCP / REST)

1. In **Admin → Settings**, turn on **MCP server** and/or **REST API**. Both are off by default, and turning one off stops it at once.
2. In the app, each user opens **Settings → AI assistants** and creates a token. Tokens start with `skt_`, expire after 90 days, and are shown only once.
3. To connect Claude Code:

```bash
claude mcp add --transport http sehatkatha http://localhost:3000/mcp --header "Authorization: Bearer skt_..."
```

To call the REST API with curl:

```bash
curl -H "Authorization: Bearer skt_..." http://localhost:3000/api/v1/members
```

Every call runs as that user, with the same access rules as the app. A Family Member's assistant sees only their granted profiles.
The tools available are:

- `list_my_members`
- `get_member_summary`
- `get_active_episodes`
- `ask_records`
- `get_doctor_brief`
- `log_note`
- `add_visit_point`
- `create_share_link`
- `revoke_share`

`log_note` never saves anything. It returns a link that opens the note in Quick log, and the user confirms it there.
Deleting, exporting and changing access are not exposed. Every call is logged as `MCP:<tool>` in the family's activity log.

## Share it: public demo on Render

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/mrriteshrastogi-sys/sehatkatha)

1. Click the button, sign in to Render with GitHub, and press **Apply**. `render.yaml` sets everything up.
2. Wait for the deploy to finish (a few minutes), then share the `https://sehatkatha-demo-….onrender.com` link.
3. Visitors log in with the fictional demo accounts on the login page. A banner asks them not to enter real health information.
4. **Admin console:** open `/admin` and log in as `owner@sehatkatha.example`. Render generated a random password:
   find it in the Render dashboard under **Environment → SEHATKATHA_ADMIN_PASSWORD**.
   In public-demo mode, the `demo1234` admin password never works and is not shown.
5. Optional: add `ANTHROPIC_API_KEY` under **Environment** to turn AI on. Without it the app runs in demo mode.

The free plan has no disk, so the demo resets to the fictional family whenever Render restarts it.
Render also restarts it after about 15 minutes of no visits, and the first visit after that takes about a minute to load.
For real families, use a paid plan with a disk, set `SEHATKATHA_SEED=0` and `PLATFORM_ADMIN_EMAILS`, and set up Google sign-in with the public URL.

## Use it from your phone

1. Start the app with `HOST=0.0.0.0 npm start`.
2. On a phone on the same Wi-Fi, open `http://<your computer's IP>:3000`.

Everything works this way, with three exceptions:

- **Voice input and Install app** need HTTPS on phones.
- **Google sign-in** accepts only `localhost` or HTTPS redirect addresses.

For the full mobile experience, use an HTTPS tunnel (for example `cloudflared tunnel --url http://localhost:3000`, or ngrok):

1. Set `APP_URL` to the tunnel address.
2. Add `<tunnel address>/api/google/callback` as a redirect URI in Google Cloud.
3. Open the tunnel address on your phone.

## Share with a doctor on the same Wi-Fi

Doctor Brief and Emergency Card links (and their QR codes) are served by this computer. To let other devices on your network open them:

```bash
HOST=0.0.0.0 npm start
```

Revoked links stop working immediately.

See `.env.example` for all settings.

## Limits of the local version

- Google features need your own OAuth client (above). Until Google verifies the app, only the test users you list can sign in.
- Without Gmail connected, Send documents uses the share sheet, a mailto draft or downloads. The app never sends anything by itself.
- A file edited in two places between syncs keeps the newer copy.
- Voice input uses the browser's speech recognition (Chrome, Edge, Safari). Elsewhere, type or use your keyboard's mic.

# Admin console: screen designs

The designs for the SehatKatha admin console (`/admin`).

## Where the designs came from

- **Figma** (file "SehatKatha — Web & Mobile UX", page *Web app*, section *Admin console (platform owner)*):
  the **AdminNav** sidebar and **StatCard** components. The Figma Starter plan's tool limit stopped the work there.
- **Design canvas** (`canvas/`): the two Figma components rebuilt to the same spec, plus the 10 screens Figma
  could not draw:
  - Overview
  - Users
  - Families (with the family detail panel)
  - Security
  - Backup & restore
  - API & MCP
  - Integrations & email
  - Settings
  - Data
  - Activity & logs

Every screen reuses `AdminNav.dc.html` and `StatCard.dc.html`. In Play mode the sidebar links between screens.
Families, emails and numbers are fictional examples. No screen shows health content.

## Files

| Path | What it is |
|---|---|
| `canvas/canvas.json` | Canvas layout: where each artboard sits and how big it is |
| `canvas/Main.dc.html` | Overview screen (the canvas entry) |
| `canvas/<Screen>.dc.html` | One file per screen |
| `canvas/AdminNav.dc.html`, `canvas/StatCard.dc.html` | The components from Figma |
| `screenshots/*.png` | The built console (`public/admin.html`), captured by the end-to-end tests |

The `.dc.html` files are design-canvas source. They render in the canvas viewer, not as plain web pages.
To see the result in a browser, run the app and open `/admin`, or look at `screenshots/`.

## Screens

| Screen | Screenshot |
|---|---|
| Overview | ![Overview](screenshots/overview.png) |
| Users | ![Users](screenshots/users.png) |
| Families + panel | ![Family panel](screenshots/family_drawer.png) |
| Security | ![Security](screenshots/security_run.png) |
| Backup & restore | ![Backup](screenshots/backup.png) |
| API & MCP | ![API & MCP](screenshots/api.png) |
| Integrations & email | ![Integrations](screenshots/integrations.png) |
| Settings | ![Settings](screenshots/settings.png) |
| Data | ![Data](screenshots/data.png) |
| Activity & logs | ![Logs](screenshots/activity_logs.png) |
| Phone | ![Phone overview](screenshots/mobile_overview.png) ![Phone menu](screenshots/mobile_menu.png) |
| AI note waiting to be confirmed | ![Quick log draft](screenshots/app_log_draft.png) |

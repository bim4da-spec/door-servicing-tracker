# Door Servicing Tracker

An installable web app (PWA) for tracking door servicing and issues across buildings. It runs on phones and laptops, works offline on site, and syncs between devices through Dropbox.

Conventions: dates are DD/MM/YYYY in Sydney time (Australia/Sydney) and sizes are metric.

## What it does

- **Projects › Buildings › Levels › Doors.** Each building has a service interval (default 6 months) used to suggest the next due date.
- **Level plans.** Import a PDF (choose the page) or an image for each level. In **Edit doors** mode, tap the plan to place a door button; tap a button to rename, move or remove it. Buttons are coloured by status: red overdue, amber due within 30 days, green in date, grey no date, red ring for open issues.
- **Import a door list** from Excel (.xlsx) or CSV on the building page (⇪ Import list). Door numbers go in a column headed `Door` (or any column of T38-D27-style numbers if there is no header). Optional columns: `Next service due`, `Warranty parts expiry`, `Warranty labour expiry`, `Notes` (dates as DD/MM/YYYY or Excel dates). A preview shows new doors, doors that already exist (optionally updated from the file), levels not set up yet, and rows that were skipped. A template is offered in the import dialog.
- **Issues export.** 📤 Export issues (home, building, level and Due pages): choose project, building or level, current (open) issues only or all issues, and PDF or Excel. On a phone, Share opens the phone's Share menu (email, WhatsApp, Messages…); Save to device downloads the file. Photos are counted, not embedded.
- **Open issues only** switch on the home screen and each building's door list: shows doors with open issues, sorted by level then door number.
- **Door numbers carry the level.** `T38-D27` is level 38, door 27. A door added by number is put on the matching level automatically.
- **Door page.** Door number, last service, next service due, parts and labour warranty expiry, notes, open issues, full service history with photos.
- **Service visits** are kept as a log: date, technician, notes, photos, next service due, and any open issues fixed on the visit.
- **Issues** are separate from services: description, photos, reported date and by, open or closed, resolution notes.
- **QR stickers.** Print stickers for one door, a level or a whole building (40–70 mm wide, A4). Each QR holds a link such as `https://…/#/b/<building>/d/T38-D27`, so the phone's normal camera opens the door page directly. The in-app scanner reads the same codes, and also plain door numbers. Scanning a sticker for a door that is not set up yet offers to create it.
- **Due & reports.** Overdue, due this month, due next month, doors with open issues, warranties expiring within 60 days, and doors with no due date. Export doors, the service log and issues to CSV (opens in Excel).
- **Offline.** All data, photos and plans are stored on the device (IndexedDB). The app files are cached by a service worker.
- **Sync.** Through a Dropbox app folder. Each record is merged by last change, and deletes carry across. Photos and plans are stored as separate files. Sync runs on start-up, 15 seconds after a change, when the device comes back online, and from the ⟳ button.
- **Backup.** Settings › Download backup saves every record and photo in one JSON file; Restore merges one back in.
- Each record stores the technician's name (set once per device, no logins).

## Run it locally

No build step. Serve the folder over http(s):

```
python -m http.server 8080
```

Then open http://localhost:8080. The camera and offline mode need `https` or `localhost`.

## Host it

The app is static files, so any static host works. QR stickers point to the hosted address, so pick the address before printing stickers (or set **Settings › Sticker link address**).

- **GitHub Pages:** repository Settings › Pages › Deploy from branch `main`, folder `/ (root)`. On a free GitHub plan Pages needs a public repository; a private repository needs GitHub Pro or a team plan.
- **Cloudflare Pages or Netlify:** both have free plans that deploy from a private GitHub repository.

## Set up Dropbox sync

1. Go to https://www.dropbox.com/developers/apps and choose **Create app**.
2. Choose **Scoped access** and **App folder**, and name it (for example `Door Servicing`). Data is kept in `Dropbox/Apps/Door Servicing/`.
3. On the **Permissions** tab, tick `files.metadata.read`, `files.content.read` and `files.content.write`, then **Submit**.
4. On the **Settings** tab:
   - Under **OAuth 2 › Redirect URIs**, add the app's hosted address exactly, for example `https://example.github.io/door-servicing/` (and `http://localhost:8080/` for local testing).
   - Set **Allow public clients (Implicit Grant & PKCE)** to **Allow**.
   - Copy the **App key**.
5. Put the app key in `js/config.js` (`DROPBOX_APP_KEY`), or enter it on each device under **Settings**. The app key is not a secret; no app secret is used.
6. On each device: **Settings › Connect Dropbox**, sign in with the same Dropbox account, then **Sync now**.

A Dropbox app in development status allows the owner plus up to 500 linked users, which is enough for a team of technicians.

## Releasing an update

Change files, then bump `VERSION` in `sw.js` (and `APP_VERSION` in `js/app.js`) so installed apps fetch the new files.

## Files

| Path | Purpose |
|---|---|
| `index.html`, `css/app.css` | Page shell and styles |
| `js/app.js` | Screens and routing |
| `js/db.js` | IndexedDB storage |
| `js/model.js` | Door status, door lookup, deletes |
| `js/plans.js` | PDF and image plan import |
| `js/qr.js` | Sticker QR codes and camera scanner |
| `js/sync.js` | Dropbox sync and backup |
| `js/config.js` | Dropbox app key |
| `sw.js`, `manifest.webmanifest`, `icons/` | Offline cache and install |
| `js/importer.js` | Excel/CSV door list import |
| `js/export.js` | Issues report (PDF/Excel) and sharing |
| `vendor/` | pdf.js 4.10 (Apache-2.0), jsQR 1.4 (Apache-2.0), qrcode-generator 1.4.4 (MIT), read-excel-file 9.3 (MIT), write-excel-file 4.1 (MIT), jsPDF 4.2 + AutoTable 5.0 (MIT) |
| `tests/e2e.js` | Headless browser test of the main flows |

## Test

```
npm install playwright && npx playwright install chromium
python -m http.server 8765 &
node tests/e2e.js
```

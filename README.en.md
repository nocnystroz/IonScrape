<p align="left"><a href="https://ion301.com/"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/ion301-logo-dark-bg.svg"><img src="assets/ion301-logo-light-bg.svg" alt="ion301 — the author of IonScrape" height="28"></picture></a></p>

# IonScrape

**Full documentation (Polish): [README.md](README.md)** · Privacy policy: [PRIVACY.en.md](PRIVACY.en.md)

A visual, **local** Chrome extension (Manifest V3) for collecting data from web pages by point-and-click — no accounts, no payments, no cloud. Everything runs in your browser. Data leaves it only when you ask: with “🌐 Open in r.jina.ai” (the page address goes to Jina Reader) and with the 🪝 webhook (results go to an address you enter yourself).

## 🔒 Privacy

Full policy: [PRIVACY.en.md](PRIVACY.en.md). In short:

- **Everything stays local.** Recipes, results, history, background tasks, permissions, annotations and settings live in `chrome.storage.local` / `chrome.storage.session` in your Chrome profile. No server, accounts, telemetry, analytics, ads or remotely loaded code (libraries are bundled in `lib/`, CSP `script-src 'self'`, no `eval` / `new Function`). The author receives none of your data.
- **Per-domain consent.** No site is accessible by default: you enable each domain explicitly — before a domain is first used, Chrome shows its native permission prompt, and without it nothing is injected. The optional **“Allow all sites”** mode (v0.1.48, **off by default**, revocable in Settings) lets the panel see the address of every tab, but the extension still works — injects scripts, runs scrapes and schedules — only on domains you enable explicitly with a button in the panel (in this mode without a Chrome prompt). Background tasks, schedules and URL batches check permission before every step and **never request it from the background**. Revoke it in Settings (**Approved domains** → “Revoke access”, **Webhooks** → “Revoke permission”) or in `chrome://extensions` → IonScrape → Details → Site access.
- **When something leaves the browser** — always on your initiative:
  1. **“🌐 Open in r.jina.ai”** — opens `https://r.jina.ai/<page address>`, so the **page address** reaches Jina Reader (not the page content, cookies or extension data). Never automatic or scheduled.
  2. **🪝 Webhook** — off by default. POSTs columns, rows and run metadata **only to the URL you enter** (`https://`, `http://` only for localhost) and approve in Chrome’s permission prompt; manually, or — after a separate opt-in — automatically after each background run. No cookies, no redirects followed.
  3. **The sites you scrape** — the extension opens the pages you point it at (start URL, pagination, detail pages, URL list, “go to” automation steps, a JSON endpoint with your session). That is ordinary browser traffic to those sites, only on approved domains.
  4. **Image downloads from results** — Chrome downloads files from image URLs (possibly on other domains, e.g. a CDN).
  5. **Footer links** (author site with `utm_source=ionscrape`, LinkedIn, “Buy me a coffee”) — only when clicked.
- **Sensitive spots:** the optional custom webhook header (e.g. `Authorization`) is stored **unencrypted** (separately from the recipe, never in recipe exports, history or scripts); **HTML diagnostic snapshots** (off by default) strip scripts, styles, form values and passwords but **may contain personal data** visible on the page; JSON-capture responses live only in the tab’s memory. Automation never stores or types passwords or payment data.
- **Import grants nothing.** Importing recipes or annotations grants no domain permissions, disables schedules and automation and does not carry the webhook over.
- **Deleting data:** Settings → **“🧹 Clear all extension data”** (all of the extension’s `chrome.storage.local` and `chrome.storage.session`, stops tasks and schedules, revokes domain permissions); partial deletion for history, snapshots, recipes, annotations and webhooks; uninstalling removes everything. Exported files in Downloads are yours to delete.
- **Your responsibility.** Respect site terms, `robots.txt` and reasonable request rates. If you collect personal data, you decide on its purpose and legal basis (GDPR). The extension **detects** CAPTCHAs and blocks but never bypasses them.

## 🔑 Permissions

| Permission | Why |
|---|---|
| `storage` | Local storage of recipes, results, history, tasks, settings, annotations and the approved-domain list. |
| `activeTab` | One-off access to the current tab after clicking the icon or a context-menu item — needed for screenshots (`captureVisibleTab`) and to read the tab address before the domain is approved. |
| `scripting` | Injecting the extension’s scripts into pages on approved domains (picking, extraction, pagination, overlay, on-demand JSON capture). |
| `downloads` | Saving exports, screenshots, snapshots, recipe files and downloaded images to Downloads. |
| `sidePanel` | The UI in Chrome’s docked side panel. |
| `alarms` | Schedules and resuming background tasks after the service worker sleeps — grants no access to any page. |
| `contextMenus` | “Screenshot…” and “Print…” items in the right-click menu (http/https pages only); they open the panel, which follows the same consent rules. |
| `optional_host_permissions`: `http://*/*`, `https://*/*` | **Optional** — no permanent access to any site. Access to a specific domain (or webhook origin) is requested through Chrome’s native prompt only when you want to use it. Both patterns at once only in the optional “Allow all sites” mode (v0.1.48, off by default, after a confirmation and from your click). |

The extension deliberately does **not** use `tabs`, `webRequest`, `debugger`, `webNavigation`, `notifications`, `unlimitedStorage`, permanent `host_permissions` or manifest `content_scripts`.

## ✨ Features

- **Data collection** — docked side panel; element picking with hover highlight; automatic list detection; list container + fields (text, HTML, `href`, `src`, any attribute, always absolute URLs); CSS and XPath selectors with verification on the next item; relative selectors (“text after label”, “sibling element”); value cleanup (trim, strip HTML, find/replace incl. regex); frames and open Shadow DOM (`host >>> element`); detail pages for every item across all pagination pages; per-domain recipes with a quick recheck.
- **Pagination & background work** — click “Next” / “Show more”, follow the “Next” `href`, URL pattern (`?page={n}`), infinite scroll; loop detection and row deduplication. The service worker runs whole jobs with checkpoints, so you can close the panel; pause / resume / cancel, retries with backoff. **Many URLs at once**: the same recipe on a pasted or uploaded list (up to 2000 URLs), one consent prompt for new domains, per-URL statuses, “Retry failed”, a `__zrodlo` source-URL column.
- **Schedule & history** — rerun in the background or schedule (every N minutes/hours/days, min. 5 minutes, optional time window); **diff** mode marks rows new / changed / removed (`__zmiana`); run history with local data copy, export and retention (default 50 runs, 30 days, 2000 rows per run).
- **Rating prompt** (v0.1.49) — a small “Rate · Report a bug · ✕” bar at the bottom of the panel, only after a successful action (file saved, data copied) and only after at least 7 days and 5 different days of use; “✕” and “Report a bug” hide it for 30 days, “Rate” (also in the footer) for good. State stays local, no telemetry.
- **Quick extractors & tables** — one-click e-mails (incl. Cloudflare email protection decoded locally), phones (PL and international, E.164), links, images, and tables (`<table>`, ARIA, `display: table`; colspan/rowspan, multi-row headers, `<tfoot>`, nested tables). Whole page, chosen element or frame; CSV/JSON/XLSX/MD and clipboard (TSV). A table can be saved as a recipe.
- **Field types & computed fields** — number, price/currency, date/time, percent, yes/no, URL, e-mail, phone, enum, image; mismatches go to the `__bledy` column instead of failing the run. Computed fields are a fixed list of operations (template, join, arithmetic, coalesce, regex, substring, case, constants, run data) — no `eval`. Typed XLSX cells.
- **Validation & alerts** — per-field rules (required, pattern with ReDoS guard, range, allowed values, length, uniqueness, max change vs. previous run, “should change”), run thresholds, a **page guard** (login screen, CAPTCHA, Cloudflare challenge, consent wall, block/rate limit, soft 404, empty page) that rejects bad pages instead of saving junk, regression alerts on the icon badge and in Settings, optional local HTML snapshots.
- **Structured data & JSON** — JSON-LD, microdata, RDFa lite, OpenGraph/meta, `__NEXT_DATA__` and other JSON in `<script>` (page code is never executed); fields and lists from structured paths; opt-in **JSON traffic capture** (`fetch`/`XHR` hook in the MAIN world via `chrome.scripting`, responses only, no request headers/cookies/bodies, tab memory only); **JSON endpoint recipes** (`{n}`/`{offset}`/`{cursor}`, same-origin `GET`, ≥ 500 ms spacing, max. 100 requests, stop on 401/403/429).
- **Export & integrations** — CSV, JSON, XLSX, Markdown; image downloads via `chrome.downloads`; recipe import/export (`.json`, configuration only); **export as script** (Playwright JS/Python, fetch/curl for endpoints, recipe JSON for a local runner — no secrets, unsupported parts listed as “NIE ODWZOROWANO”); **webhook** (`ionscrape-webhook/1` JSON batches with a checksum, retries, `credentials: 'omit'`, `redirect: 'manual'`). Both formats are documented in full in [README.md](README.md) (“JSON przepisu dla lokalnego runnera”, “Ładunek webhooka”).
- **Screenshots & print** — full scrolling page (with lazy-content preload and fixed/sticky hiding), scrolling element or frame, print/PDF of page or element; no `debugger` permission.
- **Automation (no-code)** — record and replay click, type, select, check, key, scroll, hover, wait, go to, collect, loops and conditions; step editor, step-by-step mode, value lists, schedules and URL batches. Safety: never stores or types passwords/payment data (pauses for manual input), never bypasses CAPTCHA/2FA, fixed delay without jitter, hard limits, first run of a new or imported sequence requires confirmation.
- **Page layer** — local notes, tags and ratings for domains, pages, entities and elements (badges in a closed shadow DOM); live hide rules (selector, text/regex, tag; hide / dim / collapse); annotation columns in exports (off by default); rule-based classification (no AI). Annotations never leave the browser.
- **Markdown** — save an element or the whole page as an article (Readability + Turndown, popup cleanup on a copy of the page); “Open in r.jina.ai”.

## 🌐 Language

The UI is fully localized with `chrome.i18n` (English, Polish, French, Spanish, German, Portuguese, Italian, Japanese, Turkish in `_locales/`; `default_locale`: `en`). Chrome picks the language from the browser language — change it in Chrome’s language settings. There is deliberately **no manual switch** in Settings: `chrome.i18n` cannot override the language, and a custom mechanism would have to work consistently in the panel, Settings, service worker, content scripts and context menu (an idea in the ROADMAP). Texts stored at run time (history statuses, `__bledy` messages) stay in the language they were created in.

Developers: `_locales/*/messages.json` is the source of truth; `node scripts/i18n-build.js` regenerates the fallback map in `shared/strings.js`; add strings with `node scripts/i18n-merge.js fragment.json` (`{ "key": { "pl": "…", "en": "…", "ph": [...], "d": "…" } }`); `node scripts/i18n-scan.js` lists Polish literals outside `scripts/i18n-allowlist.json`; `tests/i18n.test.js` guards consistency and fails on new Polish literals in code.

## 🚀 Installation

1. Open `chrome://extensions` (Chrome or another Chromium browser, **116+** — `minimum_chrome_version` in the manifest; clicking the icon opens the panel with `chrome.sidePanel.open`).
2. Enable **Developer mode**.
3. Click **“Load unpacked”** and select the `IonScrape/` folder (with `manifest.json`).

ZIP package: `./scripts/build-zip.sh` → `dist/ionscrape-v<version>.zip` (contains only `manifest.json`, `_locales`, `background`, `content`, `icons`, `lib`, `options`, `popup`, `shared`, `assets`).

## 📖 Usage

The panel has **four tabs** (work modes) and a **View: Simple / Full** switch in its header:

| Tab | What it's for |
|---|---|
| **📋 List** | collect repeating items step by step: list → fields → pagination → detail pages → run and export (+ many URLs at once) |
| **⚡ Quick** | emails, phones, links, images and tables in one click — no setup |
| **📄 Page** | whole page or element as Markdown, screenshot, print/PDF |
| **🧰 Tools** | structured data & JSON capture, click automation, annotation layer (full view only) |

The **simple view** (default for new users) hides advanced tools — the Tools tab, webhook, classification, run validation thresholds, computed and structured-data fields, schedule, image download and export as script, and since v0.1.47 also the advanced part of each **field row**: it keeps the name, “what to take”, a value preview and ✕ (≤ 4 controls), while the CSS/XPath selector, verification, relative selector, HTML preview, clean-up, type and per-field validation live in the full view. Nothing is turned off; if a loaded recipe uses a hidden feature (including field types, validation, relative selectors, clean-up, XPath), the panel says so and offers “Show full view”. Users who already have saved recipes start in the full view; the **Simple / Full** switch is always in the panel header.

1. Open a page and click the IonScrape icon (🧩 → IonScrape; worth pinning) — the side panel opens. After switching tabs with the panel open you may see “Click the IonScrape icon…”: Chrome doesn't show the extension the tab's address until you click the icon (or the domain is approved); the panel refreshes by itself after the click. If you'd rather not click every time, turn on the optional **“Allow all sites…”** mode (v0.1.48) in that banner or in Settings: after a short confirmation and Chrome's prompt the panel sees every tab's address and offers to enable the domain right away; revoke it in **Settings → Approved domains → “Access to all sites”** (per-domain permissions stay).
2. First run: read the short privacy notice and click **“I understand and accept”**.
3. If the site isn't approved yet, click **“Allow on this site”** and confirm Chrome's prompt. Until then, empty tabs explain why.
4. **📋 List → “Start here”**: the main button **“🔎 Detect lists automatically”** (hover a candidate to see it on the page, click to choose) or “🖱️ Pick list on page”. The page shows an instruction bar (“click one list item · Esc cancels”) and a label of the hovered element (e.g. `li.product`).
5. **2. Fields to collect** — right after choosing a list, **“💡 Suggested columns”** appear (v0.1.47): Title, Price, Link, Image, Date, Rating, Author, Category, Description, Text — with value previews and coverage (“4/5 items”); columns empty in most items and constant labels are skipped (max 12). **Nothing is saved on its own** — tick, rename, “➕ Add selected”. Add anything missing with “➕ Add field”; name (= column), what to take (text, link…) and a value preview, plus (full view) HTML preview, cleanup, type and validation.
6. **3. Pagination** and **4. Detail page data** are optional — each step header shows its state (“✓ 24 items”, “✓ 3 fields”, “off”), and every card can be collapsed (remembered).
7. **5. Run and export** — “▶️ Run collection”; the task runs in the background. When step 5 is off-screen, a **sticky action bar** appears (Run / Stop / CSV / Show results). The preview renders up to 200 rows (“Showing 200 · N rows in total”); CSV/JSON/JSONL/XLSX/MD export and **“📋 Copy (TSV)”** (paste straight into Google Sheets/Excel) contain everything. A recipe can be **saved before its first run** (v0.1.47); a loaded recipe offers “💾 Save changes” and “Save as new”. Actions that cannot run (Run without a list or fields, Save without a name, Load/Run in background/Delete without a selected recipe) say why instead of failing silently.
8. **Many URLs at once** — “📋 Run on URL list”.
9. “🆕 Start over” and “🗑 Delete recipe” can be **undone** from the notification at the bottom for a few seconds.
10. **🕘 Recent runs** (v0.1.47, collapsible section in 📋 List): the last 5 runs of this site with CSV / JSONL / Copy (TSV) and links to the full history, background tasks and alerts; **⚙** in the panel header opens Settings. The toolbar icon shows “…” while a background task runs, “✓” when it finished (title: recipe and row count) and “✕” on failure, cleared when you open the panel — **active data alerts always take precedence** (their count is shown instead).

### Google Sheets without OAuth (clipboard or Apps Script)

There is deliberately no native Google Sheets integration — it would need the `identity` permission (OAuth) or permanent access to `sheets.googleapis.com` plus a Google Cloud project. Two ways that need no new permissions:

1. **Manual, 10 seconds — TSV clipboard.** After a run click **“📋 Copy (TSV)”**, select A1 in the sheet and paste (Ctrl+V). Columns split automatically; the first row holds the headers.
2. **Automatic — Google Apps Script as the webhook receiver.** Ready-made script: [`docs/google-sheets-webhook.gs`](docs/google-sheets-webhook.gs) (`doGet`/`doPost`, appends rows with a single `setValues`, adds new columns at the end of the header, ignores the test ping, `LockService`). Sheet → *Extensions → Apps Script* → paste, change `SECRET` → *Deploy → New deployment → Web app* (execute as me, access: anyone) → copy `…/exec`. In IonScrape → step 5 → 🪝 Webhook use `…/exec?key=YOUR_SECRET` (Apps Script cannot read custom request headers), save, grant Chrome's permission for `script.google.com`, send the test ping. **Note:** Apps Script answers `POST` with a 302 redirect and IonScrape deliberately does not follow redirects, so the history marks the send as “redirect” although the rows are already in the sheet; redirects are not retried, so no duplicates.

**On-page “Stop” banner (v0.1.46):** while an automation runs, its tab shows “IonScrape · recipe · Step 3/12” with a **Stop** button (same command as Stop in the panel); while recording — “Recording… (N steps)” with **Finish recording**. It survives page reloads during the sequence, disappears on finish/error/cancel, moves away from the cursor, has `role=status`, works from the keyboard and lives in a closed shadow DOM (synthetic clicks are ignored). The **annotation overlay** is keyboard-accessible: Tab through markers in document order, Enter/Space opens a non-modal preview, Esc closes it and returns focus (no global shortcut). **Inline validation**: out-of-range values (pagination, delays, concurrency, schedule, URL batches, validation limits, regex with ReDoS protection) get a message under the field and the dependent action buttons are blocked with the reason — the values saved to the recipe do not change.

**Keyboard:** Tab/Shift+Tab with a visible focus ring, ←/→/Home/End between tabs, Enter/Space to collapse cards, Esc cancels picking on the page. **Dark mode** follows the system (`prefers-color-scheme`); motion is reduced with `prefers-reduced-motion`. UI state (view, collapsed cards, last tab per browser tab) is stored under its own key `ionscrape_ui_v1`, never in recipes.

Settings (right-click the icon → Options) have a section index at the top: approved domains, background tasks, saved recipes, webhooks, page layer, data alerts, run history, diagnostic snapshots, data wipe. Deleting a single item — recipe, history run, snapshot, annotation, hide rule, tag (with cascade), webhook configuration, dismissing an alert — happens at once with about **8 s to “Undo”** (the very same record and id come back). Exceptions: the webhook header value never comes back (deleted on purpose — the notification says so); removing a domain from the approved list stays a two-click confirmation (re-granting needs Chrome's prompt); bulk operations (whole history, all snapshots, wipe all data) are confirmed and labelled **irreversible**.

## 🧪 Tests

```bash
npm install                       # once (jsdom and Playwright — dev only, never in the ZIP)
npm test                          # jsdom tests
npx playwright install chromium   # once, for E2E
npm run test:e2e                  # smoke E2E: the extension in real Chromium
```

**E2E** (v0.1.47, `e2e/smoke.spec.js`): Playwright's Chromium (branded Chrome 137+ ignores `--load-extension`) with the extension copied to a temp folder whose **copy** of the manifest gets `host_permissions` for `http://127.0.0.1/*` only (Chrome's permission prompt cannot be clicked by automation; the repo manifest is unchanged). The panel is opened as a full tab `popup/popup.html?tabId=N`. Scenario: local product list → detect lists → candidate → add suggested columns → run → CSV in ≤ 5 clicks and < 60 s. A second scenario (v0.1.48): a tab on a host without permission (`localhost`) → real Chrome hides `tab.url` → the “Click the IonScrape icon…” banner with “Why?”, without the misleading sentence; “Allow all sites…” only opens the confirmation (automation cannot click Chrome’s prompt — the request and its effects are covered by the jsdom tests). **CI** (`.github/workflows/ci.yml`): `npm test`, `i18n-build --check`, E2E and the ZIP build with a check that it contains no tests, `node_modules`, `.github` or Playwright.

3313 jsdom assertions in v0.1.48; the tests load the **real extension files** into jsdom and a fake browser (tabs, navigation, scripting, permissions, storage, alarms). No browser or network needed.

## ⚠️ Known limitations (highlights)

- Requires Chrome 116+ (`minimum_chrome_version`; `chrome.sidePanel.open`).
- **Tab address access (v0.1.48):** without the “all sites” mode the panel doesn't know a tab's address after a tab switch (Chrome hides it without a permission, and `chrome.permissions.request` needs a user gesture) — hence the “Click the IonScrape icon” banner. The “all sites” mode is optional and off by default; while it is on, Chrome technically allows access to all sites, and the restriction to explicitly enabled domains (no proactive injection, frames only from approved domains, schedules and background tasks only there) comes from the extension's code. Domains enabled only in this mode return to the list as “revoked” after you revoke it. Webhooks check only Chrome's permission for their origin (you always type and approve the address yourself).
- Column suggestions are a heuristic over the first 5 list items (values, English CSS class/`itemprop` hints); they may miss or over-suggest a column on unusual layouts. Lists inside `<nav>`/`<header>`/`<footer>`/`<aside>` are labelled “menu / navigation” and ranked lower.
- Only **open** shadow roots; XPath does not cross shadow boundaries. Cross-origin frames need their own domain permission.
- Pages that keep state only in the DOM (AJAX “Show more”, infinite scroll) cannot be restored after the service worker sleeps — collection continues from the current DOM. Schedules run only while the browser is open; infinite scroll in a background tab may load less.
- History fits within the ~10 MB `chrome.storage.local` budget (no `unlimitedStorage`); large runs are stored trimmed — export full data right away.
- E-mail/phone extraction and the page guard are heuristics; false positives and negatives are possible.
- JSON capture sees only `fetch`/`XHR` after injection (no WebSocket, SSE, static resources); JSON endpoints are `GET`, same-origin, without custom headers.
- Generated scripts are skeletons; webhook header values are not encrypted; automatic webhook sends may be cut short by MV3 service-worker lifetime limits.
- Automation uses synthetic events (`isTrusted=false`); some sites ignore them. The on-page Stop banner appears only in the top frame of approved domains; “Undo” in Settings lasts about 8 s and only while the Settings tab stays open.
- No manual language switch; texts stored in history keep their original language.
- Behaviour not verifiable in jsdom is tracked in [ROADMAP.md](ROADMAP.md) → “Weryfikacja ręczna w Chrome”.

## 📜 License

MIT — see [LICENSE](./LICENSE). Bundled libraries: SheetJS (`lib/xlsx.full.min.js`, Apache-2.0, `lib/XLSX-LICENSE`), Turndown 7.2.5 (MIT, `lib/TURNDOWN-LICENSE`), turndown-plugin-gfm 1.0.2 (MIT, `lib/TURNDOWN-PLUGIN-GFM-LICENSE`), @mozilla/readability 0.6.0 (Apache-2.0, `lib/READABILITY-LICENSE`).

---

Built by **Michael Slawinski** ([ion301.com](https://ion301.com/) · [LinkedIn](https://linkedin.com/in/michael301)).
If IonScrape helped you — [buy me a coffee ☕](https://buymeacoffee.com/m.slawinski).

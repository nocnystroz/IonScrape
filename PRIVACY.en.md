# IonScrape Privacy Policy

**Extension version:** 0.1.49 · **Last updated:** December 27, 2026 · [Wersja polska](PRIVACY.md)

IonScrape is a Chrome extension for collecting data from web pages by pointing and clicking. It runs **locally in your browser**: there are no user accounts, no extension server, no telemetry, no analytics, no ads and no remotely loaded code. The author of the extension does not receive any of your data.

## 1. What data the extension processes and where it is stored

Everything below is stored only in the extension's storage in your Chrome profile — `chrome.storage.local` (persistent) or `chrome.storage.session` (until the browser is closed) — or only in the memory of an open tab:

| Data | Where | Notes |
|---|---|---|
| Recipes (list, fields, pagination, detail pages, schedule, automation, validation, classification) | `storage.local` | Configuration only, no results. |
| Run results and history (rows, statuses, data alerts, diff baseline) | `storage.local` | Retention is set in Settings (default: 50 runs, 30 days, 2,000 rows per run). |
| Background tasks and their checkpoints | `storage.local` | Removed after completion/retention. |
| List of approved domains | `storage.local` + Chrome permissions | See section 3. |
| Annotations, tags, ratings, hide rules (“Page layer”) | `storage.local` | Never sent to webhooks, scripts or the recipe file. |
| Diagnostic HTML snapshots | `storage.local` | **Off by default.** A stripped copy of the page (no scripts, styles, form field values or passwords) — **it may contain personal data visible in the page content**. |
| Webhook configuration and an optional custom header (e.g. `Authorization`) | `storage.local` | The header value is stored **unencrypted**, separately from the recipe; it is never included in recipe exports, history or scripts. |
| Panel configuration drafts, automation recording session, context-menu action | `storage.session` / `storage.local` | Working data. |
| Rating prompt state (first use date, up to 5 days of use, snooze or dismissal of the bar) | `storage.local` | Never sent anywhere; clicking “Rate” opens the extension’s Chrome Web Store page. |
| JSON responses from “JSON capture” | tab memory only | Opt-in, 20 MB limit, gone when the tab is closed/reloaded; request headers, cookies and request bodies are not read. |

The extension **does not store** passwords or payment data: automation skips the values of sensitive fields (passwords, cards, one-time codes) — you fill such fields in yourself.

Files you export yourself (CSV, JSON, XLSX, Markdown, PNG, PDF, recipe `.json`, generated scripts, downloaded images) are saved to your Downloads folder via `chrome.downloads` or copied to the clipboard — from then on they are your responsibility.

## 2. When data or addresses leave the browser

The extension never connects on its own to any server of the author or to any third-party service. Network traffic happens only in the following situations — **each started by you**:

1. **“🌐 Open in r.jina.ai”** — when clicked, the extension opens a tab at `https://r.jina.ai/<address of the active page>`; the **page address** is sent to the external Jina Reader service (page content, cookies and extension data are not). Never automatically or from a schedule.
2. **🪝 Webhook** — off by default. Once configured, run results (columns, rows, metadata: recipe name, URL, time, row count) are sent via POST **only to the address you enter** (`https://`, `http://` only for localhost) and approve in Chrome's permission prompt. Manually with a button or — after a separate, explicit opt-in — automatically after every successful background run. No cookies, redirects are not followed. Without Chrome's permission for that address nothing is sent.
3. **The sites you scrape.** The extension opens and browses the pages you specify (recipe start URL, subsequent pagination pages, detail pages, URL lists, the automation step “go to”), and a “JSON endpoint” recipe fetches the JSON address you specify in a tab on the same domain, with your session. This is ordinary traffic from your browser to those sites — just like browsing them yourself; it is not communication with an extension server. It only applies to domains you have approved.
4. **Downloading images from results** — on your request (or after enabling the automatic option in a recipe) Chrome downloads files from the image addresses found in the results; the servers hosting those images (possibly other domains than the scraped one, e.g. CDNs) see an ordinary download request from your browser.
5. **Footer links** (author, “Buy me a coffee”, LinkedIn) — ordinary links opened only when clicked; the link to the author's website contains `utm_source=ionscrape` parameters. The “Report a bug” link opens a new GitHub issue pre-filled with the extension and browser version (not the page you are on); you submit it yourself. “Contact the author” opens the contact form on ion301.com.

The SheetJS (XLSX), Turndown and Readability libraries are bundled with the extension (`lib/`) — nothing is loaded from a CDN. The extension's CSP (`script-src 'self'`) blocks remote code; the extension does not use `eval` or `new Function`.

## 3. Permissions and why they are needed

| Permission | Purpose |
|---|---|
| `storage` | Storing recipes, results, history, settings, annotations and permissions locally (section 1). |
| `activeTab` | One-time access to the current tab after clicking the toolbar icon or a context-menu item — required for screenshots (`captureVisibleTab`) and to read the tab's address before its domain is approved (the extension has no `tabs` permission). |
| `scripting` | Injecting the extension's scripts into pages on approved domains (picking elements, collecting data, pagination, page layer, opt-in JSON capture). |
| `downloads` | Saving exports, screenshots, snapshots, recipes and downloaded images to the Downloads folder. |
| `sidePanel` | The extension's user interface in Chrome's side panel. |
| `alarms` | Scheduled runs and resuming background tasks after the service worker goes to sleep — grants no access to pages. |
| `contextMenus` | “Screenshot…” and “Print…” items in the right-click menu (http/https pages only). |
| `optional_host_permissions`: `http://*/*`, `https://*/*` | **Optional** — the extension has no standing access to any site. It asks for access to a specific domain (or webhook address) through Chrome's native prompt only when you want to use it. Since v0.1.48 you can also allow both patterns **once** — the optional “Allow all sites” mode (section 4), **off by default**. |

The extension does not use, among others, `tabs`, `webRequest`, `debugger`, `webNavigation`, `notifications`, `unlimitedStorage`, fixed `host_permissions` or `content_scripts` in the manifest.

## 4. Per-domain permission and how to revoke it

- No site is accessible by default. You enable the extension explicitly for each domain: before a domain is used for the first time Chrome shows a permission prompt; without it the extension injects nothing into the page. Background tasks and schedules check the permission before every step and **never ask for it from the background**.
- **Optional “Allow all sites” mode (since v0.1.48, off by default, revocable).** Without it, Chrome shows the extension a tab's address only after you click the IonScrape icon or on an approved domain, so after switching tabs the panel asks you to click the icon. If you prefer, in the panel banner or in **Settings → Approved domains → “Access to all sites”** you can, with one click (after a short confirmation and in Chrome's native prompt), allow `http://*/*` and `https://*/*`. What it gives you: the panel sees the address of every tab and right away offers to enable the extension on that domain. What does **not** change: everything stays local, with no telemetry; nothing is injected into pages until you enable the extension on that domain with a button in the panel (in this mode without a Chrome prompt — we record it as an explicit domain approval in the list); proactive injection after a page reload, schedules and background tasks work only on explicitly enabled domains, and frames from other domains get no scripts; the extension still never asks for anything from the background. Revoke the mode in the same place (“Revoke access to all sites”) or in `chrome://extensions` — revoking removes only the broad patterns, per-domain permissions stay; domains enabled only in this mode return to the list as “revoked”. Note: while the mode is on, Chrome technically allows the extension to access all sites — the limits above come from the extension's (open, tested) code, not from Chrome's mechanism.
- Revoke a permission in **Settings → Approved domains** (“Remove access” button next to the domain), a webhook address permission in **Settings → Webhooks → “Revoke permission”**, or in Chrome's extension settings (`chrome://extensions` → IonScrape → Details → Site access).
- Importing recipes or annotations from a file grants no permissions, turns off the schedule and automation, and does not carry over webhooks.

## 5. How to delete data

- **Settings → “🧹 Clear all extension data”** — after confirmation it deletes all of the extension's `chrome.storage.local` and `chrome.storage.session` content (recipes, history, tasks, annotations, snapshots, webhooks and their headers, settings), stops tasks and schedules, and revokes domain permissions.
- Partially: “Clear history”, deleting snapshots, recipes, annotations and webhooks in Settings.
- **Uninstalling the extension** removes all of its data from the browser. You delete files exported to your Downloads folder yourself.

## 6. Your responsibility

You collect data from websites at your own responsibility: respect the sites' terms of service, `robots.txt` and rate limits. If the results contain personal data, you decide on the purpose and manner of processing it (e.g. under the GDPR). The extension detects CAPTCHAs and blocks but does not bypass them. This policy is not legal advice.

## 7. Changes to this policy and contact

Changes to this policy are published in this file in the extension's repository (with a new date and version); material changes to how data is processed are also described in the README and the version history. If the extension is published in the Chrome Web Store, the same text is provided as its privacy policy.

Author: **Michael Slawinski** — [ion301.com](https://ion301.com), [LinkedIn](https://linkedin.com/in/michael301).

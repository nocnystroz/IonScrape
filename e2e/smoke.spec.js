/*
 * IonScrape — dymny test E2E (v0.1.47 „Pierwszy sukces”).
 *
 * Prawdziwy Chromium z Playwrighta (markowy Chrome od 137 ignoruje
 * --load-extension) + wtyczka skopiowana do katalogu tymczasowego.
 * Okna zgody Chrome nie da się kliknąć z automatyzacji, więc KOPIA
 * manifestu dostaje host_permissions WYŁĄCZNIE dla http://127.0.0.1/* —
 * produkcyjny manifest zostaje bez zmian (pilnuje tego tests/permissions.test.js).
 * Panel boczny otwieramy w istniejącym trybie pełnej karty:
 * popup/popup.html?tabId=N (popup/popup.js — pinnedTabId).
 *
 * Scenariusz: lokalna strona z listą produktów → „Wykryj listy” → kandydat
 * → „Dodaj zaznaczone” (autopropozycja kolumn) → „Uruchom” → CSV.
 * Kryterium z ROADMAP: ≤ 5 kliknięć, < 60 s, ≥ 3 nazwane kolumny.
 */
const { test, expect, chromium } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const EXT_ITEMS = ['manifest.json', '_locales', 'background', 'content', 'icons', 'lib', 'options', 'popup', 'shared', 'assets'];

const PAGE = `<!doctype html><html lang="pl"><head><meta charset="utf-8"><title>Sklep testowy</title></head><body>
<header><nav><ul class="menu">${['Start', 'Oferta', 'Kontakt', 'Blog', 'Pomoc'].map((x) => `<li class="m"><a href="/${x}">${x}</a></li>`).join('')}</ul></nav></header>
<main><div class="grid">
${['Rower miejski Alfa', 'Hulajnoga Beta', 'Kask Gamma', 'Rower górski Delta', 'Lampka Epsilon', 'Pompka Zeta']
  .map(
    (n, i) => `<article class="card">
  <a class="card-link" href="/p/${i + 1}"><img class="thumb" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="120" height="80" alt=""></a>
  <h3 class="product-title"><a href="/p/${i + 1}">${n}</a></h3>
  <span class="price">${(i + 1) * 100},99 zł</span>
  <p class="desc">Opis produktu ${n} — solidny, lekki i gotowy do drogi.</p>
</article>`
  )
  .join('\n')}
</div></main></body></html>`;

function copyExtension() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ionscrape-e2e-'));
  for (const item of EXT_ITEMS) fs.cpSync(path.join(ROOT, item), path.join(dir, item), { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  manifest.host_permissions = ['http://127.0.0.1/*']; // TYLKO kopia testowa
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return dir;
}

let server;
let baseUrl;
let context;
let extDir;
let userDir;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  extDir = copyExtension();
  userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ionscrape-e2e-profile-'));
  context = await chromium.launchPersistentContext(userDir, {
    channel: 'chromium',
    headless: true,
    // Scenariusz sprawdza polskie nazwy kolumn, a runner CI jest angielski —
    // na Linuksie język wtyczki (chrome.i18n) wynika ze zmiennych środowiska.
    env: { ...process.env, LANGUAGE: 'pl', LANG: 'pl_PL.UTF-8', LC_ALL: 'pl_PL.UTF-8' },
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
  });
});

test.afterAll(async () => {
  if (context) await context.close();
  if (server) server.close();
  for (const d of [extDir, userDir]) if (d) fs.rmSync(d, { recursive: true, force: true });
});

test('lista → autopropozycja kolumn → uruchom → CSV (≤5 kliknięć, <60 s)', async () => {
  const started = Date.now();
  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent('serviceworker');
  const extId = new URL(sw.url()).host;

  // Bramka prywatności zaakceptowana wcześniej (to nie jest krok „pierwszego sukcesu”).
  await sw.evaluate(() => chrome.storage.local.set({ ionscrape_privacy_accepted: true }));

  const shop = await context.newPage();
  await shop.goto(`${baseUrl}/kategoria`);
  const tabId = await sw.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url: `${url}/*` });
    return tab && tab.id;
  }, baseUrl);
  expect(tabId).toBeTruthy();

  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extId}/popup/popup.html?tabId=${tabId}`);
  let clicks = 0;
  const click = async (locator) => {
    clicks++;
    await locator.click();
  };

  await expect(panel.locator('#btn-auto-detect')).toBeVisible({ timeout: 15_000 });
  await click(panel.locator('#btn-auto-detect'));
  const first = panel.locator('.ion-auto-detect-candidate').first();
  await expect(first).toBeVisible();
  await expect(first).toContainText('Rower miejski Alfa'); // etykieta z przykładowymi pozycjami (U1)
  await click(first);

  const add = panel.locator('#btn-suggest-add');
  await expect(add).toBeVisible({ timeout: 10_000 });
  await click(add);
  const names = await panel.evaluate(() => window.IonPopup.state.recipe.fields.map((f) => f.name));
  expect(names.length).toBeGreaterThanOrEqual(3);
  expect(names).toContain('Tytuł');
  expect(names.some((n) => /^pole\d/.test(n))).toBe(false);

  await click(panel.locator('#btn-run'));
  await expect(panel.locator('#export-row')).toBeVisible({ timeout: 30_000 });
  const rows = await panel.evaluate(() => window.IonPopup.state.job.rows.length);
  expect(rows).toBe(6);

  // Podgląd pliku: rejestrujemy treść przekazaną do chrome.downloads (pobranie i tak następuje).
  await panel.evaluate(() => {
    window.__ionDownloads = [];
    const orig = chrome.downloads.download.bind(chrome.downloads);
    chrome.downloads.download = (opts, cb) => {
      fetch(opts.url)
        .then((r) => r.text())
        .then((text) => window.__ionDownloads.push({ filename: opts.filename, text }));
      return orig(opts, cb);
    };
  });
  await click(panel.locator('#btn-export-csv'));
  await expect.poll(() => panel.evaluate(() => window.__ionDownloads.length)).toBe(1);
  const dl = await panel.evaluate(() => window.__ionDownloads[0]);
  expect(dl.filename).toMatch(/\.csv$/);
  expect(dl.text).toContain('Tytuł');
  expect(dl.text).toContain('Hulajnoga Beta');

  expect(clicks).toBeLessThanOrEqual(5);
  expect(Date.now() - started).toBeLessThan(60_000);
});

// v0.1.48-pre „Dostęp do adresu karty”: karta z hostem BEZ zgody (localhost —
// kopia manifestu ma host_permissions tylko dla 127.0.0.1) → prawdziwy Chrome
// nie podaje wtyczce tab.url → baner z jednym krokiem i „dlaczego”, bez
// mylącego zdania; „Zezwól na wszystkie strony…” najpierw tylko pokazuje
// potwierdzenie. Okna zgody Chrome nie klikamy (automatyzacja tego nie
// potrafi) — sama prośba i jej skutki są w testach jsdom (tests/release048.test.js).
test('baner braku dostępu do adresu karty + potwierdzenie trybu „wszystkie strony” (v0.1.48)', async () => {
  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent('serviceworker');
  const extId = new URL(sw.url()).host;
  await sw.evaluate(() => chrome.storage.local.set({ ionscrape_privacy_accepted: true }));

  const port = new URL(baseUrl).port;
  const other = await context.newPage();
  await other.goto(`http://localhost:${port}/bez-zgody`);
  const info = await sw.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const hidden = tabs.filter((t) => !t.url).sort((a, b) => b.id - a.id);
    return { tabId: hidden[0] && hidden[0].id, hidden: hidden.length };
  });
  expect(info.tabId, 'Chrome ukrywa tab.url karty z domeny bez zgody').toBeTruthy();

  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extId}/popup/popup.html?tabId=${info.tabId}`);
  const banner = panel.locator('#domain-banner');
  await expect(banner.locator('.ion-nourl-step')).toBeVisible({ timeout: 15_000 });
  await expect(banner.locator('.ion-nourl-step')).toContainText('🧩');
  await expect(banner.locator('.ion-nourl-why')).toBeVisible();
  const text = await banner.textContent();
  expect(text).not.toMatch(/celowo nie ma dostępu|deliberately has no access/);
  expect(await panel.evaluate(() => chrome.permissions.contains({ origins: ['https://*/*'] }))).toBe(false);

  await banner.locator('.btn-broad-offer').click();
  await expect(banner.locator('.ion-broad-confirm')).toBeVisible();
  await expect(banner.locator('.btn-broad-allow')).toBeVisible();
  await banner.locator('.btn-broad-cancel').click();
  await expect(banner.locator('.ion-broad-confirm')).toHaveCount(0);
  await expect(banner.locator('.btn-broad-offer')).toBeVisible();
  // Nic nie zostało przyznane (bez kliknięcia „Zezwól…” Chrome o nic nie pytał).
  expect(await panel.evaluate(() => chrome.permissions.getAll().then((p) => p.origins.filter((o) => o.includes('://*/'))))).toEqual([]);
  await panel.close();
  await other.close();
});

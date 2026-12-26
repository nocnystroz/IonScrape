// Surowe ujęcia wtyczki (panel + strona demo) do materiałów Chrome Web Store.
// Uruchomienie: node store/capture.js  →  store/raw/<lang>-*.png
const { chromium } = require('@playwright/test');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const ROOT = path.join(__dirname, '..'), OUT = path.join(__dirname, 'raw');
const ITEMS = ['manifest.json', '_locales', 'background', 'content', 'icons', 'lib', 'options', 'popup', 'shared', 'assets'];

const T = {
  pl: { locale: 'pl-PL', shop: 'Rowerownia Demo', cur: 'zł', names: ['Rower miejski Alfa', 'Hulajnoga Beta', 'Kask Gamma', 'Rower górski Delta', 'Lampka Epsilon', 'Pompka Zeta'], desc: 'Solidny, lekki i gotowy do drogi.', contact: 'Kontakt' },
  en: { locale: 'en-US', shop: 'Demo Bike Shop', cur: 'USD', names: ['Alpha City Bike', 'Beta Scooter', 'Gamma Helmet', 'Delta Mountain Bike', 'Epsilon Light', 'Zeta Pump'], desc: 'Sturdy, light and ready for the road.', contact: 'Contact' },
};
const art = (i) => `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="140"><rect width="240" height="140" fill="hsl(${i * 57 + 150},45%,85%)"/><g fill="none" stroke="hsl(${i * 57 + 150},50%,30%)" stroke-width="7"><circle cx="80" cy="90" r="30"/><circle cx="165" cy="90" r="30"/><path d="M80 90l35-45h35l15 45M115 45l20 45H80"/></g></svg>`;
const page = (t) => `<!doctype html><meta charset="utf-8"><title>${t.shop}</title><style>
body{font:15px system-ui;margin:0;background:#f6f7f9;color:#1d2433}header{background:#fff;padding:18px 28px;font-weight:700;font-size:20px}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:18px;padding:24px 28px}.card{background:#fff;border-radius:12px;padding:12px;box-shadow:0 1px 4px #0002}
img{width:100%;border-radius:8px}h3{font-size:16px;margin:10px 0 4px}a{color:inherit;text-decoration:none}.price{font-weight:700;color:#0f7a5a}footer{padding:0 28px;color:#667}</style>
<header>${t.shop}</header><main><div class="grid">${t.names.map((n, i) => `<article class="card"><a href="/p/${i + 1}"><img src="/img/${i}.svg" alt="${n}"></a><h3 class="product-title"><a href="/p/${i + 1}">${n}</a></h3><span class="price">${(i + 1) * 100}.99 ${t.cur}</span><p>${t.desc}</p></article>`).join('')}</div></main>
<footer>${t.contact}: <a href="mailto:hello@example.com">hello@example.com</a> · <a href="mailto:sales@example.com">sales@example.com</a> · <a href="mailto:service@example.com">service@example.com</a> · <a href="mailto:press@example.com">press@example.com</a> · <a href="tel:+48600700800">+48 600 700 800</a></footer>`;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  for (const [lang, t] of Object.entries(T)) {
    const server = http.createServer((q, r) => { const im = q.url.match(/^\/img\/(\d)/); if (im) { r.writeHead(200, { 'content-type': 'image/svg+xml' }); return r.end(art(+im[1])); } r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); r.end(page(t)); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = 'http://bikes.example'; // mapowane na lokalny serwer — bez 127.0.0.1:port w kadrach
    const ext = fs.mkdtempSync(path.join(os.tmpdir(), 'ion-store-'));
    const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'ion-prof-'));
    for (const i of ITEMS) fs.cpSync(path.join(ROOT, i), path.join(ext, i), { recursive: true });
    const m = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json')));
    m.host_permissions = ['http://bikes.example/*']; // tylko kopia robocza
    fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(m));
    const ctx = await chromium.launchPersistentContext(prof, {
      channel: 'chromium', headless: true, locale: t.locale, deviceScaleFactor: 2,
      env: { ...process.env, LANGUAGE: t.locale.replace('-', '_'), LANG: t.locale.replace('-', '_') + '.UTF-8' },
      args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, `--lang=${t.locale}`, `--host-resolver-rules=MAP bikes.example 127.0.0.1:${server.address().port}`, '--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable'],
    });
    try {
      const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
      const id = new URL(sw.url()).host;
      await sw.evaluate(() => chrome.storage.local.set({ ionscrape_privacy_accepted: true }));
      const shop = await ctx.newPage();
      await shop.setViewportSize({ width: 860, height: 680 });
      await shop.goto(base + '/bikes');
      const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u + '/*' }))[0].id, base);
      const panel = await ctx.newPage();
      await panel.setViewportSize({ width: 420, height: 680 });
      await panel.goto(`chrome-extension://${id}/popup/popup.html?tabId=${tabId}`);
      const shot = async (name, loc) => {
        if (loc) await panel.locator(loc).first().evaluate((e) => e.scrollIntoView({ block: 'start' }));
        await panel.waitForTimeout(500);
        await panel.addStyleTag({ content: '[class*="toast"]{display:none!important}' });
        await panel.screenshot({ path: path.join(OUT, `${lang}-${name}-panel.png`) });
        await shop.screenshot({ path: path.join(OUT, `${lang}-${name}-page.png`) });
      };
      await panel.locator('#btn-auto-detect').click();
      await panel.locator('.ion-auto-detect-candidate').first().waitFor();
      await panel.locator('.ion-auto-detect-candidate').first().hover();
      await shot('detect', '#btn-auto-detect');
      await panel.locator('.ion-auto-detect-candidate').first().click();
      await panel.locator('#btn-suggest-add').waitFor();
      await shot('columns', '#btn-suggest-add >> xpath=ancestor::*[contains(@class,"ion-card")][1]');
      await panel.locator('#btn-suggest-add').click();
      await panel.locator('#btn-run').click();
      await panel.locator('#export-row').waitFor();
      await shot('results', '#export-row >> xpath=ancestor::*[contains(@class,"ion-card")][1]');
      // Pozostałe zakładki — zrzut góry każdej, do wyboru kadrów.
      const tabs = panel.locator('[role="tab"]:visible');
      for (let i = 0; i < (await tabs.count()); i++) {
        await tabs.nth(i).click();
        await panel.evaluate(() => window.scrollTo(0, 0));
        await shot('tab' + i);
      }
      await panel.locator('[role="tab"][data-tab="quick"]').click();
      await panel.getByRole('button', { name: /^📧/ }).click();
      await panel.waitForTimeout(1500);
      await shot('emails', '#quick-card');
      const opt = await ctx.newPage();
      await opt.setViewportSize({ width: 860, height: 680 });
      await opt.goto(`chrome-extension://${id}/options/options.html`);
      await opt.waitForTimeout(800);
      await opt.screenshot({ path: path.join(OUT, `${lang}-options.png`) });
    } finally {
      await ctx.close(); server.close();
      for (const d of [ext, prof]) fs.rmSync(d, { recursive: true, force: true });
    }
  }
})();

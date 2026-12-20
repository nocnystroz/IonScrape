/*
 * „🧹 Wyczyść wszystkie dane wtyczki” (v0.1.44, PRIVACY.md pkt 5):
 *  - service worker (PRAWDZIWY background.js na fałszywej przeglądarce):
 *    czyści chrome.storage.local i session, alarmy harmonogramu, zatrzymuje
 *    aktywne zadania i cofa zgody Chrome na domeny/webhooki,
 *  - Ustawienia: przycisk pyta o potwierdzenie i dopiero wtedy wysyła
 *    polecenie do service workera.
 */
const { suite, assertEqual, assertTrue } = require('./helpers');
const { createFakeBrowser, loadServiceWorker, FAST_CONFIG } = require('./fakeBrowser');

module.exports = async function run() {
  suite('wipe — service worker czyści wszystkie dane wtyczki');

  const browser = createFakeBrowser({ pages: {}, granted: ['https://sklep.test/*', 'https://hooks.test/*'] });
  const sw = loadServiceWorker(browser, FAST_CONFIG);
  try {
    const MSG = sw.IS.MSG;
    await browser.local.set({
      ionscrape_recipes: { 'sklep.test': [{ id: 'r1', name: 'X' }] },
      ionscrape_domains: { 'sklep.test': { origin: 'https://sklep.test/*', active: true } },
      ionscrape_annotations: { a: 1 },
      ionscrape_webhook_secrets: { r1: { value: 'Bearer sekret' } },
      ionscrape_history_index: [{ id: 'h1' }],
      ionscrape_tasks_index: ['t1'],
      ionscrape_task_t1: { id: 't1', status: 'done' },
    });
    await browser.session.set({ ionscrape_auto_rec: { on: true } });
    await browser.api.alarms.create('ionscrape-schedule:r1', { periodInMinutes: 60 });
    assertTrue(Object.keys(browser.local.data).length >= 7, 'przed: dane w storage.local');

    const res = await browser.sendToBackground({ type: MSG.WIPE_ALL });
    assertTrue(res && res.ok, 'polecenie WIPE_ALL kończy się ok');
    assertEqual(Object.keys(browser.local.data).length, 0, 'chrome.storage.local pusty (przepisy, historia, adnotacje, sekrety webhooków)');
    assertEqual(Object.keys(browser.session.data).length, 0, 'chrome.storage.session pusty');
    assertEqual(browser.alarms.size, 0, 'alarmy harmonogramu usunięte');
    assertEqual(res.originsRevoked, 2, 'zgody Chrome na domeny i adres webhooka cofnięte');
    const still = await new Promise((r) => browser.api.permissions.contains({ origins: ['https://sklep.test/*'] }, r));
    assertTrue(!still, 'po wyczyszczeniu brak zgody na domenę');
    assertEqual(browser.badge.text, '', 'badge alertów wyzerowany');
  } finally {
    sw.cleanup();
  }

  suite('wipe — przycisk w Ustawieniach (potwierdzenie)');

  const { bootOptions } = require('./options.test.js');
  const ctx = await bootOptions({ ionscrape_recipes: {} });
  try {
    const btn = ctx.doc.getElementById('btn-wipe-all');
    assertTrue(!!btn && btn.textContent.includes('Wyczyść wszystkie dane'), 'karta „Wyczyść wszystkie dane wtyczki” z napisem z _locales');
    ctx.window.confirm = () => false;
    btn.click();
    await new Promise((r) => setTimeout(r, 20));
    assertTrue(!ctx.sentToRuntime.some((m) => m.type === 'ionscrape/wipe-all'), 'anulowane potwierdzenie → nic nie wysłano');
    let asked = '';
    ctx.window.confirm = (q) => ((asked = q), true);
    btn.click();
    await new Promise((r) => setTimeout(r, 40));
    assertTrue(/nie da się cofnąć/.test(asked), 'potwierdzenie ostrzega, że operacji nie da się cofnąć');
    assertTrue(ctx.sentToRuntime.some((m) => m.type === 'ionscrape/wipe-all'), 'po potwierdzeniu Ustawienia wysyłają WIPE_ALL do service workera');
  } finally {
    ctx.cleanup();
  }
};

/*
 * Prośba o ocenę w Chrome Web Store (v0.1.49) — na PRAWDZIWYCH plikach:
 * warunki pokazania (≥ 7 dni i ≥ 5 różnych dni), tylko po udanej akcji,
 * nigdy po błędzie, „✕”/„Zgłoś błąd” = 30 dni, „Oceń” (pasek i stopka) = na stałe.
 */
const fs = require('fs');
const path = require('path');
const { suite, assertEqual, assertTrue } = require('./helpers');
const { bootPopup } = require('./popup.test');

const DAY = 24 * 60 * 60 * 1000;
const KEY = 'ionscrape_rating';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ready = () => ({ firstUseAt: Date.now() - 8 * DAY, days: ['a', 'b', 'c', 'd', 'e'] });

async function boot(state) {
  const ctx = await bootPopup({ initialLocalStorage: state ? { [KEY]: state } : {} });
  const doc = ctx.window.document;
  return {
    ctx,
    doc,
    P: ctx.window.IonPopup,
    R: ctx.window.IonScrape.Rating,
    bar: doc.getElementById('ion-ratebar'),
    stored: () => ctx.mock.storage.local[KEY],
    click: (id) => doc.getElementById(id).dispatchEvent(new ctx.window.MouseEvent('click', { bubbles: true, cancelable: true })),
  };
}

module.exports = async function run() {
  suite('ocena — warunki, link i użycie');
  {
    const { ctx, R, bar, stored, doc, P } = await boot();
    const url = 'https://chromewebstore.google.com/detail/aempmmkbemkjaebhlckaeagcabnjdpaj/reviews';
    assertEqual(R.reviewUrl(), url, 'link do ocen z ID wtyczki');
    assertEqual(doc.getElementById('ion-rate').href, url, 'stały link „Oceń” w stopce');
    assertEqual(stored().days.length, 1, 'otwarcie panelu zapisuje dzień użycia');
    assertTrue(bar.hidden, 'nowy użytkownik nie widzi paska');
    const now = Date.now();
    assertTrue(!R.isEligible({ ...ready(), firstUseAt: now - 6 * DAY }, now), 'przed upływem 7 dni — nie');
    assertTrue(!R.isEligible({ ...ready(), days: ['a', 'b', 'c', 'd'] }, now), '4 dni użycia — nie');
    assertTrue(R.isEligible(ready(), now), '7 dni i 5 dni użycia — tak');
    for (let i = 1; i <= 9; i++) await P.noteAction(false, now + i * DAY);
    assertEqual(stored().days.length, 1, 'nieudane akcje nie liczą się jako użycie');
    for (let i = 1; i <= 9; i++) await R.recordUse(now + i * DAY);
    assertEqual(stored().days.length, 5, 'przechowujemy najwyżej 5 dni');
    ctx.cleanup();
  }

  suite('ocena — tylko po udanej akcji, nigdy po błędzie');
  {
    const { ctx, P, bar } = await boot(ready());
    const chrome = ctx.mock.api;
    const Ex = ctx.window.IonScrape.Export;
    const download = async (id) => {
      chrome.downloads.download = (opts, cb) => cb(id);
      ctx.window.URL.createObjectURL = () => 'blob:x';
      ctx.window.URL.revokeObjectURL = () => {};
      const realCreate = URL.createObjectURL;
      const realRevoke = URL.revokeObjectURL;
      URL.createObjectURL = () => 'blob:x';
      URL.revokeObjectURL = () => {};
      Ex.downloadBlob({}, 'x.csv');
      URL.createObjectURL = realCreate;
      URL.revokeObjectURL = realRevoke;
      await sleep(10);
    };
    assertTrue(bar.hidden, 'samo otwarcie panelu nie pokazuje paska');
    await download(undefined);
    assertTrue(bar.hidden, 'nieudany zapis pliku — bez paska');
    await download(1);
    assertTrue(!bar.hidden, 'udany eksport pokazuje pasek');
    P.toast('błąd', { tone: 'error' });
    assertTrue(bar.hidden, 'błąd chowa pasek');
    P.state.job = { status: 'blocked' };
    await P.noteAction(true);
    assertTrue(bar.hidden, 'po zablokowanym przebiegu eksport częściowy nie pokazuje paska');
    P.state.job = null;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async () => {} } } });
    await P.copyTextToClipboard('a');
    assertTrue(!bar.hidden, 'udane kopiowanie pokazuje pasek');
    assertTrue(!bar.closest('[role="dialog"]') && !bar.hasAttribute('aria-modal'), 'pasek nie jest oknem modalnym');
    assertEqual(bar.querySelectorAll('a, button').length, 3, 'trzy kontrolki: Oceń, Zgłoś błąd, ✕');
    ctx.cleanup();
  }

  for (const [id, label] of [['ion-ratebar-close', '✕'], ['ion-ratebar-bug', 'Zgłoś błąd']]) {
    suite(`ocena — „${label}” odkłada o 30 dni`);
    const { ctx, P, R, bar, stored, click } = await boot(ready());
    await P.noteAction(true);
    click(id);
    await sleep(10);
    assertTrue(bar.hidden, 'pasek znika');
    assertTrue(!R.isEligible(stored(), Date.now() + 29 * DAY), 'po 29 dniach nadal ukryty');
    assertTrue(R.isEligible(stored(), Date.now() + 31 * DAY), 'po 31 dniach wraca');
    ctx.cleanup();
  }

  for (const [id, label] of [['ion-ratebar-rate', 'Oceń w pasku'], ['ion-rate', 'Oceń w stopce']]) {
    suite(`ocena — „${label}” wyłącza pasek na stałe`);
    const { ctx, P, bar, stored, click } = await boot(ready());
    await P.noteAction(true);
    click(id);
    await sleep(10);
    assertEqual(stored().done, true, 'zapisane na stałe');
    await P.noteAction(true, Date.now() + 365 * DAY);
    assertTrue(bar.hidden, 'nie wraca nawet po roku');
    ctx.cleanup();
  }

  suite('ocena — bez nowych uprawnień i telemetrii');
  {
    const code = ['shared/rating.js', 'popup/modules/ratingBar.js'].map((f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')).join('\n');
    assertTrue(!/fetch\(|XMLHttpRequest|sendBeacon|storage\.sync/.test(code), 'brak sieci i storage.sync');
  }
};

/*
 * Lokalizacja PL/EN (v0.1.44) — testy na PRAWDZIWYCH plikach _locales,
 * manifest.json, shared/strings.js i kodzie produkcyjnym wtyczki:
 *  (a) spójność kluczy PL ↔ EN ↔ użycie w kodzie/HTML (brak braków i sierot),
 *  (b) manifest: __MSG_…__ rozwiązują się do istniejących kluczy,
 *  (c) render statycznego HTML panelu i Ustawień w obu językach,
 *  (d) brak polskich literałów w HTML/JS poza jawną listą wyjątków,
 *  (e) placeholdery: chrome.i18n (atrapa) i fallback dają ten sam wynik,
 * oraz polityka prywatności: każde uprawnienie z manifestu jest opisane.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { suite, assertEqual, assertTrue, check } = require('./helpers');
const { makeI18n, loadBundle } = require('./i18nMock');
const B = require('../scripts/i18n-build');
const SCAN = require('../scripts/i18n-scan');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// Klucze, których nazwy nie występują w kodzie jako literał, bo kod składa je
// dynamicznie (prefiks + wartość z danych). Każdy wpis to regex nazwy klucza
// z uzasadnieniem — test pilnuje też, by wpis do czegoś pasował.
const ORPHAN_EXCEPTIONS = JSON.parse(read('scripts/i18n-dynamic-keys.json'));

// Loader shared/strings.js: bez chrome (fallback) albo z atrapą chrome.i18n.
function loadStrings(lang) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'chrome-extension://test/popup/popup.html' });
  const w = dom.window;
  if (lang) w.chrome = { i18n: makeI18n(lang) };
  new Function('window', read('shared/strings.js'))(w);
  return { w, IS: w.IonScrape };
}

// Przykładowe argumenty dla podstawień: unikalne, łatwe do znalezienia.
const ARGS = ['«A1»', '«A2»', '«A3»', '«A4»', '«A5»', '«A6»', '«A7»', '«A8»', '«A9»'];

module.exports = async function run() {
  const pl = B.readMessages('pl');
  const en = B.readMessages('en');
  const plKeys = Object.keys(pl);
  const enKeys = Object.keys(en);

  suite('i18n — (a) spójność _locales PL ↔ EN');

  const onlyPl = plKeys.filter((k) => !Object.prototype.hasOwnProperty.call(en, k));
  const onlyEn = enKeys.filter((k) => !Object.prototype.hasOwnProperty.call(pl, k));
  assertTrue(plKeys.length > 1000, `PL ma ponad 1000 napisów (jest ${plKeys.length})`);
  check(onlyPl.length === 0, 'każdy klucz PL istnieje w EN', onlyPl.slice(0, 10).join(', '));
  check(onlyEn.length === 0, 'każdy klucz EN istnieje w PL', onlyEn.slice(0, 10).join(', '));

  const badKeys = plKeys.filter((k) => !/^[A-Za-z0-9_]+$/.test(k));
  check(badKeys.length === 0, 'klucze tylko [A-Za-z0-9_] (reguła Chrome)', badKeys.join(', '));
  const lower = new Map();
  const ciDup = [];
  for (const k of plKeys) {
    const l = k.toLowerCase();
    if (lower.has(l)) ciDup.push(`${lower.get(l)}/${k}`);
    lower.set(l, k);
  }
  check(ciDup.length === 0, 'brak kluczy różniących się tylko wielkością liter (Chrome ich nie rozróżnia)', ciDup.join(', '));

  // Ładowanie paczek jak w Chrome — niezdefiniowany placeholder = błąd.
  let bundlesOk = true;
  for (const l of B.LANGS) {
    try {
      loadBundle(l);
    } catch (e) {
      bundlesOk = false;
      check(false, `_locales/${l}: paczka ładuje się jak w Chrome`, e.message);
    }
  }
  if (bundlesOk) check(true, 'wszystkie paczki ładują się jak w Chrome (wszystkie $NAZWA$ zdefiniowane)');

  const phMismatch = [];
  const idxMismatch = [];
  const tooMany = [];
  const loneDollar = [];
  const empty = [];
  const unusedPh = [];
  for (const k of plKeys) {
    if (!en[k]) continue;
    const phP = JSON.stringify(Object.entries(pl[k].placeholders || {}).map(([n, d]) => [n.toLowerCase(), d.content]).sort());
    const phE = JSON.stringify(Object.entries(en[k].placeholders || {}).map(([n, d]) => [n.toLowerCase(), d.content]).sort());
    if (phP !== phE) phMismatch.push(k);
    let rp;
    let re;
    try {
      rp = B.resolveMessage(pl[k], k);
      re = B.resolveMessage(en[k], k);
    } catch {
      continue;
    }
    if (JSON.stringify(B.substitutionIndexes(rp)) !== JSON.stringify(B.substitutionIndexes(re))) idxMismatch.push(k);
    if (B.substitutionIndexes(rp).some((n) => n > 9)) tooMany.push(k);
    for (const [lang, r] of [['pl', rp], ['en', re]]) {
      if (/\$(?!\$|[1-9])/.test(r.replace(/\$\$/g, ''))) loneDollar.push(`${lang}:${k}`);
      if (!r.trim()) empty.push(`${lang}:${k}`);
    }
    for (const [lang, entry] of [['pl', pl[k]], ['en', en[k]]]) {
      for (const name of Object.keys(entry.placeholders || {})) {
        if (!new RegExp(`\\$${name}\\$`, 'i').test(entry.message)) unusedPh.push(`${lang}:${k}.${name}`);
      }
    }
  }
  check(phMismatch.length === 0, 'PL i EN mają identyczne placeholdery (nazwy i treść $n)', phMismatch.slice(0, 10).join(', '));
  check(idxMismatch.length === 0, 'PL i EN używają tych samych numerów podstawień', idxMismatch.slice(0, 10).join(', '));
  check(tooMany.length === 0, 'maks. 9 podstawień na napis (limit chrome.i18n)', tooMany.join(', '));
  check(loneDollar.length === 0, 'dosłowny „$” zapisany jako „$$” (inaczej Chrome go zgubi)', loneDollar.slice(0, 10).join(', '));
  check(empty.length === 0, 'brak pustych napisów (pusty = fallback na PL)', empty.slice(0, 10).join(', '));
  check(unusedPh.length === 0, 'każdy zdefiniowany placeholder jest użyty w napisie', unusedPh.slice(0, 10).join(', '));

  // EN nie może być kopią PL. Znaczniki funkcjonalne ({wartosc}, {nr},
  // __bledy, _waluta…) są usuwane przed sprawdzeniem — kod szuka ich dosłownie.
  const EN_KEEP = JSON.parse(read('scripts/i18n-allowlist.json')).enPolishOk || {};
  const enPolish = [];
  for (const k of enKeys) {
    if (Object.prototype.hasOwnProperty.call(EN_KEEP, k)) continue;
    const r = en[k].message
      .replace(/\{[^}]*\}/g, ' ')
      .replace(/__[a-z_]+|_waluta|\(plik\)|\[małpa\]/g, ' ');
    if (SCAN.looksPolish(r)) enPolish.push(k);
  }
  check(enPolish.length === 0, 'napisy EN są przetłumaczone (bez polskich słów i znaków poza wyjątkami)', enPolish.slice(0, 15).join(', '));
  const staleEnKeep = Object.keys(EN_KEEP).filter((k) => !en[k]);
  check(staleEnKeep.length === 0, 'wyjątki „polskie znaki w EN” dotyczą istniejących kluczy', staleEnKeep.join(', '));

  suite('i18n — (a) pozostałe języki zgodne z EN');

  for (const l of B.LANGS.filter((x) => x !== 'pl' && x !== 'en')) {
    const other = B.readMessages(l);
    const diff = [...enKeys.filter((k) => !other[k]), ...Object.keys(other).filter((k) => !en[k])];
    check(diff.length === 0, `${l}: te same klucze co EN`, diff.slice(0, 10).join(', '));
    const tokens = (s) => (s.match(/\$\$|\$[A-Za-z0-9_@]+\$|\{[^}]*\}|__[a-z_]+|<[^>]+>/g) || []).map((x) => x.toLowerCase()).sort().join(' ');
    const bad = enKeys.filter(
      (k) => other[k] && (!other[k].message.trim() || tokens(other[k].message) !== tokens(en[k].message) || JSON.stringify(other[k].placeholders) !== JSON.stringify(en[k].placeholders))
    );
    check(bad.length === 0, `${l}: napisy niepuste, placeholdery i znaczniki jak w EN`, bad.slice(0, 10).join(', '));
    assertEqual(other.uiLang.message, l.split('_')[0], `${l}: uiLang`);
  }

  suite('i18n — mapa fallback w shared/strings.js generowana z _locales/pl');

  assertTrue(B.isInSync(), 'shared/strings.js zsynchronizowany z _locales/pl/messages.json (node scripts/i18n-build.js)');
  const fb = loadStrings(null).IS;
  assertEqual(Object.keys(fb.STR).length, plKeys.length, 'mapa fallback ma wszystkie klucze PL');

  suite('i18n — użycie kluczy w kodzie i HTML');

  const prodFiles = SCAN.listProdFiles(['.js', '.html']);
  const used = new Map(); // klucz → plik
  const literals = new Set();
  for (const f of prodFiles) {
    const code = read(f);
    for (const k of SCAN.findKeyUsages(code)) if (!used.has(k)) used.set(k, f);
    if (f.endsWith('.js')) for (const tok of SCAN.tokenizeStrings(code)) literals.add(tok.value);
    else for (const m of code.matchAll(/data-str(?:-title|-placeholder|-aria|-rich)?="([A-Za-z0-9_]+)"/g)) literals.add(m[1]);
  }
  const manifestRaw = read('manifest.json');
  for (const m of manifestRaw.matchAll(/__MSG_([A-Za-z0-9_@]+)__/g)) {
    used.set(m[1], 'manifest.json');
    literals.add(m[1]);
  }
  const missing = [...used].filter(([k]) => !Object.prototype.hasOwnProperty.call(pl, k)).map(([k, f]) => `${k} (${f})`);
  assertTrue(used.size > 800, `kod i HTML odwołują się do kluczy (znaleziono ${used.size})`);
  check(missing.length === 0, 'każdy klucz użyty w t()/data-str*/__MSG_ istnieje w _locales', missing.slice(0, 15).join(', '));

  // Sieroty: klucz nie występuje nigdzie jako literał (ani w data-str) i nie
  // pasuje do znanej rodziny kluczy dynamicznych.
  const dyn = ORPHAN_EXCEPTIONS.map((e) => ({ ...e, re: new RegExp(e.match) }));
  const orphans = plKeys.filter((k) => !literals.has(k) && !dyn.some((e) => e.re.test(k)));
  check(orphans.length === 0, 'brak kluczy osieroconych (nieużywanych w kodzie)', orphans.slice(0, 20).join(', '));
  const deadDyn = dyn.filter((e) => !plKeys.some((k) => e.re.test(k) && !literals.has(k)));
  check(deadDyn.length === 0, 'każdy wyjątek „klucz dynamiczny” jest potrzebny', deadDyn.map((e) => e.match).join(', '));

  suite('i18n — (b) manifest przez __MSG_…__');

  const manifest = JSON.parse(manifestRaw);
  assertEqual(manifest.default_locale, 'en', 'default_locale = en (inne języki przeglądarki dostają angielski)');
  assertTrue(fs.existsSync(path.join(ROOT, '_locales', manifest.default_locale, 'messages.json')), 'katalog default_locale istnieje');
  assertEqual(manifest.name, '__MSG_extName__', 'name z _locales');
  assertEqual(manifest.description, '__MSG_extDescription__', 'description z _locales');
  assertEqual(manifest.action.default_title, '__MSG_extActionTitle__', 'action.default_title z _locales');
  for (const l of B.LANGS) {
    const i18n = makeI18n(l);
    const name = i18n.getMessage('extName');
    const desc = i18n.getMessage('extDescription');
    assertTrue(name && name.length <= 45, `[${l}] nazwa rozszerzenia niepusta i ≤ 45 znaków`);
    assertTrue(desc && desc.length <= 132, `[${l}] opis ≤ 132 znaki (limit Chrome) — ma ${desc.length}`);
    assertTrue(!!i18n.getMessage('extActionTitle'), `[${l}] tytuł ikony niepusty`);
  }
  assertTrue(!/web_accessible_resources/.test(manifestRaw), 'bez web_accessible_resources (napisy z chrome.i18n, nie z fetch)');
  assertTrue(!/content_scripts|"host_permissions"|unlimitedStorage|"tabs"|webRequest|debugger|webNavigation/.test(manifestRaw), 'manifest bez zakazanych uprawnień i content_scripts');

  suite('i18n — (e) placeholdery: chrome.i18n (atrapa) = fallback');

  const pli = loadStrings('pl').IS;
  const eni = loadStrings('en').IS;
  const diffs = [];
  for (const k of plKeys) {
    const a = fb.t(k, ...ARGS);
    const b = pli.t(k, ...ARGS);
    if (a !== b) diffs.push(k);
  }
  check(diffs.length === 0, 'dla KAŻDEGO klucza fallback daje to samo co chrome.i18n (PL)', diffs.slice(0, 10).join(', '));
  const lost = [];
  for (const k of plKeys) {
    const n = B.substitutionIndexes(B.resolveMessage(pl[k], k));
    const out = eni.t(k, ...ARGS);
    for (const i of n) if (!out.includes(ARGS[i - 1])) lost.push(`${k}:$${i}`);
  }
  check(lost.length === 0, 'EN: każde podstawienie trafia do napisu', lost.slice(0, 10).join(', '));
  assertEqual(pli.t('batchPreviewSummary', 5, 1, 2, 3), 'Poprawnych: 5 · odrzuconych: 1 · usuniętych duplikatów: 2 · domen: 3', 'PL: podstawienie liczb');
  assertTrue(/5/.test(eni.t('batchPreviewSummary', 5, 1, 2, 3)) && !/Poprawnych/.test(eni.t('batchPreviewSummary', 5, 1, 2, 3)), 'EN: ten sam klucz po angielsku z liczbami');
  assertTrue(pli.t('valPatternPlaceholder').endsWith('$') && !pli.t('valPatternPlaceholder').endsWith('$$'), '„$$” w messages.json daje pojedynczy „$” (chrome.i18n)');
  assertEqual(fb.t('valPatternPlaceholder'), pli.t('valPatternPlaceholder'), '„$$” — fallback tak samo');
  assertEqual(fb.t('nieMaTakiegoKlucza'), 'nieMaTakiegoKlucza', 'nieznany klucz → sam klucz');
  assertEqual(eni.t('mdStatusDone'), eni.t('mdStatusDone', undefined), 'brakujący argument = pusty (jak Chrome)');
  assertEqual(pli.uiLang(), 'pl', 'uiLang = pl');
  assertEqual(eni.uiLang(), 'en', 'uiLang = en');
  // Za dużo argumentów (Chrome rzuca) → fallback zamiast wyjątku.
  assertTrue(typeof eni.t('batchProgress', 1, 2, 3, 4, 5, 6, 7, 8, 9, 10) === 'string', '>9 argumentów nie wysypuje t()');

  suite('i18n — (c) statyczny HTML panelu i Ustawień w obu językach');

  for (const page of ['popup/popup.html', 'options/options.html']) {
    for (const l of B.LANGS) {
      const dom = new JSDOM(read(page), { url: `chrome-extension://test/${page}` });
      const w = dom.window;
      w.chrome = { i18n: makeI18n(l) };
      new Function('window', read('shared/strings.js'))(w);
      const d = w.document;
      // Szablony (<template>) klonujemy do dokumentu — tak robi panel.
      for (const tpl of [...d.querySelectorAll('template')]) d.body.appendChild(tpl.content.cloneNode(true));
      w.IonScrape.applyStrings(d);
      const els = [...d.querySelectorAll('[data-str]')];
      const bad = els.filter((el) => el.textContent !== makeI18n(l).getMessage(el.dataset.str) || !el.textContent);
      check(bad.length === 0, `[${l}] ${page}: ${els.length} elementów data-str wypełnionych napisami z _locales/${l}`, bad.slice(0, 5).map((e) => e.dataset.str).join(', '));
      assertEqual(d.documentElement.lang, l.split('_')[0], `[${l}] ${page}: <html lang>`);
      if (l === 'en') {
        // Po angielsku nie zostaje żaden polski tekst w widocznych węzłach i atrybutach.
        const texts = [];
        const walker = d.createTreeWalker(d.body, w.NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.parentElement && !['SCRIPT', 'STYLE'].includes(n.parentElement.tagName)) texts.push(n.nodeValue);
        for (const el of d.querySelectorAll('[title],[placeholder],[aria-label]')) texts.push(el.getAttribute('title') || '', el.getAttribute('placeholder') || '', el.getAttribute('aria-label') || '');
        texts.push(d.title);
        const keepValues = new Set(Object.keys(EN_KEEP).map((k) => makeI18n('en').getMessage(k).trim()));
        const polish = texts.filter((s) => !keepValues.has(s.trim())).map((s) => s.replace(/\{[^}]*\}/g, ' ').replace(/__[a-z_]+|_waluta|\(plik\)|\[małpa\]/g, ' ')).filter((s) => SCAN.looksPolish(s));
        check(polish.length === 0, `[en] ${page}: brak polskich napisów po przełączeniu na EN`, polish.slice(0, 5).map((s) => JSON.stringify(s.trim().slice(0, 60))).join(', '));
      }
    }
  }

  suite('i18n — (c) panel i Ustawienia uruchomione w jsdom: PL i EN');

  // Zbiera widoczne napisy (węzły tekstowe + title/placeholder/aria-label),
  // bez danych użytkownika z fikstur (nazwy przepisów, adresy).
  const visibleTexts = (doc) => {
    const out = [];
    const w = doc.defaultView;
    const walker = doc.createTreeWalker(doc.body, w.NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const p = n.parentElement;
      if (p && !['SCRIPT', 'STYLE', 'TEMPLATE', 'PRE', 'CODE'].includes(p.tagName) && !p.closest('pre, code, template')) out.push(n.nodeValue);
    }
    for (const el of doc.querySelectorAll('[title],[placeholder],[aria-label]')) out.push(el.getAttribute('title') || '', el.getAttribute('placeholder') || '', el.getAttribute('aria-label') || '');
    for (const el of doc.querySelectorAll('option')) out.push(el.textContent);
    return out.map((s) => s.trim()).filter(Boolean);
  };
  const keepEn = new Set(Object.keys(EN_KEEP).map((k) => makeI18n('en').getMessage(k).trim()));
  const polishIn = (texts, fixtureWords) =>
    texts
      .filter((s) => !keepEn.has(s))
      .map((s) => fixtureWords.reduce((acc, w) => acc.split(w).join(' '), s).replace(/\{[^}]*\}/g, ' ').replace(/__[a-z_]+|_waluta|\(plik\)|\[małpa\]/g, ' '))
      .filter((s) => SCAN.looksPolish(s));

  const { bootPopup } = require('./popup.test.js');
  for (const lang of B.LANGS) {
    // Bramka prywatności (pierwsze uruchomienie).
    const gate = await bootPopup({ lang, initialLocalStorage: { ionscrape_privacy_accepted: false } });
    const gd = gate.window.document;
    const gateText = (gd.querySelector('.ion-privacy-gate') || {}).textContent || '';
    assertTrue(gateText.includes(makeI18n(lang).getMessage('ppPrivTitle') || '¤'), `[${lang}] bramka prywatności z _locales/${lang}`);
    if (lang === 'en') {
      const bad = polishIn(visibleTexts(gd), []);
      check(bad.length === 0, '[en] bramka prywatności bez polskich napisów', bad.slice(0, 5).map((s) => JSON.stringify(s.slice(0, 60))).join(', '));
    }
    gate.cleanup();

    // Panel po akceptacji, na zatwierdzonej domenie — wszystkie karty w DOM.
    const ctx = await bootPopup({ lang });
    const d = ctx.window.document;
    assertEqual(d.documentElement.lang, lang.split('_')[0], `[${lang}] panel: <html lang>`);
    const texts = visibleTexts(d);
    assertTrue(texts.length > 300, `[${lang}] panel wyrenderował napisy (${texts.length})`);
    if (lang === 'en') {
      const bad = polishIn(texts, ['przyklad.test']);
      check(bad.length === 0, '[en] panel bez polskich napisów (statyczne i dynamiczne)', bad.slice(0, 8).map((s) => JSON.stringify(s.slice(0, 60))).join(', '));
    } else if (lang === 'pl') {
      assertTrue(texts.some((s) => s.includes(makeI18n('pl').getMessage('ppStep1Title') || '¤')) || texts.some((s) => SCAN.looksPolish(s)), '[pl] panel po polsku');
    }
    ctx.cleanup();
  }

  const { bootOptions } = require('./options.test.js');
  const now = Date.now();
  const fixture = {
    ionscrape_domains: { 'sklep.test': { origin: 'https://sklep.test/*', active: true, addedAt: now } },
    ionscrape_recipes: {
      'sklep.test': [
        {
          id: 'r1',
          name: 'Listing',
          startUrl: 'https://sklep.test/lista',
          list: { itemSelector: 'li', selectorType: 'css' },
          fields: [{ name: 'a', selector: 'b', selectorType: 'css' }],
          pagination: { enabled: true, mode: 'next-href' },
          schedule: { enabled: true, every: 2, unit: 'hours' },
        },
      ],
    },
    ionscrape_tasks_index: ['t1', 't2'],
    ionscrape_task_t1: { id: 't1', status: 'running', phase: 'list', source: 'schedule', recipeName: 'Listing', pagesDone: 2, rowCount: 40, createdAt: now, cursor: {}, detailCursor: {} },
    ionscrape_task_t2: { id: 't2', status: 'paused', phase: 'detail', source: 'manual', recipeName: 'Listing', pagesDone: 1, rowCount: 5, createdAt: now - 10, cursor: {}, detailCursor: { total: 5 } },
    ionscrape_history_index: [
      { id: 'h1', recipeId: 'r1', recipeName: 'Listing', url: 'https://sklep.test/lista', status: 'done', source: 'schedule', finishedAt: now, rowCount: 3000, storedRowCount: 2, truncated: true, storedBytes: 100, columns: ['a', '__zmiana'], diff: { hasBaseline: true, added: 2, changed: 1, removed: 4, unchanged: 0 } },
    ],
    ionscrape_history_rows_h1: [{ a: '1', __zmiana: 'nowy' }],
  };
  for (const lang of B.LANGS) {
    const ctx = await bootOptions(fixture, { lang });
    const d = ctx.doc;
    assertEqual(d.documentElement.lang, lang.split('_')[0], `[${lang}] Ustawienia: <html lang>`);
    assertTrue(d.querySelectorAll('.ion-task-row').length === 2 && !!d.querySelector('.ion-recipe-row'), `[${lang}] Ustawienia wyrenderowały zadania i przepisy`);
    if (lang === 'en') {
      // Kody diff (nowy/zmieniony) to dane w kolumnie __zmiana — pomijamy je.
      const bad = polishIn(visibleTexts(d), ['https://sklep.test/lista', 'sklep.test', 'Listing', 'nowy', 'zmieniony']);
      check(bad.length === 0, '[en] Ustawienia bez polskich napisów (statyczne i dynamiczne)', bad.slice(0, 8).map((s) => JSON.stringify(s.slice(0, 60))).join(', '));
    }
    ctx.cleanup();
  }

  suite('i18n — service worker i content script w EN (menu kontekstowe, nakładka)');

  {
    const { createFakeBrowser, loadServiceWorker, FAST_CONFIG } = require('./fakeBrowser');
    const browser = createFakeBrowser({ pages: { 'https://sklep.test/': '<ul><li>a</li></ul>' }, granted: ['https://sklep.test/*'], lang: 'en' });
    const sw = loadServiceWorker(browser, FAST_CONFIG);
    try {
      await browser.fireInstalled();
      const titles = [...browser.menus.items.values()].map((m) => m.title);
      const expected = ['menuShotPage', 'menuShotElement', 'menuPrintPage', 'menuPrintElement'].map((k) => makeI18n('en').getMessage(k));
      assertEqual(titles.join(' | '), expected.join(' | '), '[en] tytuły menu kontekstowego z _locales/en');
      assertTrue(titles.every((s) => !SCAN.looksPolish(s)), '[en] menu kontekstowe bez polskich napisów');
      // Content script na karcie: ten sam chrome.i18n (świat izolowany).
      const tabId = await browser.openTab('https://sklep.test/');
      const tab = browser.tabs.get(tabId);
      await browser.api.scripting.executeScript({ target: { tabId }, files: ['shared/messaging.js', 'shared/strings.js'] });
      const w = tab.dom.window;
      assertEqual(w.IonScrape.t('lyReveal'), makeI18n('en').getMessage('lyReveal'), '[en] content script: IonScrape.t korzysta z chrome.i18n karty');
      assertEqual(w.IonScrape.uiLang(), 'en', '[en] content script: uiLang = en');
    } finally {
      sw.cleanup();
    }
  }

  suite('i18n — (d) brak polskich literałów w kodzie poza listą wyjątków');

  const scan = SCAN.scanProd();
  const notAllowed = scan.filter((r) => !r.allowed);
  check(
    notAllowed.length === 0,
    `polskie literały w HTML/JS tylko z listy wyjątków scripts/i18n-allowlist.json (wyjątków: ${scan.length - notAllowed.length})`,
    notAllowed.slice(0, 8).map((r) => `${r.file}:${r.line} ${JSON.stringify(r.value.slice(0, 50))}`).join(' | ')
  );
  const allow = SCAN.loadAllowlist();
  const deadRules = (allow.literals || []).filter((rule) => !scan.some((r) => (rule.file === '*' || rule.file === r.file) && new RegExp(rule.match, 'u').test(r.value)));
  check(deadRules.length === 0, 'każdy wyjątek na liście do czegoś pasuje (brak martwych wpisów)', deadRules.map((r) => `${r.file}: ${r.match}`).slice(0, 5).join(' | '));
  const noReason = (allow.literals || []).filter((r) => !r.reason);
  check(noReason.length === 0, 'każdy wyjątek ma uzasadnienie', noReason.map((r) => r.match).join(', '));
  // Samokontrola detektora: wykrywa typowy wpisany na sztywno napis.
  assertTrue(SCAN.looksPolish('Zapisz przepis') && SCAN.looksPolish('Błąd połączenia') && !SCAN.looksPolish('Save recipe'), 'detektor polskich napisów działa');
  const toks = SCAN.tokenizeStrings("const a = 'Zapisz'; // 'komentarz'\nconst r = /ą'/g; const b = `x ${'y'} Usuń`;");
  assertTrue(toks.some((x) => x.value === 'Zapisz') && !toks.some((x) => x.value === 'komentarz') && toks.some((x) => x.value === ' Usuń'), 'tokenizer: literały tak, komentarze nie, regex nie psuje liczenia');

  suite('i18n — paczka ZIP zawiera _locales');

  const zipScript = read('scripts/build-zip.sh');
  assertTrue(/^\s*_locales\s*$/m.test(zipScript), 'scripts/build-zip.sh pakuje _locales/');

  suite('polityka prywatności — uprawnienia z manifestu opisane w PRIVACY');

  const perms = [...(manifest.permissions || []), ...(manifest.optional_permissions || [])];
  const hostPerms = [...(manifest.optional_host_permissions || []), ...(manifest.host_permissions || [])];
  for (const doc of ['PRIVACY.md', 'PRIVACY.en.md', 'README.md']) {
    const txt = read(doc);
    const undocumented = perms.filter((p) => !txt.includes(`\`${p}\``));
    check(undocumented.length === 0, `${doc}: opisuje każde uprawnienie z manifestu (${perms.length})`, undocumented.join(', '));
    const undocumentedHosts = hostPerms.filter((p) => !txt.includes(p));
    check(undocumentedHosts.length === 0, `${doc}: opisuje uprawnienia hostów (${hostPerms.join(', ')})`, undocumentedHosts.join(', '));
    assertTrue(/r\.jina\.ai/.test(txt) && /webhook/i.test(txt), `${doc}: opisuje wyjątki (r.jina.ai, webhook)`);
  }
  assertTrue(/Michael Slawinski/.test(read('PRIVACY.md')) && /ion301\.com/.test(read('PRIVACY.en.md')), 'PRIVACY: dane kontaktowe autora (publiczne, z README)');
};

/*
 * Testy jednostkowe czystej logiki współdzielonej (shared/*): wzorzec URL,
 * diff, harmonogram, historia (limity i retencja), ramki, schemat przepisu.
 * Ładuje realne pliki do minimalnego środowiska (bez DOM).
 */
const fs = require('fs');
const path = require('path');
const { suite, assertEqual, assertDeepEqual, assertTrue } = require('./helpers');
const { makeStorageArea } = require('./fakeBrowser');

const ROOT = path.join(__dirname, '..');

function loadShared(files, chromeMock) {
  const win = {};
  for (const file of files) {
    new Function('window', 'chrome', 'URL', 'TextEncoder', fs.readFileSync(path.join(ROOT, file), 'utf8'))(win, chromeMock, URL, TextEncoder);
  }
  return win.IonScrape;
}

module.exports = async function run() {
  // ------------------------------------------------------------------
  suite('urlPattern — wzorzec z licznikiem i wykrywanie pętli');
  {
    const IS = loadShared(['shared/strings.js', 'shared/urlPattern.js']);
    const U = IS.UrlPattern;
    assertEqual(U.buildPageUrl('https://a.test/l?page={n}&s=1', 7), 'https://a.test/l?page=7&s=1', 'podstawia numer strony');
    assertEqual(U.validatePattern('https://a.test/l'), 'Wzorzec musi zawierać znacznik {n} w miejscu numeru strony.', 'brak {n} → błąd');
    assertTrue(!!U.validatePattern('ftp://a.test/{n}'), 'protokół inny niż http(s) → błąd');
    assertEqual(U.validatePattern('https://a.test/p/{n}/'), null, 'poprawny wzorzec w ścieżce');
    assertDeepEqual(U.previewUrls({ pattern: 'https://a.test/?p={n}', from: 0, to: 20, step: 10 }, 5), ['https://a.test/?p=0', 'https://a.test/?p=10', 'https://a.test/?p=20'], 'od/do/krok (offsetowa paginacja)');
    assertDeepEqual(U.previewUrls({ pattern: 'https://a.test/?p={n}', from: 5, to: 3, step: -1 }, 5), ['https://a.test/?p=5', 'https://a.test/?p=4', 'https://a.test/?p=3'], 'krok ujemny (odliczanie w dół)');
    assertEqual(U.normalizeUrl('https://A.test/l/?b=2&a=1#x'), U.normalizeUrl('https://a.test/l?a=1&b=2'), 'normalizacja: host, kolejność parametrów, #, końcowy /');
    assertTrue(U.normalizeUrl('https://a.test/l?page=1') !== U.normalizeUrl('https://a.test/l?page=2'), 'różne strony mają różne adresy znormalizowane');
    assertEqual(U.suggestPattern('https://a.test/kat?strona=3&sort=x').pattern, 'https://a.test/kat?strona={n}&sort=x', 'podpowiedź z parametru ?strona=');
    assertEqual(U.suggestPattern('https://a.test/kat/page/4').pattern, 'https://a.test/kat/page/{n}', 'podpowiedź ze ścieżki /page/4');
    assertEqual(U.suggestPattern('https://a.test/kat/page/4').from, 4, 'podpowiedź zaczyna od bieżącego numeru');
    assertTrue(U.suggestPattern('https://a.test/kat').guessed, 'bez numeru w adresie: zgadnięty ?page= (oznaczony)');
  }

  // ------------------------------------------------------------------
  suite('diff — nowe / zmienione / usunięte po kluczu');
  {
    const D = loadShared(['shared/strings.js', 'shared/diff.js']).Diff;
    const prev = [
      { link: '/a', cena: '10' },
      { link: '/b', cena: '20' },
      { link: '/c', cena: '30' },
    ];
    const base = D.buildBaseline(prev, ['link'], 111);
    const now = [
      { link: '/a', cena: '10' },
      { link: '/b', cena: '21' },
      { link: '/d', cena: '40', __detailError: 'x' },
    ];
    const d = D.computeDiff(base, now, ['link']);
    assertEqual(`${d.added}/${d.changed}/${d.removed}/${d.unchanged}`, '1/1/1/1', 'liczniki diff');
    assertDeepEqual(d.removedKeys, ['/c'], 'lista usuniętych kluczy');
    assertEqual(d.rows.find((r) => r.link === '/c').__zmiana, 'usunięty', 'zaślepka usuniętego wiersza ma pola klucza');
    assertEqual(d.baselineAt, 111, 'znacznik czasu punktu odniesienia');
    assertEqual(D.rowHash({ a: 1, __x: 'techniczne' }), D.rowHash({ a: 1 }), 'pola techniczne (__) nie wpływają na skrót');
    const noBase = D.computeDiff(null, now, ['link']);
    assertEqual(noBase.hasBaseline, false, 'bez linii bazowej: brak porównania');
    assertEqual(noBase.added, 3, 'bez linii bazowej wszystko jest „nowe”');
    const otherKeys = D.computeDiff(base, now, ['cena']);
    assertEqual(otherKeys.hasBaseline, false, 'zmiana pól klucza unieważnia linię bazową (zamiast fałszywego diffu)');
  }

  // ------------------------------------------------------------------
  suite('schedule — odstępy, okno godzinowe, następne uruchomienie');
  {
    const Sc = loadShared(['shared/strings.js', 'shared/schedule.js']).Schedule;
    const at = (h, m = 0, day = 10) => new Date(2026, 5, day, h, m, 0, 0).getTime();
    assertEqual(Sc.computeNextRun({ enabled: false }, at(10)), null, 'wyłączony harmonogram nie ma terminu');
    assertEqual(Sc.computeNextRun({ enabled: true, every: 2, unit: 'hours' }, at(10)), at(12), 'pierwsze uruchomienie: teraz + odstęp');
    assertEqual(Sc.computeNextRun({ enabled: true, every: 2, unit: 'hours', lastRunAt: at(9) }, at(10)), at(11), 'kolejne: od ostatniego uruchomienia');
    assertEqual(Sc.intervalMs({ every: 1, unit: 'minutes' }), 5 * 60 * 1000, 'minimalny odstęp 5 minut');
    const win = { enabled: true, every: 1, unit: 'hours', windowStart: '08:00', windowEnd: '18:00' };
    assertEqual(Sc.computeNextRun(win, at(17, 30)), at(8, 0, 11), 'termin poza oknem → początek okna następnego dnia');
    assertEqual(Sc.computeNextRun(win, at(5)), at(8), 'termin przed oknem → początek okna tego dnia');
    const night = { enabled: true, every: 1, unit: 'hours', windowStart: '22:00', windowEnd: '06:00' };
    assertTrue(Sc.isInWindow(night, at(23)) && Sc.isInWindow(night, at(3)), 'okno przez północ: 23:00 i 3:00 w oknie');
    assertTrue(!Sc.isInWindow(night, at(12)), 'okno przez północ: 12:00 poza oknem');
    assertEqual(Sc.computeNextRun(night, at(11)), at(22), 'okno przez północ: następny start 22:00');
    assertEqual(Sc.normalize({ every: 'x', unit: 'lata', windowStart: '25:00' }).unit, 'hours', 'normalizacja odrzuca złe wartości');
    assertEqual(Sc.recipeIdFromAlarm(Sc.alarmName('r-1')), 'r-1', 'nazwa alarmu ↔ id przepisu');
    assertEqual(Sc.recipeIdFromAlarm('ionscrape-keepalive'), null, 'alarm keepalive nie jest alarmem harmonogramu');
    assertTrue(/Co 3 godz\..*08:00–18:00/.test(Sc.describe({ ...win, every: 3 })), 'czytelny opis po polsku');
  }

  // ------------------------------------------------------------------
  suite('history — limity chrome.storage.local i retencja');
  {
    const local = makeStorageArea({});
    const chromeMock = { storage: { local, session: makeStorageArea({}) } };
    const IS = loadShared(['shared/storage.js', 'shared/history.js'], chromeMock);
    const H = IS.History;
    await H.saveSettings({ maxRowsPerRun: 50, maxBytesPerRun: 20000, maxRuns: 3, maxAgeDays: 1 });
    const big = Array.from({ length: 200 }, (_, i) => ({ i, tekst: 'x'.repeat(300) }));
    const meta = await H.addRun({ recipeId: 'r', recipeName: 'R', url: 'https://a.test/', status: 'done', startedAt: 1, finishedAt: Date.now() }, big);
    assertEqual(meta.rowCount, 200, 'metadane: pełna liczba wierszy');
    assertTrue(meta.truncated, 'duży przebieg zapisany jako PRZYCIĘTA kopia');
    assertTrue(meta.storedRowCount <= 50, `limit wierszy na przebieg (zapisano ${meta.storedRowCount})`);
    assertTrue(meta.storedBytes <= 20000, `limit bajtów na przebieg (${meta.storedBytes} B)`);
    const run = await H.getRun(meta.id);
    assertEqual(run.rows.length, meta.storedRowCount, 'getRun zwraca zapisaną kopię');
    assertEqual(meta.schemaVersion, 2, 'rekord historii ma wersję schematu (v2: walidacja)');

    for (let k = 0; k < 4; k++) await H.addRun({ recipeId: 'r', status: 'done', finishedAt: Date.now() }, [{ k }]);
    assertEqual((await H.listRuns()).length, 3, 'retencja: maks. liczba przebiegów');
    const keys = Object.keys(local.data).filter((k) => k.startsWith(H.ROWS_PREFIX));
    assertEqual(keys.length, 3, 'usunięte przebiegi zwalniają też miejsce po wierszach');

    await H.addRun({ recipeId: 'stary', status: 'done', finishedAt: Date.now() - 3 * 24 * 3600 * 1000 }, [{ a: 1 }]);
    assertTrue(!(await H.listRuns()).some((r) => r.recipeId === 'stary'), 'retencja: przebiegi starsze niż N dni są usuwane');

    const all = await H.listRuns();
    await H.deleteRun(all[0].id);
    assertEqual((await H.listRuns()).length, 2, 'usuwanie pojedynczego przebiegu');
    await H.clearAll();
    assertEqual((await H.listRuns()).length, 0, 'czyszczenie całej historii');
    assertEqual(Object.keys(local.data).filter((k) => k.startsWith(H.ROWS_PREFIX)).length, 0, 'po wyczyszczeniu nie zostają osierocone wiersze');
    const s = await H.saveSettings({ maxRuns: 999999 });
    assertEqual(s.maxRuns, H.LIMITS.maxRuns[1], 'ustawienia retencji są ograniczane do bezpiecznych granic');
  }

  // ------------------------------------------------------------------
  suite('frames — opis ramki w przepisie i odnajdywanie frameId');
  {
    const F = loadShared(['shared/frames.js']).Frames;
    const frames = F.fromInjectionResults([
      { frameId: 0, result: { url: 'https://a.test/', isTop: true } },
      { frameId: 12, result: { url: 'https://b.test/widget?x=1', isTop: false, name: 'w' } },
      { frameId: 30, result: { url: 'https://c.test/inne', isTop: false, name: '' } },
      { frameId: 5, result: null }, // ramka bez dostępu
    ]);
    assertEqual(frames.length, 3, 'ramki bez wyniku (bez dostępu) są pomijane');
    const desc = F.descriptor(frames[1]);
    assertEqual(desc.key, 'https://b.test/widget', 'opis: origin + ścieżka (bez parametrów)');
    assertEqual(F.descriptor(frames[0]), null, 'ramka główna = brak opisu');
    const after = F.fromInjectionResults([
      { frameId: 0, result: { url: 'https://a.test/', isTop: true } },
      { frameId: 99, result: { url: 'https://b.test/widget?x=2', isTop: false, name: 'w' } },
    ]);
    assertEqual(F.pick(desc, after), 99, 'po przeładowaniu ramka odnajdywana mimo nowego frameId');
    assertEqual(F.pick(desc, [{ frameId: 0, url: 'https://a.test/' }]), null, 'brak ramki → null (zadanie zgłosi czytelny błąd)');
    assertEqual(F.pick(null, after), 0, 'brak opisu → ramka główna');
  }

  // ------------------------------------------------------------------
  suite('recipeSchema — migracja i postać uruchomieniowa');
  {
    const IS = loadShared(['shared/strings.js', 'shared/schedule.js', 'shared/recipeSchema.js']);
    const R = IS.RecipeSchema;
    const old = {
      id: 'x',
      list: { itemSelector: 'li', itemSelectorXPath: '//li', selectorType: 'xpath' },
      fields: [{ name: 'a', selector: 'b', selectorXPath: './/b', selectorType: 'css', attribute: 'text' }],
      pagination: { enabled: true, mode: 'click-next', selector: '.n', selectorType: 'css', maxPages: 5 },
    };
    const norm = R.normalize(JSON.parse(JSON.stringify(old)));
    assertEqual(norm.schemaVersion, 10, 'stary przepis dostaje aktualną schemaVersion (10)');
    assertEqual(norm.detail.concurrency, 1, 'uzupełnione domyślne ustawienia podstron');
    assertEqual(norm.pagination.urlPattern.from, 1, 'uzupełniony domyślny wzorzec URL');
    assertEqual(norm.schedule.enabled, false, 'uzupełniony (wyłączony) harmonogram');
    const run = R.toRunRecipe(old);
    assertEqual(run.list.itemSelector, '//li', 'lista w trybie XPath przekazuje selektor XPath (regresja: wcześniej szedł CSS)');
    assertEqual(run.fields[0].selector, 'b', 'pole: aktywny wariant selektora');
    assertEqual(run.pagination.selector, '.n', 'paginacja click-next: selektor przycisku');
    const inf = R.toRunRecipe({ ...old, pagination: { ...old.pagination, mode: 'infinite-scroll' } });
    assertEqual(inf.pagination.selector, null, 'infinite scroll nie przekazuje selektora');
    const clone = R.cloneForSave({ ...old, list: { ...old.list, snippetHtml: '<b>duże</b>' } });
    assertTrue(!('snippetHtml' in clone.list), 'zapis przepisu pomija podglądy HTML');
  }
};

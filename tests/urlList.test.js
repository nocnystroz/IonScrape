/*
 * „Wiele URL-i naraz” — czysta logika: parser listy (shared/urlList.js),
 * migracja schematu przepisu v2 → v3 (shared/recipeSchema.js), kolumna
 * techniczna __zrodlo w diff (shared/diff.js) i w eksporcie
 * (shared/export/columns.js).
 */
const fs = require('fs');
const path = require('path');
const { suite, assertEqual, assertDeepEqual, assertTrue } = require('./helpers');

const ROOT = path.join(__dirname, '..');

function loadShared(files) {
  const win = {};
  for (const file of files) {
    new Function('window', 'URL', 'TextEncoder', fs.readFileSync(path.join(ROOT, file), 'utf8'))(win, URL, TextEncoder);
  }
  return win.IonScrape;
}

const BASE_FILES = ['shared/strings.js', 'shared/permissions.js', 'shared/urlPattern.js', 'shared/urlList.js'];

module.exports = async function run() {
  // ------------------------------------------------------------------
  suite('urlList — parser listy: trim, puste linie, komentarze');
  {
    const UL = loadShared(BASE_FILES).UrlList;
    const text = [
      '   https://a.test/kat-1   ',
      '',
      '# komentarz — pomijany',
      '   # wcięty komentarz',
      '\t',
      'https://a.test/kat-2',
      'https://b.test/x?y=1',
    ].join('\r\n');
    const r = UL.parseList(text);
    assertDeepEqual(r.urls, ['https://a.test/kat-1', 'https://a.test/kat-2', 'https://b.test/x?y=1'], 'trim + tylko poprawne adresy, w kolejności');
    assertEqual(r.blank, 2, 'puste linie (także same białe znaki) policzone');
    assertEqual(r.comments, 2, 'komentarze # pominięte (także wcięte)');
    assertEqual(r.rejectedCount, 0, 'nic nie odrzucono');
    assertDeepEqual(r.origins.map((o) => `${o.origin}:${o.count}`), ['https://a.test/*:2', 'https://b.test/*:1'], 'unikalne domeny z liczbą adresów');
    assertEqual(UL.parseList('\uFEFFhttps://a.test/').urls[0], 'https://a.test/', 'BOM na początku pliku nie psuje pierwszego adresu');
  }

  suite('urlList — walidacja schematu i poprawności');
  {
    const UL = loadShared(BASE_FILES).UrlList;
    const r = UL.parseList(
      ['ftp://a.test/plik', 'javascript:alert(1)', 'file:///etc/passwd', 'example.com/strona', 'to nie url', 'https://user:haslo@a.test/', 'mailto:x@a.test', 'https://ok.test/'].join('\n')
    );
    assertDeepEqual(r.urls, ['https://ok.test/'], 'przechodzi wyłącznie http/https');
    assertEqual(r.rejectedCount, 7, 'pozostałe 7 odrzucone');
    const reasons = r.rejected.map((x) => `${x.line}:${x.reason}`);
    assertTrue(/ftp/.test(reasons[0]) && /tylko http\/https/.test(reasons[0]), `powód dla ftp: ${reasons[0]}`);
    assertTrue(/javascript/.test(reasons[1]), 'javascript: odrzucony z nazwą schematu');
    assertTrue(/file/.test(reasons[2]), 'file:// odrzucony');
    assertTrue(/dopisz https/.test(reasons[3]), `adres bez schematu ma podpowiedź („${reasons[3]}”)`);
    assertTrue(/spacje|poprawny/.test(reasons[4]), 'tekst, który nie jest adresem → czytelny powód');
    assertTrue(/login/.test(reasons[5]), 'adres z loginem/hasłem odrzucony');
    assertEqual(r.rejected[0].line, 1, 'raport podaje numer linii');
  }

  suite('urlList — normalizacja i deduplikacja (raport duplikatów)');
  {
    const UL = loadShared(BASE_FILES).UrlList;
    const r = UL.parseList(
      [
        'https://A.TEST/lista?b=2&a=1#sekcja',
        'https://a.test/lista?a=1&b=2', // ten sam po normalizacji (kolejność parametrów, host)
        'https://a.test:443/lista/?a=1&b=2', // domyślny port + końcowy /
        'https://a.test/inna',
        'https://a.test/inna',
      ].join('\n')
    );
    assertEqual(r.urls.length, 2, 'zostają 2 unikalne adresy');
    assertEqual(r.duplicates, 3, 'raport: usunięto 3 duplikaty');
    assertEqual(r.urls[0], 'https://a.test/lista?b=2&a=1', 'normalizacja: mała nazwa hosta, bez #fragmentu, pierwszy wpis zachowany');
    assertTrue(r.duplicateExamples.length === 3, 'przykłady duplikatów do podglądu');
  }

  suite('urlList — limit liczby adresów');
  {
    const UL = loadShared(BASE_FILES).UrlList;
    const lines = Array.from({ length: 12 }, (_, i) => `https://a.test/p${i}`);
    const r = UL.parseList(lines.join('\n'), { limit: 10 });
    assertEqual(r.urls.length, 10, 'przyjęto dokładnie limit (10)');
    assertEqual(r.overLimit, 2, 'nadmiarowe adresy policzone');
    assertTrue(r.rejected.some((x) => /ponad limit 10/.test(x.reason)), 'nadmiar odrzucony z powodem, nie ucięty po cichu');
    assertEqual(UL.parseList(lines.join('\n')).limit, 500, 'domyślny limit = 500');
    assertEqual(UL.parseList('', { limit: 999999 }).limit, 2000, 'limit przycinany do maks. 2000');
    assertEqual(UL.parseList('', { limit: 'abc' }).limit, 500, 'niepoprawny limit → domyślny');
    const dupOver = UL.parseList(['https://a.test/1', 'https://a.test/1', 'https://a.test/2'].join('\n'), { limit: 1 });
    assertEqual(dupOver.duplicates, 1, 'duplikat nie „zjada” limitu i jest liczony jako duplikat');
  }

  suite('urlList — plik CSV (pierwsza kolumna) i wklejanie z kolumnami');
  {
    const UL = loadShared(BASE_FILES).UrlList;
    const csv = ['url;nazwa', 'https://a.test/1;Pierwszy', '"https://a.test/2?x=1,2";"Drugi; z średnikiem"', 'https://a.test/3;'].join('\n');
    const r = UL.parseList(csv, { format: UL.formatForFile('lista.CSV') });
    assertEqual(UL.formatForFile('lista.CSV'), 'csv', 'rozszerzenie .csv → format CSV');
    assertEqual(UL.formatForFile('lista.txt'), 'auto', 'plik .txt → format linii');
    assertTrue(r.header, 'nagłówek „url” rozpoznany i pominięty');
    assertDeepEqual(r.urls, ['https://a.test/1', 'https://a.test/2?x=1,2', 'https://a.test/3'], 'pierwsza kolumna (separator ;, cudzysłowy RFC 4180)');
    const comma = UL.parseList('adres,opis\nhttps://b.test/a,Opis A\n', { format: 'csv' });
    assertDeepEqual(comma.urls, ['https://b.test/a'], 'CSV z przecinkiem: pierwsza kolumna');
    const pasted = UL.parseList('https://c.test/a\tkolumna 2\nhttps://c.test/b produkt\nhttps://c.test/q?a=1,2');
    assertDeepEqual(pasted.urls, ['https://c.test/a', 'https://c.test/b', 'https://c.test/q?a=1,2'], 'wklejone z Excela: pierwsza kolumna; przecinek w adresie zostaje');
  }

  suite('urlList — ustawienia partii');
  {
    const UL = loadShared(BASE_FILES).UrlList;
    const d = UL.normalizeSettings(null);
    assertDeepEqual(
      [d.concurrency, d.delayMs, d.maxRetries, d.limit, d.dedupeScope, d.includeSourceColumn],
      [1, 1500, 2, 500, 'global', true],
      'wartości domyślne (kolumna źródła domyślnie włączona)'
    );
    const c = UL.normalizeSettings({ concurrency: 99, delayMs: -5, maxRetries: '3', dedupeScope: 'x', includeSourceColumn: false });
    assertDeepEqual([c.concurrency, c.delayMs, c.maxRetries, c.dedupeScope, c.includeSourceColumn], [4, 0, 3, 'global', false], 'przycinanie do zakresów');
  }

  // ------------------------------------------------------------------
  suite('recipeSchema — migracja v2 → v3 (lista URL-i)');
  {
    const IS = loadShared([...BASE_FILES, 'shared/schedule.js', 'shared/recipeSchema.js']);
    const R = IS.RecipeSchema;
    assertEqual(R.SCHEMA_VERSION, 10, 'aktualna wersja schematu = 10 (v10: warstwa nad stroną)');
    const v2 = {
      schemaVersion: 2,
      id: 'r2',
      name: 'Stary',
      startUrl: 'https://a.test/lista',
      list: { itemSelector: 'li', selectorType: 'css' },
      fields: [{ name: 'a', selector: 'b', selectorType: 'css', attribute: 'text' }],
      schedule: { enabled: true, every: 3, unit: 'hours' },
    };
    const m = R.normalize(JSON.parse(JSON.stringify(v2)));
    assertEqual(m.schemaVersion, 10, 'v2 → v3 → v4 → v5 → v6 → v7 → v8 → v9 → v10');
    assertEqual(m.source, 'list', 'stary przepis po migracji to lista (source=list)');
    assertDeepEqual([m.urlList.enabled, m.urlList.urls.length, m.urlList.settings.limit], [false, 0, 500], 'stary przepis dostaje wyłączoną, pustą listę URL-i');
    assertEqual(m.schedule.every, 3, 'migracja nie rusza istniejących ustawień (harmonogram)');
    assertEqual(m.startUrl, 'https://a.test/lista', 'adres startowy zachowany');
    const v1 = R.normalize({ id: 'r1', fields: [] });
    assertEqual(v1.schemaVersion, 10, 'przepis bez schemaVersion (v1) → v10');
    assertTrue(!!v1.urlList, 'v1 też dostaje urlList');
    const dirty = R.normalize({
      schemaVersion: 3,
      urlList: { enabled: true, urls: ['https://a.test/1', 'ftp://zly', 'https://a.test/1', 42, 'https://b.test/'], settings: { concurrency: 9 } },
    });
    assertDeepEqual(dirty.urlList.urls, ['https://a.test/1', 'https://b.test/'], 'normalize() ponownie waliduje i deduplikuje zapisaną listę');
    assertEqual(dirty.urlList.settings.concurrency, 4, 'ustawienia partii przycięte');
    assertEqual(R.normalize({ urlList: { enabled: true, urls: [] } }).urlList.enabled, false, 'pusta lista nie może być „włączona”');
    const run = R.toRunRecipe(dirty);
    assertDeepEqual(run.urlList.urls, ['https://a.test/1', 'https://b.test/'], 'lista URL-i trafia do postaci uruchomieniowej (harmonogram)');
    const saved = R.cloneForSave(dirty);
    assertEqual(saved.urlList.urls.length, 2, 'lista zapisuje się z przepisem');
    // Idempotencja: normalize(normalize(x)) == normalize(x)
    assertEqual(JSON.stringify(R.normalize(JSON.parse(JSON.stringify(m)))), JSON.stringify(m), 'migracja jest idempotentna');
  }

  // ------------------------------------------------------------------
  suite('__zrodlo — kolumna techniczna pomijana przez diff');
  {
    const D = loadShared(['shared/diff.js']).Diff;
    const prev = [{ __zrodlo: 'https://a.test/1', link: '/x', cena: '10' }];
    const base = D.buildBaseline(prev, ['link']);
    const now = [{ __zrodlo: 'https://a.test/INNY', link: '/x', cena: '10' }];
    const d = D.computeDiff(base, now, ['link']);
    assertEqual(d.unchanged, 1, 'zmiana samego URL-a źródłowego NIE jest zmianą danych');
    assertEqual(D.rowHash(prev[0]), D.rowHash(now[0]), 'skrót wiersza ignoruje __zrodlo');
    const noKey = D.computeDiff(D.buildBaseline(prev, []), now, []);
    assertEqual(noKey.unchanged, 1, 'bez klucza: klucz wiersza też pomija __zrodlo');
    assertEqual(d.rows[0].__zrodlo, 'https://a.test/INNY', 'kolumna zostaje w wierszach wyniku (do eksportu)');
  }

  suite('eksport — „URL źródłowy” zamiast __zrodlo (przełącznik)');
  {
    const E = loadShared(['shared/strings.js', 'shared/export/columns.js']).Export;
    const rows = [
      { __zrodlo: 'https://a.test/1', tytul: 'A' },
      { __zrodlo: 'https://b.test/2', tytul: 'B', __zmiana: 'nowy' },
    ];
    const on = E.prepareRows(rows, { includeSource: true });
    assertDeepEqual(on.columns, ['URL źródłowy', 'tytul', '__zmiana'], 'kolumna z czytelną nazwą (pozostałe techniczne bez zmian)');
    assertEqual(on.rows[1]['URL źródłowy'], 'https://b.test/2', 'wartość przeniesiona do kolumny „URL źródłowy”');
    assertTrue(!('__zrodlo' in on.rows[0]), 'surowa nazwa __zrodlo nie trafia do eksportu');
    const off = E.prepareRows(rows, { includeSource: false });
    assertDeepEqual(off.columns, ['tytul', '__zmiana'], 'przełącznik wyłączony → kolumna pominięta');
    assertTrue(!('URL źródłowy' in off.rows[0]), 'wiersze bez kolumny źródła');
    const plain = [{ a: 1 }, { b: 2 }];
    const p = E.prepareRows(plain);
    assertTrue(p.rows === plain && p.columns.join() === 'a,b', 'zwykły przebieg (bez __zrodlo) bez zmian, kolumny ze wszystkich wierszy');
    const clash = E.prepareRows([{ __zrodlo: 'u', 'URL źródłowy': 'z danych' }]);
    assertDeepEqual(clash.columns, ['URL źródłowy', 'URL źródłowy (dane)'], 'pole użytkownika o tej samej nazwie nie jest nadpisywane');
  }
};

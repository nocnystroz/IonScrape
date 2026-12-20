/*
 * Testy v0.1.38 — czysta logika: typy pól i normalizacja (shared/fieldTypes.js),
 * pola obliczane (shared/computed.js), pobieranie obrazów
 * (shared/imageDownload.js), import/eksport przepisów (shared/recipeTransfer.js),
 * migracja schematu v4 → v5, diff a zmiana typu, XLSX z prawdziwymi typami
 * komórek (prawdziwa biblioteka SheetJS z lib/).
 */
const fs = require('fs');
const path = require('path');
const { suite, assertEqual, assertDeepEqual, assertTrue, check } = require('./helpers');

const ROOT = path.join(__dirname, '..');

const SHARED = [
  'shared/strings.js',
  'shared/storage.js',
  'shared/urlList.js',
  'shared/schedule.js',
  'shared/extractors.js',
  'shared/fieldTypes.js',
  'shared/computed.js',
  'shared/imageDownload.js',
  'shared/recipeSchema.js',
  'shared/recipeTransfer.js',
  'shared/diff.js',
];

function loadShared(files = SHARED, extra = {}) {
  const win = { ...extra };
  for (const file of files) {
    new Function('window', 'chrome', 'URL', 'TextEncoder', 'XLSX', 'Blob', fs.readFileSync(path.join(ROOT, file), 'utf8'))(
      win,
      extra.chrome,
      URL,
      TextEncoder,
      extra.XLSX,
      extra.Blob
    );
  }
  return win.IonScrape;
}

// Pliki wtyczki (bez bibliotek z lib/ i bez testów) — do testu regresji „brak eval”.
function pluginSources() {
  const out = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(path.join(ROOT, dir))) {
      const rel = path.join(dir, name);
      const st = fs.statSync(path.join(ROOT, rel));
      if (st.isDirectory()) walk(rel);
      else if (name.endsWith('.js')) out.push(rel);
    }
  };
  for (const d of ['shared', 'content', 'popup', 'options', 'background']) walk(d);
  return out;
}

module.exports = async function run() {
  const IS = loadShared();
  const FT = IS.FieldTypes;
  const CP = IS.Computed;

  // ------------------------------------------------------------------
  suite('fieldTypes — liczby PL/EN (separatory, wykrywanie lokalizacji)');
  {
    const n = (s, o) => FT.parseNumber(s, o);
    assertEqual(n('1 234,56').value, 1234.56, '„1 234,56” (PL, spacja tysięcy) → 1234.56');
    assertEqual(n('1\u00a0234,56').value, 1234.56, 'twarda spacja jako separator tysięcy');
    assertEqual(n('1,234.56').value, 1234.56, '„1,234.56” (EN) → 1234.56');
    assertEqual(n('1.234,56').value, 1234.56, '„1.234,56” (PL/DE) → 1234.56');
    assertEqual(n('12,5').value, 12.5, '„12,5” → 12.5');
    assertEqual(n('0,123').value, 0.123, '„0,123” (zero całości) → ułamek, nie tysiące');
    assertEqual(n('1.234').value, 1234, 'niejednoznaczne „1.234” (auto) → separator tysięcy');
    assertEqual(n('1.5', { locale: 'pl' }).value, 1.5, 'tryb PL: „1.5” bez grupy 3 cyfr → 1.5');
    assertEqual(n('1.234', { locale: 'en' }).value, 1.234, 'tryb EN: „1.234” → 1.234');
    assertEqual(n('1,234', { locale: 'pl' }).value, 1.234, 'tryb PL: „1,234” → 1.234');
    assertEqual(n('-12').value, -12, 'liczba ujemna');
    assertEqual(n('\u221212,5').value, -12.5, 'minus typograficzny (U+2212)');
    assertEqual(n('(12)').value, -12, 'zapis księgowy (12) → -12');
    assertEqual(n('12,-').value, 12, 'cena „12,-” → 12');
    assertEqual(n('Cena: 99,99 zł').value, 99.99, 'liczba wewnątrz tekstu');
    assertEqual(n('2 szt.').value, 2, '„2 szt.” → 2 (spacja bez grupy 3 cyfr kończy liczbę)');
    assertEqual(n("1'234'567.5").value, 1234567.5, 'apostrof jako separator tysięcy (CH)');
    assertEqual(n('abc').ok, false, 'tekst bez cyfr → błąd');
    assertEqual(n('').ok, false, 'pusta wartość → błąd');
    assertEqual(n('1.23.4').ok, false, '„1.23.4” — niepoprawne grupowanie → błąd');
    assertEqual(n('1,2,3', { locale: 'pl' }).ok, false, 'tryb PL: kilka przecinków → błąd');
    assertEqual(n(42).value, 42, 'liczba JS przechodzi bez zmian');
  }

  suite('fieldTypes — cena i waluta');
  {
    assertDeepEqual([FT.parsePrice('1 299,99 zł').value, FT.parsePrice('1 299,99 zł').currency], [1299.99, 'PLN'], 'zł → PLN');
    assertEqual(FT.parsePrice('PLN 10').currency, 'PLN', 'kod PLN');
    assertEqual(FT.parsePrice('12,50 €').currency, 'EUR', '€ → EUR');
    assertEqual(FT.parsePrice('EUR 1.234,50').value, 1234.5, 'EUR z formatem europejskim');
    assertDeepEqual([FT.parsePrice('$1,234.50').value, FT.parsePrice('$1,234.50').currency], [1234.5, 'USD'], '$ → USD');
    assertEqual(FT.parsePrice('£ 9.99').currency, 'GBP', '£ → GBP');
    assertEqual(FT.parsePrice('99', { defaultCurrency: 'pln' }).currency, 'PLN', 'domyślna waluta, gdy brak w tekście');
    assertEqual(FT.parsePrice('cena do uzgodnienia').ok, false, 'cena bez liczby → błąd');
    const col = FT.applyType('1 299,99 zł', { name: 'cena', type: 'price', typeOptions: { currencyMode: 'column' } });
    assertDeepEqual([col.value, col.extras], [1299.99, { cena_waluta: 'PLN' }], 'tryb „osobna kolumna”: liczba + cena_waluta');
    const suf = FT.applyType('1 299,99 zł', { name: 'cena', type: 'price', typeOptions: { currencyMode: 'suffix' } });
    assertEqual(suf.value, '1299.99 PLN', 'tryb „sufiks”: liczba z kodem waluty');
    const none = FT.applyType('1 299,99 zł', { name: 'cena', type: 'price', typeOptions: { currencyMode: 'none' } });
    assertDeepEqual([none.value, none.extras], [1299.99, null], 'tryb „pomiń walutę”');
  }

  suite('fieldTypes — daty PL/EN/ISO, względne, strefy');
  {
    const now = Date.UTC(2024, 2, 10, 12, 0, 0); // 2024-03-10 12:00 UTC
    const d = (s, o = {}) => FT.parseDate(s, { timezone: 'utc', now, ...o });
    assertEqual(d('2024-03-05').value, '2024-03-05', 'ISO data');
    assertEqual(d('05.03.2024').value, '2024-03-05', 'dd.mm.rrrr');
    assertEqual(d('5/3/24').value, '2024-03-05', 'd/m/rr (rok dwucyfrowy)');
    assertEqual(d('03/05/2024', { order: 'mdy' }).value, '2024-03-05', 'mm/dd/rrrr (US) przy jawnym wyborze');
    assertEqual(d('2024/03/05').value, '2024-03-05', 'rrrr/mm/dd');
    assertEqual(d('5 marca 2024').value, '2024-03-05', 'nazwa miesiąca PL (dopełniacz)');
    assertEqual(d('środa, 5 marca 2024 r.').value, '2024-03-05', 'dzień tygodnia + „r.”');
    assertEqual(d('12 października 2023').value, '2023-10-12', 'październik z „ź”');
    assertEqual(d('1 lip 2024').value, '2024-07-01', 'skrót PL „lip”');
    assertEqual(d('March 5, 2024').value, '2024-03-05', 'EN: Month d, yyyy');
    assertEqual(d('5 Mar 2024').value, '2024-03-05', 'EN: d Mon yyyy');
    assertEqual(d('2024-03-05T14:30:00Z').value, '2024-03-05T14:30:00Z', 'ISO z Z');
    assertEqual(d('2024-03-05T14:30:00+02:00').value, '2024-03-05T12:30:00Z', 'ISO z przesunięciem → UTC');
    assertEqual(d('2024-03-05 14:30', { timezone: 'none' }).value, '2024-03-05T14:30:00', 'strefa „brak” — czas ścienny');
    assertEqual(d('05.03.2024 14:30', { timezone: '+02:00' }).value, '2024-03-05T14:30:00+02:00', 'stała strefa użytkownika');
    assertEqual(d('2024-03-05T14:30:00Z', { timezone: '+01:00' }).value, '2024-03-05T15:30:00+01:00', 'konwersja do stałej strefy');
    assertEqual(d('March 5, 2024 2:30 pm', { timezone: 'none' }).value, '2024-03-05T14:30:00', 'godzina 12h (pm)');
    assertTrue(/^2024-03-05T14:30:00[+-]\d{2}:\d{2}$/.test(FT.parseDate('2024-03-05 14:30', { timezone: 'local' }).value), 'strefa lokalna: jawne przesunięcie w wyniku');
    assertEqual(d('wczoraj', { relative: true, timezone: 'utc' }).value.length, 10, '„wczoraj” → data');
    const localNow = new Date(2024, 2, 10, 12, 0, 0).getTime();
    assertEqual(FT.parseDate('wczoraj', { relative: true, now: localNow }).value, '2024-03-09', '„wczoraj” względem „teraz”');
    assertEqual(FT.parseDate('2 dni temu', { relative: true, now: localNow }).value, '2024-03-08', '„2 dni temu”');
    assertEqual(FT.parseDate('3 days ago', { relative: true, now: localNow }).value, '2024-03-07', '„3 days ago”');
    assertEqual(FT.parseDate('godzinę temu', { relative: true, now: localNow, timezone: 'none' }).value, '2024-03-10T11:00:00', '„godzinę temu” → data z czasem');
    assertEqual(FT.parseDate('wczoraj', { now: localNow }).ok, false, 'daty względne wyłączone domyślnie');
    assertEqual(d('31.02.2024').ok, false, '31 lutego → błąd');
    assertEqual(d('29.02.2023').ok, false, '29 lutego w roku nieprzestępnym → błąd');
    assertEqual(d('29.02.2024').value, '2024-02-29', '29 lutego w roku przestępnym');
    assertEqual(d('13.13.2024').ok, false, 'miesiąc 13 → błąd');
    assertEqual(d('05.03.2024 25:00').ok, false, 'godzina 25 → błąd');
    assertEqual(d('jutro wieczorem').ok, false, 'nierozpoznany tekst → błąd');
  }

  suite('fieldTypes — procent, boolean, URL, e-mail, telefon, wyliczenie, obraz');
  {
    assertEqual(FT.parsePercent('12,5%').value, 12.5, 'procent „12,5%”');
    assertEqual(FT.parsePercent('12,5 %', { asFraction: true }).value, 0.125, 'procent jako ułamek');
    assertEqual(FT.parsePercent('-5%').value, -5, 'procent ujemny');
    assertEqual(FT.parsePercent('dużo').ok, false, 'procent bez liczby → błąd');
    assertEqual(FT.parseBoolean('Tak').value, true, '„Tak” → true');
    assertEqual(FT.parseBoolean('NIE').value, false, '„NIE” → false');
    assertEqual(FT.parseBoolean('true').value, true, '„true” → true');
    assertEqual(FT.parseBoolean('Dostępny').value, true, '„Dostępny” → true');
    assertEqual(FT.parseBoolean('Niedostępny').value, false, '„Niedostępny” → false (najdłuższe dopasowanie)');
    assertEqual(FT.parseBoolean('Produkt niedostępny w sklepie').value, false, 'dopasowanie po słowie w zdaniu');
    assertEqual(FT.parseBoolean('w magazynie').value, true, '„w magazynie” → true');
    assertEqual(FT.parseBoolean('może').ok, false, 'nierozpoznana wartość → błąd');
    assertEqual(FT.parseBoolean('jest', { trueValues: 'jest, ok', falseValues: 'brak' }).value, true, 'konfigurowalne mapowanie (tak)');
    assertEqual(FT.parseBoolean('tak', { trueValues: 'jest', falseValues: 'brak' }).ok, false, 'własne mapowanie zastępuje domyślne');
    assertEqual(FT.parseUrl('/p/1', { baseUrl: 'https://a.test/x/y' }).value, 'https://a.test/p/1', 'URL względny → absolutny');
    assertEqual(FT.parseUrl('javascript:alert(1)').ok, false, 'URL javascript: odrzucony');
    assertEqual(FT.parseEmail('mailto:Jan.Kowalski@Example.COM').value, 'jan.kowalski@example.com', 'e-mail znormalizowany');
    assertEqual(FT.parseEmail('jan(at)example').ok, false, 'niepoprawny e-mail → błąd');
    assertEqual(FT.parsePhone('600 100 200').value, '+48600100200', 'telefon PL → E.164 (normalizePhone z extractors.js)');
    assertEqual(FT.parsePhone('tel:+44 20 7946 0958').value, '+442079460958', 'telefon międzynarodowy');
    assertEqual(FT.parsePhone('12').ok, false, 'za krótki telefon → błąd');
    const map = 'in_stock=dostępny\nout_of_stock=brak';
    assertEqual(FT.parseEnum('IN_STOCK', { map }).value, 'dostępny', 'wyliczenie: mapowanie bez względu na wielkość liter');
    assertEqual(FT.parseEnum('preorder', { map }).ok, false, 'wyliczenie: wartość spoza listy → błąd');
    assertEqual(FT.parseEnum('preorder', { map, unmatched: 'keep' }).value, 'preorder', 'wyliczenie: „zostaw bez zmian”');
    assertEqual(FT.parseImage('/img/a.jpg', { baseUrl: 'https://a.test/' }).value, 'https://a.test/img/a.jpg', 'obraz: adres absolutny');
    assertEqual(FT.parseImage('data:image/png;base64,AAAA').ok, false, 'obraz data: → pominięty (dane nie trafiają do wierszy)');
  }

  suite('fieldTypes — kolejność czyszczenie → typ, __bledy, „zostaw surowy tekst”');
  {
    // Bez czyszczenia HTML liczba z „<b>1 234</b>,50 zł” byłaby obcięta do 1.
    const f = { name: 'cena', type: 'number', transform: { stripHtml: true, findReplace: { find: ' ,', replace: ',', isRegex: false }, trim: true } };
    assertEqual(FT.processValue('<b>1 234</b>,50 zł', f).value, 1234.5, 'najpierw czyszczenie (HTML, znajdź/zamień), potem typ');
    const f2 = { name: 'cena', type: 'number', transform: { findReplace: { find: 'od ', replace: '', isRegex: false } } };
    assertEqual(FT.processValue('od 1.234,00', f2).value, 1234, 'znajdź/zamień przed parsowaniem liczby');
    const row = {};
    FT.setFieldValue(row, { name: 'cena', type: 'number' }, FT.processValue('brak ceny', { name: 'cena', type: 'number' }));
    assertDeepEqual([row.cena, typeof row.__bledy], ['', 'string'], 'błąd typu → pusta komórka + __bledy');
    assertTrue(row.__bledy.startsWith('cena: '), '__bledy wskazuje nazwę pola');
    const raw = FT.processValue('brak ceny', { name: 'cena', type: 'number', onError: 'raw' });
    assertDeepEqual([raw.value, !!raw.error], ['brak ceny', true], '„zostaw surowy tekst” — wartość + błąd');
    assertEqual(FT.processValue('', { name: 'x', type: 'number' }).error, null, 'pusta wartość nie jest błędem');
    assertEqual(FT.processValue(null, { name: 'x', type: 'date' }).value, null, 'brak elementu (null) zostaje null');
    assertEqual(FT.processValue('  Alfa ', { name: 'x' }).value, '  Alfa ', 'typ „tekst” bez czyszczenia — wartość bez zmian (kompatybilność)');
    const r2 = { __bledy: 'a: x' };
    FT.addError(r2, 'b', 'y');
    FT.addError(r2, 'b', 'y');
    assertEqual(r2.__bledy, 'a: x | b: y', '__bledy: kolejne błędy dopisywane bez duplikatów');
    const merged = FT.mergeDetailInto({ a: 1, __bledy: 'a: x' }, { b: 2, __bledy: 'b: y', ['__proto__']: { polluted: 1 } });
    assertDeepEqual([merged.a, merged.b, merged.__bledy], [1, 2, 'a: x | b: y'], 'scalenie z podstroną łączy __bledy');
    assertTrue(({}).polluted === undefined, 'scalenie nie zanieczyszcza prototypu');
    const unsafe = {};
    FT.setFieldValue(unsafe, { name: '__proto__' }, { value: { polluted: 1 }, error: null });
    assertTrue(({}).polluted === undefined && !Object.prototype.hasOwnProperty.call(unsafe, 'polluted'), 'pole o nazwie __proto__ nie jest zapisywane');
  }

  // ------------------------------------------------------------------
  suite('computed — operacje (szablon, łączenie, działania, coalesce, regex, podciąg, wielkość liter, stała, kontekst)');
  {
    const row = { imie: 'Jan', nazwisko: 'Kowalski', miasto: '', cena: 100, ilosc: '3', opis: 'Zestaw 12 szt. / 5 kg', url: 'https://a.test/p' };
    const ev = (compute, ctx) => CP.evaluate(compute, row, ctx);
    assertEqual(ev({ op: 'template', template: '{imie} {nazwisko} ({miasto})' }).value, 'Jan Kowalski ()', 'szablon z placeholderami');
    assertEqual(ev({ op: 'join', fields: ['imie', 'miasto', 'nazwisko'], separator: ', ', skipEmpty: true }).value, 'Jan, Kowalski', 'łączenie z pominięciem pustych');
    assertEqual(ev({ op: 'join', fields: ['imie', 'miasto'], separator: '|', skipEmpty: false }).value, 'Jan|', 'łączenie bez pomijania pustych');
    assertEqual(ev({ op: 'math', operator: '*', a: 'cena', b: 'ilosc' }).value, 300, 'mnożenie pól (tekst „3” → liczba)');
    assertEqual(ev({ op: 'math', operator: '/', a: 'cena', b: '3', decimals: 2 }).value, 33.33, 'dzielenie z zaokrągleniem');
    assertEqual(ev({ op: 'math', operator: '-', a: 'cena', b: '0,5' }).value, 99.5, 'literał z przecinkiem dziesiętnym');
    assertEqual(ev({ op: 'math', operator: '/', a: 'cena', b: '0' }).error, 'dzielenie przez zero', 'dzielenie przez zero → błąd');
    assertEqual(ev({ op: 'math', operator: '+', a: 'imie', b: '1' }).error, 'pole „imie” nie jest liczbą', 'działanie na tekście → błąd');
    assertEqual(ev({ op: 'math', operator: 'round', a: '2.345', decimals: 1 }).value, 2.3, 'zaokrąglenie');
    assertEqual(ev({ op: 'coalesce', fields: ['miasto', 'nieMa', 'nazwisko'] }).value, 'Kowalski', 'coalesce: pierwsze niepuste');
    assertEqual(ev({ op: 'regex', source: 'opis', pattern: '(\\d+) szt', group: 1 }).value, '12', 'regex z grupą');
    assertEqual(ev({ op: 'regex', source: 'opis', pattern: 'brak' }).value, '', 'regex bez dopasowania → pusto');
    assertEqual(ev({ op: 'regex', source: 'opis', pattern: '(' }).error, 'niepoprawne wyrażenie regularne', 'niepoprawny regex → błąd');
    assertEqual(ev({ op: 'substring', source: 'nazwisko', start: 0, length: 3 }).value, 'Kow', 'podciąg');
    assertEqual(ev({ op: 'substring', source: 'nazwisko', start: -3 }).value, 'ski', 'podciąg od końca');
    assertEqual(ev({ op: 'case', source: 'nazwisko', mode: 'upper' }).value, 'KOWALSKI', 'wielkie litery');
    assertEqual(CP.evaluate({ op: 'case', source: 'x', mode: 'title' }, { x: 'jan nowak-łódź' }).value, 'Jan Nowak-Łódź', 'każde słowo wielką (z polskimi znakami)');
    assertEqual(ev({ op: 'const', value: 'PL' }).value, 'PL', 'stała wartość');
    assertEqual(ev({ op: 'context', what: 'pageUrl' }, { pageUrl: 'https://a.test/l?p=2' }).value, 'https://a.test/l?p=2', 'URL strony');
    assertEqual(ev({ op: 'context', what: 'sourceUrl' }, { sourceUrl: 'https://a.test/start' }).value, 'https://a.test/start', 'URL źródłowy');
    assertEqual(ev({ op: 'context', what: 'rowNumber' }, { rowNumber: 7 }).value, 7, 'numer wiersza');
    assertEqual(ev({ op: 'context', what: 'pageNumber' }, { pageNumber: 3 }).value, 3, 'numer strony');
    assertTrue(/^\d{4}-\d{2}-\d{2}$/.test(ev({ op: 'context', what: 'today' }, { now: Date.UTC(2024, 0, 15, 12) }).value), 'bieżąca data (ISO)');
    const copy = CP.applyRow({ cena_txt: '1 234,50 zł' }, [{ name: 'cena', kind: 'computed', compute: { op: 'copy', source: 'cena_txt' }, type: 'price', typeOptions: { currencyMode: 'column' } }]);
    assertDeepEqual([copy.cena, copy.cena_waluta], [1234.5, 'PLN'], 'kopia pola z typem (cena + kolumna waluty)');
    const tr = CP.applyRow({ a: ' X-1 ' }, [{ name: 'b', kind: 'computed', compute: { op: 'copy', source: 'a' }, transform: { trim: true, findReplace: { find: '-', replace: '/', isRegex: false } } }]);
    assertEqual(tr.b, 'X/1', 'kopia pola z czyszczeniem (znajdź/zamień, przytnij)');
    assertEqual(CP.evaluate({ op: 'copy', source: '__proto__' }, {}).value, '', 'odczyt __proto__ zablokowany');
  }

  suite('computed — kolejność topologiczna, cykle, limity');
  {
    const fields = [
      { name: 'c', kind: 'computed', compute: { op: 'template', template: '{b}!' } },
      { name: 'b', kind: 'computed', compute: { op: 'template', template: '{a}-{a}' } },
      { name: 'a', kind: 'selector' },
    ];
    const row = CP.applyRow({ a: 'x' }, fields);
    assertEqual(row.c, 'x-x!', 'pola zależne liczone w kolejności topologicznej (niezależnie od kolejności na liście)');
    const cyc = [
      { name: 'p', kind: 'computed', compute: { op: 'copy', source: 'q' } },
      { name: 'q', kind: 'computed', compute: { op: 'template', template: '{p}' } },
      { name: 'r', kind: 'computed', compute: { op: 'copy', source: 'p' } },
      { name: 's', kind: 'computed', compute: { op: 'const', value: 'ok' } },
    ];
    const plan = CP.order(cyc);
    assertDeepEqual([...plan.cyclic].sort(), ['p', 'q', 'r'], 'wykrycie cyklu (i pól zależnych od cyklu)');
    const r = CP.applyRow({}, cyc);
    assertDeepEqual([r.p, r.q, r.r, r.s], ['', '', '', 'ok'], 'pola w cyklu puste, reszta liczona');
    assertTrue(/p: cykliczna zależność/.test(r.__bledy), 'cykl zgłoszony w __bledy');
    const self = CP.applyRow({}, [{ name: 'x', kind: 'computed', compute: { op: 'template', template: '{x}' } }]);
    assertTrue(/x: cykliczna/.test(self.__bledy || ''), 'odwołanie do samego siebie = cykl');
    assertEqual(CP.normalizeCompute({ op: 'template', template: 'a'.repeat(5000) }).template.length, CP.LIMITS.template, 'limit długości szablonu');
    assertEqual(CP.normalizeCompute({ op: 'regex', pattern: 'a'.repeat(500) }).pattern.length, CP.LIMITS.pattern, 'limit długości wyrażenia regularnego');
    assertEqual(CP.normalizeCompute({ op: 'eval', code: 'x' }).op, 'template', 'nieznana operacja → bezpieczny szablon');
    // Ponowne liczenie (np. po podstronach) usuwa nieaktualny błąd.
    const twice = { cena: '' };
    const f2 = [{ name: 'brutto', kind: 'computed', compute: { op: 'math', operator: '*', a: 'cena', b: '1.23', decimals: 2 } }];
    CP.applyRow(twice, f2);
    assertTrue(/brutto:/.test(twice.__bledy || ''), 'brak danych → błąd przy pierwszym liczeniu');
    twice.cena = '100';
    CP.applyRow(twice, f2);
    assertDeepEqual([twice.brutto, twice.__bledy], [123, undefined], 'ponowne liczenie usuwa nieaktualny błąd');
    assertDeepEqual(CP.volatileFields([...f2, { name: 'nr', kind: 'computed', compute: { op: 'context', what: 'rowNumber' } }, { name: 'id', kind: 'computed', compute: { op: 'template', template: '{nr}-{brutto}' } }]).sort(), ['id', 'nr'], 'pola zmienne (także pośrednio)');
    const warns = CP.validate([{ name: 'w', kind: 'computed', compute: { op: 'copy', source: 'nieistnieje' } }]);
    assertTrue(warns.some((w) => /nieznane pola/.test(w.message)), 'ostrzeżenie o nieznanym polu');
  }

  suite('bezpieczeństwo — kod wtyczki nie używa eval / new Function (regresja)');
  {
    const offenders = [];
    for (const rel of pluginSources()) {
      const code = fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
      if (/\beval\s*\(/.test(code) || /new\s+Function\s*\(/.test(code)) offenders.push(rel);
    }
    check(offenders.length === 0, 'żaden plik shared/content/popup/options/background nie zawiera eval( ani new Function(', offenders.join(', '));
    assertTrue(pluginSources().includes(path.join('shared', 'computed.js')), 'test obejmuje shared/computed.js');
  }

  // ------------------------------------------------------------------
  suite('diff — wartości znormalizowane, sygnatura typów, pola zmienne');
  {
    const D = IS.Diff;
    const RS = IS.RecipeSchema;
    const recipe = (type) => RS.normalize({ fields: [{ name: 'cena', selector: '.c', type }, { name: 'id', selector: '.i' }], list: { itemSelector: 'li' } });
    const sigText = FT.signature(recipe('text'));
    const sigNum = FT.signature(recipe('number'));
    assertEqual(sigText, '', 'przepis bez typów: pusta sygnatura (zgodna ze starymi liniami bazowymi)');
    assertTrue(sigNum && sigNum !== sigText, 'zmiana typu zmienia sygnaturę');
    assertEqual(FT.signature(recipe('number')), sigNum, 'sygnatura deterministyczna');
    const rows = [{ id: '1', cena: 1234.5 }];
    const base = D.buildBaseline(rows, ['id'], 1, { signature: sigNum });
    assertEqual(D.computeDiff(base, [{ id: '1', cena: 1234.5 }], ['id'], { signature: sigNum }).unchanged, 1, 'ta sama wartość znormalizowana → bez zmian');
    const reset = D.computeDiff(base, rows, ['id'], { signature: sigText });
    assertDeepEqual([reset.hasBaseline, reset.baselineReset, reset.added], [false, true, 1], 'inna sygnatura → linia bazowa unieważniona');
    assertTrue(/unieważniony/.test(D.summarize(reset)), 'komunikat o unieważnieniu linii bazowej');
    const legacy = D.buildBaseline(rows, ['id'], 1);
    delete legacy.signature;
    assertEqual(D.computeDiff(legacy, rows, ['id']).hasBaseline, true, 'stara linia bazowa (bez sygnatury) działa dla przepisu bez typów');
    const vb = D.buildBaseline([{ a: 'x', nr: 1 }], [], 1, { ignore: ['nr'] });
    assertEqual(D.computeDiff(vb, [{ a: 'x', nr: 5 }], [], { ignore: ['nr'] }).unchanged, 1, 'pola zmienne (numer wiersza) pomijane w diff');
    assertEqual(D.computeDiff(D.buildBaseline([{ a: 'x' }], [], 1), [{ a: 'x', __bledy: 'b: y' }], []).unchanged, 1, '__bledy pomijane w diff');
  }

  // ------------------------------------------------------------------
  suite('recipeSchema — migracja v4 → v5 i postać uruchomieniowa');
  {
    const RS = IS.RecipeSchema;
    assertEqual(RS.SCHEMA_VERSION, 10, 'aktualny schemat = 10 (v0.1.43: klasyfikacja i warstwa; v9: automatyzacja; v8: webhook; v7: dane strukturalne, endpoint)');
    const v4 = {
      schemaVersion: 4,
      name: 'Stary',
      list: { itemSelector: 'li', selectorType: 'css' },
      fields: [{ name: 'tytul', selector: '.t', selectorType: 'css', attribute: 'text', transform: { trim: true } }],
      detail: { enabled: true, linkFieldName: 'tytul', fields: [{ name: 'opis', selector: '.o', kind: 'computed' }] },
      source: 'list',
      table: null,
    };
    const m = RS.normalize(JSON.parse(JSON.stringify(v4)));
    assertEqual(m.schemaVersion, 10, 'v4 → v10');
    assertDeepEqual([m.fields[0].type, m.fields[0].kind, m.fields[0].onError], ['text', 'selector', 'empty'], 'stare pole: typ tekst, selektor (bez zmian zachowania)');
    assertEqual(m.fields[0].transform.trim, true, 'migracja zachowuje czyszczenie');
    assertEqual(m.detail.fields[0].kind, 'selector', 'pola z podstron nie mogą być obliczane');
    assertTrue(!!m.images && m.images.auto === false, 'v5: konfiguracja obrazów (domyślnie bez automatycznego pobierania)');
    const v1 = RS.normalize({ fields: [{ name: 'a', selector: '.a' }], list: { itemSelector: 'li' } });
    assertEqual(v1.schemaVersion, 10, 'v1 → v10 (wszystkie kroki migracji)');
    const withTypes = RS.normalize({
      list: { itemSelector: 'li' },
      fields: [
        { name: 'cena', selector: '.c', type: 'price', typeOptions: { currencyMode: 'none', locale: 'pl' } },
        { name: 'label', selector: '', relative: { mode: 'afterLabel', label: 'Cena:' } },
        { name: 'razem', kind: 'computed', compute: { op: 'math', operator: '*', a: 'cena', b: '2' }, type: 'number' },
      ],
      images: { auto: true, fields: ['zdj'], maxFiles: 99999 },
    });
    const run = RS.toRunRecipe(withTypes);
    assertDeepEqual([run.fields[0].type, run.fields[0].typeOptions.currencyMode], ['price', 'none'], 'toRunRecipe: typ i opcje pola');
    assertEqual(run.fields[1].relative.mode, 'afterLabel', 'toRunRecipe: selektor względny');
    assertDeepEqual([run.fields[2].kind, run.fields[2].selector, run.fields[2].compute.op], ['computed', null, 'math'], 'toRunRecipe: pole obliczane bez selektora');
    assertDeepEqual([run.images.auto, run.images.fields, run.images.maxFiles], [true, ['zdj'], 5000], 'toRunRecipe: obrazy (z limitem)');
    assertTrue(!!run.fieldsSignature, 'toRunRecipe: sygnatura pól dla diff');
    assertTrue(RS.isRunnable({ list: { itemSelector: 'li' }, fields: [{ name: 'x', kind: 'computed', compute: { op: 'const', value: '1' } }] }), 'przepis z samym polem obliczanym jest uruchamialny');
  }

  // ------------------------------------------------------------------
  suite('imageDownload — plan: nazwy, katalog, deduplikacja, pominięcia, limity');
  {
    const ID = IS.ImageDownload;
    const rows = [
      { tytul: 'Żółta Łódź', img: 'https://cdn.test/a/photo.JPEG?w=1#x' },
      { tytul: 'Druga', img: 'https://cdn.test/a/photo.JPEG?w=1' },
      { tytul: 'Trzecia', img: 'data:image/png;base64,AAAA' },
      { tytul: 'Czwarta', img: '' },
      { tytul: 'Piąta', img: 'ftp://x.test/a.png' },
      { tytul: 'Szósta', img: 'https://cdn.test/b.webp https://cdn.test/c' },
    ];
    const p = ID.plan(rows, { filenamePattern: '{nr}-{slug:tytul}.{rozszerzenie}', folder: 'IonScrape/{przepis}-{data}' }, { recipeName: 'Mój przepis', now: new Date(2024, 2, 5, 9, 7).getTime(), columns: ['img'] });
    assertEqual(p.folder, 'IonScrape/moj-przepis-2024-03-05_0907', 'katalog z nazwy przepisu i daty (slug ASCII)');
    assertEqual(p.items[0].filename, 'IonScrape/moj-przepis-2024-03-05_0907/001-zolta-lodz.jpg', 'nazwa z wzorca: numer, slug pola, rozszerzenie (jpeg→jpg)');
    assertEqual(p.items.length, 3, 'deduplikacja po URL (bez #) + dwa adresy w jednej komórce');
    assertEqual(p.duplicates, 1, 'duplikat policzony');
    assertEqual(p.refs.filter((r) => r.rowIndex === 1)[0].filename, p.items[0].filename, 'duplikat wskazuje ten sam plik');
    assertDeepEqual(p.skipped.map((s) => s.reason), ['obraz osadzony (data:)', 'nieobsługiwany adres'], 'pominięte: data: i nie-http(s); puste ignorowane');
    assertEqual(p.items[2].filename.endsWith('006-szosta.jpg'), true, 'brak rozszerzenia w adresie → .jpg; kolizja nazw nie występuje');
    const same = ID.plan([{ a: 'https://x.test/1.png', b: 'https://x.test/2.png' }], { filenamePattern: 'obraz.{rozszerzenie}' }, { columns: ['a', 'b'] });
    assertEqual(same.items[1].filename.endsWith('obraz-2.png'), true, 'kolizja nazw → sufiks -2');
    const lim = ID.plan(Array.from({ length: 10 }, (_, i) => ({ u: `https://x.test/${i}.png` })), { maxFiles: 3 }, { columns: ['u'] });
    assertDeepEqual([lim.items.length, lim.skipped.length], [3, 7], 'limit liczby plików');
    assertEqual(ID.buildFolder('../../etc/{przepis}', { recipeName: 'x' }), 'etc/x', 'katalog bez „..” (ścieżka względna)');
    assertEqual(ID.fillPattern('{nazwa}<>:"|?*.{rozszerzenie}', { row: {}, rowNumber: 1, totalRows: 1, counter: 1, column: 'c', url: 'https://x.test/a.png' }).includes('<'), false, 'znaki zabronione w nazwie pliku usuwane');
  }

  suite('imageDownload — kolejka: współbieżność, błędy per plik, raport, kolumna z nazwą pliku');
  {
    const ID = IS.ImageDownload;
    const rows = Array.from({ length: 6 }, (_, i) => ({ img: `https://cdn.test/${i}.png` }));
    const p = ID.plan(rows, {}, { columns: ['img'] });
    let active = 0;
    let maxActive = 0;
    const calls = [];
    const res = await ID.run(p, {
      concurrency: 2,
      delayMs: 1,
      download: async (url, filename) => {
        active++;
        maxActive = Math.max(maxActive, active);
        calls.push(filename);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        if (url.includes('/3.')) return { ok: false, error: 'HTTP 403 (hotlink)' };
        if (url.includes('/4.')) throw new Error('sieć');
        return { ok: true, bytes: 100 };
      },
    });
    assertEqual(maxActive, 2, 'limit współbieżności respektowany');
    assertDeepEqual([res.ok.length, res.failed.length], [4, 2], 'raport: pobrane i nieudane');
    assertTrue(res.failed.some((f) => f.error === 'sieć'), 'wyjątek jednego pliku nie przerywa kolejki');
    assertTrue(/pobrane: 4, nieudane: 2/.test(ID.summarize(res)), 'podsumowanie raportu');
    const withCols = ID.withFileColumns(rows, p, res);
    assertTrue(withCols[0]['img (plik)'].endsWith('.png') && withCols[3]['img (plik)'] === '', 'kolumna z lokalną nazwą pliku (pusta dla nieudanych)');
    assertTrue(rows[0]['img (plik)'] === undefined, 'oryginalne wiersze bez zmian');
    let stop = false;
    const stopped = await ID.run(p, { concurrency: 1, delayMs: 0, shouldStop: () => stop, download: async () => ((stop = true), { ok: true }) });
    assertDeepEqual([stopped.ok.length, stopped.stopped], [1, true], 'przerwanie kolejki');
  }

  suite('imageDownload — chromeDownloader na atrapie chrome.downloads (complete/interrupted/rozmiar/odrzucenie)');
  {
    const ID = IS.ImageDownload;
    const listeners = [];
    const cancelled = [];
    let nextId = 1;
    const fake = {
      runtime: { lastError: null },
      downloads: {
        onChanged: { addListener: (fn) => listeners.push(fn), removeListener: (fn) => listeners.splice(listeners.indexOf(fn), 1) },
        cancel: (id, cb) => {
          cancelled.push(id);
          cb && cb();
        },
        download: (opts, cb) => {
          if (opts.url.includes('bad')) {
            fake.runtime.lastError = { message: 'Invalid URL' };
            cb(undefined);
            fake.runtime.lastError = null;
            return;
          }
          const id = nextId++;
          cb(id);
          setTimeout(() => {
            const fire = (d) => [...listeners].forEach((fn) => fn({ id, ...d }));
            if (opts.url.includes('big')) fire({ totalBytes: { current: 50 * 1024 * 1024 } });
            else if (opts.url.includes('403')) fire({ state: { current: 'interrupted' }, error: { current: 'SERVER_FORBIDDEN' } });
            else fire({ state: { current: 'complete' }, fileSize: { current: 1234 } });
          }, 2);
        },
      },
    };
    const dl = ID.chromeDownloader(fake, { maxBytes: 10 * 1024 * 1024, timeoutMs: 1000 });
    const okRes = await dl('https://x.test/a.png', 'IonScrape/a.png');
    assertDeepEqual([okRes.ok, okRes.bytes], [true, 1234], 'complete → pobrany');
    assertEqual((await dl('https://x.test/403.png', 'f')).error, 'SERVER_FORBIDDEN', 'interrupted → nieudany z powodem (np. ochrona hotlink)');
    const big = await dl('https://x.test/big.png', 'f');
    assertDeepEqual([big.ok, cancelled.length], [false, 1], 'za duży plik (totalBytes) → anulowany');
    assertEqual((await dl('https://x.test/bad', 'f')).error, 'Invalid URL', 'odrzucenie przez Chrome (lastError)');
    assertEqual(listeners.length, 0, 'listenery onChanged sprzątane po każdym pliku');
  }

  // ------------------------------------------------------------------
  suite('recipeTransfer — eksport (obwoluta, bez danych przebiegów)');
  {
    const RT = IS.RecipeTransfer;
    const RS = IS.RecipeSchema;
    const recipe = RS.normalize({
      id: 'r1',
      name: 'Produkty',
      startUrl: 'https://sklep.test/lista',
      list: { itemSelector: 'li', snippetHtml: '<li>duży podgląd</li>' },
      fields: [{ name: 'cena', selector: '.c', type: 'price', snippetHtml: '<b>x</b>' }],
      schedule: { enabled: true, every: 2, unit: 'hours', lastRunAt: 123, nextRunAt: 456 },
    });
    const out = RT.buildExport([{ hostname: 'sklep.test', recipe }], { now: Date.UTC(2024, 0, 1) });
    assertDeepEqual([out.format, out.schemaVersion, out.exportedAt], ['ionscrape-recipes', 10, '2024-01-01T00:00:00.000Z'], 'obwoluta: format, wersja schematu, data');
    const text = JSON.stringify(out);
    assertTrue(!/snippetHtml|nextRunAt|lastRunAt|"rows"|ionscrape_history|baseline/.test(text), 'eksport bez podglądów HTML, stanu harmonogramu, wierszy i historii');
    assertEqual(out.recipes[0].hostname, 'sklep.test', 'przepis z nazwą domeny');
    assertEqual(recipe.list.snippetHtml, '<li>duży podgląd</li>', 'eksport nie modyfikuje przepisu w pamięci');
  }

  suite('recipeTransfer — import: round-trip, migracja, zły format, zbyt nowa wersja, sanityzacja');
  {
    const RT = IS.RecipeTransfer;
    const RS = IS.RecipeSchema;
    const recipe = RS.normalize({
      id: 'r1',
      name: 'Produkty',
      startUrl: 'https://sklep.test/lista',
      list: { itemSelector: 'li.p' },
      fields: [
        { name: 'cena', selector: '.c', type: 'price', typeOptions: { currencyMode: 'column' } },
        { name: 'razem', kind: 'computed', compute: { op: 'math', operator: '*', a: 'cena', b: '2' } },
      ],
      schedule: { enabled: true, every: 1, unit: 'days', nextRunAt: 999 },
    });
    const file = JSON.stringify(RT.buildExport([{ hostname: 'sklep.test', recipe }]));
    const parsed = RT.parseImport(file, { existing: {} });
    assertEqual(parsed.ok, true, 'round-trip: własny eksport się importuje');
    const imp = parsed.items[0].recipe;
    assertDeepEqual([imp.name, imp.fields[0].type, imp.fields[1].compute.op, imp.list.itemSelector], ['Produkty', 'price', 'math', 'li.p'], 'round-trip zachowuje pola, typy i pola obliczane');
    assertDeepEqual([imp.schedule.enabled, imp.schedule.nextRunAt, imp.schedule.lastRunAt], [false, null, null], 'harmonogram wyłączony i wyzerowany');
    assertEqual(imp.schedule.every, 1, 'konfiguracja harmonogramu (odstęp) zachowana — do ponownego włączenia');

    const v3 = JSON.stringify({ format: 'ionscrape-recipes', schemaVersion: 3, recipes: [{ hostname: 'a.test', recipe: { schemaVersion: 3, name: 'Stary', list: { itemSelector: 'li' }, fields: [{ name: 't', selector: '.t' }] } }] });
    const mig = RT.parseImport(v3);
    assertDeepEqual([mig.ok, mig.items[0].recipe.schemaVersion, mig.items[0].recipe.source, mig.items[0].recipe.fields[0].type], [true, 10, 'list', 'text'], 'import starszej wersji (v3) → migracja do v10');

    assertTrue(/Nieznany format/.test(RT.parseImport(JSON.stringify({ format: 'inny', recipes: [] })).error), 'nieznany format → jasny komunikat');
    assertTrue(/nie jest poprawny plik JSON/.test(RT.parseImport('{nie json').error), 'zły JSON → komunikat');
    assertTrue(/nowszej wersji IonScrape \(schemat v11/.test(RT.parseImport(JSON.stringify({ format: 'ionscrape-recipes', schemaVersion: 11, recipes: [{}] })).error), 'zbyt nowa wersja schematu → odrzucenie z komunikatem');
    const newerEntry = RT.parseImport(JSON.stringify({ format: 'ionscrape-recipes', schemaVersion: 5, recipes: [{ hostname: 'a.test', recipe: { schemaVersion: 11, name: 'x' } }] }));
    assertTrue(newerEntry.items.length === 0 && /nowszego schematu/.test(newerEntry.rejected[0].reason), 'pojedynczy przepis z nowszego schematu odrzucony');
    assertTrue(/za duży/.test(RT.parseImport('x'.repeat(100), { maxBytes: 10 }).error), 'limit rozmiaru pliku');
    assertTrue(/Za dużo przepisów/.test(RT.parseImport(JSON.stringify({ format: 'ionscrape-recipes', schemaVersion: 5, recipes: Array(5).fill({}) }), { maxRecipes: 3 }).error), 'limit liczby przepisów');

    const evil = `{"format":"ionscrape-recipes","schemaVersion":5,"__proto__":{"polluted":"tak"},"recipes":[{"hostname":"Zly.Test","recipe":{"name":"<img src=x onerror=alert(1)>","__proto__":{"polluted":"tak"},"constructor":{"prototype":{"polluted":"tak"}},"startUrl":"javascript:alert(1)","onload":"alert(1)","list":{"itemSelector":"li","evil":"x"},"fields":[{"name":"__proto__","selector":"a","attribute":"onclick=alert(1)","type":"exec","compute":{"op":"eval","code":"alert(1)"}},{"name":"__bledy","selector":"b"}],"urlList":{"enabled":true,"urls":["https://ok.test/a","javascript:alert(1)","file:///etc/passwd"]},"pagination":{"enabled":true,"mode":"url-pattern","urlPattern":{"pattern":"javascript:x{n}"}}}},{"hostname":"../etc","recipe":{"name":"x"}}]}`;
    const ev = RT.parseImport(evil);
    assertTrue(({}).polluted === undefined && Object.prototype.polluted === undefined, 'prototype pollution: brak skażenia Object.prototype');
    const er = ev.items[0].recipe;
    assertEqual(ev.items[0].hostname, 'zly.test', 'nazwa domeny znormalizowana (małe litery)');
    assertTrue(ev.rejected.some((r) => /domeny/.test(r.reason)), 'niepoprawna domena („../etc”) odrzucona');
    assertEqual(er.startUrl, null, 'startUrl javascript: odrzucony (tylko http/https)');
    assertTrue(!('onload' in er) && !('evil' in er.list), 'nieoczekiwane pola pominięte');
    assertTrue(!Object.prototype.hasOwnProperty.call(er, '__proto__') && Object.getPrototypeOf(er) === Object.prototype, 'przepis bez własnego __proto__');
    assertDeepEqual(er.fields.map((f) => f.name), ['proto__', 'bledy'], 'nazwy pól __proto__/__bledy zamienione na bezpieczne (bez prefiksu „__”)');
    assertDeepEqual([er.fields[0].attribute, er.fields[0].type, er.fields[0].kind], ['text', 'text', 'selector'], 'atrybut/typ spoza białej listy → wartości bezpieczne');
    assertDeepEqual(er.urlList.urls, ['https://ok.test/a'], 'lista URL-i tylko http/https');
    assertEqual(er.pagination.urlPattern.pattern, '', 'wzorzec paginacji z javascript: wyczyszczony');
    assertEqual(er.name, '<img src=x onerror=alert(1)>', 'nazwa zostaje TEKSTEM (UI escapuje przy wyświetlaniu)');
  }

  suite('recipeTransfer — konflikty nazw/domen i decyzje (nadpisz / zachowaj oba / pomiń)');
  {
    const RT = IS.RecipeTransfer;
    const RS = IS.RecipeSchema;
    const existing = {
      'sklep.test': [RS.normalize({ id: 'r1', name: 'Produkty', list: { itemSelector: 'li' }, fields: [{ name: 'a', selector: '.a' }], createdAt: 5 })],
      'inny.test': [RS.normalize({ id: 'r9', name: 'Inny', list: { itemSelector: 'li' }, fields: [{ name: 'a', selector: '.a' }] })],
    };
    const mk = (id, name, host = 'sklep.test') => ({ hostname: host, recipe: { id, name, list: { itemSelector: 'li.nowy' }, fields: [{ name: 'b', selector: '.b' }] } });
    const file = JSON.stringify(RT.buildExport([mk('r1', 'Zmieniony'), mk('rX', 'produkty'), mk('rY', 'Nowy'), mk('r9', 'Kopia id z innej domeny')]));
    const parsed = RT.parseImport(file, { existing });
    assertDeepEqual(parsed.items.map((i) => (i.conflict ? i.conflict.type : null)), ['id', 'name', null, null], 'konflikt po id i po nazwie (bez względu na wielkość liter) w tej samej domenie');
    const def = RT.applyImport(existing, parsed, {});
    assertDeepEqual([def.imported.length, def.skipped], [2, 2], 'domyślnie: konflikty pomijane, nowe importowane');
    assertEqual(def.all['sklep.test'].find((r) => r.name === 'Nowy').id, 'rY', 'nowy przepis dodany z własnym (wolnym) id');
    const r9copy = def.all['sklep.test'].find((r) => r.name === 'Kopia id z innej domeny');
    assertTrue(r9copy && r9copy.id !== 'r9', 'id zajęte w innej domenie → nowe id (historia/diff nie mieszają się)');
    const res = RT.applyImport(existing, parsed, { 0: 'overwrite', 1: 'keepBoth', 2: 'skip', 3: 'skip' });
    const list = res.all['sklep.test'];
    const over = list.find((r) => r.id === 'r1');
    assertDeepEqual([over.name, over.list.itemSelector, over.createdAt], ['Zmieniony', 'li.nowy', 5], 'nadpisz: to samo id, nowa konfiguracja, zachowana data utworzenia');
    assertEqual(res.imported[0].replacedId, 'r1', 'nadpisanie zgłasza zastąpione id (wyczyszczenie linii bazowej)');
    assertTrue(list.some((r) => r.name === 'produkty (import)'), 'zachowaj oba: nowa nazwa „(import)”');
    assertEqual(list.length, 2, 'pomiń: nic nie dodano');
    assertEqual(existing['sklep.test'][0].name, 'Produkty', 'applyImport nie mutuje wejścia');
    assertTrue(res.all['sklep.test'].every((r) => r.schedule.enabled === false), 'zaimportowane przepisy mają wyłączony harmonogram');
  }

  // ------------------------------------------------------------------
  suite('eksport XLSX — prawdziwe typy komórek (number/date/boolean)');
  {
    const XLSX = require(path.join(ROOT, 'lib/xlsx.full.min.js'));
    const downloads = [];
    const win = loadShared(['shared/strings.js', 'shared/fieldTypes.js', 'shared/export/download.js', 'shared/export/xlsx.js'], {
      XLSX,
      Blob: class {
        constructor(parts) {
          this.parts = parts;
        }
      },
    });
    const E = win.Export;
    E.downloadBlob = (blob, name) => downloads.push({ blob, name });
    const recipe = {
      fields: [
        { name: 'cena', type: 'price', typeOptions: { currencyMode: 'column' } },
        { name: 'data', type: 'date' },
        { name: 'ok', type: 'boolean' },
        { name: 'nazwa' },
      ],
    };
    const types = win.FieldTypes.columnTypes(recipe);
    assertDeepEqual(types, { cena: 'number', cena_waluta: 'text', data: 'date', ok: 'boolean' }, 'typy kolumn z przepisu');
    const rows = [
      { nazwa: 'A', cena: 1234.5, cena_waluta: 'PLN', data: '2024-03-05', ok: true },
      { nazwa: 'B', cena: '', cena_waluta: '', data: '2024-03-05T14:30:00+01:00', ok: false },
      { nazwa: 'C', cena: 'brak', data: 'zła', ok: '' },
    ];
    const cols = ['nazwa', 'cena', 'cena_waluta', 'data', 'ok'];
    E.exportXlsx(rows, cols, 'test', { columnTypes: types });
    const buf = downloads[0].blob.parts[0];
    const wb = XLSX.read(buf, { type: 'array', cellNF: true });
    const ws = wb.Sheets.Dane;
    assertDeepEqual([ws.B2.t, ws.B2.v], ['n', 1234.5], 'cena jako liczba (t:n)');
    assertDeepEqual([ws.D2.t, ws.D2.v], ['n', 45356], 'data jako numer seryjny Excela (2024-03-05 = 45356)');
    assertDeepEqual([ws.D2.z, ws.D3.z], ['yyyy-mm-dd', 'yyyy-mm-dd hh:mm:ss'], 'komórki dat mają format daty (z czasem i bez)');
    assertTrue(Math.abs(ws.D3.v - (45356 + 14.5 / 24)) < 1e-6, 'data z czasem: czas ścienny z tekstu (14:30)');
    assertDeepEqual([ws.E2.t, ws.E2.v], ['b', true], 'boolean jako wartość logiczna');
    assertDeepEqual([ws.B4.t, ws.D4.t], ['s', 's'], 'wartości niepasujące do typu zostają tekstem');
    assertEqual(win.Export.isoToExcel('2024-01-01').serial, 45292, 'isoToExcel: 2024-01-01 = 45292');
    // Bez typów — dotychczasowe zachowanie (wszystko jak w wierszach).
    E.exportXlsx([{ d: '2024-03-05' }], ['d'], 'bez');
    const ws2 = XLSX.read(downloads[1].blob.parts[0], { type: 'array' }).Sheets.Dane;
    assertEqual(ws2.A2.t, 's', 'bez typów przepisu: data zostaje tekstem (kompatybilność)');
  }
};

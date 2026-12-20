/*
 * Testy CZYSTEJ logiki „Szybkiego wyciągania” i trybu tabeli
 * (shared/extractors.js): wzorce e-mail/telefon (pozytywne, negatywne,
 * fałszywe trafienia), normalizacja i deduplikacja, typy linków, srcset,
 * filtr małych obrazów, rozwijanie colspan/rowspan, nagłówki i ich
 * deduplikacja. Plik ładowany bez DOM — dokładnie ten sam kod co w content
 * scripcie.
 */
const fs = require('fs');
const path = require('path');
const { suite, assertEqual, assertDeepEqual, assertTrue } = require('./helpers');

const ROOT = path.join(__dirname, '..');

function loadExtractors() {
  const win = { IonScrape: {} };
  new Function('window', 'self', fs.readFileSync(path.join(ROOT, 'shared/strings.js'), 'utf8'))(win, win);
  new Function('window', 'self', fs.readFileSync(path.join(ROOT, 'shared/extractors.js'), 'utf8'))(win, win);
  return win.IonScrape.Extractors;
}

module.exports = function run() {
  const X = loadExtractors();

  // ------------------------------------------------------------------
  suite('ekstraktory — e-maile: wzorzec, walidacja, fałszywe trafienia');
  {
    const emails = (text, opts) => X.findEmailsInText(text, opts).map((m) => m.email);
    assertDeepEqual(emails('Pisz na Jan.Kowalski@Firma.PL.'), ['jan.kowalski@firma.pl'], 'adres z tekstu: małe litery, bez kropki kończącej zdanie');
    assertDeepEqual(emails('a.b-c+tag@sub.domena.com.pl'), ['a.b-c+tag@sub.domena.com.pl'], 'subdomeny, +tag, myślnik, kropki');
    assertDeepEqual(emails('logo@2x.png icon@3x.webp sprite@1.5x.jpg bundle@4.2.js'), [], 'nazwy plików typu logo@2x.png odrzucone');
    assertDeepEqual(emails('foto@studio.jpeg'), [], 'końcówka będąca rozszerzeniem pliku (.jpeg) nie jest TLD');
    assertDeepEqual(emails('a@b x@y.c user@localhost'), [], 'bez TLD / TLD jednoliterowe odrzucone');
    assertDeepEqual(emails('jan..nowak@firma.pl .jan@firma.pl'), ['jan@firma.pl'], 'podwójna kropka w części lokalnej odrzucona');
    assertDeepEqual(emails('kontakt:biuro@firma.pl;sklep@firma.pl'), ['biuro@firma.pl', 'sklep@firma.pl'], 'adresy sklejone separatorami');
    assertDeepEqual(emails('jan@firma-.pl ola@-firma.pl'), [], 'etykieta domeny nie może zaczynać/kończyć się myślnikiem');
    assertTrue(!X.isValidEmail('a@b@c.pl'), 'dwie małpy = niepoprawny adres');
    assertTrue(X.isValidEmail('biuro@sklep.zip'), '.zip to prawdziwe TLD — nie jest odrzucane');
    const ctx = X.findEmailsInText('Napisz do nas: biuro@firma.pl w każdej sprawie')[0].context;
    assertTrue(ctx.includes('Napisz do nas') && ctx.includes('w każdej'), 'kontekst trafienia');
  }
  {
    const off = X.findEmailsInText('jan [at] firma [dot] pl');
    assertEqual(off.length, 0, 'obfuskacja domyślnie WYŁĄCZONA');
    const on = X.findEmailsInText('jan [at] firma [dot] pl, ola(at)y(kropka)com, ewa [małpa] z.pl, ala @ b.pl', { obfuscated: true });
    assertDeepEqual(on.map((m) => m.email), ['jan@firma.pl', 'ola@y.com', 'ewa@z.pl', 'ala@b.pl'], 'obfuskacje w nawiasach i „ @ ” rozpoznane po włączeniu');
    assertTrue(on.every((m) => m.kind === 'obfuskacja'), 'trafienia z obfuskacji oznaczone');
    assertDeepEqual(X.findEmailsInText('spotkajmy się at noon dot com', { obfuscated: true }).map((m) => m.email), [], 'gołe „at”/„dot” NIE są zamieniane (bezpieczeństwo)');
    const mixed = X.findEmailsInText('jan@firma.pl oraz jan [at] firma [dot] pl', { obfuscated: true });
    assertEqual(mixed.length, 1, 'adres widoczny wprost nie jest dublowany przez wariant obfuskowany');
  }
  {
    assertDeepEqual(X.emailsFromMailto('mailto:Biuro@Firma.pl?subject=Hej%20tam&body=x'), ['biuro@firma.pl'], 'mailto: bez ?subject=, małe litery');
    assertDeepEqual(X.emailsFromMailto('mailto:a@x.pl,b@x.pl?cc=c@x.pl&bcc=d@x.pl'), ['a@x.pl', 'b@x.pl', 'c@x.pl', 'd@x.pl'], 'mailto: kilku adresatów + cc/bcc');
    assertDeepEqual(X.emailsFromMailto('mailto:jan%40firma.pl'), ['jan@firma.pl'], 'mailto: zdekodowane %40');
    assertDeepEqual(X.emailsFromMailto('mailto:'), [], 'pusty mailto:');
    assertDeepEqual(X.emailsFromMailto('https://x.pl/a@b.pl'), [], 'zwykły link to nie mailto');
    assertEqual(X.normalizeEmail(' <MAILTO:Jan@Firma.PL?subject=x> '), 'jan@firma.pl', 'normalizacja: prefiks, parametry, nawiasy, wielkość liter');
  }
  {
    const enc = (email, key) =>
      key.toString(16).padStart(2, '0') + [...email].map((c) => (c.charCodeAt(0) ^ key).toString(16).padStart(2, '0')).join('');
    assertEqual(X.decodeCfEmail(enc('Biuro@Firma.pl', 0x5a)), 'biuro@firma.pl', 'Cloudflare data-cfemail dekodowane lokalnie');
    assertEqual(X.decodeCfEmail(enc('logo@2x.png', 0x11)), null, 'zdekodowany śmieć przechodzi tę samą walidację');
    assertEqual(X.decodeCfEmail('zz'), null, 'niepoprawny hex');
  }

  // ------------------------------------------------------------------
  suite('ekstraktory — telefony: PL 9 cyfr, +48, międzynarodowe, odrzucanie innych liczb');
  {
    const phones = (text) => X.findPhonesInText(text).map((m) => m.normalized);
    assertDeepEqual(phones('Zadzwoń: 600 700 800'), ['+48600700800'], 'komórkowy 3-3-3');
    assertDeepEqual(phones('tel. 600-700-800'), ['+48600700800'], 'z myślnikami');
    assertDeepEqual(phones('Biuro (22) 123 45 67'), ['+48221234567'], 'stacjonarny z kierunkowym w nawiasie');
    assertDeepEqual(phones('+48 22 123 45 67'), ['+48221234567'], '+48');
    assertDeepEqual(phones('0048 600 700 800'), ['+48600700800'], '0048 jako prefiks kraju');
    assertDeepEqual(phones('(0-22) 123-45-67'), ['+48221234567'], 'dawny zapis z 0 przed kierunkowym');
    assertDeepEqual(phones('+44 20 7946 0958 oraz +1 (212) 555-0123'), ['+442079460958', '+12125550123'], 'numery międzynarodowe');
    assertDeepEqual(phones('kom. 600 700 800 / 501 502 503'), ['+48600700800', '+48501502503'], 'dwa numery rozdzielone ukośnikiem');
    assertDeepEqual(phones('Madrid 22 123 45 67'), ['+48221234567'], 'słowo kończące się na „id” nie blokuje (granica słowa)');
    assertDeepEqual(phones('tel: 123 45 67'), ['1234567'], 'krótki numer lokalny tylko ze słowem „tel.” (bez zgadywania kraju)');
    const m = X.findPhonesInText('Infolinia: +48 600-700-800')[0];
    assertEqual(m.raw, '+48 600-700-800', 'zapis oryginalny zachowany obok znormalizowanego');
    assertEqual(m.country, 'PL', 'kraj rozpoznany dla +48');
  }
  {
    const none = (text, label) => {
      const rej = [];
      const found = X.findPhonesInText(text, { rejected: rej });
      assertEqual(found.length, 0, `${label} (${found.map((f) => f.raw).join(', ') || 'brak'})`);
    };
    none('Data: 12.05.2024 oraz 2024-05-12, godz. 8.00-16.00', 'daty i godziny odrzucone');
    none('tel. 12.05.2024, telefon 2024-05-12, tel. 12-05-2024', 'data tuż po słowie „tel.” nadal odrzucona (sama reguła dat)');
    none('ul. Prosta 1, 00-950 Warszawa', 'kod pocztowy odrzucony');
    none('NIP 123-456-78-90, NIP: 5213000000, nip 123 456 78 90', 'NIP (z separatorami i bez) odrzucony');
    none('REGON: 123 456 789, KRS 0000123456, PESEL 85010112345', 'REGON/KRS/PESEL odrzucone');
    none('Konto PL61 1090 1014 0000 0712 1981 2874; nr rachunku 61 1090 1014 0000 0712 1981 2874', 'numer konta odrzucony');
    none('Cena 123 456 789 zł, powierzchnia 600 700 m2', 'kwoty i miary odrzucone');
    none('Zamówienie nr 600 700 800; SKU 600-700-800', 'numery zamówień i SKU odrzucone');
    none('Kod produktu 600700800 i ABC600700800', 'ciąg cyfr bez separatorów i bez „tel.” odrzucony');
    none('Wersja 1.2.3.4567 i 600.700.800', 'liczby z kropkami bez słowa „tel.” odrzucone');
    none('000 000 000 i 123 456 789', 'wypełniacze (same zera, kolejne cyfry) odrzucone');
    none('Rok 2019 2020 2021', 'ciąg lat odrzucony');
    assertDeepEqual(X.findPhonesInText('tel. 600.700.800').map((m) => m.normalized), ['+48600700800'], 'kropki dozwolone, gdy przed numerem stoi „tel.”');
  }
  {
    assertEqual(X.normalizePhone('tel:+48%20600%20700%20800').normalized, '+48600700800', 'tel: z %20');
    assertEqual(X.normalizePhone('tel:600700800;ext=12').normalized, '+48600700800', 'tel: z numerem wewnętrznym');
    assertEqual(X.normalizePhone('tel:112', { trusted: true }).normalized, '112', 'tel: krótki numer alarmowy zaufany');
    assertTrue(!X.normalizePhone('tel:+48 600 700').valid, '+48 z za krótkim numerem odrzucony');
    assertEqual(X.normalizePhone('+48 600 700 800').normalized, X.normalizePhone('600-700-800').normalized, 'różne zapisy → ta sama postać porównywalna');
  }

  // ------------------------------------------------------------------
  suite('ekstraktory — linki: typ wewnętrzny/zewnętrzny, kotwice, filtr');
  {
    const page = 'https://sklep.pl/kategoria/buty?x=1';
    assertEqual(X.classifyLink('/o-nas', 'https://sklep.pl/o-nas', page), 'wewnętrzny', 'względny → wewnętrzny');
    assertEqual(X.classifyLink('https://www.sklep.pl/', 'https://www.sklep.pl/', page), 'wewnętrzny', 'www. traktowane jak ten sam host');
    assertEqual(X.classifyLink('https://blog.sklep.pl/', 'https://blog.sklep.pl/', page), 'zewnętrzny', 'inna subdomena = inny hostname');
    assertEqual(X.classifyLink('https://inny.pl/a#b', 'https://inny.pl/a#b', page), 'zewnętrzny', 'inna domena → zewnętrzny');
    assertEqual(X.classifyLink('#opis', 'https://sklep.pl/kategoria/buty?x=1#opis', page), 'kotwica', '#kotwica');
    assertEqual(X.classifyLink('?x=1#top', 'https://sklep.pl/kategoria/buty?x=1#top', page), 'kotwica', 'pełny adres tej samej strony z # → kotwica');
    assertEqual(X.classifyLink('javascript:void(0)', 'javascript:void(0)', page), 'javascript', 'javascript:');
    assertEqual(X.classifyLink('mailto:a@b.pl', 'mailto:a@b.pl', page), 'mailto', 'mailto:');
    assertEqual(X.classifyLink('tel:+48600', 'tel:+48600', page), 'tel', 'tel:');
    assertEqual(X.classifyLink('ftp://x.pl/f', 'ftp://x.pl/f', page), 'inny', 'inny protokół');
    assertEqual(X.anchorOf('https://sklep.pl/a#sekcja%202'), 'sekcja 2', 'kotwica zdekodowana');
    assertTrue(!X.linkPassesFilter('kotwica') && !X.linkPassesFilter('javascript') && X.linkPassesFilter('zewnętrzny'), 'domyślnie bez #, javascript:, mailto:, tel:');
    assertTrue(X.linkPassesFilter('mailto', { skipSpecial: false }), 'po wyłączeniu filtra specjalne linki zostają');
    assertTrue(!X.linkPassesFilter('wewnętrzny', { scope: 'external' }) && X.linkPassesFilter('zewnętrzny', { scope: 'external' }), 'tylko zewnętrzne');
    assertTrue(X.linkPassesFilter('wewnętrzny', { scope: 'internal' }) && !X.linkPassesFilter('zewnętrzny', { scope: 'internal' }), 'tylko wewnętrzne');
  }

  // ------------------------------------------------------------------
  suite('ekstraktory — obrazy: srcset (największy wariant), data:, małe/piksele');
  {
    const base = 'https://s.pl/galeria/';
    const c = X.parseSrcset('a.jpg 300w, https://res.cloudinary.com/x/w_100,h_100/b.jpg 1200w, c.jpg 600w', base);
    assertEqual(c.length, 3, 'przecinek wewnątrz adresu (Cloudinary) nie dzieli kandydatów');
    assertEqual(X.pickLargest(c).url, 'https://res.cloudinary.com/x/w_100,h_100/b.jpg', 'największy wariant po szerokości (w)');
    assertEqual(c[0].url, 'https://s.pl/galeria/a.jpg', 'adresy srcset są absolutne');
    assertEqual(X.pickLargest(X.parseSrcset('m.jpg, d.jpg 2x, t.jpg 3x', base)).url, 'https://s.pl/galeria/t.jpg', 'największy wariant po gęstości (x)');
    assertEqual(X.parseSrcset('', base).length, 0, 'pusty srcset');
    assertTrue(X.isSmallImage({ width: 1, height: 1, url: 'x.gif' }), 'piksel 1×1');
    assertTrue(X.isSmallImage({ width: 16, height: 16 }), 'ikonka 16×16 poniżej progu');
    assertTrue(!X.isSmallImage({ width: 16, height: 400 }), 'wąski, ale wysoki obraz zostaje');
    assertTrue(!X.isSmallImage({ width: '', height: '' }), 'nieznany rozmiar — nie zgadujemy, zostaje');
    assertTrue(X.isSmallImage({ url: 'https://t.pl/pixel.gif?id=1' }), 'typowa nazwa piksela śledzącego');
    assertTrue(X.isDataUri(' data:image/gif;base64,R0l') && !X.isDataUri('https://x/data.png'), 'rozpoznanie data: URI');
    assertDeepEqual(X.urlsFromCssBackground('url("a.png"), linear-gradient(red, blue), url(b.jpg)', base), ['https://s.pl/galeria/a.png', 'https://s.pl/galeria/b.jpg'], 'adresy z background-image');
  }

  // ------------------------------------------------------------------
  suite('ekstraktory — deduplikacja');
  {
    const d = X.dedupeBy([{ k: 'a', t: '' }, { k: 'b', t: 'B' }, { k: 'a', t: 'A' }], (x) => x.k, (p, n) => {
      if (!p.t) p.t = n.t;
    });
    assertDeepEqual(d.map((x) => [x.k, x.t, x.__count]), [['a', 'A', 2], ['b', 'B', 1]], 'kolejność pierwszego wystąpienia, licznik, uzupełnianie braków');
  }

  // ------------------------------------------------------------------
  suite('ekstraktory — tabele: colspan/rowspan → siatka, nagłówki, tfoot');
  {
    const cell = (text, extra = {}) => ({ text, link: '', header: false, colspan: 1, rowspan: 1, hidden: false, ...extra });
    const th = (text, extra = {}) => cell(text, { header: true, ...extra });
    const model = {
      rows: [
        { section: 'thead', cells: [th('Region', { rowspan: 2 }), th('Sprzedaż', { colspan: 2 })] },
        { section: 'thead', cells: [th('Q1'), th('Q2')] },
        { section: 'tbody', cells: [cell('Północ', { rowspan: 2 }), cell('10'), cell('20')] },
        { section: 'tbody', cells: [cell('11'), cell('21')] },
        { section: 'tbody', cells: [cell('Razem częściowe', { colspan: 2 }), cell('41')] },
        { section: 'tfoot', cells: [cell('Suma'), cell('21'), cell('41')] },
      ],
    };
    const { grid, width } = X.buildGrid(model);
    assertEqual(width, 3, 'szerokość siatki z colspan');
    assertDeepEqual(grid.map((r) => r.map((c) => c.text)), [
      ['Region', 'Sprzedaż', 'Sprzedaż'],
      ['Region', 'Q1', 'Q2'],
      ['Północ', '10', '20'],
      ['Północ', '11', '21'],
      ['Razem częściowe', 'Razem częściowe', '41'],
      ['Suma', '21', '41'],
    ], 'rowspan/colspan rozwinięte do prostokątnej siatki (wartość kopiowana)');
    const res = X.tableToRecords(model, { header: 'auto' });
    assertDeepEqual(res.columns, ['Region', 'Sprzedaż / Q1', 'Sprzedaż / Q2', '__sekcja'], 'wielowierszowy thead → złożone nazwy; __sekcja tylko, bo jest tfoot');
    assertEqual(res.rows.length, 4, 'wiersze danych bez nagłówka (z tfoot)');
    assertEqual(res.rows[1].Region, 'Północ', 'rowspan powiela wartość w kolejnym wierszu');
    assertEqual(res.rows[3].__sekcja, 'tfoot', 'wiersz stopki oznaczony');
    assertEqual(res.rows[0].__sekcja, 'tbody', 'zwykły wiersz oznaczony tbody');
  }
  {
    const cell = (text, extra = {}) => ({ text, link: '', header: false, colspan: 1, rowspan: 1, hidden: false, ...extra });
    const model = {
      rows: [
        { section: 'tbody', cells: [cell('Nazwa'), cell('Cena'), cell('Cena'), cell(''), cell('__id')] },
        { section: 'tbody', cells: [cell('Buty', { link: 'https://s.pl/buty' }), cell('100'), cell('90'), cell('x'), cell('7')] },
        { section: 'tbody', cells: [cell(''), cell(''), cell(''), cell(''), cell('')] },
        { section: 'tbody', cells: [cell('Czapka'), cell('50')] },
      ],
    };
    const none = X.tableToRecords(model, { header: 'auto' });
    assertDeepEqual(none.columns, ['Kolumna 1', 'Kolumna 2', 'Kolumna 3', 'Kolumna 4', 'Kolumna 5'], 'auto bez <th>/thead → Kolumna 1…N');
    assertEqual(none.rows.length, 3, 'pusty wiersz-odstęp pominięty');
    const first = X.tableToRecords(model, { header: 'first', keepLinks: true });
    assertDeepEqual(first.columns, ['Nazwa', 'Nazwa (link)', 'Cena', 'Cena_2', 'Kolumna 4', '_id'], 'pierwszy wiersz = nagłówek; duplikaty Cena/Cena_2; pusta nazwa; „__” zarezerwowane');
    assertEqual(first.rows[0]['Nazwa (link)'], 'https://s.pl/buty', '„zachowaj link” — kolumna z URL-em tylko dla kolumn z linkiem');
    assertEqual(first.rows[1].Cena_2, '', 'krótszy wiersz dopełniony pustymi komórkami');
    assertTrue(!('__sekcja' in first.rows[0]), 'bez tfoot nie ma technicznej kolumny __sekcja');
    const noHead = X.tableToRecords(model, { header: 'none' });
    assertEqual(noHead.rows[0]['Kolumna 1'], 'Nazwa', '„bez nagłówka” — pierwszy wiersz to dane');
    assertDeepEqual(X.uniqueNames(['a', 'A', 'a', '', '__x']), ['a', 'A_2', 'a_3', 'Kolumna 4', '_x'], 'deduplikacja nazw bez względu na wielkość liter');
  }
  {
    const cell = (text, extra = {}) => ({ text, link: '', header: false, colspan: 1, rowspan: 1, hidden: false, ...extra });
    const model = {
      rows: [
        { section: 'thead', cells: [cell('A', { header: true }), cell('Ukryta', { header: true, hidden: true }), cell('B', { header: true })] },
        { section: 'tbody', cells: [cell('1'), cell('x', { hidden: true }), cell('2')] },
        { section: 'tbody', hidden: true, cells: [cell('ukryty wiersz'), cell('y', { hidden: true }), cell('3')] },
        { section: 'tbody', cells: [cell('4'), cell('z', { hidden: true }), cell('5')] },
      ],
    };
    const skip = X.tableToRecords(model, { skipHidden: true });
    assertDeepEqual(skip.columns, ['A', 'B'], 'ukryta kolumna pominięta');
    assertDeepEqual(skip.rows.map((r) => r.A), ['1', '4'], 'ukryty wiersz pominięty');
    const keep = X.tableToRecords(model, { skipHidden: false });
    assertEqual(keep.rows.length, 3, 'bez pomijania ukryte wiersze zostają');
    assertDeepEqual(keep.columns, ['A', 'Ukryta', 'B'], 'bez pomijania ukryte kolumny zostają');
  }
  {
    const cell = (text, extra = {}) => ({ text, link: '', header: false, colspan: 1, rowspan: 1, hidden: false, ...extra });
    const r0 = X.buildGrid({
      rows: [
        { section: 'tbody', cells: [cell('a', { rowspan: 0 }), cell('b')] },
        { section: 'tbody', cells: [cell('c')] },
        { section: 'tfoot', cells: [cell('f1'), cell('f2')] },
      ],
    });
    assertDeepEqual(r0.grid.map((r) => r.map((c) => c.text)), [['a', 'b'], ['a', 'c'], ['f1', 'f2']], 'rowspan="0" rozciąga do końca sekcji (nie wchodzi w tfoot)');
    const big = X.buildGrid({ rows: [{ section: 'tbody', cells: [cell('x', { colspan: 99999 })] }] });
    assertEqual(big.width, 1000, 'colspan przycięty do 1000 (jak w przeglądarce)');
    const over = X.buildGrid({ rows: [{ section: 'tbody', cells: [cell('a', { rowspan: 50 })] }, { section: 'tbody', cells: [cell('b')] }] });
    assertEqual(over.height, 2, 'rowspan większy niż liczba wierszy nie tworzy pustych wierszy');
  }
  {
    assertEqual(X.rowsToTsv([{ a: 'x\ty', b: 'z\nw' }], ['a', 'b']), 'a\tb\nx y\tz w', 'TSV do schowka: tabulatory i nowe linie z danych zamienione na spacje');
    assertEqual(X.cleanText('  a \u00a0\n b  '), 'a b', 'zwijanie białych znaków (także twardej spacji)');
  }
};

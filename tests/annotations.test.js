/*
 * „Warstwa nad stroną” (v0.1.43) — czysta logika na PRAWDZIWYCH plikach
 * wtyczki: model adnotacji i normalizacja kluczy (utm, fragment, www),
 * dopasowanie domena/strona/encja/element, budżet storage z komunikatem,
 * słownik tagów z kaskadą, reguły ukrywania (ReDoS, ścieżki, bezpieczny
 * arkusz), eksport/import (round-trip, zły format, zanieczyszczenie
 * prototypu, za duży plik), kolumny Tagi/Notatka/Ocena (domyślnie wyłączone,
 * bez mutacji wierszy → diff/dedupe ich nie widzą), klasyfikacja regułami
 * (wszystkie operatory, AND/OR, kolejność, pierwsza vs wszystkie, ReDoS),
 * schemat przepisu v9 → v10, import/eksport przepisu, generator skryptów.
 */
const fs = require('fs');
const path = require('path');
const { suite, assertEqual, assertDeepEqual, assertTrue } = require('./helpers');
const { makeStorageArea } = require('./fakeBrowser');

const ROOT = path.join(__dirname, '..');
const FILES = [
  'shared/strings.js', 'shared/storage.js', 'shared/urlPattern.js', 'shared/urlList.js', 'shared/schedule.js', 'shared/fieldTypes.js',
  'shared/computed.js', 'shared/imageDownload.js', 'shared/validation.js', 'shared/structuredData.js', 'shared/endpointSource.js',
  'shared/webhook.js', 'shared/automation.js', 'shared/classify.js', 'shared/annotations.js', 'shared/recipeSchema.js',
  'shared/recipeTransfer.js', 'shared/diff.js', 'shared/codegen/jsRuntime.js', 'shared/codegen/pyRuntime.js', 'shared/codegen/codegen.js',
  'shared/codegen/automation.js', 'shared/codegen/playwright.js', 'shared/codegen/http.js',
];

function loadIS(storageData, permissionsSpy) {
  const win = {};
  const local = makeStorageArea(storageData || {});
  win.chrome = {
    storage: { local },
    runtime: { getManifest: () => ({ version: '0.0.0-test' }) },
    permissions: {
      request: (p, cb) => {
        permissionsSpy && permissionsSpy.push(['request', p]);
        cb && cb(true);
      },
      contains: (p, cb) => cb && cb(true),
    },
  };
  for (const f of FILES) new Function('window', 'self', 'chrome', fs.readFileSync(path.join(ROOT, f), 'utf8'))(win, win, win.chrome);
  return { IS: win.IonScrape, local };
}

module.exports = async function run() {
  const { IS } = loadIS();
  const A = IS.Annotations;
  const CL = IS.Classify;

  suite('adnotacje — normalizacja kluczy (utm, fragment, www, kolejność parametrów)');
  {
    assertEqual(A.normalizeUrl('https://www.Example.com/Profil/Jan/?utm_source=x&utm_medium=y&b=2&a=1#sekcja'), 'example.com/Profil/Jan?a=1&b=2', 'utm_* usunięte, fragment usunięty, www usunięte, parametry posortowane, bez końcowego „/”');
    assertEqual(A.normalizeUrl('http://example.com/a?fbclid=1&gclid=2'), A.normalizeUrl('https://example.com/a'), 'http = https, fbclid/gclid usunięte');
    assertEqual(A.normalizeUrl('https://www.example.com/a', { stripWww: false }), 'www.example.com/a', 'opcja: zachowaj „www.”');
    assertEqual(A.normalizeUrl('https://example.com:443/'), 'example.com/', 'domyślny port i korzeń');
    assertEqual(A.normalizeUrl('javascript:alert(1)'), '', 'javascript: odrzucone');
    assertEqual(A.normalizeUrl('mailto:a@b.pl'), '', 'mailto: odrzucone');
    assertEqual(A.normalizeUrl('/wzgledny', { base: 'https://sklep.test/x/' }), 'sklep.test/wzgledny', 'adres względny z bazą');
    assertEqual(A.keyOf('domain', { host: 'WWW.Sklep.Test' }), 'd:sklep.test', 'klucz domeny');
    assertEqual(A.keyOf('page', { url: 'https://sklep.test/a/?utm_campaign=z' }), 'p:sklep.test/a', 'klucz strony');
    assertEqual(A.keyOf('entity', { url: 'https://www.linkedin.com/in/jan-kowalski/?trk=abc' }), 'u:linkedin.com/in/jan-kowalski', 'encja po adresie linku (parametr śledzący trk usunięty)');
    assertEqual(A.keyOf('entity', { host: 'www.sklep.test', value: '  SKU-12 ' }), 'v:sklep.test|sku-12', 'encja po wartości pola klucza (domena + wartość)');
    assertTrue(A.keyOf('element', { url: 'https://sklep.test/a', selector: '#x', anchor: 'Promocja' }).startsWith('e:sklep.test/a|c:#x|promocja'), 'element: strona + selektor + kotwica');
    assertEqual(A.keyOf('domain', { host: '__proto__' }), '', 'niepoprawna domena → brak klucza');
    assertEqual(A.keyOf('nieznany', {}), '', 'nieznany zakres → brak klucza');
  }

  suite('adnotacje — model, deduplikacja, puste = usunięcie');
  {
    let items = [];
    let r = A.upsert(items, { scope: 'entity', target: { url: 'https://www.firma.pl/o-nas?utm_source=a' }, tags: ['lead', 'Lead', ' ważne '], note: 'Pierwszy kontakt', rating: 9 });
    assertTrue(!r.error && r.items.length === 1, 'dodano adnotację encji');
    assertDeepEqual(r.annotation.tags, ['lead', 'ważne'], 'tagi bez duplikatów (wielkość liter), przycięte');
    assertEqual(r.annotation.rating, 5, 'ocena obcięta do 5');
    items = r.items;
    r = A.upsert(items, { scope: 'entity', target: { url: 'http://firma.pl/o-nas/#kontakt' }, tags: ['klient'], note: 'Zmieniona' });
    assertEqual(r.items.length, 1, 'ten sam znormalizowany adres = ta sama adnotacja (deduplikacja)');
    assertEqual(r.items[0].note, 'Zmieniona', 'aktualizacja treści');
    items = r.items;
    r = A.upsert(items, { scope: 'entity', target: { url: 'https://firma.pl/o-nas' }, tags: [], note: '', rating: 0 });
    assertTrue(r.removed && r.items.length === 0, 'pusta adnotacja (bez tagów, notatki, oceny) = usunięcie');
    const bad = A.upsert([], { scope: 'page', target: { url: 'ftp://x' }, tags: ['a'] });
    assertTrue(!!bad.error, 'niepoprawny cel → komunikat');
    const long = A.normalizeAnnotation({ scope: 'domain', target: { host: 'a.pl' }, note: 'x'.repeat(5000), tags: Array.from({ length: 40 }, (_, i) => `t${i}`) });
    assertTrue(long.note.length === A.LIMITS.note && long.tags.length === A.LIMITS.tagsPerAnnotation, 'limity długości notatki i liczby tagów');
    const evilKey = A.normalizeAnnotation({ scope: 'domain', key: 'd:inna.pl', target: { host: 'a.pl' }, tags: ['x'] });
    assertEqual(evilKey.key, 'd:a.pl', 'klucz z wejścia ignorowany — liczony z celu');
  }

  suite('adnotacje — budżet storage (limit liczby i rozmiaru, czytelny komunikat)');
  {
    const saved = { ...A.LIMITS };
    A.LIMITS.maxAnnotations = 3;
    let items = [];
    for (let i = 0; i < 3; i++) items = A.upsert(items, { scope: 'domain', target: { host: `d${i}.pl` }, tags: ['x'] }).items;
    const over = A.upsert(items, { scope: 'domain', target: { host: 'd9.pl' }, tags: ['x'] });
    assertTrue(over.error && /Przekroczono limit adnotacji \(maks\. 3\)/.test(over.error), 'po przekroczeniu liczby: jasny komunikat');
    assertEqual(over.items.length, 3, 'po odrzuceniu dane bez zmian');
    A.LIMITS.maxAnnotations = saved.maxAnnotations;
    A.LIMITS.maxBytes = 600;
    const big = A.upsert([], { scope: 'domain', target: { host: 'a.pl' }, note: 'y'.repeat(900) });
    assertTrue(big.error && /budżet miejsca na adnotacje/.test(big.error), 'po przekroczeniu rozmiaru: komunikat o budżecie (KB)');
    A.LIMITS.maxBytes = saved.maxBytes;
    const u = A.usage(items);
    assertTrue(u.count === 3 && u.bytes > 0 && u.maxBytes === A.LIMITS.maxBytes, 'licznik zużycia (liczba, bajty, limity)');
    // Magazyn: zapis po przekroczeniu zwraca błąd i nie zapisuje.
    const { IS: IS2, local } = loadIS();
    IS2.Annotations.LIMITS.maxAnnotations = 1;
    const s1 = await IS2.Annotations.Store.saveAnnotation({ scope: 'domain', target: { host: 'a.pl' }, tags: ['lead'] });
    const s2 = await IS2.Annotations.Store.saveAnnotation({ scope: 'domain', target: { host: 'b.pl' }, tags: ['lead'] });
    assertTrue(s1.ok && !s2.ok && /limit adnotacji/.test(s2.error), 'Store: drugi zapis ponad limit odrzucony z komunikatem');
    assertEqual(local.data.ionscrape_annotations.items.length, 1, 'Store: w storage została jedna adnotacja');
    assertEqual(local.data.ionscrape_annotations.schemaVersion, 1, 'wersjonowany zapis (schemaVersion)');
  }

  suite('adnotacje — słownik tagów (wbudowane, dodaj, kolor, zmiana nazwy i usuwanie z kaskadą)');
  {
    const tags = A.defaultTags();
    assertTrue(tags.length >= 5 && tags.every((t) => /^#[0-9a-f]{6}$/.test(t.color) && t.builtin), 'wbudowane tagi z kolorami');
    assertTrue(!!A.addTag(tags, 'lead').error, 'duplikat tagu odrzucony');
    const added = A.addTag(tags, 'Dostawca', '#123456');
    assertTrue(!added.error && A.findTag(added.tags, 'dostawca').color === '#123456', 'dodanie tagu z kolorem');
    assertEqual(A.recolorTag(added.tags, 'dostawca', 'zly-kolor').find((t) => t.name === 'Dostawca').color, '#123456', 'zły kolor ignorowany');
    let items = A.upsert([], { scope: 'domain', target: { host: 'a.pl' }, tags: ['odrzucone'] }).items;
    items = A.upsert(items, { scope: 'domain', target: { host: 'b.pl' }, tags: ['odrzucone', 'lead'], note: 'zostaje' }).items;
    const rules = [A.normalizeHideRule({ host: 'a.pl', kind: 'tag', tag: 'odrzucone' }).rule, A.normalizeHideRule({ host: 'a.pl', kind: 'selector', selector: '.ad' }).rule];
    const ren = A.renameTag({ tags: added.tags, annotations: items, rules }, 'odrzucone', 'Odrzucony');
    assertTrue(ren.annotations.every((a) => a.tags.includes('Odrzucony') && !a.tags.includes('odrzucone')), 'zmiana nazwy: kaskada na adnotacje');
    assertEqual(ren.rules[0].tag, 'Odrzucony', 'zmiana nazwy: kaskada na reguły „po tagu”');
    assertTrue(!!A.renameTag({ tags: added.tags, annotations: items, rules }, 'odrzucone', 'lead').error, 'zmiana nazwy na istniejący tag odrzucona');
    const del = A.deleteTag({ tags: added.tags, annotations: items, rules }, 'odrzucone');
    assertTrue(!A.findTag(del.tags, 'odrzucone'), 'usunięcie tagu ze słownika');
    assertEqual(del.annotations.length, 1, 'adnotacja, która miała TYLKO ten tag — usunięta (kaskada)');
    assertDeepEqual(del.annotations[0].tags, ['lead'], 'pozostałe adnotacje bez usuniętego tagu');
    assertDeepEqual(del.rules.map((r) => r.kind), ['selector'], 'reguły „po usuniętym tagu” usunięte');
    assertDeepEqual(del.stats, { touched: 2, removed: 1, rulesRemoved: 1 }, 'statystyka kaskady');
  }

  suite('adnotacje — dopasowanie: domena, strona, encja (link / klucz), element');
  {
    let items = [];
    const add = (raw) => (items = A.upsert(items, raw).items);
    add({ scope: 'domain', target: { host: 'www.sklep.test' }, tags: ['konkurencja'] });
    add({ scope: 'page', target: { url: 'https://sklep.test/oferta?utm_source=n' }, note: 'strona oferty' });
    add({ scope: 'page', target: { url: 'https://sklep.test/inna' }, note: 'inna' });
    add({ scope: 'element', target: { url: 'https://sklep.test/oferta', selector: '.baner', anchor: 'Promo' }, tags: ['ważne'] });
    add({ scope: 'entity', target: { url: 'https://profil.test/jan' }, tags: ['lead'], rating: 4, note: 'Jan' });
    add({ scope: 'entity', target: { host: 'sklep.test', value: 'SKU-1', field: 'kod' }, tags: ['klient'], note: 'po kluczu' });
    const page = A.forPage(items, 'https://www.sklep.test/oferta#top');
    assertDeepEqual(page.map((a) => a.scope).sort(), ['domain', 'element', 'page'], 'strona: adnotacja domeny + tej strony + elementu (bez innych stron i encji)');
    const index = A.buildIndex(items);
    assertTrue(A.linkKeys('https://profil.test/jan/?utm_medium=x').some((k) => index.has(k)), 'link z parametrami śledzącymi trafia w encję');
    const ctx = { hostname: 'sklep.test', linkFields: ['link'], keyFields: ['kod'] };
    assertDeepEqual(A.matchRow({ link: 'https://profil.test/jan#x', kod: '' }, index, ctx, {}).map((a) => a.note), ['Jan'], 'wiersz → encja po adresie linku');
    assertDeepEqual(A.matchRow({ link: '', kod: 'sku-1' }, index, ctx, {}).map((a) => a.note), ['po kluczu'], 'wiersz → encja po wartości pola klucza (bez względu na wielkość liter)');
    assertDeepEqual(A.matchRow({ link: 'https://sklep.test/x/1' }, index, ctx, {}).map((a) => a.tags[0]), ['konkurencja'], 'awaryjnie: domena adresu w wierszu');
    assertEqual(A.matchRow({ link: 'https://nieznany.test/a' }, index, ctx, {}).length, 0, 'brak dopasowania');
    const ctxR = A.contextFromRecipe({ fields: [{ name: 'url', attribute: 'href' }, { name: 'www', type: 'url' }], detail: { linkFieldName: 'url' }, diff: { keyFields: ['id'] }, dedupe: { keyFields: ['id', 'kod'] } }, 'sklep.test');
    assertDeepEqual([ctxR.linkFields, ctxR.keyFields], [['url', 'www'], ['id', 'kod']], 'kontekst z przepisu: pola-linki i pola klucza');
  }

  suite('adnotacje — kolumny Tagi/Notatka/Ocena w eksporcie (domyślnie wyłączone, bez wpływu na diff)');
  {
    let items = A.upsert([], { scope: 'entity', target: { url: 'https://profil.test/jan' }, tags: ['lead', 'ważne'], rating: 4, note: 'TAJNA-NOTATKA' }).items;
    items = A.upsert(items, { scope: 'entity', target: { host: 'sklep.test', value: 'K2' }, tags: ['klient'] }).items;
    const rows = [
      { id: '1', link: 'https://profil.test/jan?utm_source=x', kod: 'K1' },
      { id: '2', link: '', kod: 'K2' },
      { id: '3', link: 'https://inny.test', kod: 'K3' },
    ];
    const snapshot = JSON.stringify(rows);
    const ctx = { hostname: 'sklep.test', linkFields: ['link'], keyFields: ['kod'] };
    const off = A.attachColumns(rows, items, { ...ctx, columns: A.defaultSettings().exportColumns });
    assertTrue(off.rows === rows && !off.columns.length, 'domyślnie WYŁĄCZONE — wiersze bez zmian, bez kolumn');
    const on = A.attachColumns(rows, items, { ...ctx, columns: { tags: true, note: true, rating: true } });
    assertDeepEqual(on.columns, ['Tagi', 'Notatka', 'Ocena'], 'nazwy eksportowe bez prefiksu „__”');
    assertDeepEqual(on.rows.map((r) => [r.Tagi, r.Notatka, r.Ocena]), [['lead, ważne', 'TAJNA-NOTATKA', 4], ['klient', '', ''], ['', '', '']], 'dopasowanie po encji (link) i po kluczu');
    assertEqual(on.matched, 2, 'licznik dopasowanych wierszy');
    assertEqual(JSON.stringify(rows), snapshot, 'wiersze wejściowe NIE są modyfikowane (kopie)');
    const clash = A.attachColumns([{ Tagi: 'z danych', link: 'https://profil.test/jan' }], items, { ...ctx, columns: { tags: true } });
    assertDeepEqual(clash.columns, ['Tagi (adnotacje)'], 'kolizja z polem „Tagi” — kolumna adnotacji dostaje inną nazwę');
    // Diff i deduplikacja liczone na wierszach zadania — kolumny adnotacji nic nie zmieniają.
    const D = IS.Diff;
    const base = D.buildBaseline(JSON.parse(snapshot), ['id'], 1);
    const after = D.computeDiff(base, rows, ['id']);
    assertDeepEqual([after.added, after.changed, after.unchanged], [0, 0, 3], 'diff na wierszach zadania po eksporcie z adnotacjami: wszystko „bez zmian”');
    const leaked = D.computeDiff(base, on.rows, ['id']);
    assertTrue(leaked.changed > 0, '(kontrola) gdyby kolumny adnotacji trafiły do wierszy, diff zgłosiłby zmiany — dlatego są tylko w kopii');
    assertEqual(D.rowKey(rows[0], []), D.rowKey(JSON.parse(snapshot)[0], []), 'klucz deduplikacji „cały wiersz” bez zmian');
  }

  suite('reguły ukrywania — walidacja, ReDoS, ścieżki, bezpieczny arkusz stylów');
  {
    const ok = A.normalizeHideRule({ host: 'Sklep.Test', kind: 'selector', selector: '.reklama', mode: 'dim' });
    assertTrue(ok.rule && ok.rule.host === 'sklep.test' && ok.rule.mode === 'dim', 'reguła selektorowa');
    const redos = A.normalizeHideRule({ host: 'sklep.test', kind: 'text', itemSelector: 'li', text: '(a+)+$', isRegex: true });
    assertTrue(!redos.rule && /Wyrażenie odrzucone/.test(redos.errors.join(' ')), 'ReDoS „(a+)+$” odrzucony z komunikatem');
    const alt = A.normalizeHideRule({ host: 'sklep.test', kind: 'text', itemSelector: 'li', text: '(x|xx)*y', isRegex: true });
    assertTrue(!alt.rule, 'kwantyfikowana alternatywa odrzucona');
    const tooLong = A.normalizeHideRule({ host: 'sklep.test', kind: 'text', itemSelector: 'li', text: 'a'.repeat(300), isRegex: true });
    assertTrue(!tooLong.rule, 'za długie wyrażenie odrzucone');
    assertTrue(!A.normalizeHideRule({ host: 'sklep.test', kind: 'text', text: 'x' }).rule, 'reguła treściowa bez selektora elementu listy odrzucona');
    assertTrue(!A.normalizeHideRule({ host: '', kind: 'selector', selector: 'a' }).rule, 'bez domeny odrzucona');
    assertTrue(A.pathMatches('/oferty/*', '/oferty/123/zdjecia') && !A.pathMatches('/oferty/*', '/blog/1'), 'wzorzec ścieżki z gwiazdką');
    assertTrue(A.pathMatches('/a.b+(c)', '/a.b+(c)') && !A.pathMatches('/a.b+(c)', '/aXb+(c)'), 'znaki specjalne w ścieżce to literały (bez wyrażeń użytkownika)');
    const rules = A.normalizeRules([
      { host: 'sklep.test', kind: 'selector', selector: '.ad' },
      { host: 'sklep.test', kind: 'selector', selector: '.ad' },
      { host: 'sklep.test', path: '/blog/*', kind: 'selector', selector: '.x' },
      { host: 'www.sklep.test', kind: 'selector', selector: '.y', enabled: false },
    ]);
    assertEqual(rules.length, 3, 'duplikaty reguł scalone');
    assertDeepEqual(A.rulesForUrl(rules, 'https://www.sklep.test/blog/1').map((r) => r.selector), ['.ad', '.x'], 'reguły dla adresu: domena (www = ta sama), ścieżka, tylko włączone');
    assertTrue(A.isSheetSafeSelector('ul > li.ad:nth-child(2)'), 'prosty selektor do arkusza');
    assertTrue(!A.isSheetSafeSelector('a{} body{background:url(https://zly.test/?x)}') && !A.isSheetSafeSelector('a;b') && !A.isSheetSafeSelector('x-host >>> .ad') && !A.isSheetSafeSelector('a\\7b'), 'selektor z „{}”, „;”, url(), „>>>” albo „\\” nie trafia do arkusza (brak wstrzyknięcia CSS)');
    let list = [];
    const u1 = A.upsertRule(list, { host: 'sklep.test', kind: 'selector', selector: '.a' });
    const u2 = A.upsertRule(u1.rules, { host: 'sklep.test', kind: 'selector', selector: '.a' });
    assertTrue(!u1.error && /już istnieje/.test(u2.error), 'dodanie i odrzucenie duplikatu reguły');
    assertTrue(/ukryj|przyciemnij|zwiń/.test(A.describeRule(u1.rule)), 'opis reguły');
  }

  suite('adnotacje — eksport/import pliku (round-trip, zły format, prototype pollution, limity, brak zgód)');
  {
    const perm = [];
    const { IS: IS3, local } = loadIS({ ionscrape_domains: { 'sklep.test': { origin: 'https://sklep.test/*', active: true } } }, perm);
    const S = IS3.Annotations.Store;
    await S.saveAnnotation({ scope: 'entity', target: { url: 'https://profil.test/jan' }, tags: ['lead', 'Nowy'], note: 'notatka <b>html</b>', rating: 3 });
    await S.saveRule({ host: 'sklep.test', kind: 'text', itemSelector: 'li', text: 'Sponsorowane' });
    const d = await S.load();
    assertTrue(!!IS3.Annotations.findTag(d.tags, 'Nowy'), 'nowy tag z adnotacji dopisany do słownika');
    const exp = IS3.Annotations.buildExport(d, { now: Date.UTC(2026, 0, 1) });
    assertDeepEqual([exp.format, exp.schemaVersion, exp.annotations.length, exp.hideRules.length], ['ionscrape-annotations', 1, 1, 1], 'obwoluta eksportu');
    assertTrue(!('key' in exp.annotations[0]), 'klucz nie jest eksportowany (liczony przy imporcie)');
    const onlyRules = IS3.Annotations.buildExport(d, { include: { rules: true } });
    assertTrue(!onlyRules.annotations && onlyRules.hideRules.length === 1, 'eksport samych reguł');
    const text = JSON.stringify(exp);
    const { IS: IS4, local: local4 } = loadIS({ ionscrape_domains: {} }, perm);
    const parsed = IS4.Annotations.parseImport(text);
    assertTrue(parsed.ok && parsed.annotations.length === 1 && parsed.rules.length === 1, 'import: poprawny plik');
    const imp = await IS4.Annotations.Store.importParsed(parsed);
    const d4 = await IS4.Annotations.Store.load();
    assertTrue(imp.ok && d4.annotations[0].note === 'notatka <b>html</b>' && d4.rules.length === 1, 'round-trip: adnotacje i reguły odtworzone (treść jako tekst)');
    const again = await IS4.Annotations.Store.importParsed(IS4.Annotations.parseImport(text));
    assertTrue(again.ok && (await IS4.Annotations.Store.load()).annotations.length === 1 && (await IS4.Annotations.Store.load()).rules.length === 1, 'ponowny import scala (bez duplikatów)');
    assertDeepEqual(local4.data.ionscrape_domains, {}, 'import NIE dodał domen do whitelisty');
    assertEqual(perm.length, 0, 'import NIE prosił o żadne zgody (chrome.permissions)');
    assertEqual(local.data.ionscrape_domains['sklep.test'].active, true, 'whitelist źródła bez zmian');
    const P = IS4.Annotations.parseImport;
    assertTrue(!P('{"format":"inne","schemaVersion":1}').ok && /Nieznany format/.test(P('{"format":"inne","schemaVersion":1}').error), 'zły format → komunikat');
    assertTrue(/poprawny plik JSON/.test(P('{nie json').error), 'nie-JSON → komunikat');
    assertTrue(/nowszej wersji/.test(P(JSON.stringify({ format: 'ionscrape-annotations', schemaVersion: 2, annotations: [] })).error), 'nowszy schemat → komunikat');
    assertTrue(/za duży/.test(P('{"format":"ionscrape-annotations","schemaVersion":1,"annotations":[]}', { maxBytes: 10 }).error), 'zbyt duży plik → komunikat');
    const many = JSON.stringify({ format: 'ionscrape-annotations', schemaVersion: 1, annotations: Array.from({ length: IS4.Annotations.LIMITS.maxAnnotations + 1 }, () => ({})) });
    assertTrue(/Za dużo adnotacji/.test(P(many).error), 'za dużo adnotacji → komunikat');
    const evil = '{"format":"ionscrape-annotations","schemaVersion":1,"__proto__":{"polluted":"tak"},"annotations":[{"scope":"domain","target":{"host":"a.pl","__proto__":{"polluted":"tak"}},"tags":["x"],"constructor":{"prototype":{"polluted":"tak"}}},{"scope":"page","target":{"url":"javascript:alert(1)"},"tags":["x"]}],"hideRules":[{"host":"a.pl","kind":"text","itemSelector":"li","text":"(a+)+$","isRegex":true}]}';
    const pe = P(evil);
    assertTrue(pe.ok && pe.annotations.length === 1 && pe.rejected === 2, 'zanieczyszczony plik: poprawna adnotacja przyjęta, javascript: i ReDoS odrzucone');
    assertTrue(({}).polluted === undefined && Object.prototype.polluted === undefined, 'brak zanieczyszczenia prototypu');
    assertTrue(!Object.prototype.hasOwnProperty.call(pe.annotations[0].target, '__proto__') && Object.getPrototypeOf(pe.annotations[0]) === Object.prototype, '__proto__ wycięte z danych');
    assertTrue(Object.values(pe.annotations[0]).every((v) => typeof v !== 'function'), 'brak wartości wykonywalnych');
    const rows = IS4.Annotations.toExportRows(d4.annotations);
    assertDeepEqual(Object.keys(rows[0]), ['Zakres', 'Cel', 'Klucz', 'Tagi', 'Notatka', 'Ocena', 'Utworzono', 'Zmieniono'], 'wiersze do CSV/XLSX');
  }

  suite('klasyfikacja regułami — operatory, AND/OR, kolejność, pierwsza vs wszystkie (lokalnie, bez AI)');
  {
    const cfg = (rules, extra = {}) => CL.normalizeConfig({ enabled: true, rules, ...extra });
    const one = (op, value, v, extra = {}) => CL.applyRows([{ f: v }], cfg([{ label: 'T', conditions: [{ field: 'f', op, value, ...extra }] }])).results[0].labels.length === 1;
    assertTrue(one('contains', 'kot', 'Duży KOT') && !one('contains', 'kot', 'pies'), 'zawiera (bez wielkości liter)');
    assertTrue(!one('contains', 'kot', 'Duży KOT', { ignoreCase: false }), 'zawiera — z wielkością liter');
    assertTrue(one('notContains', 'kot', 'pies') && !one('notContains', 'kot', 'kotek'), 'nie zawiera');
    assertTrue(one('equals', 'Tak', ' tak ') && !one('equals', 'tak', 'takk'), 'równa się');
    assertTrue(one('notEquals', 'a', 'b'), 'różne');
    assertTrue(one('regex', '^\\d{2}-\\d{3}$', '00-950') && !one('regex', '^\\d{2}-\\d{3}$', '00950'), 'regex (bezpieczny)');
    assertTrue(one('gt', '100', '1 299,00 zł') && !one('gt', '100', '99'), '> (liczba z tekstu z walutą)');
    assertTrue(one('gte', '5', '5') && one('lt', '5', 4) && one('lte', '5', '5') && !one('lt', '5', 'brak'), '≥ < ≤, tekst bez liczby nie pasuje');
    assertTrue(one('between', '10', '15', { value2: '20' }) && one('between', '20', '15', { value2: '10' }) && !one('between', '10', '25', { value2: '20' }), 'między (kolejność granic dowolna)');
    assertTrue(one('empty', '', '') && one('empty', '', null) && !one('empty', '', 'x') && one('notEmpty', '', 'x'), 'puste / niepuste');
    assertTrue(one('inList', 'Warszawa\nKraków;Gdańsk', 'kraków') && !one('inList', 'Warszawa', 'Łódź'), 'jedno ze słownika (linie i ;)');
    const any = CL.applyRows([{ a: 'x', b: 'PROMOCJA', __zrodlo: 'promocja' }, { a: 'x', b: 'y', __zrodlo: 'promocja' }], cfg([{ label: 'P', conditions: [{ field: '*', op: 'contains', value: 'promocja' }] }]));
    assertDeepEqual(any.results.map((r) => r.labels.length), [1, 0], 'pole „*” = dowolna kolumna nietechniczna (bez „__…”)');
    const rules = [
      { label: 'Drogie', color: '#ff0000', conditions: [{ field: 'cena', op: 'gt', value: '1000' }] },
      { label: 'Promo', combine: 'or', addTag: 'promocja', conditions: [{ field: 'opis', op: 'contains', value: 'promo' }, { field: 'cena', op: 'lt', value: '10' }] },
      { label: 'Warszawa', conditions: [{ field: 'miasto', op: 'equals', value: 'Warszawa' }, { field: 'cena', op: 'notEmpty' }] },
    ];
    const rows = [
      { cena: '1500', opis: 'promo!', miasto: 'Warszawa' },
      { cena: '5', opis: '', miasto: 'Kraków' },
      { cena: '', opis: '', miasto: 'Warszawa' },
      { cena: '50', opis: 'zwykły', miasto: 'Warszawa' },
    ];
    const snapshot = JSON.stringify(rows);
    const first = CL.applyRows(rows, cfg(rules, { defaultLabel: 'inne' }));
    assertDeepEqual(first.rows.map((r) => r.Klasa), ['Drogie', 'Promo', 'inne', 'Warszawa'], 'pierwsza pasująca reguła (kolejność ma znaczenie), AND/OR, etykieta domyślna');
    assertDeepEqual(first.counts, { Drogie: 1, Promo: 1, Warszawa: 1 }, 'liczniki klas');
    assertEqual(first.unclassified, 1, 'licznik wierszy bez klasy');
    assertDeepEqual(first.results[0].colors, ['#ff0000'], 'kolor wiersza z reguły');
    const all = CL.applyRows(rows, cfg(rules, { mode: 'all', separator: ' | ' }));
    assertEqual(all.rows[0].Klasa, 'Drogie | Promo | Warszawa', 'wszystkie pasujące, własny separator');
    assertDeepEqual(all.results[0].tags, ['promocja'], 'tag do adnotacji z reguły');
    const reordered = CL.applyRows(rows, cfg([rules[2], rules[0], rules[1]]));
    assertEqual(reordered.rows[0].Klasa, 'Warszawa', 'zmiana kolejności reguł zmienia wynik trybu „pierwsza”');
    assertEqual(JSON.stringify(rows), snapshot, 'wiersze wejściowe NIE są modyfikowane');
    const named = CL.applyRows([{ Klasa: 'z danych', cena: 2000 }], cfg(rules, { column: 'Klasa' }));
    assertEqual(named.column, 'Klasa (reguły)', 'kolizja nazwy kolumny z polem — inna nazwa');
    assertEqual(CL.applyRows(rows, cfg(rules, { column: '__ukryta' })).column, 'Klasa', 'kolumna klasy nie może być techniczna („__”)');
    const none = CL.applyRows(rows, CL.emptyConfig());
    assertTrue(none.rows === rows && none.column === null, 'domyślnie pusto — bez kolumny, wiersze bez zmian');
    const disabled = CL.applyRows(rows, { ...cfg(rules), enabled: false });
    assertTrue(disabled.column === null, 'wyłączona klasyfikacja — bez kolumny');
    const t0 = Date.now();
    const redos = CL.applyRows([{ f: 'a'.repeat(5000) + '!' }], cfg([{ label: 'R', conditions: [{ field: 'f', op: 'regex', value: '(a+)+$' }] }]));
    assertTrue(redos.results[0].labels.length === 0 && Date.now() - t0 < 500, 'ReDoS „(a+)+$” odrzucony — warunek nigdy nie pasuje, bez zawieszenia');
    const problems = CL.validateConfig(cfg([{ label: 'R', conditions: [{ field: 'f', op: 'regex', value: '(a|aa)+' }, { field: 'f', op: 'gt', value: 'abc' }, { field: 'f', op: 'contains', value: '' }] }, { label: '', conditions: [] }]));
    assertTrue(problems.some((p) => /Wyrażenie odrzucone/.test(p.message)) && problems.some((p) => /liczby/.test(p.message)) && problems.some((p) => /wartość/.test(p.message)) && problems.some((p) => /bez etykiety/.test(p.message)), 'walidacja konfiguracji: regex, liczba, pusta wartość, brak etykiety');
    const huge = CL.normalizeConfig({ enabled: true, rules: Array.from({ length: 80 }, (_, i) => ({ label: `r${i}`, conditions: Array.from({ length: 30 }, () => ({ field: '__proto__', op: 'eval', value: 'x' })) })) });
    assertTrue(huge.rules.length === CL.LIMITS.rules && huge.rules[0].conditions.length === CL.LIMITS.conditions && huge.rules[0].conditions[0].field === '*' && huge.rules[0].conditions[0].op === 'contains', 'limity reguł/warunków, nieznany operator i pole „__proto__” zneutralizowane');
  }

  suite('schemat przepisu v9 → v10 (klasyfikacja, opcja warstwy), toRunRecipe, import/eksport przepisu');
  {
    const RS = IS.RecipeSchema;
    const RT = IS.RecipeTransfer;
    assertEqual(RS.SCHEMA_VERSION, 10, 'aktualny schemat = 10');
    const v9 = RS.normalize({ schemaVersion: 9, name: 'stary', list: { itemSelector: 'li' }, fields: [{ name: 'a', selector: 'b' }] });
    assertDeepEqual([v9.schemaVersion, v9.classify.enabled, v9.classify.rules.length, v9.layer.skipHidden], [10, false, 0, false], 'migracja v9 → v10: pusta, wyłączona klasyfikacja; skipHidden=false');
    const recipe = RS.normalize({
      ...RS.emptyRecipe(),
      name: 'Leady',
      list: { itemSelector: 'li', selectorType: 'css' },
      fields: [{ name: 'cena', selector: '.c' }],
      classify: { enabled: true, column: 'Segment', rules: [{ label: 'Drogie', conditions: [{ field: 'cena', op: 'gt', value: '100' }] }, { label: 'Zły', conditions: [{ field: 'cena', op: 'regex', value: '(a+)+' }] }] },
      layer: { skipHidden: true },
    });
    const run = RS.toRunRecipe(recipe);
    assertTrue(run.classify.enabled && run.classify.rules.length === 2 && run.layer.skipHidden === true, 'toRunRecipe: klasyfikacja i skipHidden');
    assertEqual(IS.FieldTypes.signature(recipe), IS.FieldTypes.signature({ ...recipe, classify: CL.emptyConfig() }), 'sygnatura typów (linia bazowa diff) nie zależy od klasyfikacji');
    const exp = RT.buildExport([{ hostname: 'sklep.test', recipe }]);
    const text = JSON.stringify(exp);
    assertTrue(exp.schemaVersion === 10 && exp.recipes[0].recipe.classify.rules.length === 2, 'eksport przepisu zawiera klasyfikację (konfiguracja, nie dane)');
    const parsed = RT.parseImport(text);
    const imp = parsed.items[0].recipe;
    assertTrue(parsed.ok && imp.classify.column === 'Segment' && imp.classify.rules[0].conditions[0].op === 'gt' && imp.layer.skipHidden === true, 'import: klasyfikacja i opcja warstwy odtworzone');
    assertEqual(CL.applyRows([{ cena: 'aaaa' }], imp.classify).rows[0].Segment, '', 'reguła z ReDoS po imporcie nigdy nie pasuje');
    const evilFile = JSON.stringify({ format: 'ionscrape-recipes', schemaVersion: 10, recipes: [{ hostname: 'sklep.test', recipe: { name: 'x', list: { itemSelector: 'li' }, fields: [{ name: 'a', selector: 'b' }], classify: { enabled: true, column: '__proto__', rules: Array.from({ length: 99 }, () => ({ label: 'L', conditions: [{ field: 'a', op: 'contains', value: 'v'.repeat(9000) }] })) }, layer: { skipHidden: 'tak' } } }] });
    const ev = RT.parseImport(evilFile).items[0].recipe;
    assertTrue(ev.classify.rules.length === CL.LIMITS.rules && ev.classify.rules[0].conditions[0].value.length <= CL.LIMITS.value && ev.classify.column === 'Klasa' && ev.layer.skipHidden === false, 'import: limity klasyfikacji, kolumna „__proto__” → „Klasa”, skipHidden tylko true/false');
    // Adnotacje NIGDY nie trafiają do pliku przepisów (osobne klucze storage).
    const { IS: IS5, local } = loadIS();
    await IS5.Storage.saveRecipe('sklep.test', recipe);
    await IS5.Annotations.Store.saveAnnotation({ scope: 'domain', target: { host: 'sklep.test' }, tags: ['lead'], note: 'TAJNA-NOTATKA-PRZEPISU' });
    await IS5.Annotations.Store.saveRule({ host: 'sklep.test', kind: 'selector', selector: '.TAJNA-REGULA' });
    const all = await IS5.Storage.getAllRecipes();
    const fileText = JSON.stringify(IS5.RecipeTransfer.buildExport(IS5.RecipeTransfer.entriesFromStore(all)));
    assertTrue(!fileText.includes('TAJNA-NOTATKA-PRZEPISU') && !fileText.includes('TAJNA-REGULA') && !fileText.includes('ionscrape_annotations'), 'eksport przepisów NIE zawiera adnotacji ani reguł ukrywania');
    assertTrue(!!local.data.ionscrape_annotations && !local.data.ionscrape_recipes['sklep.test'][0].annotations, 'adnotacje w osobnym kluczu storage, nie w przepisie');
    // Generator skryptów: klasyfikacja oznaczona jako NIE ODWZOROWANO; adnotacji brak.
    const CG = IS5.Codegen;
    const js = CG.generate(recipe, 'playwright-js', { version: '0.1.43' });
    const py = CG.generate(recipe, 'playwright-py', { version: '0.1.43' });
    const runner = CG.generate(recipe, 'runner-json', { version: '0.1.43' });
    assertTrue(js.ok && js.unsupported.some((u) => /klasyfikacja regułami/.test(u)) && js.unsupported.some((u) => /ukryte regułą/.test(u)), 'skrypt: klasyfikacja i „pomijaj ukryte” jako NIE ODWZOROWANO');
    const code = js.code + py.code + runner.code;
    assertTrue(!code.includes('TAJNA-NOTATKA-PRZEPISU') && !code.includes('TAJNA-REGULA') && !/ionscrape_annotations|Annotations/.test(code), 'skrypty i JSON runnera NIE zawierają adnotacji ani reguł ukrywania');
    assertTrue(!/\beval\s*\(|new\s+Function\s*\(/.test(code), 'wygenerowany kod bez eval/new Function');
  }

  suite('regresja — nowe pliki bez eval/new Function i bez nowych API Chrome');
  {
    for (const f of ['shared/annotations.js', 'shared/classify.js', 'content/pageLayer.js', 'popup/modules/layerStep.js', 'popup/modules/classifyStep.js', 'options/annotationsView.js']) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
      assertTrue(!/\beval\s*\(|new\s+Function\s*\(|setTimeout\(\s*['"`]/.test(src), `${f}: bez eval/new Function/setTimeout(tekst)`);
      assertTrue(!/chrome\.(permissions\.request|webRequest|declarativeNetRequest|webNavigation|debugger|tabs\.query|scripting\.registerContentScripts)/.test(src), `${f}: bez zgód/webRequest/rejestracji content scriptów`);
    }
    const bg = fs.readFileSync(path.join(ROOT, 'background/background.js'), 'utf8');
    const imports = (bg.match(/importScripts\(([\s\S]*?)\);/) || [])[1] || '';
    assertTrue(imports.includes('classify.js') && !imports.includes('annotations.js'), 'service worker NIE ładuje modułu adnotacji (adnotacje nie trafiają do zadań/historii/webhooka)');
    const layerSrc = fs.readFileSync(path.join(ROOT, 'content/pageLayer.js'), 'utf8');
    assertTrue(!/chrome\.storage\.local\.set|chrome\.runtime\.sendMessage|fetch\(/.test(layerSrc), 'nakładka na stronie tylko CZYTA storage i niczego nie wysyła');
    assertTrue(/attachShadow\(\{ mode: 'closed' \}\)/.test(layerSrc), 'nakładka w ZAMKNIĘTYM shadow DOM');
  }
};

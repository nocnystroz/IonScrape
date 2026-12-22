/*
 * v0.1.47 „Pierwszy sukces” — testy na PRAWDZIWYCH plikach wtyczki:
 *  F1 autopropozycja kolumn (content script → shared/fieldSuggest.js → panel,
 *     nic nie zapisuje się bez zatwierdzenia, sensowne nazwy),
 *  F2 zapis przepisu przed przebiegiem („Zapisz zmiany” / „Zapisz jako nowy”),
 *  F3 „Kopiuj (TSV)” i eksport JSONL,
 *  F4 badge ikony (reguła pierwszeństwa) i „Ostatnie przebiegi” w panelu,
 *  U1 ranking i etykiety kandydatów listy (kara za menu, premia za karty),
 *  U2 wiersz pola w widoku prostym ≤ 4 widoczne kontrolki,
 *  U3 koniec cichych porażek (Uruchom / Zapisz / akcje przepisu),
 *  U4 ⚙ Ustawienia i linki głębokie z panelu, przełącznik widoku w nagłówku,
 *  manifest: minimum_chrome_version 116, wersja 0.1.47.
 */
const fs = require('fs');
const path = require('path');
const { suite, assertEqual, assertTrue, loadContentScripts } = require('./helpers');
const { bootPopup } = require('./popup.test');
const { loadContentScriptFull } = require('./contentScript.test');
const { makeI18n } = require('./i18nMock');
const { bootOptions } = require('./options.test');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CARDS_HTML = `
  <header><nav><ul class="menu">
    <li class="m"><a href="/a">Start</a></li><li class="m"><a href="/b">Oferta</a></li>
    <li class="m"><a href="/c">Kontakt</a></li><li class="m"><a href="/d">Blog</a></li>
    <li class="m"><a href="/e">O nas</a></li><li class="m"><a href="/f">Pomoc</a></li>
    <li class="m"><a href="/g">Koszyk</a></li><li class="m"><a href="/h">Konto</a></li>
  </ul></nav></header>
  <main><div class="grid">
    ${['Rower miejski Alfa', 'Hulajnoga Beta', 'Kask Gamma', 'Rower górski Delta']
      .map(
        (n, i) => `<div class="card">
      <a class="card-link" href="/p/${i + 1}"><img class="thumb" src="/img/${i + 1}.jpg" alt=""></a>
      <h3 class="product-title"><a href="/p/${i + 1}">${n}</a></h3>
      <span class="price">${(i + 1) * 100},99 zł</span>
      <time datetime="2026-12-0${i + 1}">0${i + 1}.12.2026</time>
      <button class="buy">Dodaj do koszyka</button>
    </div>`
      )
      .join('')}
  </div></main>`;

function loadSuggestModule(lang = 'pl') {
  const env = loadContentScripts('<!doctype html><body></body>', ['shared/strings.js', 'shared/fieldTypes.js', 'shared/fieldSuggest.js']);
  if (lang === 'en') env.window.chrome = { i18n: makeI18n('en') };
  return env;
}

module.exports = async function run() {
  // ==================================================================
  suite('v0.1.47 U1 — ranking i etykiety kandydatów listy (content.js)');
  let rawCandidates = null;
  {
    const ctx = loadContentScriptFull(CARDS_HTML);
    const MSG = ctx.window.IonScrape.MSG;
    const res = await ctx.sendMessage({ type: MSG.AUTO_DETECT_LISTS });
    const c = (res && res.candidates) || [];
    assertTrue(c.length >= 2, 'wykryto kandydatów: karty i menu');
    assertTrue(/card/.test(c[0].itemSelector), 'pierwszy kandydat to karty produktów, nie menu w <nav>', c[0] && c[0].itemSelector);
    const menu = c.find((x) => /\bm\b|li/.test(x.itemSelector) && x.matchCount === 8);
    assertTrue(!!menu && menu.inChrome === true, 'menu w <nav>/<header> oznaczone jako nawigacja (kara w rankingu)');
    assertTrue(Array.isArray(c[0].samples) && c[0].samples.length === 3 && /Rower miejski Alfa/.test(c[0].samples[0]), 'etykieta: 3 przykładowe pozycje listy');
    const LD = ctx.window.IonScrape.ListDetector;
    const cards = [...ctx.window.document.querySelectorAll('.card')];
    const items = [...ctx.window.document.querySelectorAll('li.m')];
    assertTrue(LD.scoreCandidate(cards[0], cards).score > LD.scoreCandidate(items[0], items).score, 'scoreCandidate: 4 karty (link+obraz+tekst) > 8 pozycji menu');
    // Ta sama lista w <footer> i w <main> — położenie w stopce/nawigacji karane.
    const doc2 = ctx.window.document;
    const mk = (parentTag) => {
      const host = doc2.createElement(parentTag);
      host.innerHTML = cards.map((c) => c.outerHTML).join('');
      doc2.body.appendChild(host);
      return [...host.children];
    };
    const inFooter = mk('footer');
    const inMain = mk('section');
    assertTrue(LD.scoreCandidate(inMain[0], inMain).score - LD.scoreCandidate(inFooter[0], inFooter).score >= 30, 'ta sama lista w <footer> ma wyraźnie niższy wynik (kara za stopkę)');
    inFooter[0].parentElement.remove();
    inMain[0].parentElement.remove();

    // F1 (content): surowe propozycje z pierwszych pozycji listy.
    const sug = await ctx.sendMessage({ type: MSG.SUGGEST_FIELDS, list: { itemSelector: c[0].itemSelector, selectorType: 'css' } });
    rawCandidates = JSON.parse(JSON.stringify((sug && sug.candidates) || []));
    assertEqual(sug && sug.items, 4, 'SUGGEST_FIELDS: przeanalizowano pozycje listy');
    assertTrue(rawCandidates.some((x) => x.attribute === 'src') && rawCandidates.some((x) => x.attribute === 'href'), 'surowi kandydaci: obraz (src) i link (href)');
    assertTrue(rawCandidates.every((x) => x.selector && Array.isArray(x.samples) && x.total === 4), 'każdy kandydat: selektor względny + próbki z 4 pozycji');
    const empty = await ctx.sendMessage({ type: MSG.SUGGEST_FIELDS, list: { itemSelector: '.nie-ma', selectorType: 'css' } });
    assertEqual(empty.candidates.length, 0, 'lista bez elementów → brak propozycji (bez błędu)');
    ctx.cleanup();
  }

  // ==================================================================
  suite('v0.1.47 F1 — shared/fieldSuggest.js: role, nazwy, filtry');
  {
    const { IonScrape: IS } = loadSuggestModule();
    const FS = IS.FieldSuggest;
    const out = FS.build(rawCandidates);
    const names = out.map((x) => x.name);
    assertTrue(names.includes('Tytuł') && names.includes('Cena') && names.includes('Link') && names.includes('Obraz') && names.includes('Data'), 'nazwy z ról: Tytuł, Cena, Link, Obraz, Data', names.join(', '));
    assertTrue(!names.some((n) => /^pole\d/i.test(n)), 'żadnej nazwy „poleN”');
    assertEqual(out[0].role, 'title', 'tytuł na pierwszym miejscu');
    assertTrue(!out.some((x) => x.preview.includes('Dodaj do koszyka')), 'stały napis (przycisk w każdej karcie) odrzucony');
    assertTrue(out.length <= FS.MAX, 'maks. 12 propozycji');
    assertEqual(out.find((x) => x.role === 'image').type, 'image', 'obraz dostaje typ „obraz”');
    // Pokrycie: pusta w większości pozycji → odrzucona.
    const sparse = FS.build([{ selector: 'em', attribute: 'text', samples: ['xyz', ''], total: 2, hints: {} }]);
    assertEqual(sparse.length, 0, 'kolumna pusta w połowie pozycji (pokrycie < 60%) odrzucona');
    const constant = FS.build([{ selector: 'span.badge', attribute: 'text', samples: ['Nowość', 'Nowość', 'Nowość'], total: 3, hints: {} }]);
    assertEqual(constant.length, 0, 'ten sam napis w każdej pozycji (etykieta) — nie jest kolumną danych');
    // Istniejące pola pomijane, nazwy bez kolizji.
    const again = FS.build(rawCandidates, { existing: [{ name: 'Tytuł', selector: out[0].selector, attribute: out[0].attribute }] });
    assertTrue(!again.some((x) => x.selector === out[0].selector && x.attribute === out[0].attribute), 'pole już w przepisie nie jest proponowane ponownie');
    assertTrue(!again.some((x) => x.name === 'Tytuł'), 'nazwa zajęta przez istniejące pole nie jest powtórzona');
    const dup = FS.build([
      { selector: 'p.a', attribute: 'text', samples: ['abc', 'def'], total: 2, hints: {} },
      { selector: 'p.b', attribute: 'text', samples: ['abc', 'def'], total: 2, hints: {} },
      { selector: 'p.c', attribute: 'text', samples: ['ghi', 'jkl'], total: 2, hints: {} },
    ]);
    assertEqual(dup.length, 2, 'te same wartości pod innym selektorem — jedna propozycja');
    assertEqual(dup.map((x) => x.name).join('|'), 'Tekst|Tekst 2', 'kolejne teksty numerowane („Tekst 2”)');
    const en = loadSuggestModule('en').IonScrape.FieldSuggest.build(rawCandidates);
    assertTrue(en.some((x) => x.name === 'Title') && en.some((x) => x.name === 'Price'), 'EN: Title, Price');
  }

  // ==================================================================
  suite('v0.1.47 F1/F2/U2/U3 — panel: propozycje do zatwierdzenia, zapis przed przebiegiem');
  {
    const recipes = { 'przyklad.test': [{ id: 'r-old', name: 'Stary', list: { itemSelector: 'li', selectorType: 'css' }, fields: [{ id: 'f1', name: 'a', selector: 'span', selectorType: 'css', attribute: 'text' }] }] };
    const ctx = await bootPopup({
      initialLocalStorage: { ionscrape_recipes: recipes },
      onTabMessage: (msg) => {
        if (msg.type === 'ionscrape/suggest-fields') return { candidates: rawCandidates, items: 4 };
        if (msg.type === 'ionscrape/preview-request') return { rows: [{ Tytuł: 'Rower miejski Alfa', Cena: '100,99 zł' }] };
        return { ok: true };
      },
    });
    const { window, P, mock } = ctx;
    const d = window.document;
    const toasts = () => [...d.querySelectorAll('#ion-toasts .ion-toast-text')].map((n) => n.textContent);

    // U4: ⚙ w nagłówku + przełącznik widoku w nagłówku panelu.
    const gear = d.querySelector('.ion-header #btn-open-settings');
    assertTrue(!!gear && /Ustawienia/.test(gear.getAttribute('aria-label')), '⚙ w nagłówku z nazwą dostępną z i18n');
    assertTrue(!!d.querySelector('.ion-header #ion-mode-switch'), 'przełącznik widoku prosty/pełny dostępny w nagłówku panelu');
    gear.click();
    await sleep(10);
    const created = Object.values(mock.createdTabs).map((x) => x.url);
    assertTrue(created.some((u) => u === 'chrome-extension://test/options/options.html'), '⚙ otwiera Ustawienia (bez openOptionsPage → karta options.html)');
    let opened = 0;
    mock.api.runtime.openOptionsPage = () => {
      opened++;
      return Promise.resolve();
    };
    gear.click();
    assertEqual(opened, 1, '⚙ używa chrome.runtime.openOptionsPage, gdy dostępne');
    d.querySelector('[data-ion-options="history-card"]').click();
    await sleep(10);
    assertTrue(Object.values(mock.createdTabs).some((x) => /options\.html#history-card$/.test(x.url)), 'link „Pełna historia” → Ustawienia#history-card');

    // U3: Uruchom bez listy / bez pól — komunikat, nie cisza.
    await P.onRun();
    assertTrue(/wskaż listę/i.test(P.els.runStatus.textContent) && toasts().some((x) => /wskaż listę/i.test(x)), 'Uruchom bez listy: powód w statusie i toast');
    assertTrue(!mock.sentToRuntime.some((m) => m.type === 'ionscrape/task-start'), 'Uruchom bez listy nie startuje zadania');

    // F1: po wyborze listy — propozycje, NIC nie trafia do przepisu.
    P.applyContainerResult({ itemSelector: 'div.card', matchCount: 4 });
    await sleep(30);
    const box = d.getElementById('field-suggest');
    assertTrue(!box.hidden, 'po wyborze listy widać „Proponowane kolumny”');
    assertEqual(P.state.recipe.fields.length, 0, 'propozycje NIE są dodawane automatycznie');
    await P.onRun();
    assertTrue(/co najmniej jedną kolumnę/i.test(P.els.runStatus.textContent), 'Uruchom bez pól: powód (krok 2)');
    const rows = [...d.querySelectorAll('#field-suggest-list .ion-field-suggest-item')];
    assertTrue(rows.length >= 5, 'lista propozycji z polami wyboru');
    const names = rows.map((r) => r.querySelector('.fs-name').value);
    assertTrue(names.includes('Tytuł') && names.includes('Cena'), 'nazwy sensowne (Tytuł, Cena), nie „Pole N”');
    // Odznacz „Data”, zmień nazwę ceny, dodaj.
    const dateRow = rows.find((r) => r.querySelector('.fs-name').value === 'Data');
    const cb = dateRow.querySelector('.fs-check');
    cb.checked = false;
    cb.dispatchEvent(new window.Event('change', { bubbles: true }));
    const priceName = rows.find((r) => r.querySelector('.fs-name').value === 'Cena').querySelector('.fs-name');
    priceName.value = 'Cena brutto';
    priceName.dispatchEvent(new window.Event('input', { bubbles: true }));
    const checkedN = P.state.fieldSuggest.filter((x) => x.checked).length;
    assertTrue(/\(\d+ kolumn/.test(d.getElementById('btn-suggest-add').textContent), 'przycisk pokazuje liczbę zaznaczonych (liczba mnoga)');
    d.getElementById('btn-suggest-add').click();
    await sleep(10);
    const fnames = P.state.recipe.fields.map((f) => f.name);
    assertEqual(P.state.recipe.fields.length, checkedN, 'dodano dokładnie zaznaczone kolumny');
    assertTrue(fnames.includes('Cena brutto') && !fnames.includes('Data'), 'poprawiona nazwa zachowana, odznaczona pominięta');
    assertTrue(box.hidden, 'po dodaniu propozycje znikają');

    // U2: widok prosty — wiersz pola ≤ 4 widoczne kontrolki.
    P.setUiMode('simple');
    const li = d.querySelector('#fields-list li.ion-field-row');
    const visibleControls = [...li.querySelectorAll('button, input, select, textarea')].filter(
      (el) => !el.closest('[data-ion-adv]') && el.style.display !== 'none' && !el.closest('[style*="display:none"]')
    );
    assertTrue(visibleControls.length <= 4, `wiersz pola w widoku prostym: ${visibleControls.length} ≤ 4 kontrolki (nazwa, co pobrać, usuń)`);
    assertTrue(!!li.querySelector('.field-value-preview') && !li.querySelector('.field-value-preview').closest('[data-ion-adv]'), 'podgląd wartości widoczny w widoku prostym');
    assertTrue(!!li.querySelector('[data-ion-adv] .field-selector') && !!li.querySelector('[data-ion-adv] .field-type-details') && !!li.querySelector('[data-ion-adv] .field-validation-details'), 'selektor, typ i walidacja → data-ion-adv');
    await sleep(400); // podgląd na żywo (debounce 300 ms)
    assertTrue(/Rower miejski Alfa/.test(d.querySelector('#fields-list .field-value-preview').textContent), 'podgląd wartości z pierwszego wiersza');
    P.state.recipe.fields[0].type = 'number';
    assertTrue(P.advancedFeaturesInUse().includes('typy pól'), 'ostrzeżenie widoku prostego zna typy pól');
    P.state.recipe.fields[0].type = 'text';
    P.setUiMode('full');

    // F2: wiersz zapisu widoczny PRZED przebiegiem.
    assertEqual(P.els.saveRecipeRow.style.display, '', 'zapis przepisu dostępny przed przebiegiem');
    P.els.recipeNameInput.value = '';
    P.state.recipe.name = '';
    const before = (mock.storage.local.ionscrape_recipes['przyklad.test'] || []).length;
    await P.onSaveRecipe();
    assertEqual(P.els.recipeNameInput.getAttribute('aria-invalid'), 'true', 'Zapisz bez nazwy: pole oznaczone (aria-invalid)');
    assertTrue(toasts().some((x) => /nazwę przepisu/i.test(x)), 'Zapisz bez nazwy: toast z powodem');
    assertEqual((mock.storage.local.ionscrape_recipes['przyklad.test'] || []).length, before, 'bez nazwy nic nie zapisano');
    P.els.recipeNameInput.value = 'Sklep rowerowy';
    await P.onSaveRecipe();
    const stored = mock.storage.local.ionscrape_recipes['przyklad.test'];
    assertEqual(stored.length, before + 1, 'przepis zapisany przed pierwszym przebiegiem');
    assertTrue(/Jeszcze nie uruchomiony/.test(P.els.recipeHealth.textContent), 'znacznik „jeszcze nie uruchomiony”');
    assertTrue(/Zapisz zmiany/.test(P.els.btnSaveRecipe.textContent) && P.els.btnSaveRecipeNew.style.display === '', 'zapisany przepis: „Zapisz zmiany” + „Zapisz jako nowy”');
    const firstId = P.state.recipe.id;
    P.els.recipeNameInput.value = 'Kopia';
    await P.onSaveRecipe({ asNew: true });
    const stored2 = mock.storage.local.ionscrape_recipes['przyklad.test'];
    assertTrue(stored2.length === before + 2 && P.state.recipe.id !== firstId && stored2.some((r) => r.id === firstId), '„Zapisz jako nowy” — nowe id, oryginał zostaje');

    // U3: akcje paska przepisów bez wybranego przepisu.
    d.getElementById('recipe-select').value = '';
    await P.onLoadRecipe();
    assertTrue(/wybierz przepis/i.test(P.els.recipeHealth.textContent), 'Wczytaj bez wyboru: powód');
    P.els.recipeHealth.textContent = '';
    await P.onRerunRecipe();
    assertTrue(/wybierz przepis/i.test(P.els.recipeHealth.textContent), 'Uruchom w tle bez wyboru: powód');
    P.els.recipeHealth.textContent = '';
    const n0 = mock.storage.local.ionscrape_recipes['przyklad.test'].length;
    await P.onDeleteRecipe();
    assertTrue(/wybierz przepis/i.test(P.els.recipeHealth.textContent) && mock.storage.local.ionscrape_recipes['przyklad.test'].length === n0, 'Usuń bez wyboru: powód, nic nie usunięto');

    // F3: „Kopiuj (TSV)” i JSONL.
    let copied = null;
    P.copyTextToClipboard = async (text) => {
      copied = text;
      return true;
    };
    await P.onCopyResultsTsv();
    assertTrue(/Brak wierszy/.test(P.els.exportStatus.textContent), 'Kopiuj bez wyników: powód');
    P.state.job = { finished: true, status: 'done', rows: [{ Tytuł: 'A\tB', Cena: 1 }, { Tytuł: 'C\nD', Cena: 2 }] };
    await P.onCopyResultsTsv();
    assertEqual(copied, 'Tytuł\tCena\nA B\t1\nC D\t2', 'TSV: nagłówki + wiersze, tabulatory/nowe linie w wartościach zamienione na spację');
    assertTrue(/2 wiersze × 2 kolumny/.test(P.els.exportStatus.textContent), 'status kopiowania z liczbą mnogą');
    assertTrue(!!d.getElementById('btn-copy-tsv') && !!d.getElementById('btn-export-jsonl') && !!d.getElementById('btn-batch-copy-tsv'), 'przyciski TSV/JSONL w kroku 5 i w partii');
    const jsonl = window.IonScrape.Export.rowsToJsonl([{ a: 'x\ny' }, { a: 2 }]);
    assertEqual(jsonl, '{"a":"x\\ny"}\n{"a":2}\n', 'JSONL: jeden obiekt na linię, nowa linia w wartości escapowana');
    assertEqual(window.IonScrape.Export.rowsToJsonl([]), '', 'JSONL bez wierszy — pusty');

    // F4b: „Ostatnie przebiegi”.
    await window.IonScrape.History.addRun({ recipeName: 'Sklep rowerowy', hostname: 'przyklad.test', url: 'https://przyklad.test/lista', status: 'done', rowCount: 2, startedAt: 1, finishedAt: Date.now(), source: 'manual' }, [{ a: 1 }, { a: 2 }]);
    await window.IonScrape.History.addRun({ recipeName: 'Inna domena', hostname: 'inna.test', url: 'https://inna.test/', status: 'done', rowCount: 1, finishedAt: Date.now(), source: 'manual' }, [{ a: 1 }]);
    const runs = await P.renderRecentRuns();
    assertEqual(runs.length, 1, 'ostatnie przebiegi tylko tej domeny');
    assertTrue(/Sklep rowerowy/.test(d.getElementById('recent-runs-list').textContent) && /2 wiersze/.test(d.getElementById('recent-runs-list').textContent), 'wpis: nazwa + liczba wierszy');
    copied = null;
    d.querySelector('#recent-runs-list .rr-tsv').click();
    await sleep(20);
    assertEqual(copied, 'a\n1\n2', 'kopiowanie TSV z historii w panelu');
    assertTrue(mock.sentToRuntime.some((m) => m.type === 'ionscrape/run-badge-seen'), 'otwarcie panelu gasi znacznik „zakończono” (RUN_BADGE_SEEN)');
    ctx.cleanup();
  }

  // ==================================================================
  suite('v0.1.47 F4 — badge: reguła pierwszeństwa (shared/dataAlerts.js)');
  {
    const env = loadContentScripts('<!doctype html><body></body>', ['shared/strings.js', 'shared/dataAlerts.js']);
    const DA = env.IonScrape.DataAlerts;
    const done = { state: 'done', rows: 12, name: 'Sklep' };
    const a = DA.badgeState({ alerts: [{ severity: 'warn' }], running: 2, signal: done });
    assertEqual(a.kind + a.text, 'alerts1', 'alerty danych wygrywają z zadaniem i znacznikiem');
    const r = DA.badgeState({ alerts: [], running: 1, signal: done });
    assertEqual(r.text, '…', 'trwa zadanie → „…”');
    const s = DA.badgeState({ alerts: [], running: 0, signal: done });
    assertTrue(s.text === '✓' && /Sklep/.test(s.title) && /12 wierszy/.test(s.title), 'zakończone → „✓”, tytuł: przepis + liczba wierszy');
    const f = DA.badgeState({ alerts: [], running: 0, signal: { state: 'failed', rows: 0, name: 'X' } });
    assertEqual(f.text, '✕', 'błąd zadania → „✕”');
    const n = DA.badgeState({});
    assertTrue(n.text === '' && n.kind === 'none', 'nic → pusty badge');
    assertTrue(DA.badgeState({ alerts: new Array(120).fill({ severity: 'error' }) }).text === '99+', '>99 alertów → „99+”');
  }

  // ==================================================================
  suite('v0.1.47 — logo ion301: lokalny plik, alt z i18n, zwykły link');
  {
    const isLocal = (src) => !!src && !/^(https?:)?\/\//i.test(src) && !/^data:/i.test(src);
    for (const lang of ['pl', 'en']) {
      const ctx = await bootPopup({ lang });
      const d = ctx.window.document;
      const img = d.querySelector('.ion-footer img.ion-brand-logo');
      const alt = makeI18n(lang).getMessage('brandLogoAlt');
      assertTrue(!!img, `[${lang}] logo w stopce panelu`);
      assertEqual(img && img.getAttribute('alt'), alt, `[${lang}] alt logo z _locales`);
      assertTrue(img && isLocal(img.getAttribute('src')) && /assets\/ion301-logo-light-bg\.svg$/.test(img.getAttribute('src')), `[${lang}] src lokalny (assets/), bez zewnętrznego adresu`);
      const source = d.querySelector('.ion-footer picture source');
      assertTrue(!!source && /prefers-color-scheme: dark/.test(source.getAttribute('media')) && isLocal(source.getAttribute('srcset')), `[${lang}] wariant dla trybu ciemnego (lokalny)`);
      const a = img && img.closest('a');
      assertTrue(!!a && /^https:\/\/ion301\.com\//.test(a.href) && a.target === '_blank' && /noopener/.test(a.rel), `[${lang}] logo = zwykły link do ion301.com (nowa karta, noopener)`);
      ctx.cleanup();
    }
    const opt = await bootOptions({});
    const himg = opt.doc.querySelector('.ion-header img.ion-brand-logo');
    assertTrue(!!himg && isLocal(himg.getAttribute('src')) && /ion301-logo-dark-bg\.svg$/.test(himg.getAttribute('src')), 'Ustawienia: logo w nagłówku (lokalny wariant na ciemne tło)');
    assertEqual(himg && himg.getAttribute('alt'), makeI18n('pl').getMessage('brandLogoAlt'), 'Ustawienia: alt z _locales');
    opt.cleanup();
    for (const f of ['assets/ion301-logo-light-bg.svg', 'assets/ion301-logo-dark-bg.svg']) {
      const svg = fs.readFileSync(path.join(ROOT, f), 'utf8');
      assertTrue(fs.statSync(path.join(ROOT, f)).size < 100 * 1024, `${f} < 100 KB`);
      assertTrue(!/<script|<image|xlink:href|href=|@import|url\(/i.test(svg), `${f}: bez skryptów i zasobów zewnętrznych`);
    }
  }

  // ==================================================================
  suite('v0.1.47 — manifest, Ustawienia (kotwice), ZIP bez narzędzi deweloperskich');
  {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assertEqual(manifest.minimum_chrome_version, '116', 'minimum_chrome_version = 116 (sidePanel.open)');
    assertEqual(manifest.version, pkg.version, 'wersja manifestu = package.json');
    assertTrue(!manifest.commands && !manifest.content_scripts && !manifest.host_permissions && !manifest.web_accessible_resources, 'bez commands / content_scripts / host_permissions / WAR');
    const opt = fs.readFileSync(path.join(ROOT, 'options/options.html'), 'utf8');
    for (const id of ['history-card', 'tasks-card', 'alerts-card', 'recipes-card']) assertTrue(opt.includes(`id="${id}"`), `Ustawienia: kotwica #${id} dla linków z panelu`);
    const zip = fs.readFileSync(path.join(ROOT, 'scripts/build-zip.sh'), 'utf8');
    const files = zip.match(/FILES=\(([\s\S]*?)\)/)[1];
    assertTrue(!/tests|node_modules|\.github|e2e|package/.test(files), 'build-zip.sh nie pakuje testów, node_modules, .github, E2E ani package.json');
  }
};

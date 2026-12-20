/*
 * „Warstwa nad stroną” w content scripcie (v0.1.43) — PRAWDZIWA lista
 * plików wstrzykiwanych (CONTENT_FILES z popup/modules/core.js) w jsdom:
 * znaczniki w zamkniętym shadow DOM (render, podgląd, brak ingerencji w
 * układ strony, odwracalność), plakietka domeny/strony, encje po linku i po
 * wartości klucza, element z kotwicą, linki w shadow DOM, ramka (osobny
 * dokument), reguły ukrywania (arkusz, XPath, treść/regex, tag, zwiń z
 * „pokaż”, przyciemnij, licznik, pełne przywrócenie, ReDoS), obserwator
 * mutacji bez pętli i z limitem, zbieranie danych (domyślnie bez pomijania,
 * opcja „pomijaj ukryte regułą”), tryb wskazywania (LAYER_PICK).
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { suite, assertEqual, assertDeepEqual, assertTrue } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

function contentFiles() {
  const src = fs.readFileSync(path.join(ROOT, 'popup/modules/core.js'), 'utf8');
  const block = src.match(/CONTENT_FILES:\s*\[([\s\S]*?)\]/)[1];
  return [...block.matchAll(/'([^']+\.js)'/g)].map((m) => m[1]);
}

// Strona z content scriptem; storage = wspólny obiekt danych (jak chrome.storage.local).
function loadPage(html, { url = 'https://sklep.test/lista', data = {}, build = null } = {}) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.console.log = () => {};
  if (!w.CSS || !w.CSS.escape) w.CSS = { escape: (s) => String(s).replace(/([^\w-])/g, '\\$1') };
  let listener = null;
  const changeListeners = [];
  const store = { data };
  w.chrome = {
    runtime: { getManifest: () => ({ version: 't' }), sendMessage: () => {}, lastError: null, onMessage: { addListener: (fn) => (listener = fn) } },
    storage: {
      local: {
        get: (keys, cb) => {
          const out = {};
          for (const k of [].concat(keys)) if (k in store.data) out[k] = JSON.parse(JSON.stringify(store.data[k]));
          setTimeout(() => cb(out), 0);
        },
        set: () => {
          throw new Error('content script NIE może zapisywać storage');
        },
      },
      session: { get: (k, cb) => cb({}), set: async () => {}, remove: async () => {} },
      onChanged: { addListener: (fn) => changeListeners.push(fn) },
    },
  };
  if (build) build(w.document, w);
  for (const f of contentFiles()) w.eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  const send = (msg) =>
    new Promise((resolve) => {
      const keep = listener(msg, {}, resolve);
      if (keep !== true) setTimeout(() => resolve(undefined), 0);
    });
  // Zmiana danych „w storage” + zdarzenie onChanged (jak po zapisie w panelu).
  const update = async (patch) => {
    Object.assign(store.data, patch);
    for (const fn of changeListeners) fn(Object.fromEntries(Object.keys(patch).map((k) => [k, { newValue: patch[k] }])), 'local');
    await tick(30);
  };
  return { w, d: w.document, IS: w.IonScrape, PL: w.IonScrape.PageLayer, send, update, store };
}

function ann(list) {
  return { ionscrape_annotations: { schemaVersion: 1, items: list } };
}
function rules(list) {
  return { ionscrape_hide_rules: { schemaVersion: 1, rules: list } };
}

const LIST = `
  <h1>Ogłoszenia</h1>
  <ul id="lista">
    <li class="item" id="i1" style="color: red;"><a class="t" href="https://profil.test/jan?utm_source=lista">Jan Kowalski</a> <span class="kod">SKU-1</span> <em>Sponsorowane</em></li>
    <li class="item" id="i2"><a class="t" href="https://profil.test/anna">Anna Nowak</a> <span class="kod">SKU-2</span></li>
    <li class="item" id="i3"><a class="t" href="https://konkurent.test/oferta/9">Oferta konkurencji</a> <span class="kod">SKU-3</span></li>
    <li class="item ad" id="i4"><span class="kod">AD</span> Reklama</li>
  </ul>
  <div class="baner">Wielka Promocja</div>`;

module.exports = async function run() {
  const MSG_STATUS = 'ionscrape/layer-status';

  suite('nakładka — znaczniki w zamkniętym shadow DOM, podgląd, brak ingerencji w układ');
  {
    const data = {
      ...ann([
        { scope: 'entity', target: { url: 'https://www.profil.test/jan/' }, tags: ['lead', 'ważne'], rating: 4, note: 'Notatka <img src=x onerror="window.__xss=1"> o Janie' },
        { scope: 'domain', target: { host: 'www.sklep.test' }, tags: ['konkurencja'], note: 'Sklep konkurenta' },
        { scope: 'element', target: { url: 'https://sklep.test/lista', selector: 'div.baner', anchor: 'Wielka Promocja' }, tags: ['do sprawdzenia'] },
        { scope: 'entity', target: { host: 'sklep.test', value: 'sku-2', field: 'kod', locator: { itemSelector: 'li.item', selector: 'span.kod', attribute: 'text' } }, tags: ['klient'] },
        { scope: 'page', target: { url: 'https://sklep.test/inna' }, note: 'inna strona' },
      ]),
    };
    const p = loadPage(LIST, { data });
    const bodyBefore = p.d.body.innerHTML;
    const s = await p.send({ type: MSG_STATUS });
    assertTrue(s && s.ok && s.overlay, 'nakładka włączona sama (strona ma adnotacje)');
    const host = p.d.getElementById(p.PL.HOST_ID);
    assertTrue(!!host && host.parentNode === p.d.documentElement, 'host nakładki poza <body> (dziecko <html>)');
    assertTrue(host.shadowRoot === null, 'shadow DOM ZAMKNIĘTY — strona nie odczyta notatek przez element.shadowRoot');
    assertTrue(/position:\s*fixed/.test(host.getAttribute('style')) && /width:\s*0/.test(host.getAttribute('style')) && /pointer-events:\s*none/.test(host.getAttribute('style')), 'host: fixed, zerowy rozmiar, bez przechwytywania zdarzeń');
    assertEqual(p.d.body.innerHTML, bodyBefore, 'treść <body> nietknięta (żadnych wstawek w układ strony)');
    const root = p.PL._debug.root();
    const badges = [...root.querySelectorAll('.b')];
    assertEqual(s.badges, 3, 'znaczniki: encja po linku (z utm/www), element z kotwicą, encja po wartości klucza');
    assertTrue(badges.some((b) => /lead, ważne ★4 📝/.test(b.textContent)), 'znacznik: tagi, ocena i ikona notatki');
    assertTrue(badges.some((b) => /klient/.test(b.textContent)) && badges.some((b) => /do sprawdzenia/.test(b.textContent)), 'znaczniki encji po kluczu i elementu');
    assertTrue(/konkurencja/.test(root.querySelector('.chip').textContent) && root.querySelector('.chip').style.display === 'flex', 'plakietka domeny');
    const target = badges.find((b) => /lead/.test(b.textContent));
    target.dispatchEvent(new p.w.Event('mouseenter'));
    const tip = root.querySelector('.tip');
    assertTrue(tip.style.display === 'block' && /o Janie/.test(tip.textContent), 'podgląd po najechaniu (notatka)');
    assertTrue(!tip.querySelector('img') && !p.w.__xss, 'notatka jako TEKST — bez wstrzyknięcia HTML');
    target.dispatchEvent(new p.w.Event('mouseleave'));
    assertEqual(tip.style.display, 'none', 'podgląd chowa się');
    let pageClicks = 0;
    p.d.addEventListener('click', () => pageClicks++);
    target.dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, composed: true }));
    assertEqual(pageClicks, 0, 'kliknięcie w znacznik nie trafia do strony');
    assertEqual(p.d.getElementById('i1').getAttribute('style'), 'color: red;', 'element strony bez zmian stylu (znaczniki są w osobnej warstwie)');
    // Wyłączenie nakładki dla domeny → pełne sprzątnięcie.
    await p.update({ ionscrape_layer_settings: { domains: { 'sklep.test': { overlay: false, hide: true } } } });
    assertTrue(!p.d.getElementById(p.PL.HOST_ID), 'wyłączenie nakładki dla domeny usuwa host');
    assertEqual(p.d.body.innerHTML, bodyBefore, 'po wyłączeniu strona identyczna jak przed');
    await p.update({ ionscrape_layer_settings: { overlay: false } });
    assertTrue(!(await p.send({ type: MSG_STATUS })).overlay, 'globalne wyłączenie nakładki');
    p.w.close();
  }

  suite('nakładka — brak adnotacji = brak hosta; ramka i shadow DOM');
  {
    const p = loadPage(LIST, { data: {} });
    const s = await p.send({ type: MSG_STATUS });
    assertTrue(s.ok && !s.overlay && !p.d.getElementById(p.PL.HOST_ID), 'strona bez adnotacji i reguł — nakładka nic nie dodaje');
    p.w.close();
    // Ramka = osobny dokument z własnym content scriptem: widzi tylko swój adres.
    const data = ann([
      { scope: 'page', target: { url: 'https://widget.test/ramka.html' }, tags: ['ważne'], note: 'ramka' },
      { scope: 'page', target: { url: 'https://sklep.test/lista' }, tags: ['lead'] },
    ]);
    const frame = loadPage('<p>widżet</p>', { url: 'https://widget.test/ramka.html', data });
    const fs1 = await frame.send({ type: MSG_STATUS });
    assertEqual(fs1.pageAnnotations.length, 1, 'ramka: tylko adnotacja adresu ramki');
    assertTrue(/ważne/.test(frame.PL._debug.root().querySelector('.chip').textContent), 'ramka: plakietka w dokumencie ramki');
    frame.w.close();
    // Link w otwartym shadow root → znacznik.
    const sh = loadPage('<div id="host"></div>', {
      data: ann([{ scope: 'entity', target: { url: 'https://profil.test/cien' }, tags: ['lead'] }]),
      build: (d) => {
        const root = d.getElementById('host').attachShadow({ mode: 'open' });
        root.innerHTML = '<a href="https://profil.test/cien">w cieniu</a><span class="ad">reklama w cieniu</span>';
      },
    });
    const ss = await sh.send({ type: MSG_STATUS });
    assertEqual(ss.badges, 1, 'link wewnątrz otwartego shadow root dostaje znacznik');
    sh.w.close();
  }

  suite('reguły ukrywania — arkusz, XPath, treść/regex, tag, tryby, licznik, pełne przywrócenie');
  {
    const data = {
      ...ann([{ scope: 'entity', target: { url: 'https://konkurent.test/oferta/9' }, tags: ['odrzucone'] }]),
      ...rules([
        { id: 'r-sheet', host: 'sklep.test', kind: 'selector', selector: 'li.ad', mode: 'hide' },
        { id: 'r-text', host: 'sklep.test', kind: 'text', itemSelector: 'li.item', text: 'sponsorowane', mode: 'collapse' },
        { id: 'r-tag', host: 'sklep.test', kind: 'tag', itemSelector: 'li.item', tag: 'odrzucone', mode: 'dim' },
        { id: 'r-xpath', host: 'sklep.test', kind: 'selector', selector: '//h1', selectorType: 'xpath', mode: 'hide' },
        { id: 'r-other-path', host: 'sklep.test', path: '/blog/*', kind: 'selector', selector: 'ul', mode: 'hide' },
        { id: 'r-evil', host: 'sklep.test', kind: 'selector', selector: 'li{} body{background:url(https://zly.test/)} a', mode: 'hide' },
        { id: 'r-redos', host: 'sklep.test', kind: 'text', itemSelector: 'li', text: '(a+)+$', isRegex: true },
      ]),
    };
    const p = loadPage(LIST, { data });
    const html0 = p.d.getElementById('lista').outerHTML.replace(/\s+/g, ' ');
    const s = await p.send({ type: MSG_STATUS });
    const sheet = p.d.getElementById(p.PL.STYLE_ID);
    assertTrue(!!sheet && sheet.parentNode === p.d.head && /li\.ad \{ display: none !important; \}/.test(sheet.textContent), 'prosty selektor CSS → wstrzyknięty arkusz stylów w <head>');
    assertTrue(!/zly\.test/.test(sheet.textContent), 'selektor z „{}”/url() NIE trafia do arkusza (brak wstrzyknięcia CSS)');
    assertEqual(p.w.getComputedStyle(p.d.getElementById('i4')).display, 'none', 'reklama ukryta przez arkusz');
    const i1 = p.d.getElementById('i1');
    assertEqual(i1.getAttribute(p.PL.ATTR), 'collapse', 'reguła treściowa: element listy z tekstem „Sponsorowane” zwinięty');
    assertTrue(/max-height: 1\.8em !important/.test(i1.getAttribute('style')), 'zwinięcie stylem inline');
    assertEqual(p.d.getElementById('i3').getAttribute(p.PL.ATTR), 'dim', 'reguła po tagu: element z linkiem do encji „odrzucone” przyciemniony');
    assertEqual(p.d.querySelector('h1').getAttribute(p.PL.ATTR), 'hide', 'reguła XPath');
    assertTrue(!p.d.getElementById('i2').hasAttribute(p.PL.ATTR), 'element niepasujący nietknięty');
    assertTrue(!s.rules.includes('r-other-path') && !s.rules.includes('r-redos'), 'reguła innej ścieżki nie działa; reguła ReDoS odrzucona już przy wczytaniu');
    assertEqual(s.byRule['r-sheet'], 1, 'licznik reguły arkusza');
    assertEqual(s.hidden, 4, 'licznik „ukryto N elementów” (arkusz + oznaczone; zły selektor nic nie ukrywa)');
    // Przycisk „pokaż” dla zwiniętego elementu (w shadow DOM).
    const root = p.PL._debug.root();
    const rv = root.querySelector('.rv');
    assertTrue(!!rv, 'zwinięty element ma przycisk „pokaż” w warstwie');
    rv.click();
    await tick(5);
    assertEqual(i1.getAttribute('style'), 'color: red;', '„pokaż”: oryginalny styl przywrócony');
    // Pełne wyłączenie reguł domeny → strona identyczna.
    await p.update({ ionscrape_layer_settings: { domains: { 'sklep.test': { overlay: true, hide: false } } } });
    assertTrue(!p.d.getElementById(p.PL.STYLE_ID), 'arkusz ukrywania usunięty');
    assertEqual(p.d.querySelectorAll(`[${p.PL.ATTR}]`).length, 0, 'brak znaczników ukrycia');
    assertEqual(p.d.getElementById('lista').outerHTML.replace(/\s+/g, ' '), html0, 'lista identyczna jak przed (style i atrybuty w pełni przywrócone)');
    assertTrue(!p.d.querySelector('h1').hasAttribute('style'), 'element bez atrybutu style dostał go z powrotem jako brak');
    // Włączenie ponownie i „pokaż chwilowo wszystko”.
    await p.update({ ionscrape_layer_settings: {} });
    assertEqual((await p.send({ type: MSG_STATUS })).hidden, 3, 'ponowne włączenie — te same elementy, poza odsłoniętym „pokaż” (wybór użytkownika zostaje)');
    const rev = await p.send({ type: 'ionscrape/layer-reveal', show: true });
    assertTrue(rev.revealAll && !rev.hide && !p.d.getElementById(p.PL.STYLE_ID) && !p.d.querySelector(`[${p.PL.ATTR}]`), '„pokaż chwilowo wszystko” zdejmuje całe ukrywanie');
    const back = await p.send({ type: 'ionscrape/layer-reveal', show: false });
    assertTrue(back.hide && back.hidden === 4, 'przywrócenie ukrywania (także elementu odsłoniętego „pokaż”)');
    // Test reguły z panelu.
    const t1 = await p.send({ type: 'ionscrape/layer-test-rule', rule: { host: 'sklep.test', kind: 'selector', selector: 'li.item' } });
    assertDeepEqual([t1.ok, t1.count, t1.sheet], [true, 4, true], 'test reguły: liczba dopasowań');
    const t2 = await p.send({ type: 'ionscrape/layer-test-rule', rule: { host: 'sklep.test', kind: 'text', itemSelector: 'li', text: '(x+)+y', isRegex: true } });
    assertTrue(!t2.ok && /odrzucone/.test(t2.errors.join(' ')), 'test reguły z ReDoS: odrzucona z komunikatem');
    p.w.close();
  }

  suite('obserwator mutacji — debounce, bez pętli, limit przebiegów, nowe elementy');
  {
    const data = rules([{ id: 'r-text', host: 'sklep.test', kind: 'text', itemSelector: 'li.item', text: 'sponsorowane' }]);
    const p = loadPage(LIST, { data });
    p.PL.LIMITS.debounceMs = 20;
    await p.send({ type: MSG_STATUS });
    const st = p.PL._debug.state;
    const before = st.applyCount;
    await tick(150);
    assertEqual(st.applyCount, before, 'własne zmiany (atrybuty, <head>, host) nie wywołują kolejnych przebiegów — brak pętli');
    const li = p.d.createElement('li');
    li.className = 'item';
    li.id = 'i9';
    li.textContent = 'Nowe — SPONSOROWANE';
    p.d.getElementById('lista').appendChild(li);
    await tick(80);
    assertEqual(li.getAttribute(p.PL.ATTR), 'hide', 'element doładowany dynamicznie ukryty po debounce');
    assertEqual(st.applyCount, before + 1, 'dokładnie jeden przebieg na serię zmian');
    for (let i = 0; i < 5; i++) p.d.getElementById('lista').appendChild(p.d.createElement('i'));
    await tick(80);
    assertEqual(st.applyCount, before + 2, 'seria szybkich zmian scalona w jeden przebieg');
    p.PL.LIMITS.maxRunsPerWindow = 3;
    p.PL.LIMITS.cooldownMs = 100000;
    for (let i = 0; i < 6; i++) {
      p.d.getElementById('lista').appendChild(p.d.createElement('b'));
      await tick(40);
    }
    assertTrue(st.throttled && (await p.send({ type: MSG_STATUS })).throttled, 'strona zmieniająca się bez przerwy — przerwa w odświeżaniu (limit przebiegów)');
    const frozen = st.applyCount;
    p.d.getElementById('lista').appendChild(p.d.createElement('b'));
    await tick(60);
    assertEqual(st.applyCount, frozen, 'w czasie przerwy brak kolejnych przebiegów');
    p.w.close();
  }

  suite('zbieranie danych — ukryte regułą domyślnie zbierane; opcja „pomijaj ukryte regułą”');
  {
    const data = rules([
      { id: 'r1', host: 'sklep.test', kind: 'selector', selector: 'li.ad', mode: 'hide' },
      { id: 'r2', host: 'sklep.test', kind: 'text', itemSelector: 'li.item', text: 'Sponsorowane', mode: 'collapse' },
      { id: 'r3', host: 'sklep.test', kind: 'text', itemSelector: 'li.item', text: 'Anna', mode: 'dim' },
    ]);
    const p = loadPage(LIST, { data });
    await p.send({ type: MSG_STATUS });
    const recipe = { list: { itemSelector: 'li.item', selectorType: 'css' }, fields: [{ name: 'kod', selector: 'span.kod', selectorType: 'css', attribute: 'text', type: 'text' }] };
    const all = await p.send({ type: 'ionscrape/extract-page', recipe });
    assertDeepEqual(all.rows.map((r) => r.kod), ['SKU-1', 'SKU-2', 'SKU-3', 'AD'], 'domyślnie: ukrywanie dotyczy tylko widoku — wszystkie wiersze zebrane');
    const skip = await p.send({ type: 'ionscrape/extract-page', recipe: { ...recipe, layer: { skipHidden: true } } });
    assertDeepEqual(skip.rows.map((r) => r.kod), ['SKU-2', 'SKU-3'], 'skipHidden: pominięte ukryte (arkusz) i zwinięte; przyciemnione zostają');
    const prev = await p.send({ type: 'ionscrape/preview-request', recipe: { ...recipe, layer: { skipHidden: true } } });
    assertEqual(prev.rows.length, 2, 'podgląd też respektuje opcję');
    // Tabela: wiersz ukryty regułą liczony jako widoczny (tylko widok), chyba że skipHidden.
    const t = loadPage('<table id="t"><tr><th>A</th></tr><tr class="x"><td>1</td></tr><tr><td>2</td></tr></table>', { data: rules([{ host: 'sklep.test', kind: 'selector', selector: 'tr.x', mode: 'hide' }]) });
    await t.send({ type: MSG_STATUS });
    const trecipe = { source: 'table', list: { itemSelector: '#t', selectorType: 'css' }, table: { selector: '#t', header: 'auto', skipHidden: true }, fields: [] };
    const tr1 = await t.send({ type: 'ionscrape/extract-page', recipe: trecipe });
    const tr2 = await t.send({ type: 'ionscrape/extract-page', recipe: { ...trecipe, layer: { skipHidden: true } } });
    assertDeepEqual([tr1.rows.length, tr2.rows.length], [2, 1], 'tabela: ukryty regułą wiersz zebrany domyślnie, pominięty z opcją');
    t.w.close();
    // Bez wczytanych reguł (pierwsze zbieranie po załadowaniu) — odpowiedź czeka na nakładkę.
    const fresh = loadPage(LIST, { data });
    const quick = await fresh.send({ type: 'ionscrape/extract-page', recipe: { ...recipe, layer: { skipHidden: true } } });
    assertEqual(quick.rows.length, 2, 'zbieranie z opcją czeka na wczytanie reguł (brak wyścigu)');
    fresh.w.close();
    p.w.close();
  }

  suite('tryb dodawania — wskazanie linku/elementu (LAYER_PICK)');
  {
    const p = loadPage(LIST, { data: {} });
    await p.send({ type: MSG_STATUS });
    const el = p.d.querySelector('#i2 .kod');
    p.d.elementFromPoint = () => el;
    const pending = p.send({ type: 'ionscrape/layer-pick', keyRecipe: { list: { itemSelector: 'li.item', selectorType: 'css' }, field: { name: 'kod', selector: 'span.kod', selectorType: 'css', attribute: 'text' } } });
    await tick(5);
    el.dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    const res = await pending;
    assertTrue(res && res.ok && res.link === '' && res.keyValue === 'SKU-2' && res.keyField === 'kod', 'wskazanie elementu listy: wartość pola klucza przepisu');
    assertTrue(res.locator && res.locator.itemSelector === 'li.item' && res.locator.selector === 'span.kod', 'lokalizator wartości (do znaczników po zmianie układu)');
    assertTrue(res.repeat && res.repeat.count >= 4 && !!res.selector, 'selektor elementu i „wszystkie podobne” (do reguły ukrywania)');
    const linkEl = p.d.querySelector('#i1 a');
    p.d.elementFromPoint = () => linkEl;
    const pending2 = p.send({ type: 'ionscrape/layer-pick' });
    await tick(5);
    linkEl.dispatchEvent(new p.w.MouseEvent('click', { bubbles: true, cancelable: true }));
    const res2 = await pending2;
    assertTrue(res2.link.startsWith('https://profil.test/jan') && res2.linkText === 'Jan Kowalski', 'wskazanie linku: adres encji');
    const pending3 = p.send({ type: 'ionscrape/layer-pick' });
    await tick(5);
    p.d.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assertTrue((await pending3).cancelled, 'Esc anuluje wskazywanie');
    p.w.close();
  }

  suite('nakładka bez chrome.storage — brak błędów');
  {
    const dom = new JSDOM(LIST, { url: 'https://sklep.test/', runScripts: 'outside-only' });
    const w = dom.window;
    w.console.log = () => {};
    w.chrome = { runtime: { getManifest: () => ({ version: 't' }), onMessage: { addListener() {} } } };
    let err = null;
    try {
      for (const f of contentFiles()) w.eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
      await w.IonScrape.PageLayer.ready();
    } catch (e) {
      err = e;
    }
    assertTrue(!err && !w.document.getElementById('ionscrape-layer-host'), 'bez storage: nic nie jest dodawane, bez wyjątku');
    w.close();
  }
};

module.exports.loadLayerPage = loadPage;
module.exports.contentFiles = contentFiles;

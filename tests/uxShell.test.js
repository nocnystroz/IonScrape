/*
 * v0.1.45 — UX panelu i Ustawień na PRAWDZIWYCH plikach (jsdom):
 *  - podstawy dostępności: dostępna nazwa każdego przycisku, etykieta każdego
 *    pola formularza, zakładki z rolami i aria-selected, region na żywo,
 *    zwijane karty z aria-expanded/aria-controls, <html lang>,
 *  - zakładki (klik, strzałki, Home/End) i zapamiętanie ostatniej zakładki
 *    per karta przeglądarki pod osobnym, wersjonowanym kluczem UI,
 *  - widok prosty/pełny (data-ion-adv) i ostrzeżenie o ukrytych funkcjach,
 *  - zwinięcie karty zapamiętane, znaczniki stanu kroków z liczbą mnogą,
 *  - „Zacznij tutaj” i stan pusty bez zgody na domenę,
 *  - „Zacznij od nowa” i „Usuń przepis” z „Cofnij”,
 *  - IonScrape.plural (PL: 1 pole / 2 pola / 5 pól / 22 pola; EN: 1 field / 2 fields),
 *  - tryb ciemny i tokeny CSS w jednym miejscu, prefers-reduced-motion,
 *  - wskazówka na stronie w trybie wskazywania (overlay) z „Esc anuluje”,
 *  - dwuetapowe potwierdzenie usuwania w Ustawieniach.
 */
const fs = require('fs');
const path = require('path');
const { suite, assertEqual, assertTrue, check } = require('./helpers');
const { bootPopup } = require('./popup.test');
const { bootOptions } = require('./options.test');
const { loadContentScripts } = require('./helpers');
const { makeI18n } = require('./i18nMock');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Dostępna nazwa (uproszczony algorytm accname): aria-labelledby, aria-label,
// <label for>, otaczający <label>, tekst, title, placeholder (pola).
function accessibleName(el, doc) {
  const lb = el.getAttribute('aria-labelledby');
  if (lb) {
    const txt = lb.split(/\s+/).map((id) => (doc.getElementById(id) || {}).textContent || '').join(' ').trim();
    if (txt) return txt;
  }
  const al = (el.getAttribute('aria-label') || '').trim();
  if (al) return al;
  if (el.id) {
    const lab = doc.querySelector(`label[for="${el.id}"]`);
    if (lab && lab.textContent.trim()) return lab.textContent.trim();
  }
  const wrap = el.closest('label');
  if (wrap && wrap.textContent.trim()) return wrap.textContent.trim();
  if (el.tagName === 'BUTTON' && el.textContent.trim()) return el.textContent.trim();
  return (el.getAttribute('title') || '').trim();
}

function unnamed(doc, root) {
  const controls = [...root.querySelectorAll('button, input:not([type="hidden"]):not([type="file"]), select, textarea')];
  return controls.filter((el) => !accessibleName(el, doc)).map((el) => el.id || el.className || el.tagName);
}

module.exports = async function run() {
  suite('UX v0.1.45 — liczba mnoga (IonScrape.plural, klucze _one/_few/_many/_other w _locales)');
  {
    const pl = loadContentScripts('<p></p>', ['shared/strings.js']).IonScrape;
    assertEqual(pl.plural('cntField', 1), '1 pole', 'PL: 1 pole');
    assertEqual(pl.plural('cntField', 2), '2 pola', 'PL: 2 pola');
    assertEqual(pl.plural('cntField', 5), '5 pól', 'PL: 5 pól');
    assertEqual(pl.plural('cntField', 12), '12 pól', 'PL: 12 pól (nastki)');
    assertEqual(pl.plural('cntField', 22), '22 pola', 'PL: 22 pola');
    assertEqual(pl.plural('cntRow', 0), '0 wierszy', 'PL: 0 wierszy');
    assertEqual(pl.pluralCategory(1.5, 'pl'), 'other', 'PL: ułamek → other');
    const enDom = loadContentScripts('<p></p>', ['shared/strings.js']);
    enDom.window.chrome = { i18n: makeI18n('en') };
    const en = enDom.IonScrape;
    assertEqual(en.plural('cntField', 1), '1 field', 'EN: 1 field');
    assertEqual(en.plural('cntField', 2), '2 fields', 'EN: 2 fields (nie „2 field”)');
    assertEqual(en.plural('cntField', 5), '5 fields', 'EN: 5 fields');
    const msgs = JSON.parse(fs.readFileSync(path.join(ROOT, '_locales/pl/messages.json'), 'utf8'));
    const bases = [...new Set(Object.keys(msgs).filter((k) => /_(one|few|many|other)$/.test(k)).map((k) => k.replace(/_(one|few|many|other)$/, '')))];
    const incomplete = bases.filter((b) => !['one', 'few', 'many', 'other'].every((c) => msgs[`${b}_${c}`]));
    check(incomplete.length === 0, `każdy licznik ma 4 formy (${bases.length} rzeczowników)`, incomplete.join(', '));
  }

  suite('UX v0.1.45 — panel: dostępność, zakładki, widok, karty, stany');
  const ctx = await bootPopup();
  const { window: W, P, mock } = ctx;
  const d = W.document;
  await sleep(120);
  {
    assertEqual(d.documentElement.lang, 'pl', '<html lang> zgodny z językiem UI');
    const tablist = d.querySelector('[role="tablist"]');
    assertTrue(!!tablist && !!tablist.getAttribute('aria-label'), 'pasek zakładek ma role=tablist i nazwę');
    const tabs = [...d.querySelectorAll('[role="tab"]')];
    assertEqual(tabs.length, 4, 'cztery zakładki trybów pracy');
    assertTrue(tabs.every((tb) => tb.hasAttribute('aria-selected') && d.getElementById(tb.getAttribute('aria-controls'))), 'każda zakładka ma aria-selected i wskazuje istniejący panel');
    assertTrue(tabs.filter((tb) => tb.getAttribute('aria-selected') === 'true').length === 1, 'dokładnie jedna zakładka wybrana');
    assertTrue([...d.querySelectorAll('[role="tabpanel"]')].every((p) => p.getAttribute('aria-labelledby')), 'panele zakładek mają aria-labelledby');
    assertTrue(!!d.querySelector('[aria-live="polite"]#ion-toasts') && !!d.querySelector('#run-status[role="status"][aria-live="polite"]'), 'regiony na żywo: powiadomienia i status przebiegu');

    const missing = unnamed(d, d.querySelector('#ion-main-slot'));
    check(missing.length === 0, 'każdy przycisk i pole formularza ma dostępną nazwę (etykieta/aria-label)', missing.slice(0, 80).join(', '));

    const toggles = [...d.querySelectorAll('.ion-card-toggle')];
    assertTrue(toggles.length >= 10, `nagłówki kart to przyciski zwijania (${toggles.length})`);
    assertTrue(toggles.every((b) => b.getAttribute('aria-expanded') === 'true' && d.getElementById(b.getAttribute('aria-controls'))), 'aria-expanded + aria-controls wskazujące treść karty');
    assertTrue(d.getElementById('btn-run').closest('.ion-card-body') && P.els.btnRun === d.getElementById('btn-run'), 'przeniesienie treści do .ion-card-body zachowuje elementy i id (P.els)');
  }

  {
    // Widok: brak przepisów → prosty; zakładka „Narzędzia” ukryta, elementy zaawansowane z data-ion-adv.
    assertTrue(d.body.classList.contains('ion-simple'), 'nowy użytkownik (bez przepisów) startuje w widoku prostym');
    assertTrue(d.getElementById('ion-tab-tools').hasAttribute('data-ion-adv') && d.getElementById('wh-details').hasAttribute('data-ion-adv'), 'narzędzia zaawansowane oznaczone data-ion-adv');
    assertTrue(!!d.querySelector('.ion-header #ion-mode-switch'), 'przełącznik widoku w nagłówku panelu');
    // „Zacznij tutaj” bez listy, z głównym CTA „Wykryj listy automatycznie”.
    assertTrue(!d.getElementById('ion-start').hidden && !P.els.btnAutoDetect.classList.contains('secondary'), '„Zacznij tutaj” + główne CTA bez wybranej listy');
    d.querySelector('[data-ion-goto="quick"]').click();
    assertEqual(P.getActiveTab(), 'quick', 'skrót „Wyciągnij e-maile…” przełącza na zakładkę Szybkie');
    assertTrue(d.getElementById('ion-panel-list').hidden && !d.getElementById('ion-panel-quick').hidden, 'widoczny tylko panel wybranej zakładki');
    // Klawiatura: strzałki/Home/End (widok prosty → 3 zakładki, z zawijaniem).
    const tl = d.getElementById('ion-tabs');
    const key = (k) => tl.dispatchEvent(new W.KeyboardEvent('keydown', { key: k, bubbles: true }));
    key('ArrowRight');
    assertEqual(P.getActiveTab(), 'page', 'strzałka w prawo → następna zakładka');
    key('ArrowRight');
    assertEqual(P.getActiveTab(), 'list', 'zawijanie: za ostatnią widoczną jest pierwsza (Narzędzia ukryte w widoku prostym)');
    key('End');
    assertEqual(P.getActiveTab(), 'page', 'End → ostatnia widoczna');
    key('Home');
    assertEqual(P.getActiveTab(), 'list', 'Home → pierwsza');
    assertEqual(d.activeElement && d.activeElement.id, 'ion-tab-list', 'fokus podąża za zakładką');
    P.activateTab('page');
    await sleep(220);
    const saved = mock.storage.local[P.UI_STATE_KEY];
    assertTrue(saved && saved.v === 1 && saved.tabs['1'] === 'page' && saved.mode === 'simple', 'stan UI pod osobnym kluczem z wersją: zakładka per karta (1 → page) i widok');
    assertTrue(!('ionscrape_ui_v1' in (mock.storage.local.ionscrape_recipes || {})), 'stan UI nie trafia do przepisów');
    P.activateTab('list');

    // Widok pełny pokazuje Narzędzia; wybór zakładki „Narzędzia” w widoku prostym przełącza na pełny.
    P.setUiMode('simple');
    P.activateTab('tools');
    assertTrue(!d.body.classList.contains('ion-simple') && P.getActiveTab() === 'tools', 'przejście do Narzędzi odsłania widok pełny');
    P.activateTab('list');
  }

  {
    // Znaczniki stanu kroków (z liczbą mnogą) i zapamiętane zwinięcie.
    P.applyContainerResult({ itemSelector: 'li.p', itemSelectorXPath: '//li', matchCount: 5, snippetHtml: '' });
    P.applyFieldResult({ selector: 'span.t', selectorXPath: './/span', snippetHtml: '' });
    P.applyFieldResult({ selector: 'span.c', selectorXPath: './/span[2]', snippetHtml: '' });
    P.refreshShell();
    const chip = (id) => d.querySelector(`#${id} .ion-card-toggle .ion-chip`).textContent;
    assertEqual(chip('list-card'), '✓ 5 elementów', 'znacznik kroku 1: „✓ 5 elementów”');
    assertEqual(chip('fields-card'), '✓ 2 pola', 'znacznik kroku 2: „✓ 2 pola” (odmiana)');
    assertEqual(d.getElementById('fields-card').dataset.state, 'done', 'stan kroku na karcie (kolor obok znacznika ✓)');
    assertTrue(d.getElementById('ion-start').hidden, '„Zacznij tutaj” znika po wybraniu listy');
    const toggle = d.querySelector('#pagination-card .ion-card-toggle');
    toggle.click();
    assertEqual(toggle.getAttribute('aria-expanded'), 'false', 'kliknięcie nagłówka zwija kartę');
    assertTrue(d.getElementById('pagination-card-body').hidden, 'treść zwiniętej karty ukryta');
    await sleep(220);
    assertTrue(mock.storage.local[P.UI_STATE_KEY].collapsed['pagination-card'] === true, 'zwinięcie zapamiętane');
    toggle.click();
  }

  {
    // Widok prosty + przepis z funkcją zaawansowaną → ostrzeżenie z przyciskiem naprawczym.
    P.setUiMode('simple');
    P.state.recipe.webhook = { ...(P.state.recipe.webhook || {}), enabled: true };
    P.refreshShell();
    const note = d.getElementById('ion-adv-note');
    assertTrue(!note.hidden && /webhook/.test(note.textContent), 'widok prosty ostrzega, że przepis używa ukrytej funkcji (webhook)');
    d.getElementById('btn-ion-adv-show').click();
    P.refreshShell();
    assertTrue(!d.body.classList.contains('ion-simple') && note.hidden, '„Pokaż widok pełny” przełącza widok');
    P.state.recipe.webhook.enabled = false;
  }

  {
    // „Zacznij od nowa” → toast z „Cofnij” przywraca konfigurację.
    const before = JSON.stringify(P.state.recipe.fields.map((f) => f.selector));
    d.getElementById('btn-reset').click();
    await sleep(60);
    assertEqual(P.state.recipe.list, null, '„Zacznij od nowa” czyści konfigurację');
    const toast = d.querySelector('#ion-toasts .ion-toast');
    assertTrue(!!toast && !!toast.querySelector('.ion-toast-action') && toast.querySelector('.ion-toast-close').getAttribute('aria-label'), 'powiadomienie z „Cofnij” i opisanym przyciskiem zamknięcia');
    toast.querySelector('.ion-toast-action').click();
    await sleep(60);
    assertEqual(JSON.stringify(P.state.recipe.fields.map((f) => f.selector)), before, '„Cofnij” przywraca listę i pola');
    assertEqual(P.state.recipe.list && P.state.recipe.list.itemSelector, 'li.p', 'przywrócony kontener listy');
  }

  {
    // Usunięcie przepisu z „Cofnij”.
    await P.Storage.saveRecipe('przyklad.test', { id: 'r-ux', name: 'Do usunięcia', list: null, fields: [] });
    await P.loadRecipes();
    d.getElementById('recipe-select').value = 'r-ux';
    await P.onDeleteRecipe();
    assertEqual((await P.Storage.getRecipesForDomain('przyklad.test')).length, 0, 'przepis usunięty od razu');
    const toast = [...d.querySelectorAll('#ion-toasts .ion-toast')].pop();
    assertTrue(/Do usunięcia/.test(toast.textContent), 'powiadomienie nazywa usunięty przepis');
    toast.querySelector('.ion-toast-action').click();
    await sleep(60);
    assertEqual((await P.Storage.getRecipesForDomain('przyklad.test')).map((r) => r.id).join(), 'r-ux', '„Cofnij” przywraca ten sam przepis (to samo id)');
  }

  {
    // Podgląd wyników: limit renderu z informacją „pokazano X · łącznie N”.
    const rows = Array.from({ length: 230 }, (_, i) => ({ a: `w${i}` }));
    P.renderPreviewTable(rows, { job: { validation: null } });
    assertEqual(P.els.previewWrap.querySelectorAll('tbody tr').length, 200, 'wyniki przebiegu: renderuje maks. 200 wierszy');
    assertTrue(/Pokazano 200 · łącznie 230 wierszy/.test(P.els.previewWrap.textContent), 'informacja „Pokazano 200 · łącznie 230 wierszy”');
  }
  ctx.cleanup();

  suite('UX v0.1.45 — panel bez zgody na domenę: stan pusty z powodem');
  {
    const c2 = await bootPopup({ approved: false });
    await sleep(120);
    const d2 = c2.window.document;
    const empty = d2.querySelector('#ion-panel-list [data-ion-empty]');
    assertTrue(!!empty && !empty.hidden && /zgod/.test(empty.textContent), 'zakładka Lista wyjaśnia, że zadziała po zgodzie');
    assertTrue(d2.body.classList.contains('ion-no-access') && !!d2.getElementById('btn-approve-domain'), 'przycisk naprawczy „Zezwól na tej domenie” w banerze');
    assertTrue(/Zezwól na tej domenie/.test(d2.getElementById('btn-approve-domain').textContent), 'przycisk nazwany czasownikiem + obiektem');
    c2.cleanup();
  }

  suite('UX v0.1.45 — panel po angielsku (EN): zakładki i znaczniki');
  {
    const c3 = await bootPopup({ lang: 'en' });
    await sleep(120);
    const d3 = c3.window.document;
    assertEqual(d3.documentElement.lang, 'en', '<html lang="en">');
    assertTrue(/List/.test(d3.getElementById('ion-tab-list').textContent) && /Tools/.test(d3.getElementById('ion-tab-tools').textContent), 'zakładki po angielsku');
    c3.P.applyContainerResult({ itemSelector: 'li', itemSelectorXPath: '//li', matchCount: 1, snippetHtml: '' });
    c3.P.applyFieldResult({ selector: 'b', selectorXPath: './/b', snippetHtml: '' });
    c3.P.refreshShell();
    assertEqual(d3.querySelector('#fields-card .ion-chip').textContent, '✓ 1 field', 'EN: „✓ 1 field” (nie „1 fields”)');
    assertEqual(d3.querySelector('#list-card .ion-chip').textContent, '✓ 1 item', 'EN: „✓ 1 item”');
    const missing = unnamed(d3, d3.querySelector('#ion-main-slot'));
    check(missing.length === 0, 'EN: każdy przycisk/pole ma dostępną nazwę', missing.slice(0, 80).join(', '));
    c3.cleanup();
  }

  suite('UX v0.1.45 — Ustawienia: spis sekcji, dostępność, dwuetapowe usuwanie');
  {
    const o = await bootOptions({});
    const od = o.doc;
    const nav = od.querySelector('nav.ion-opt-nav');
    assertTrue(!!nav && nav.getAttribute('aria-label') && nav.querySelectorAll('a[href^="#"]').length >= 8, 'spis sekcji z kotwicami');
    assertTrue([...nav.querySelectorAll('a')].every((a) => od.querySelector(a.getAttribute('href'))), 'kotwice wskazują istniejące sekcje');
    assertTrue(od.querySelectorAll('[role="heading"][aria-level="2"]').length >= 8, 'tytuły sekcji jako nagłówki dla czytników');
    const missing = unnamed(od, od.querySelector('#ion-main-slot'));
    check(missing.length === 0, 'Ustawienia: każdy przycisk i pole ma dostępną nazwę', missing.slice(0, 80).join(', '));
    o.cleanup();
  }

  suite('UX v0.1.45 — CSS: tokeny, tryb ciemny, ruch, fokus');
  {
    const layout = fs.readFileSync(path.join(ROOT, 'shared/layout.css'), 'utf8');
    const popupCss = fs.readFileSync(path.join(ROOT, 'popup/popup.css'), 'utf8');
    assertTrue(/@media \(prefers-color-scheme: dark\)/.test(layout) && /--ion-card-bg:\s*#17211f/.test(layout), 'tryb ciemny: nadpisanie tokenów w jednym miejscu (layout.css)');
    assertTrue(/prefers-reduced-motion: reduce/.test(layout), 'prefers-reduced-motion');
    assertTrue(/:focus-visible\s*\{[^}]*outline/.test(layout), 'widoczny fokus klawiatury');
    assertTrue(/min-height:\s*32px/.test(layout), 'przyciski min. 32 px wysokości');
    const hex = (popupCss.match(/#[0-9a-fA-F]{6}\b/g) || []).filter((h) => !/^#(6366f1|b9a6ff|f0c36d|1b2b28|0f6e5c|1f2d2a|f1f7f5|e6efec|12201d|2fa786|3b82c4|c98a12|d14343|7fe0c4|0a5e4d)$/i.test(h));
    check(hex.length === 0, 'popup.css: kolory z tokenów (poza akcentami adnotacji i toastów)', hex.join(', '));
  }

  suite('UX v0.1.45 — strona: wskazówka trybu wskazywania („Esc anuluje”)');
  {
    const page = loadContentScripts('<ul><li class="p"><b>A</b></li></ul>', ['shared/strings.js', 'content/selectorEngine.js', 'content/overlay.js']);
    const IS = page.IonScrape;
    IS.Overlay.start('container', {}, () => {});
    const hint = page.window.document.getElementById('ionscrape-pick-hint');
    assertTrue(!!hint && /Esc anuluje/.test(hint.textContent) && /listy/.test(hint.textContent), 'wskazówka „kliknij jeden element listy · Esc anuluje”');
    assertEqual(hint.getAttribute('role'), 'status', 'wskazówka jako role=status');
    IS.Overlay.stop();
    assertTrue(!page.window.document.getElementById('ionscrape-pick-hint'), 'wskazówka znika po zakończeniu wskazywania');
    const css = fs.readFileSync(path.join(ROOT, 'content/contentStyles.css'), 'utf8');
    assertTrue(/#ionscrape-pick-hint\s*\{[^}]*pointer-events:\s*none/.test(css), 'wskazówka nie przechwytuje kliknięć (pointer-events: none)');
  }
};

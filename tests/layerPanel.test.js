/*
 * „Warstwa nad stroną” (v0.1.43) — integracja:
 *  - service worker (PRAWDZIWY background.js na fakeBrowser): nakładka
 *    ładuje się SAMA przez proaktywny wstrzyk na domenie ze zgodą, a na
 *    domenie bez zgody nie ma NAWET próby wstrzyknięcia,
 *  - webhook z tła: kolumna klasyfikacji tak, adnotacje NIGDY,
 *  - panel (PRAWDZIWY popup.html) połączony z PRAWDZIWYM content scriptem:
 *    karta „🧩 Warstwa nad stroną” (oznaczanie domeny i wskazanego linku,
 *    nowe tagi, reguły ukrywania z testem/licznikiem/ReDoS, przełączniki),
 *    kolumny Tagi/Notatka/Ocena (domyślnie wyłączone, bez wpływu na wiersze
 *    zadania), klasyfikacja w kroku 5 (podgląd, liczniki, filtr), webhook z
 *    panelu bez adnotacji, opcja „pomijaj ukryte regułą”,
 *  - Ustawienia: lista z filtrem, edycja, usuwanie, słownik tagów z kaskadą,
 *    import (bez nadawania zgód) / eksport, reguły, eksport historii z klasą.
 */
const { suite, assertEqual, assertDeepEqual, assertTrue } = require('./helpers');
const { createFakeBrowser, loadServiceWorker, FAST_CONFIG, waitFor } = require('./fakeBrowser');
const { bootPopup } = require('./popup.test');
const { bootOptions } = require('./options.test');
const { loadLayerPage } = require('./pageLayer.test');

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const SECRET_NOTE = 'TAJNA-NOTATKA-XYZ';

const LIST = `
  <ul id="lista">
    <li class="item" id="i1"><a class="t" href="https://profil.test/jan">Jan</a> <span class="kod">1</span> <em>Sponsorowane</em></li>
    <li class="item" id="i2"><a class="t" href="https://profil.test/anna">Anna</a> <span class="kod">2</span></li>
  </ul>`;

function annotationsData() {
  return {
    ionscrape_annotations: { schemaVersion: 1, items: [{ scope: 'entity', target: { url: 'https://profil.test/jan' }, tags: ['lead'], note: SECRET_NOTE, rating: 5 }] },
    ionscrape_layer_settings: { exportColumns: { tags: true, note: true, rating: true } },
  };
}

function fakeFetch() {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, body: init && init.body ? JSON.parse(init.body) : null });
    return { status: 200, type: 'basic', ok: true, headers: { get: () => null }, text: async () => '', json: async () => ({}) };
  };
  fn.calls = calls;
  return fn;
}

module.exports = async function run() {
  suite('tło — nakładka ładuje się sama tylko na domenach ze zgodą (proaktywny wstrzyk, bez nowych uprawnień)');
  {
    const browser = createFakeBrowser({
      pages: { 'https://sklep.test/lista': LIST, 'https://obca.test/lista': LIST },
      granted: ['https://sklep.test/*'],
      contentStorage: true,
    });
    Object.assign(browser.local.data, annotationsData(), { ionscrape_hide_rules: { schemaVersion: 1, rules: [{ host: 'obca.test', kind: 'selector', selector: 'li' }, { host: 'sklep.test', kind: 'text', itemSelector: 'li.item', text: 'Sponsorowane' }] } });
    const { cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const okTab = await browser.openTab('https://sklep.test/lista');
    const okDom = () => browser.tabs.get(okTab).dom;
    const loaded = await waitFor(() => okDom() && okDom().window.document.getElementById('ionscrape-layer-host'), 3000);
    assertTrue(loaded, 'domena ze zgodą: content script wstrzyknięty po załadowaniu, znaczniki adnotacji pojawiają się same');
    const st = await okDom().window.IonScrape.PageLayer.ready();
    assertTrue(st.badges === 1 && st.hidden === 1, 'na stronie: znacznik encji i reguła ukrywania zastosowana automatycznie');
    const badTab = await browser.openTab('https://obca.test/lista');
    await tick(60);
    const attempts = browser.stats.injectAttempts.filter((a) => String(a.url).startsWith('https://obca.test'));
    assertEqual(attempts.length, 0, 'domena BEZ zgody: zero prób wstrzyknięcia (żadnej nakładki ani reguł)');
    const badDoc = browser.tabs.get(badTab).dom.window.document;
    assertTrue(!badDoc.getElementById('ionscrape-layer-host') && !badDoc.querySelector('[data-ionscrape-hidden]') && !badDoc.getElementById('ionscrape-hide-style'), 'na stronie bez zgody nic nie zmieniono');
    // Cofnięcie zgody → kolejne załadowanie bez wstrzyknięcia.
    browser.revoke('https://sklep.test/*');
    const before = browser.stats.injectAttempts.length;
    await browser.api.tabs.update(okTab, { url: 'https://sklep.test/lista' });
    await tick(60);
    assertEqual(browser.stats.injectAttempts.length, before, 'po cofnięciu zgody — brak prób wstrzyknięcia');
    cleanup();
  }

  suite('tło — webhook: kolumna klasyfikacji tak, adnotacje NIGDY');
  {
    const ORIGIN = 'https://sklep.test/*';
    const HOOK = 'https://hooks.example.com/ionscrape';
    const browser = createFakeBrowser({ pages: () => LIST, granted: [ORIGIN, 'https://hooks.example.com/*'], contentStorage: true });
    Object.assign(browser.local.data, annotationsData());
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const f = fakeFetch();
    IS.Webhook.deps.fetch = f;
    await IS.Storage.saveRecipe('sklep.test', {
      ...IS.RecipeSchema.emptyRecipe(),
      id: 'r-ly',
      name: 'Leady',
      startUrl: 'https://sklep.test/lista',
      list: { itemSelector: 'li.item', selectorType: 'css', matchCount: 2 },
      fields: [
        { name: 'link', selector: 'a.t', selectorType: 'css', attribute: 'href' },
        { name: 'kod', selector: 'span.kod', selectorType: 'css', attribute: 'text' },
      ],
      classify: { enabled: true, rules: [{ label: 'Jeden', conditions: [{ field: 'kod', op: 'equals', value: '1' }] }] },
      webhook: { enabled: true, url: HOOK, mode: 'auto', configuredAt: Date.now() },
      schedule: { enabled: true, every: 1, unit: 'hours' },
    });
    await IS.Scheduler.syncAll();
    await browser.fireAlarm('ionscrape-schedule:r-ly');
    await waitFor(async () => f.calls.length > 0, 6000);
    await IS.TaskRunner.idle();
    const body = f.calls[0] && f.calls[0].body;
    assertTrue(!!body && body.rows.length === 2, 'webhook wysłany po przebiegu w tle');
    assertDeepEqual(body.rows.map((r) => r.Klasa), ['Jeden', ''], 'webhook: kolumna klasyfikacji regułami (liczona w tle)');
    const text = JSON.stringify(body);
    assertTrue(!text.includes(SECRET_NOTE) && !/"Tagi"|"Notatka"|"Ocena"/.test(text), 'webhook: BEZ adnotacji (notatka, tagi, ocena) mimo włączonych kolumn eksportu');
    const hist = await IS.History.listRuns();
    const rows = await IS.History.getRun(hist[0].id);
    assertTrue(rows.rows.every((r) => !('Klasa' in r) && !('Tagi' in r)), 'historia: wiersze bez kolumny klasy i adnotacji (diff/dedupe ich nie widzą)');
    const allStore = JSON.stringify(Object.entries(browser.local.data).filter(([k]) => /task|history|baseline/.test(k)));
    assertTrue(!allStore.includes(SECRET_NOTE), 'zadania/historia/linia bazowa bez treści adnotacji');
    cleanup();
  }

  suite('panel — karta „🧩 Warstwa nad stroną”: oznaczanie, tagi, reguły, przełączniki');
  {
    const page = loadLayerPage(LIST, { url: 'https://przyklad.test/lista', data: {} });
    const ctx = await bootPopup({
      onTabMessage: (msg) => {
        if (msg.type === 'ionscrape/layer-pick') return page.PL.describePick(page.d.querySelector('#i1 a.t'), msg);
        return page.send(msg);
      },
    });
    page.store.data = ctx.mock.storage.local; // ten sam chrome.storage.local co panel
    const { P, window } = ctx;
    const d = window.document;
    const card = d.getElementById('layer-card');
    assertTrue(card && card.style.display !== 'none' && /Warstwa nad stroną/.test(card.textContent), 'karta widoczna na zatwierdzonej domenie');
    assertTrue(/LOKALNIE/.test(card.textContent) && /bez AI/.test(card.textContent), 'karta: lokalnie, bez AI');
    assertTrue(/adnotacje strony\/domeny: 0/.test(d.getElementById('ly-status').textContent), 'status nakładki z karty');
    // Oznacz domenę.
    d.getElementById('btn-ly-domain').click();
    assertEqual(d.getElementById('ly-editor').style.display, '', 'edytor adnotacji otwarty');
    const lead = [...d.querySelectorAll('#ly-ed-tags input')].find((i) => i.value === 'lead');
    lead.checked = true;
    lead.dispatchEvent(new window.Event('change'));
    d.getElementById('ly-ed-newtag').value = 'VIP';
    d.getElementById('btn-ly-ed-addtag').click();
    d.getElementById('ly-ed-note').value = 'Notatka o domenie';
    d.getElementById('ly-ed-rating').value = '4';
    await P.onLayerSaveAnnotation();
    const items = ctx.mock.storage.local.ionscrape_annotations.items;
    assertTrue(items.length === 1 && items[0].scope === 'domain' && items[0].tags.join() === 'lead,VIP' && items[0].rating === 4, 'zapis adnotacji domeny (tagi ze słownika + nowy, notatka, ocena)');
    assertTrue(ctx.mock.storage.local.ionscrape_ann_tags.tags.some((t) => t.name === 'VIP'), 'nowy tag dopisany do słownika');
    assertTrue(/adnotacje strony\/domeny: 1/.test(d.getElementById('ly-status').textContent) && /domena/.test(page.PL._debug.root().querySelector('.chip').textContent), 'strona odświeżona: plakietka domeny');
    assertEqual(d.querySelectorAll('#ly-page-list li[data-id]').length, 1, 'lista adnotacji strony/domeny w karcie');
    // Wskaż link → encja po adresie.
    await P.onLayerPickAnnotate();
    const opts = [...d.querySelectorAll('#ly-ed-scope option')].map((o) => o.textContent);
    assertTrue(/Encja \(adres linku\): https:\/\/profil\.test\/jan/.test(opts[0]) && opts.some((o) => /Element/.test(o)), 'po wskazaniu: wybór encja (link) / element awaryjnie');
    d.getElementById('ly-ed-note').value = SECRET_NOTE;
    await P.onLayerSaveAnnotation();
    assertEqual(page.PL.status().badges, 1, 'znacznik przy linku na stronie');
    // Reguła ukrywania: ReDoS odrzucony.
    d.getElementById('ly-r-kind').value = 'text';
    d.getElementById('ly-r-kind').dispatchEvent(new window.Event('change'));
    d.getElementById('ly-r-item').value = 'li.item';
    d.getElementById('ly-r-text').value = '(a+)+$';
    d.getElementById('ly-r-regex').checked = true;
    const bad = await P.onLayerAddRule();
    assertTrue(!bad.ok && /Wyrażenie odrzucone/.test(d.getElementById('ly-r-status').textContent) && !(ctx.mock.storage.local.ionscrape_hide_rules || { rules: [] }).rules.length, 'reguła z ReDoS odrzucona w panelu (nic nie zapisano)');
    d.getElementById('ly-r-regex').checked = false;
    d.getElementById('ly-r-text').value = 'Sponsorowane';
    const tested = await P.onLayerTestRule();
    assertTrue(tested.ok && tested.count === 1 && /Pasujące elementy na tej stronie: 1/.test(d.getElementById('ly-r-status').textContent), '„Sprawdź”: liczba pasujących elementów');
    const added = await P.onLayerAddRule();
    assertTrue(added.ok && ctx.mock.storage.local.ionscrape_hide_rules.rules.length === 1, 'reguła zapisana');
    assertTrue(page.d.getElementById('i1').getAttribute('data-ionscrape-hidden') === 'hide' && /ukryte elementy: 1/.test(d.getElementById('ly-status').textContent), 'reguła zastosowana na stronie, licznik w panelu');
    assertTrue(/ukryto: 1/.test(d.querySelector('#ly-rules li[data-id]').textContent), 'licznik przy regule');
    const cb = d.querySelector('#ly-rules .ly-rule-enabled');
    cb.checked = false;
    cb.dispatchEvent(new window.Event('change'));
    await tick(60);
    assertTrue(!page.d.getElementById('i1').hasAttribute('data-ionscrape-hidden') && !page.d.getElementById('i1').hasAttribute('style'), 'wyłączenie reguły w panelu — element w pełni przywrócony');
    // Przełącznik nakładki domeny.
    d.getElementById('ly-overlay').checked = false;
    d.getElementById('ly-overlay').dispatchEvent(new window.Event('change'));
    await tick(60);
    assertTrue(ctx.mock.storage.local.ionscrape_layer_settings.domains['przyklad.test'].overlay === false && !page.d.getElementById('ionscrape-layer-host'), 'wyłączenie znaczników dla domeny');
    // Opcja przepisu „pomijaj ukryte regułą”.
    d.getElementById('ly-skip-hidden').checked = true;
    d.getElementById('ly-skip-hidden').dispatchEvent(new window.Event('change'));
    assertTrue(P.state.recipe.layer.skipHidden === true && P.buildRecipeForRun().layer.skipHidden === true, 'opcja „pomijaj ukryte regułą” w przepisie (v10)');

    suite('panel — kolumny Tagi/Notatka/Ocena w eksporcie i klasyfikacja w kroku 5');
    P.state.recipe.list = { itemSelector: 'li.item', selectorType: 'css' };
    P.state.recipe.fields = [P.RecipeSchema.normalizeField({ name: 'link', selector: 'a.t', attribute: 'href' }), P.RecipeSchema.normalizeField({ name: 'kod', selector: 'span.kod' })];
    P.renderAll();
    const jobRows = [
      { link: 'https://profil.test/jan', kod: '1' },
      { link: 'https://profil.test/anna', kod: '2' },
    ];
    const snap = JSON.stringify(jobRows);
    P.state.job = { finished: true, status: 'done', rows: jobRows };
    for (const id of ['ly-ex-tags', 'ly-ex-note', 'ly-ex-rating']) assertTrue(!d.getElementById(id).checked, `domyślnie wyłączone: ${id}`);
    const captured = [];
    const origCsv = window.IonScrape.Export.exportCsv;
    window.IonScrape.Export.exportCsv = (rows, cols) => captured.push({ rows, cols });
    P.exportRows('csv');
    assertTrue(!captured[0].cols.includes('Tagi') && !captured[0].cols.includes('Notatka'), 'eksport bez kolumn adnotacji (domyślnie)');
    for (const id of ['ly-ex-tags', 'ly-ex-note', 'ly-ex-rating']) {
      d.getElementById(id).checked = true;
      d.getElementById(id).dispatchEvent(new window.Event('change'));
    }
    await tick(40);
    P.exportRows('csv');
    const exp = captured[1];
    assertTrue(exp.cols.includes('Tagi') && exp.cols.includes('Notatka') && exp.cols.includes('Ocena'), 'po włączeniu: kolumny w pliku');
    assertEqual(exp.rows[0].Notatka, SECRET_NOTE, 'wiersz dopasowany do encji po adresie linku');
    assertDeepEqual([exp.rows[1].Tagi, exp.rows[1].Notatka, exp.rows[1].Ocena], ['', '', ''], 'wiersz bez dopasowania — puste kolumny');
    assertEqual(JSON.stringify(P.state.job.rows), snap, 'wiersze zadania NIE zmienione (diff/dedupe/webhook ich nie widzą)');
    // Klasyfikacja w kroku 5.
    d.getElementById('btn-cl-add').click();
    const li = d.querySelector('#cl-rules li');
    const label = li.querySelector('.cl-r-label');
    label.value = 'Pierwszy';
    label.dispatchEvent(new window.Event('input'));
    const field = li.querySelector('.cl-c-field');
    field.value = 'kod';
    field.dispatchEvent(new window.Event('change'));
    const op = li.querySelector('.cl-c-op');
    op.value = 'equals';
    op.dispatchEvent(new window.Event('change'));
    const val = d.querySelector('#cl-rules li .cl-c-value');
    val.value = '1';
    val.dispatchEvent(new window.Event('input'));
    P.renderPreviewTable(jobRows, { job: P.state.job });
    const ths = [...d.querySelectorAll('#preview-table-wrap th')].map((th) => th.textContent);
    assertTrue(ths.includes('Klasa'), 'podgląd: kolumna „Klasa”');
    const chips = [...d.querySelectorAll('.ion-cl-chip')].map((c) => c.textContent);
    assertTrue(chips.includes('Pierwszy: 1') && chips.some((c) => /bez klasy/.test(c)), 'liczniki klas w podglądzie');
    d.querySelector('.ion-cl-chip[data-filter="Pierwszy"]').click();
    assertEqual(d.querySelectorAll('#preview-table-wrap tbody tr').length, 1, 'filtr po klasie');
    d.querySelector('.ion-cl-chip[data-filter="*"]').click();
    assertEqual(d.querySelectorAll('#preview-table-wrap tbody tr').length, 2, 'filtr „wszystkie”');
    P.exportRows('csv');
    assertDeepEqual(captured[2].rows.map((r) => r.Klasa), ['Pierwszy', ''], 'eksport: kolumna klasy');
    assertEqual(JSON.stringify(P.state.job.rows), snap, 'klasyfikacja nie zmienia wierszy zadania');
    window.IonScrape.Export.exportCsv = origCsv;
    // Webhook z panelu: klasa tak, adnotacje nie.
    const f = fakeFetch();
    window.IonScrape.Webhook.deps.fetch = f;
    P.state.recipe.webhook = { ...P.state.recipe.webhook, enabled: true, url: 'https://hooks.example.com/x', configuredAt: Date.now() };
    await P.onWebhookSend();
    const wbody = f.calls[0] && f.calls[0].body;
    assertTrue(!!wbody && wbody.rows[0].Klasa === 'Pierwszy', 'webhook z panelu: kolumna klasy');
    assertTrue(!JSON.stringify(wbody).includes(SECRET_NOTE) && !('Tagi' in wbody.rows[0]), 'webhook z panelu: BEZ adnotacji');
    window.IonScrape.Webhook.deps.fetch = null;
    // Tagi reguł → adnotacje encji.
    const rule = P.state.recipe.classify.rules[0];
    rule.addTag = 'priorytet';
    const res = await P.onClassifyApplyTags();
    assertTrue(res && res.added === 1, 'tag reguły dopisany do adnotacji encji wiersza');
    const jan = ctx.mock.storage.local.ionscrape_annotations.items.find((a) => a.key === 'u:profil.test/jan');
    assertTrue(jan.tags.includes('priorytet') && jan.note === SECRET_NOTE, 'adnotacja encji: tag dopisany, notatka zachowana');
    // Eksport przepisu z panelu nie zawiera adnotacji.
    const recipeFile = JSON.stringify(window.IonScrape.RecipeTransfer.buildExport([{ hostname: 'przyklad.test', recipe: P.cloneRecipeForSave() }]));
    assertTrue(!recipeFile.includes(SECRET_NOTE) && recipeFile.includes('Pierwszy'), 'plik przepisu: klasyfikacja tak, adnotacje NIE');
    const cg = window.IonScrape.Codegen.generate(P.cloneRecipeForSave(), 'playwright-js', {});
    const cgRunner = window.IonScrape.Codegen.generate(P.cloneRecipeForSave(), 'runner-json', {});
    assertTrue(cg.ok && !cg.code.includes(SECRET_NOTE) && cg.unsupported.some((u) => /klasyfikacja/.test(u)), 'skrypt z panelu: bez adnotacji, klasyfikacja jako NIE ODWZOROWANO');
    assertTrue(cgRunner.ok && !cgRunner.code.includes(SECRET_NOTE) && !JSON.stringify(P.state.recipe).includes(SECRET_NOTE), 'JSON runnera i przepis w panelu bez treści adnotacji');
    ctx.cleanup();
    page.w.close();
  }

  suite('Ustawienia — „🧩 Warstwa nad stroną”: lista, filtr, edycja, tagi z kaskadą, reguły, import/eksport');
  {
    const ctx = await bootOptions({
      ionscrape_domains: { 'sklep.test': { origin: 'https://sklep.test/*', active: true } },
      ionscrape_annotations: {
        schemaVersion: 1,
        items: [
          { id: 'a1', scope: 'entity', target: { url: 'https://profil.test/jan' }, tags: ['lead'], note: 'Jan <b>x</b>', rating: 5, updatedAt: 3 },
          { id: 'a2', scope: 'domain', target: { host: 'konkurent.test' }, tags: ['konkurencja', 'odrzucone'], note: 'drogi', rating: 2, updatedAt: 2 },
          { id: 'a3', scope: 'page', target: { url: 'https://sklep.test/o-nas' }, tags: ['odrzucone'], updatedAt: 1 },
        ],
      },
      ionscrape_hide_rules: { schemaVersion: 1, rules: [{ id: 'h1', host: 'sklep.test', kind: 'tag', tag: 'odrzucone' }, { id: 'h2', host: 'sklep.test', kind: 'selector', selector: '.ad' }] },
      ionscrape_recipes: { 'sklep.test': [{ id: 'r1', name: 'L', list: { itemSelector: 'li' }, fields: [{ name: 'a', selector: 'b' }], classify: { enabled: true, rules: [{ label: 'X', conditions: [{ field: 'a', op: 'equals', value: '1' }] }] } }] },
      ionscrape_history_index: [{ id: 'h1', recipeId: 'r1', recipeName: 'L', status: 'done', finishedAt: Date.now(), rowCount: 2, storedRowCount: 2, columns: ['a'] }],
      ionscrape_history_rows_h1: [{ a: '1' }, { a: '2' }],
    });
    const { doc, window, local } = ctx;
    const V = window.IonAnnotationsView;
    const card = doc.getElementById('layer-opt-card');
    assertTrue(!!card && /Warstwa nad stroną/.test(card.textContent) && /Import nie nadaje zgód/.test(card.textContent), 'karta w Ustawieniach (z informacją o prywatności i zgodach)');
    assertEqual(doc.querySelectorAll('.lyo-ann-row').length, 3, 'lista adnotacji');
    assertTrue(/Adnotacje: 3 z 5000/.test(doc.getElementById('lyo-usage').textContent), 'zużycie budżetu');
    assertTrue(!doc.querySelector('#lyo-list b'), 'notatki jako tekst (bez HTML)');
    doc.getElementById('lyo-f-tag').value = 'odrzucone';
    doc.getElementById('lyo-f-tag').dispatchEvent(new window.Event('change'));
    assertEqual(doc.querySelectorAll('.lyo-ann-row').length, 2, 'filtr po tagu');
    doc.getElementById('lyo-f-rating').value = '2';
    doc.getElementById('lyo-f-rating').dispatchEvent(new window.Event('change'));
    assertEqual(doc.querySelectorAll('.lyo-ann-row').length, 1, 'filtr po ocenie');
    doc.getElementById('lyo-f-tag').value = '';
    doc.getElementById('lyo-f-rating').value = '0';
    doc.getElementById('lyo-f-text').value = 'jan';
    doc.getElementById('lyo-f-text').dispatchEvent(new window.Event('input'));
    assertEqual(doc.querySelectorAll('.lyo-ann-row').length, 1, 'filtr tekstowy');
    doc.getElementById('lyo-f-text').value = 'konkurent';
    doc.getElementById('lyo-f-text').dispatchEvent(new window.Event('input'));
    const row = doc.querySelector('.lyo-ann-row');
    row.querySelector('.lyo-ann-note').value = 'zmieniona notatka';
    row.querySelector('.lyo-ann-save').click();
    await tick(40);
    assertEqual(local.data.ionscrape_annotations.items.find((a) => a.id === 'a2').note, 'zmieniona notatka', 'edycja adnotacji');
    doc.getElementById('lyo-f-text').value = '';
    doc.getElementById('lyo-f-text').dispatchEvent(new window.Event('input'));
    // Słownik tagów: zmiana nazwy (kaskada), usunięcie z „Cofnij” (v0.1.46; kaskada).
    const tagRow = () => doc.querySelector('.lyo-tag-row[data-tag="odrzucone"]');
    tagRow().querySelector('.lyo-tag-name').value = 'Odrzucony';
    tagRow().querySelector('.lyo-tag-rename').click();
    await tick(40);
    assertTrue(local.data.ionscrape_annotations.items.filter((a) => a.tags.includes('Odrzucony')).length === 2 && local.data.ionscrape_hide_rules.rules.find((r) => r.id === 'h1').tag === 'Odrzucony', 'zmiana nazwy tagu: kaskada na adnotacje i reguły');
    const delBtn = () => doc.querySelector('.lyo-tag-row[data-tag="Odrzucony"] .lyo-tag-delete');
    assertTrue(/Usunąć tag „Odrzucony”\? Zniknie z 2 adnotacji/.test(delBtn().title), 'usunięcie: skutki (liczba adnotacji) w podpowiedzi przycisku');
    delBtn().click();
    await tick(40);
    assertTrue(/Odrzucony/.test(doc.querySelector('#ion-toasts .ion-toast').textContent) && !!doc.querySelector('#ion-toasts .ion-toast-action'), 'usunięcie tagu: powiadomienie z „Cofnij”');
    assertTrue(!local.data.ionscrape_annotations.items.some((a) => a.id === 'a3') && local.data.ionscrape_annotations.items.find((a) => a.id === 'a2').tags.join() === 'konkurencja', 'usunięcie tagu: kaskada (pusta adnotacja usunięta, inne bez tagu)');
    assertTrue(!local.data.ionscrape_hide_rules.rules.some((r) => r.id === 'h1'), 'usunięcie tagu: reguły „po tagu” usunięte');
    // Reguły: wyłączenie i usunięcie.
    const ruleCb = doc.querySelector('.lyo-rule-row[data-id="h2"] .lyo-rule-enabled');
    ruleCb.checked = false;
    ruleCb.dispatchEvent(new window.Event('change'));
    await tick(40);
    assertEqual(local.data.ionscrape_hide_rules.rules[0].enabled, false, 'wyłączenie reguły w Ustawieniach');
    doc.querySelector('.lyo-rule-row[data-id="h2"] .lyo-rule-delete').click();
    await tick(40);
    assertEqual(local.data.ionscrape_hide_rules.rules.length, 0, 'usunięcie reguły');
    // Eksport JSON i import.
    const exp = await V.exportJson('all');
    assertTrue(exp.format === 'ionscrape-annotations' && exp.annotations.length === 2 && ctx.downloads.length >= 1, 'eksport JSON (obwoluta, plik)');
    const rows = await V.exportTable('csv');
    assertTrue(rows.length === 2 && 'Tagi' in rows[0], 'eksport CSV adnotacji');
    const file = JSON.stringify({ format: 'ionscrape-annotations', schemaVersion: 1, annotations: [{ scope: 'domain', target: { host: 'nowa-domena.test' }, tags: ['NowyTag'], note: 'z pliku' }], hideRules: [{ host: 'nowa-domena.test', kind: 'selector', selector: '.x' }] });
    const before = JSON.stringify(local.data.ionscrape_domains);
    const imp = await V.importText(file, 'merge');
    assertTrue(imp.ok && /Zaimportowano: 1 adnotacji, 1 reguł, 1 nowych tagów/.test(doc.getElementById('lyo-status').textContent), 'import: komunikat z liczbami');
    assertEqual(JSON.stringify(local.data.ionscrape_domains), before, 'import NIE dodał domeny do whitelisty');
    assertEqual(ctx.permissionRequests.length, 0, 'import NIE prosił o zgodę Chrome');
    await V.importText('{"format":"ionscrape-recipes","schemaVersion":1}', 'merge');
    assertTrue(/Import odrzucony: Nieznany format/.test(doc.getElementById('lyo-status').textContent), 'zły format — komunikat');
    await V.importText('{"format":"ionscrape-annotations","schemaVersion":1,"__proto__":{"polluted":1},"annotations":[{"scope":"domain","target":{"host":"x.test"},"tags":["t"],"__proto__":{"polluted":1}}]}', 'merge');
    assertTrue(({}).polluted === undefined && window.Object.prototype.polluted === undefined, 'import: brak zanieczyszczenia prototypu');
    // Eksport historii: kolumna klasyfikacji z przepisu.
    const cap = [];
    const orig = window.IonScrape.Export.exportCsv;
    window.IonScrape.Export.exportCsv = (r, c) => cap.push({ r, c });
    await window.IonOptions.exportRun('h1', 'csv');
    window.IonScrape.Export.exportCsv = orig;
    assertDeepEqual(cap[0] && cap[0].r.map((x) => x.Klasa), ['X', ''], 'eksport z historii: kolumna klasyfikacji regułami przepisu');
    ctx.cleanup();
  }
};

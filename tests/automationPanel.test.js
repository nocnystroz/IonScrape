/*
 * Karta „🤖 Automatyzacja” w panelu (v0.1.42) — PRAWDZIWY popup.html z modułami
 * w jsdom (bootPopup z popup.test.js): edytor kroków (dodaj, ze wskazania,
 * edycja, kolejność, duplikat, usuń, wł./wył.), nagrywanie (start/stop przez
 * service worker), potwierdzenie pierwszego uruchomienia z listą kroków,
 * postęp/pauza/wznowienie, włączenie automatyzacji w przepisie z importu
 * dopiero po przeglądzie, „Wykonaj ten krok”, podgląd selektora, brak
 * wstrzyknięcia HTML z przepisu.
 */
const { suite, assertEqual, assertDeepEqual, assertTrue } = require('./helpers');
const { bootPopup } = require('./popup.test');

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

module.exports = async function run() {
  suite('panel — karta „🤖 Automatyzacja”: edytor kroków');
  {
    const tabReplies = { pick: null, step: null, highlight: null };
    const ctx = await bootPopup({
      onTabMessage: (msg) => {
        const M = globalThis.IonScrape.MSG;
        if (msg.type === M.AUTO_PICK) return tabReplies.pick;
        if (msg.type === M.AUTO_STEP) return tabReplies.step;
        if (msg.type === M.AUTO_HIGHLIGHT) return tabReplies.highlight;
        return { ok: true };
      },
    });
    const { P, window, mock } = ctx;
    const d = window.document;
    const card = d.getElementById('auto-card');
    assertTrue(card && card.style.display !== 'none', 'karta automatyzacji widoczna na zatwierdzonej domenie');
    assertTrue(/Automatyzacja/.test(card.querySelector('.ion-card-header').textContent) && /odpowiadasz za skutki/.test(card.textContent), 'tytuł i ostrzeżenie o odpowiedzialności za skutki (napisy z shared/strings.js)');
    const sel = d.getElementById('au-add-type');
    assertEqual(sel.options.length, globalThis.IonScrape.Automation.STEP_TYPES.length, 'lista typów kroków (biała lista)');
    sel.value = 'click';
    d.getElementById('btn-au-add').click();
    sel.value = 'type';
    d.getElementById('btn-au-add').click();
    sel.value = 'loop';
    d.getElementById('btn-au-add').click();
    const cfg = () => P.state.recipe.automation;
    assertDeepEqual(cfg().steps.map((s) => s.type), ['click', 'type', 'loop'], 'dodawanie kroków ręcznie');
    assertEqual(d.querySelectorAll('#au-steps > li').length, 3, 'lista kroków wyrenderowana');
    const first = d.querySelector('#au-steps > li');
    const selInput = first.querySelector('.au-f-selector');
    selInput.value = '<img src=x onerror="window.__xss=1">';
    selInput.dispatchEvent(new window.Event('change', { bubbles: true }));
    assertEqual(cfg().steps[0].selector, '<img src=x onerror="window.__xss=1">', 'edycja selektora kroku');
    assertTrue(!d.querySelector('#au-steps img') && !window.__xss, 'tekst z przepisu wyświetlany jako tekst (bez wstrzyknięcia HTML)');
    const ids = cfg().steps.map((s) => s.id);
    d.querySelectorAll('#au-steps > li')[1].querySelector('.au-up').click();
    assertDeepEqual(cfg().steps.map((s) => s.id), [ids[1], ids[0], ids[2]], 'przenieś wyżej');
    d.querySelectorAll('#au-steps > li')[0].querySelector('.au-down').click();
    assertDeepEqual(cfg().steps.map((s) => s.id), ids, 'przenieś niżej');
    d.querySelectorAll('#au-steps > li')[0].querySelector('.au-dup').click();
    assertTrue(cfg().steps.length === 4 && cfg().steps[1].type === 'click' && cfg().steps[1].id !== ids[0] && cfg().steps[1].selector === cfg().steps[0].selector, 'duplikat kroku (nowe id, te same parametry)');
    d.querySelectorAll('#au-steps > li')[1].querySelector('.au-del').click();
    assertEqual(cfg().steps.length, 3, 'usuwanie kroku');
    const en = d.querySelectorAll('#au-steps > li')[0].querySelector('.au-step-enabled');
    en.checked = false;
    en.dispatchEvent(new window.Event('change', { bubbles: true }));
    assertTrue(cfg().steps[0].enabled === false && d.querySelector('#au-steps > li').classList.contains('disabled'), 'wyłączenie kroku');
    // Krok w pętli.
    d.querySelectorAll('#au-steps > li')[2].querySelector('.au-child-add').click();
    assertEqual(cfg().steps[2].steps.length, 1, 'krok dodany do środka pętli');
    // Ze wskazania: pole hasła → krok „wpisz” z pustą wartością i znacznikiem.
    tabReplies.pick = { selector: '#pw', text: '', tag: 'input', inputType: 'password', textEntry: true, sensitive: true, frame: null };
    const st = await P.onAutoAddPick();
    assertTrue(st && st.type === 'type' && st.sensitive && st.manual && st.value === '', 'wskazanie pola hasła → „wpisz” bez wartości (wprowadź ręcznie)');
    const pwLi = d.querySelector(`#au-steps li[data-id="${st.id}"]`);
    assertTrue(pwLi.querySelector('.au-f-value').disabled, 'pole wartości kroku wrażliwego zablokowane w edytorze');
    tabReplies.pick = { selector: '#kraj', text: '', tag: 'select', options: [{ value: 'pl', label: 'PL' }], textEntry: false, frame: null };
    const st2 = await P.onAutoAddPick();
    assertTrue(st2.type === 'select' && st2.value === 'pl', 'wskazanie <select> → krok „wybierz z listy”');
    // Podgląd selektora i pojedynczy krok.
    tabReplies.highlight = { found: true, count: 2, visible: true };
    await P.onAutoHighlight(st2.id);
    assertTrue(/2 dopasowań/.test(d.getElementById('au-status').textContent), 'podgląd selektora: liczba dopasowań');
    tabReplies.step = { status: 'needsUser', message: 'Pole wrażliwe — wprowadź ręcznie.' };
    await P.onAutoRunOne(st.id);
    assertTrue(/Pole wrażliwe/.test(d.getElementById('au-status').textContent), '„Wykonaj ten krok” na polu hasła: komunikat „wprowadź ręcznie”');
    const sent = mock.sentToTab.filter((m) => m.msg.type === globalThis.IonScrape.MSG.AUTO_STEP);
    assertTrue(sent.length === 1 && sent[0].msg.step.value === '', 'do strony nie wysłano żadnej wartości hasła');
    // Ustawienia: minimalny odstęp.
    const delay = d.getElementById('au-delay');
    delay.value = '10';
    delay.dispatchEvent(new window.Event('change', { bubbles: true }));
    assertEqual(cfg().stepDelayMs, 200, 'odstęp poniżej 200 ms podniesiony do minimum');
    const inputs = d.getElementById('au-inputs');
    inputs.value = 'kubek\n\ntalerz\n';
    inputs.dispatchEvent(new window.Event('change', { bubbles: true }));
    assertDeepEqual(cfg().inputs.values, ['kubek', 'talerz'], 'lista wartości wejściowych (puste wiersze pominięte)');
    assertTrue(!!P.state.recipe.automation && !!ctx.mock.storage.local, 'konfiguracja w szkicu przepisu');
    ctx.cleanup();
  }

  suite('panel — nagrywanie, potwierdzenie pierwszego uruchomienia, postęp, pauza');
  {
    const runtime = [];
    let recSteps = [];
    const ctx = await bootPopup({
      onRuntimeMessage: (msg) => {
        const M = globalThis.IonScrape.MSG;
        runtime.push(msg);
        if (msg.type === M.AUTO_REC_START) return { rec: { tabId: msg.tabId, active: true, steps: [] } };
        if (msg.type === M.AUTO_REC_STOP) return { rec: { tabId: 1, active: false, steps: recSteps } };
        if (msg.type === M.TASK_START) return { task: { id: 't-1', status: 'running', phase: 'automation', rowCount: 0, automation: { total: 2, current: 1, counts: { ok: 1, skipped: 0, failed: 0, warn: 0 }, log: [{ n: 1, status: 'ok', message: 'Krok 1/2 (kliknij): ok.' }] } } };
        if (msg.type === M.TASK_CONTROL) return { task: { id: 't-1', status: msg.action === 'resume' ? 'queued' : 'paused', automation: { total: 2, current: 1, counts: { ok: 1, skipped: 0, failed: 0, warn: 0 }, log: [] } } };
        return undefined;
      },
    });
    const { P, window, mock } = ctx;
    const d = window.document;
    const M = window.IonScrape.MSG;
    await P.onAutoRecordStart();
    assertTrue(runtime.some((m) => m.type === M.AUTO_REC_START && m.tabId === 1) && d.getElementById('btn-au-record-stop').style.display !== 'none', '„Nagrywaj”: polecenie do service workera, przycisk „Zakończ”');
    assertTrue(/Nagrywanie/.test(d.getElementById('au-rec-status').textContent), 'status nagrywania');
    for (const fn of mock.messageListeners) fn({ type: M.AUTO_REC_UPDATE, rec: { tabId: 1, active: true, steps: [{}, {}] } });
    assertTrue(/kroki: 2/.test(d.getElementById('au-rec-status').textContent), 'licznik nagranych kroków na żywo');
    recSteps = [
      { id: 'r1', type: 'click', selector: '#more', text: 'Więcej' },
      { id: 'r2', type: 'type', selector: '#q', value: 'kubek' },
    ];
    await P.onAutoRecordStop();
    const cfg = P.state.recipe.automation;
    assertDeepEqual([cfg.steps.length, cfg.enabled], [2, true], 'zakończenie nagrywania: kroki dopisane, automatyzacja włączona');
    // Pierwsze uruchomienie — potwierdzenie z listą kroków.
    P.state.recipe.list = null;
    P.state.recipe.automation.runBefore = 'only';
    d.getElementById('btn-au-run').click();
    await tick();
    const box = d.getElementById('au-confirm');
    assertTrue(box.style.display !== 'none' && /wykona na stronie przyklad\.test następujące kroki \(2 kroki\)/.test(d.getElementById('au-confirm-text').textContent), 'potwierdzenie: „Ten przepis wykona 2 kroków na stronie przyklad.test”');
    assertEqual(d.querySelectorAll('#au-confirm-list li').length, 2, 'podgląd listy kroków przed uruchomieniem');
    assertTrue(!runtime.some((m) => m.type === M.TASK_START), 'bez potwierdzenia nic nie jest uruchamiane');
    d.getElementById('btn-au-confirm').click();
    await tick(40);
    const start = runtime.find((m) => m.type === M.TASK_START);
    assertTrue(start && start.spec.source === 'automation' && start.spec.recipe.automation.confirmed === true && start.spec.tabId === 1, 'po potwierdzeniu: zadanie w tle (source „automation”), przepis potwierdzony');
    assertTrue(/krok 1\/2/.test(d.getElementById('au-status').textContent) && d.querySelectorAll('#au-log li').length === 1, 'postęp: krok N/M i log');
    assertTrue(d.getElementById('btn-au-pause').style.display !== 'none' && d.getElementById('btn-au-stop').style.display !== 'none', 'przyciski pauzy i przerwania widoczne w trakcie');
    for (const fn of mock.messageListeners) fn({ type: M.TASK_UPDATE, task: { id: 't-1', status: 'paused', automation: { total: 2, current: 2, counts: { ok: 1, skipped: 0, failed: 0, warn: 0 }, awaitUser: { reason: 'sensitive', message: 'Wprowadź dane ręcznie i kliknij „Wznów”.' }, log: [] } } });
    assertTrue(/Wprowadź dane ręcznie/.test(d.getElementById('au-status').textContent) && d.getElementById('btn-au-pause').textContent === '▶ Kontynuuj', 'pauza „wprowadź ręcznie”: komunikat i przycisk „Kontynuuj”');
    await P.onAutoPauseResume();
    assertTrue(runtime.some((m) => m.type === M.TASK_CONTROL && m.action === 'resume' && m.taskId === 't-1'), '„Kontynuuj” wysyła polecenie wznowienia');
    for (const fn of mock.messageListeners) fn({ type: M.TASK_UPDATE, task: { id: 't-1', status: 'running', automation: { total: 2, current: 1, counts: { ok: 1, skipped: 0, failed: 0, warn: 0 }, log: [] } } });
    await P.onAutoPauseResume();
    assertTrue(runtime.some((m) => m.type === M.TASK_CONTROL && m.action === 'pause'), '„Wstrzymaj” w trakcie');
    await P.onAutoStop();
    assertTrue(runtime.some((m) => m.type === M.TASK_CONTROL && m.action === 'cancel'), '„Przerwij”');
    for (const fn of mock.messageListeners) fn({ type: M.TASK_UPDATE, task: { id: 't-1', status: 'done', rowCount: 0, automation: { total: 2, current: 2, counts: { ok: 2, skipped: 0, failed: 0, warn: 0 }, log: [] } } });
    assertTrue(d.getElementById('btn-au-run').style.display !== 'none' && /Zakończono/.test(d.getElementById('au-status').textContent), 'koniec przebiegu: komunikat, „Uruchom” znów dostępne');
    // Drugie uruchomienie tych samych kroków — bez ponownego pytania.
    const before = runtime.filter((m) => m.type === M.TASK_START).length;
    await P.onAutoRun();
    assertEqual(runtime.filter((m) => m.type === M.TASK_START).length, before + 1, 'te same kroki: drugie uruchomienie bez potwierdzenia');
    // Zmiana kroku = ponowne potwierdzenie.
    P.state.recipe.automation.steps[0].selector = '#inny';
    await P.onAutoRun();
    assertTrue(d.getElementById('au-confirm').style.display !== 'none' && runtime.filter((m) => m.type === M.TASK_START).length === before + 1, 'zmienione kroki wymagają ponownego potwierdzenia');
    ctx.cleanup();
  }

  suite('panel — przepis z importu: automatyzacja włączana dopiero po przeglądzie kroków');
  {
    const ctx = await bootPopup({});
    const { P, window } = ctx;
    const d = window.document;
    P.state.recipe = P.normalizeRecipe({ name: 'Z pliku', importedAt: Date.now() - 1000, list: { itemSelector: 'li' }, fields: [{ name: 'a', selector: 'b' }], automation: { enabled: true, steps: [{ type: 'click', selector: '#kup', text: 'Kup teraz' }] } });
    P.renderAll();
    assertTrue(P.state.recipe.automation.enabled === false && d.getElementById('au-import-note').style.display !== 'none', 'po imporcie automatyzacja wyłączona + informacja w karcie');
    const en = d.getElementById('au-enabled');
    en.checked = true;
    en.dispatchEvent(new window.Event('change', { bubbles: true }));
    assertTrue(!P.state.recipe.automation.enabled && d.getElementById('au-confirm').style.display !== 'none', 'zaznaczenie „Włącz” pokazuje NAJPIERW podgląd kroków');
    assertTrue(/Kup teraz/.test(d.getElementById('au-confirm-list').textContent) && /w przepisie z pliku/.test(d.getElementById('au-confirm-text').textContent), 'podgląd: co zostanie kliknięte');
    d.getElementById('btn-au-confirm').click();
    await tick(30);
    const a = P.state.recipe.automation;
    assertTrue(a.enabled && a.reviewedAt >= P.state.recipe.importedAt && globalThis.IonScrape.Automation.isConfirmed(a), 'po przeglądzie: włączona, potwierdzona, reviewedAt ≥ importedAt');
    assertEqual(d.getElementById('au-import-note').style.display, 'none', 'informacja o imporcie znika');
    ctx.cleanup();
  }
};

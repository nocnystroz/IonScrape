/*
 * v0.1.46 — cztery zaległości UX (ROADMAP → „UX — dalej”), na PRAWDZIWYCH plikach:
 *  (1) baner „Stop” na stronie podczas automatyzacji i nagrywania — END-TO-END
 *      (fałszywa przeglądarka + prawdziwy service worker + content scripty):
 *      pojawia się / znika (koniec, błąd, anulowanie), wraca po nawigacji,
 *      „Zatrzymaj” wysyła ISTNIEJĄCE polecenie TASK_CONTROL 'cancel',
 *      walidacja nadawcy, zamknięty shadow root, kliknięcie syntetyczne
 *      ignorowane, dostępność; nagrywanie: „Nagrywanie… (N kroków)” +
 *      „Zakończ nagrywanie” (kroki przejmuje panel dokładnie raz),
 *  (2) nakładka adnotacji z klawiatury: Tab (tabindex=0, kolejność dokumentu),
 *      Enter/Spacja otwiera dialog nie-modalny, Esc zamyka i zwraca fokus,
 *      aria-label/aria-expanded, fokus przeżywa przebudowę, brak globalnego
 *      przechwytywania klawiszy strony,
 *  (3) walidacja inline (panel + Ustawienia): komunikat przy polu z
 *      aria-describedby, aria-invalid + ikona + tekst, limity z kodu z
 *      jednostkami, regex z ochroną ReDoS, blokada przycisku z powodem,
 *      wartości zapisywane bez zmian,
 *  (4) „Cofnij” usunięć w Ustawieniach: ten sam rekord i to samo id, sekret
 *      webhooka NIE wraca, operacje zbiorcze bez cofania („nieodwracalne”),
 *      domena z listy zgód — bez cofania (dwuklik).
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { suite, assertEqual, assertDeepEqual, assertTrue } = require('./helpers');
const { createFakeBrowser, loadServiceWorker, FAST_CONFIG, waitFor } = require('./fakeBrowser');
const { bootPopup } = require('./popup.test');
const { bootOptions } = require('./options.test');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ORIGIN = 'https://sklep.test/*';
const BASE = 'https://sklep.test/start';
const P2 = 'https://sklep.test/krok2';

function win(browser, tabId) {
  const t = browser.tabs.get(tabId);
  return t && t.dom ? t.dom.window : null;
}

function banner(w) {
  if (!w || !w.IonScrape || !w.IonScrape.RunBanner) return null;
  const root = w.IonScrape.RunBanner._debug.root();
  if (!root) return null;
  return { host: w.document.getElementById('ionscrape-run-banner'), root, text: root.querySelector('.txt'), btn: root.querySelector('button'), bar: root.querySelector('.bar') };
}

function autoRecipe(IS, steps, name = 'Sklep demo') {
  const edit = IS.RecipeSchema.normalize({
    id: 'r-ban',
    name,
    startUrl: BASE,
    list: { itemSelector: 'li.p', selectorType: 'css' },
    fields: [{ name: 't', selector: 'span', selectorType: 'css', attribute: 'text' }],
    automation: { enabled: true, stepDelayMs: 200, highlight: false, steps },
  });
  IS.Automation.confirm(edit.automation);
  return IS.RecipeSchema.toRunRecipe(edit);
}

// Wiadomość „ze strony” (content script karty tabId) prosto do listenerów workera.
function fromContent(browser, msg, tab, frameId = 0) {
  return new Promise((resolve) => {
    for (const fn of browser.runtimeListeners) {
      const keep = fn(msg, { id: 'test', tab, frameId }, resolve);
      if (keep === true) return;
    }
    resolve(undefined);
  });
}

// Strona z content scriptem nakładki (lista plików jak w panelu — core.js).
function contentFiles() {
  const src = fs.readFileSync(path.join(ROOT, 'popup/modules/core.js'), 'utf8');
  const block = src.match(/CONTENT_FILES:\s*\[([\s\S]*?)\]/)[1];
  return [...block.matchAll(/'([^']+\.js)'/g)].map((m) => m[1]);
}

function loadLayerPage(html, data, url = 'https://sklep.test/lista') {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.console.log = () => {};
  if (!w.CSS || !w.CSS.escape) w.CSS = { escape: (s) => String(s).replace(/([^\w-])/g, '\\$1') };
  let listener = null;
  w.chrome = {
    runtime: { getManifest: () => ({ version: 't' }), sendMessage: () => {}, lastError: null, onMessage: { addListener: (fn) => (listener = fn) } },
    storage: {
      local: {
        get: (keys, cb) => {
          const out = {};
          for (const k of [].concat(keys)) if (k in data) out[k] = JSON.parse(JSON.stringify(data[k]));
          setTimeout(() => cb(out), 0);
        },
      },
      session: { get: (k, cb) => cb({}) },
      onChanged: { addListener() {} },
    },
  };
  for (const f of contentFiles()) w.eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  const send = (msg) =>
    new Promise((resolve) => {
      const keep = listener(msg, {}, resolve);
      if (keep !== true) setTimeout(() => resolve(undefined), 0);
    });
  return { w, d: w.document, PL: w.IonScrape.PageLayer, send };
}

function key(w, target, k) {
  const e = new w.KeyboardEvent('keydown', { key: k, bubbles: true, composed: true, cancelable: true });
  target.dispatchEvent(e);
  return e;
}

module.exports = async function run() {
  // ==================================================================
  suite('v0.1.46 (1) baner „Stop” — automatyzacja: pojawia się, wraca po nawigacji, dostępność');
  {
    const pages = {
      [BASE]: { html: '<h1>Start</h1><a id="dalej" href="/krok2">Dalej</a>' },
      [P2]: { html: '<ul><li class="p"><span>A</span></li></ul><button id="b">Przycisk strony</button>' },
    };
    const browser = createFakeBrowser({ pages, granted: [ORIGIN], routeContentMessages: true });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(BASE);
    const w1 = win(browser, tabId);
    const run = autoRecipe(IS, [
      { id: 'k1', type: 'wait', mode: 'time', ms: 400 },
      { id: 'k2', type: 'click', selector: '#dalej', waitNav: true, timeoutMs: 2000 },
      { id: 'k3', type: 'wait', mode: 'time', ms: 900 },
      { id: 'k4', type: 'wait', mode: 'time', ms: 900 },
    ]);
    const res = await IS.TaskRunner.startTask({ recipe: run, startUrl: BASE, tabId, recipeId: 'r-ban', recipeName: 'Sklep demo', source: 'automation' });
    const taskId = res.task.id;
    assertTrue(await waitFor(() => !!banner(w1), 2000), 'baner pojawia się na karcie z aktywną automatyzacją');
    const b1 = banner(w1);
    assertTrue(b1.host.parentNode === w1.document.documentElement && b1.host.shadowRoot === null, 'host poza <body>, shadow root ZAMKNIĘTY (strona nie dostanie referencji)');
    assertTrue(/pointer-events:\s*none/.test(b1.host.getAttribute('style')) && /all:\s*initial/.test(b1.host.getAttribute('style')), 'host bez przechwytywania zdarzeń i odporny na style strony');
    assertTrue(/Sklep demo/.test(b1.text.textContent), 'baner z nazwą przepisu');
    assertTrue(await waitFor(() => win(browser, tabId) !== w1 && win(browser, tabId).location.href === P2 && !!banner(win(browser, tabId)), 3000), 'po nawigacji w trakcie sekwencji baner wraca na NOWEJ stronie');
    const w2 = win(browser, tabId);
    assertTrue(await waitFor(() => /Krok [34]\/4/.test((banner(w2) || {}).text.textContent), 2500), 'licznik kroków „Krok 3/4” (stan zadania z workera)');
    const b2 = banner(w2);
    assertEqual(b2.text.getAttribute('role'), 'status', 'tekst banera: role=status');
    assertEqual(b2.text.getAttribute('aria-live'), 'polite', 'tekst banera: aria-live=polite');
    assertTrue(b2.btn.tagName === 'BUTTON' && b2.btn.type === 'button' && b2.btn.tabIndex === 0 && !b2.btn.disabled, 'przycisk natywny (Tab/Enter/Spacja z klawiatury), w kolejności fokusu');
    assertEqual(b2.btn.textContent, 'Zatrzymaj', 'przycisk „Zatrzymaj”');
    assertTrue(/Sklep demo/.test(b2.btn.getAttribute('aria-label')), 'aria-label przycisku nazywa przepis');
    assertTrue(!!b2.bar.getAttribute('aria-label'), 'region banera ma nazwę');
    assertTrue(!w2.document.querySelector('button:not(#b)'), 'strona nie widzi przycisku banera (querySelector)');
    // Kliknięcie syntetyczne (skrypt strony) — ignorowane.
    b2.btn.click();
    await sleep(120);
    assertTrue(IS.Tasks.isActive(await IS.Tasks.getTask(taskId)), 'kliknięcie syntetyczne (isTrusted=false) NIE zatrzymuje zadania');
    // Walidacja nadawcy: inna karta / ramka podrzędna / inne polecenie niż „cancel”.
    const tab = { id: tabId, url: P2 };
    const other = await fromContent(browser, { type: IS.MSG.TASK_CONTROL, taskId, action: 'cancel' }, { id: tabId + 50, url: 'https://sklep.test/inna' });
    const frame = await fromContent(browser, { type: IS.MSG.TASK_CONTROL, taskId, action: 'cancel' }, tab, 3);
    const pause = await fromContent(browser, { type: IS.MSG.TASK_CONTROL, taskId, action: 'pause' }, tab);
    assertTrue(other && other.error && frame && frame.error && pause && pause.error, 'polecenie ze strony odrzucone: inna karta, ramka podrzędna, akcja inna niż „cancel”');
    const recFromPage = await fromContent(browser, { type: IS.MSG.AUTO_REC_START, tabId }, tab);
    assertTrue(recFromPage && recFromPage.error, 'strona nie może uruchomić nagrywania');
    assertTrue(IS.Tasks.isActive(await IS.Tasks.getTask(taskId)), 'po odrzuconych poleceniach zadanie dalej działa');
    // Prawdziwe (zaufane) kliknięcie — w testach przez przełącznik świata izolowanego.
    w2.IonScrape.RunBanner._debug.trustSynthetic(true);
    const before = browser.stats.contentMessages || 0;
    b2.btn.click();
    assertTrue((browser.stats.contentMessages || 0) > before && b2.btn.disabled && /Zatrzymywanie/.test(b2.btn.textContent), '„Zatrzymaj” wysyła polecenie i pokazuje „Zatrzymywanie…”');
    assertTrue(await waitFor(async () => (await IS.Tasks.getTask(taskId)).status === 'stopped', 4000), 'ISTNIEJĄCE TASK_CONTROL „cancel” zatrzymuje zadanie (status „stopped”)');
    assertTrue(await waitFor(() => !w2.document.getElementById('ionscrape-run-banner'), 2000), 'po anulowaniu baner znika');
    const hist = (await IS.History.listRuns())[0];
    assertEqual(hist && hist.status, 'stopped', 'historia: przebieg zatrzymany z banera');
    cleanup();
  }

  suite('v0.1.46 (1) baner — znika po zakończeniu i po błędzie; tylko karta z automatyzacją');
  {
    const pages = { [BASE]: { html: '<ul><li class="p"><span>A</span></li></ul>' }, 'https://sklep.test/inna': { html: '<p>inna</p>' } };
    const browser = createFakeBrowser({ pages, granted: [ORIGIN], routeContentMessages: true });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(BASE);
    const otherTab = await browser.openTab('https://sklep.test/inna');
    await IS.TaskRunner.startTask({ recipe: autoRecipe(IS, [{ type: 'wait', mode: 'time', ms: 500 }]), startUrl: BASE, tabId, recipeName: 'Krótki', source: 'automation' });
    assertTrue(await waitFor(() => !!banner(win(browser, tabId)), 2000), 'baner w trakcie');
    // Druga karta (bez zadania) ma content script, ale bez banera.
    const ow = win(browser, otherTab);
    assertTrue(!!(ow.IonScrape && ow.IonScrape.RunBanner) && !ow.document.getElementById('ionscrape-run-banner'), 'inna karta (content script jest, automatyzacji brak) — bez banera');
    const done = await waitFor(async () => (await IS.Tasks.listTasks()).every((t) => IS.Tasks.isFinal(t)), 5000);
    assertTrue(done && (await IS.Tasks.listTasks())[0].status === 'done', 'przebieg kończy się „done”');
    assertTrue(await waitFor(() => !win(browser, tabId).document.getElementById('ionscrape-run-banner'), 2000), 'po zakończeniu baner znika');
    // Błąd kroku (brak elementu, onError „stop”) — baner też znika.
    await IS.TaskRunner.startTask({ recipe: autoRecipe(IS, [{ type: 'wait', mode: 'time', ms: 300 }, { type: 'click', selector: '#nie-ma', timeoutMs: 200 }]), startUrl: BASE, tabId, recipeName: 'Z błędem', source: 'automation' });
    assertTrue(await waitFor(() => !!banner(win(browser, tabId)), 2000), 'baner przy drugim przebiegu');
    assertTrue(await waitFor(async () => (await IS.Tasks.listTasks()).some((t) => t.status === 'error'), 5000), 'błąd kroku kończy zadanie („error”)');
    assertTrue(await waitFor(() => !win(browser, tabId).document.getElementById('ionscrape-run-banner'), 2000), 'po błędzie baner znika');
    // Zapytanie nowego dokumentu bez aktywnego zadania — brak stanu.
    const q = await fromContent(browser, { type: IS.MSG.AUTO_BANNER_QUERY }, { id: tabId, url: BASE });
    assertEqual(q && q.state, null, 'AUTO_BANNER_QUERY bez aktywnego zadania → brak banera');
    cleanup();
  }

  suite('v0.1.46 (1) baner — nagrywanie: „Nagrywanie… (N kroków)” + „Zakończ nagrywanie”');
  {
    const pages = { [BASE]: { html: '<button id="x">Kup</button><a id="l" href="#">L</a>' } };
    const browser = createFakeBrowser({ pages, granted: [ORIGIN], routeContentMessages: true });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(BASE);
    const started = await browser.sendToBackground({ type: IS.MSG.AUTO_REC_START, tabId });
    assertTrue(started && started.rec && started.rec.active, 'panel uruchamia nagrywanie');
    const w = win(browser, tabId);
    assertTrue(await waitFor(() => !!banner(w) && /Nagrywanie… \(0 kroków\)/.test(banner(w).text.textContent), 1500), 'baner „Nagrywanie… (0 kroków)”');
    assertEqual(banner(w).btn.textContent, 'Zakończ nagrywanie', 'przycisk „Zakończ nagrywanie”');
    assertTrue(!w.document.getElementById('ionscrape-auto-rec'), 'stary znacznik nagrywania zastąpiony banerem');
    w.IonScrape.AutoContent._testTrustSynthetic(true);
    w.document.getElementById('x').click();
    assertTrue(await waitFor(() => /\(1 krok\)/.test(banner(w).text.textContent), 1500), 'licznik z liczbą mnogą: „(1 krok)”');
    // Inna karta nie zakończy cudzego nagrywania.
    const foreign = await fromContent(browser, { type: IS.MSG.AUTO_REC_STOP, from: 'page' }, { id: tabId + 7, url: BASE });
    assertTrue(foreign && foreign.ignored && (await IS.AutomationRunner.getRec()).active, 'AUTO_REC_STOP z innej karty — zignorowane');
    w.IonScrape.RunBanner._debug.trustSynthetic(true);
    banner(w).btn.click();
    assertTrue(await waitFor(async () => !(await IS.AutomationRunner.getRec()).active, 1500), '„Zakończ nagrywanie” kończy sesję (istniejące AUTO_REC_STOP)');
    const rec = await IS.AutomationRunner.getRec();
    assertTrue(rec.pendingPanel === true && rec.steps.length === 1, 'kroki czekają na panel (pendingPanel)');
    assertTrue(await waitFor(() => !w.document.getElementById('ionscrape-run-banner'), 1500), 'po zakończeniu baner znika');
    const ack1 = await browser.sendToBackground({ type: IS.MSG.AUTO_REC_GET, ack: true });
    const ack2 = await browser.sendToBackground({ type: IS.MSG.AUTO_REC_GET, ack: true });
    assertTrue(ack1.acked === true && ack1.rec.steps.length === 1 && !ack2.acked, 'panel przejmuje kroki DOKŁADNIE raz (ack)');
    cleanup();
  }

  suite('v0.1.46 (1) baner — panel dopisuje kroki nagrania zakończonego na stronie');
  {
    const steps = [{ id: 's1', type: 'click', selector: '#x', selectorType: 'css', text: 'Kup' }];
    let acked = false;
    const ctx = await bootPopup({
      onRuntimeMessage: (msg) => {
        if (msg.type === 'ionscrape/auto-rec-get' && msg.ack && !acked) {
          acked = true;
          return { rec: { tabId: 1, active: false, steps }, acked: true };
        }
        return msg.type === 'ionscrape/auto-rec-get' ? { rec: null } : undefined;
      },
    });
    await sleep(120);
    const P = ctx.P;
    const n0 = P.state.recipe.automation.steps.length;
    for (const fn of ctx.mock.messageListeners) fn({ type: 'ionscrape/auto-rec-update', rec: { tabId: 1, active: false, pendingPanel: true, steps } });
    await sleep(60);
    assertEqual(P.state.recipe.automation.steps.length, n0 + 1, 'kroki dopisane do przepisu w panelu');
    for (const fn of ctx.mock.messageListeners) fn({ type: 'ionscrape/auto-rec-update', rec: { tabId: 1, active: false, pendingPanel: true, steps } });
    await sleep(60);
    assertEqual(P.state.recipe.automation.steps.length, n0 + 1, 'powtórne powiadomienie nie dubluje kroków');
    ctx.cleanup();
  }

  // ==================================================================
  suite('v0.1.46 (2) nakładka adnotacji z klawiatury: Tab, Enter/Spacja, Esc, fokus');
  {
    const html = `<ul id="lista">
      <li id="i1"><a href="https://profil.test/jan">Jan</a></li>
      <li id="i2"><a href="https://profil.test/anna">Anna</a></li>
    </ul>`;
    const data = {
      ionscrape_annotations: {
        schemaVersion: 1,
        items: [
          { scope: 'entity', target: { url: 'https://profil.test/anna' }, tags: ['klient'], note: 'Druga w dokumencie' },
          { scope: 'entity', target: { url: 'https://profil.test/jan' }, tags: ['lead', 'ważne'], rating: 4, note: 'Zadzwonić w piątek' },
          { scope: 'domain', target: { host: 'sklep.test' }, tags: ['konkurencja'] },
        ],
      },
    };
    const p = loadLayerPage(html, data);
    await p.send({ type: 'ionscrape/layer-status' });
    const root = p.PL._debug.root();
    const badges = [...root.querySelectorAll('.b')];
    const chip = root.querySelector('.chip');
    const tip = root.querySelector('.tip');
    assertEqual(badges.length, 2, 'dwa znaczniki encji');
    assertTrue(badges.every((b) => b.tabIndex === 0 && b.getAttribute('role') === 'button'), 'znaczniki: tabindex=0 i role=button (osiągalne Tabem)');
    assertTrue(/lead/.test(badges[0].getAttribute('aria-label')) && /klient/.test(badges[1].getAttribute('aria-label')), 'kolejność Tab = kolejność dokumentu (Jan przed Anną, choć adnotacje zapisano odwrotnie)');
    const order = [...root.children].map((n) => n.className);
    assertTrue(order.indexOf('chip') < order.indexOf('layer') && chip.tabIndex === 0, 'plakietka domeny/strony pierwsza w kolejności Tab');
    const al = badges[0].getAttribute('aria-label');
    assertTrue(/tagi: lead, ważne/.test(al) && /ocena 4 z 5/.test(al) && /notatka: Zadzwonić w piątek/.test(al), 'aria-label opisuje tagi, ocenę i notatkę');
    assertTrue(badges.every((b) => b.getAttribute('aria-expanded') === 'false' && b.getAttribute('aria-controls') === tip.id && b.getAttribute('aria-haspopup') === 'dialog'), 'aria-expanded / aria-controls / aria-haspopup');
    assertTrue(tip.getAttribute('role') === 'dialog' && tip.getAttribute('aria-modal') === 'false' && !!tip.getAttribute('aria-label'), 'okienko = dialog nie-modalny z nazwą');
    const css = root.querySelector('style').textContent;
    assertTrue(/\.b:focus-visible[^{]*\{[^}]*outline:\s*2px solid/.test(css), 'widoczny pierścień fokusu (focus-visible)');
    let pageKeys = 0;
    p.d.addEventListener('keydown', () => pageKeys++);
    badges[0].focus();
    assertTrue(root.activeElement === badges[0], 'fokus na znaczniku');
    const enter = key(p.w, badges[0], 'Enter');
    assertTrue(tip.classList.contains('open') && /Zadzwonić w piątek/.test(tip.textContent), 'Enter otwiera podgląd notatki');
    assertTrue(enter.defaultPrevented && pageKeys === 0, 'obsłużony klawisz nie trafia do strony');
    assertEqual(badges[0].getAttribute('aria-expanded'), 'true', 'aria-expanded=true po otwarciu');
    assertTrue(root.activeElement === tip, 'fokus przechodzi do okienka (czytnik odczyta treść)');
    assertTrue(!!tip.querySelector('button.x') && /panel/i.test(tip.textContent), 'okienko: przycisk zamknięcia i wskazówka, gdzie edytować');
    key(p.w, tip, 'Escape');
    assertTrue(!tip.classList.contains('open') && tip.style.display === 'none', 'Esc zamyka okienko');
    assertTrue(root.activeElement === badges[0] && badges[0].getAttribute('aria-expanded') === 'false', 'Esc zwraca fokus na znacznik (aria-expanded=false)');
    key(p.w, badges[1], ' ');
    assertTrue(tip.classList.contains('open') && /Druga w dokumencie/.test(tip.textContent), 'Spacja otwiera podgląd drugiego znacznika');
    tip.querySelector('button.x').click();
    assertTrue(!tip.classList.contains('open') && root.activeElement === badges[1], 'przycisk × zamyka i zwraca fokus');
    // Fokus i otwarte okienko przeżywają przebudowę znaczników (zmiana DOM strony).
    badges[0].focus();
    key(p.w, badges[0], 'Enter');
    p.d.body.appendChild(p.d.createElement('p'));
    await sleep(350);
    const rebuilt = [...root.querySelectorAll('.b')];
    assertTrue(rebuilt[0] !== badges[0] && tip.classList.contains('open') && /Zadzwonić/.test(tip.textContent), 'po przebudowie okienko dalej otwarte dla tego samego elementu');
    key(p.w, root.activeElement || tip, 'Escape');
    assertTrue(root.activeElement === rebuilt[0], 'Esc po przebudowie zwraca fokus na NOWY znacznik tego samego elementu');
    // Klawisze strony poza hostem nie są przechwytywane.
    const pageEnter = key(p.w, p.d.body, 'Enter');
    assertTrue(!pageEnter.defaultPrevented && !tip.classList.contains('open'), 'Enter na stronie (fokus poza nakładką) — bez reakcji nakładki');
    p.w.close();
  }

  // ==================================================================
  suite('v0.1.46 (3) walidacja inline — panel: komunikat, aria, blokada, wartości bez zmian');
  {
    const ctx = await bootPopup();
    await sleep(120);
    const { P, window: W } = ctx;
    const d = W.document;
    P.applyContainerResult({ itemSelector: 'li', itemSelectorXPath: '//li', matchCount: 3, snippetHtml: '' });
    P.applyFieldResult({ selector: 'b', selectorXPath: './/b', snippetHtml: '' });
    P.refreshShell();
    await sleep(80);
    const pe = d.getElementById('pagination-enabled');
    pe.checked = true;
    pe.dispatchEvent(new W.Event('change', { bubbles: true }));
    const max = d.getElementById('pagination-max');
    const runBtn = d.getElementById('btn-run');
    assertTrue(!runBtn.hasAttribute('aria-disabled'), 'domyślne wartości panelu — „Uruchom” dostępny');
    max.value = '500';
    max.dispatchEvent(new W.Event('input', { bubbles: true }));
    const msgId = (max.getAttribute('aria-describedby') || '').split(/\s+/).find(Boolean);
    const msg = msgId && d.getElementById(msgId);
    assertTrue(!!msg && /Poza zakresem: dozwolone 1–300\./.test(msg.textContent), 'komunikat przy polu z limitem z kodu (RecipeSchema.PAGINATION_LIMITS)');
    assertEqual(msg && msg.getAttribute('aria-live'), 'polite', 'komunikat w regionie aria-live=polite');
    assertTrue(max.getAttribute('aria-invalid') === 'true' && max.classList.contains('ion-invalid') && /⚠/.test(msg.textContent), 'stan błędu: aria-invalid + kolor (klasa) + ikona + tekst');
    assertEqual(max.getAttribute('max'), '300', 'atrybut max zgodny z limitem w kodzie');
    assertEqual(P.state.recipe.pagination.maxPages, 300, 'przepis: wartość jak dotąd (normalizacja modułu, bez zmian zapisu)');
    assertTrue(runBtn.getAttribute('aria-disabled') === 'true' && runBtn.classList.contains('ion-blocked'), '„Uruchom” zablokowany (aria-disabled)');
    const hintId = (runBtn.getAttribute('aria-describedby') || '').split(/\s+/).find((x) => /hint/.test(x));
    assertTrue(!!hintId && /Popraw zaznaczone pola.*Maks\. stron/.test(d.getElementById(hintId).textContent), 'powód blokady w tekście pomocniczym (aria-describedby przycisku)');
    const sent0 = ctx.mock.sentToRuntime.length;
    runBtn.click();
    await sleep(40);
    assertTrue(!ctx.mock.sentToRuntime.slice(sent0).some((m) => m.type === 'ionscrape/task-start'), 'kliknięcie zablokowanego „Uruchom” niczego nie uruchamia');
    assertTrue(d.activeElement === max, 'fokus przechodzi na błędne pole');
    // Delay z jednostką, liczba niecałkowita.
    const delay = d.getElementById('pagination-delay');
    delay.value = '70000';
    delay.dispatchEvent(new W.Event('input', { bubbles: true }));
    assertTrue(/dozwolone 0–60\s?000 ms/.test(d.getElementById(delay.getAttribute('aria-describedby').split(' ')[0]).textContent), 'jednostka w komunikacie („ms”)');
    delay.value = '800';
    delay.dispatchEvent(new W.Event('input', { bubbles: true }));
    max.value = '12.5';
    max.dispatchEvent(new W.Event('input', { bubbles: true }));
    assertTrue(/liczbę całkowitą/.test(max.__ionMsg.textContent), 'liczba niecałkowita — komunikat');
    max.value = '120';
    max.dispatchEvent(new W.Event('input', { bubbles: true }));
    assertTrue(!max.hasAttribute('aria-invalid') && !max.__ionMsg && !max.getAttribute('aria-describedby'), 'poprawna wartość zdejmuje błąd i aria-describedby');
    assertTrue(!runBtn.hasAttribute('aria-disabled') && !runBtn.classList.contains('ion-blocked'), 'odblokowanie „Uruchom”');
    assertEqual(P.state.recipe.pagination.maxPages, 120, 'poprawna wartość zapisuje się jak dotąd');
    // Regex reguły walidacji: długość i ochrona ReDoS (Validation.checkPattern).
    const pat = d.querySelector('[data-val="pattern"]');
    pat.value = '(a+)+$';
    pat.dispatchEvent(new W.Event('input', { bubbles: true }));
    assertTrue(pat.getAttribute('aria-invalid') === 'true' && /zagnie|nawrac|kwantyfik/i.test(pat.__ionMsg.textContent), 'regex ReDoS — komunikat inline');
    assertEqual(d.getElementById('btn-save-recipe').getAttribute('aria-disabled'), 'true', '„Zapisz przepis” zablokowany przy błędnym wzorcu');
    pat.value = '^\\d+$';
    pat.dispatchEvent(new W.Event('input', { bubbles: true }));
    assertTrue(!pat.hasAttribute('aria-invalid'), 'poprawny wzorzec — bez błędu');
    // Harmonogram przepisu: minimum 5 min (Schedule.MIN_INTERVAL_MINUTES).
    d.getElementById('save-recipe-row').style.display = ''; // wiersz zapisu widoczny (jak po podglądzie)
    const sf = d.querySelector('#recipe-schedule-slot .ion-schedule-form');
    sf.querySelector('.sf-enabled').checked = true;
    sf.querySelector('.sf-enabled').dispatchEvent(new W.Event('change', { bubbles: true }));
    sf.querySelector('.sf-unit').value = 'minutes';
    sf.querySelector('.sf-unit').dispatchEvent(new W.Event('change', { bubbles: true }));
    const every = sf.querySelector('.sf-every');
    every.value = '2';
    every.dispatchEvent(new W.Event('input', { bubbles: true }));
    assertTrue(/Za mało: minimum 5 min\./.test(every.__ionMsg.textContent), 'harmonogram: „Za mało: minimum 5 min.”');
    assertEqual(d.getElementById('btn-save-recipe').getAttribute('aria-disabled'), 'true', 'harmonogram poniżej minimum blokuje „Zapisz przepis”');
    every.value = '15';
    every.dispatchEvent(new W.Event('input', { bubbles: true }));
    assertTrue(!every.__ionMsg, 'harmonogram: 15 min poprawne');
    // Wartość wpisana programowo (render przepisu) — odświeżenie zdejmuje stary błąd.
    max.value = '999';
    max.dispatchEvent(new W.Event('input', { bubbles: true }));
    max.value = '20';
    P.refreshShell();
    assertTrue(!max.__ionMsg, 'odświeżenie panelu zdejmuje nieaktualny komunikat');
    ctx.cleanup();
  }

  suite('v0.1.46 (3) walidacja inline — panel po angielsku');
  {
    const ctx = await bootPopup({ lang: 'en' });
    await sleep(120);
    const { P, window: W } = ctx;
    const d = W.document;
    P.applyContainerResult({ itemSelector: 'li', itemSelectorXPath: '//li', matchCount: 3, snippetHtml: '' });
    P.applyFieldResult({ selector: 'b', selectorXPath: './/b', snippetHtml: '' });
    P.refreshShell();
    const pe = d.getElementById('pagination-enabled');
    pe.checked = true;
    pe.dispatchEvent(new W.Event('change', { bubbles: true }));
    const t = d.getElementById('pagination-timeout');
    t.value = '100';
    t.dispatchEvent(new W.Event('input', { bubbles: true }));
    assertTrue(/Out of range: allowed 500–60,000 ms\./.test(t.__ionMsg.textContent), 'EN: „Out of range: allowed 500–60,000 ms.”');
    assertTrue(/Fix the highlighted fields/.test(d.querySelector('.ion-action-hint').textContent), 'EN: powód blokady przycisku');
    ctx.cleanup();
  }

  suite('v0.1.46 (3) walidacja inline — Ustawienia: retencja, migawki, domena');
  {
    const o = await bootOptions({});
    const { doc, window: W, local } = o;
    const runs = doc.getElementById('ret-max-runs');
    const save = doc.getElementById('btn-save-retention');
    assertTrue(!runs.__ionMsg, 'po renderze (wartości z ustawień) — bez błędów');
    runs.value = '0';
    runs.dispatchEvent(new W.Event('input', { bubbles: true }));
    assertTrue(/Poza zakresem: dozwolone 1–500\./.test(runs.__ionMsg.textContent) && runs.getAttribute('aria-invalid') === 'true', 'retencja: limit z History.LIMITS');
    assertEqual(save.getAttribute('aria-disabled'), 'true', '„Zapisz” retencji zablokowany');
    const age = doc.getElementById('ret-max-age');
    age.value = '400';
    age.dispatchEvent(new W.Event('input', { bubbles: true }));
    assertTrue(/1–365 dni/.test(age.__ionMsg.textContent), 'jednostka „dni”');
    save.click();
    await sleep(60);
    assertTrue(!(local.data.ionscrape_settings && local.data.ionscrape_settings.history), 'zablokowany zapis nie zmienia ustawień');
    runs.value = '77';
    runs.dispatchEvent(new W.Event('input', { bubbles: true }));
    age.value = '30';
    age.dispatchEvent(new W.Event('input', { bubbles: true }));
    assertTrue(!save.hasAttribute('aria-disabled'), 'poprawne wartości odblokowują „Zapisz”');
    save.click();
    await sleep(80);
    assertEqual(local.data.ionscrape_settings.history.maxRuns, 77, 'zapis tej samej wartości co dotąd (History.saveSettings)');
    const kb = doc.getElementById('snap-max-kb');
    kb.value = '8';
    kb.dispatchEvent(new W.Event('input', { bubbles: true }));
    assertTrue(/dozwolone 16–512 KB/.test(kb.__ionMsg.textContent), 'migawki: limit w KB z DiagSnapshots.LIMITS');
    assertEqual(doc.getElementById('btn-snap-save').getAttribute('aria-disabled'), 'true', '„Zapisz” migawek zablokowany');
    const dom = doc.getElementById('new-domain-input');
    dom.value = 'to nie domena!!';
    dom.dispatchEvent(new W.Event('input', { bubbles: true }));
    assertTrue(!!dom.__ionMsg && dom.getAttribute('aria-invalid') === 'true', 'domena: komunikat inline (Permissions.originsForHostname)');
    doc.getElementById('btn-add-domain').click();
    dom.dispatchEvent(new W.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await sleep(40);
    assertEqual(o.permissionRequests.length, 0, 'błędna domena: ani klik, ani Enter nie proszą o zgodę');
    o.cleanup();
  }

  // ==================================================================
  suite('v0.1.46 (4) „Cofnij” w Ustawieniach — ten sam rekord i id; sekrety nie wracają');
  {
    const o = await bootOptions({});
    const { doc, window: W, local } = o;
    const IS = W.IonScrape;
    const toastAct = () => [...doc.querySelectorAll('#ion-toasts .ion-toast')].pop();
    const undo = async () => {
      toastAct().querySelector('.ion-toast-action').click();
      await sleep(80);
    };
    assertEqual(W.IonLayout.UNDO_MS, 8000, 'okno „Cofnij” = 8 s');
    // --- przepis z webhookiem i linią bazową ---
    await IS.Storage.saveRecipe('sklep.test', { id: 'r0', name: 'Pierwszy', fields: [] });
    await IS.Storage.saveRecipe('sklep.test', { id: 'r1', name: 'Alfa', fields: [], schedule: { enabled: true, every: 2, unit: 'hours' }, webhook: { enabled: true, url: 'https://hook.test/x', headerName: 'Authorization', mode: 'auto' } });
    await IS.Storage.saveRecipe('sklep.test', { id: 'r2', name: 'Beta', fields: [] });
    await IS.Webhook.setSecret('r1', 'https://hook.test/x', 'tajne-123');
    await IS.History.saveBaseline('r1', { at: 1, keys: ['a'] });
    const before = JSON.stringify(local.data.ionscrape_recipes['sklep.test'][1]);
    await W.IonOptions.renderRecipes();
    doc.querySelector('.ion-recipe-row[data-recipe-id="r1"] .btn-remove-recipe').click();
    await sleep(80);
    assertTrue(!local.data.ionscrape_recipes['sklep.test'].some((r) => r.id === 'r1'), 'przepis usunięty od razu (bez dwukliku)');
    assertTrue(/nie wartość nagłówka webhooka/.test(toastAct().textContent), 'komunikat: cofnięcie NIE przywróci wartości nagłówka');
    await undo();
    const list = local.data.ionscrape_recipes['sklep.test'];
    assertEqual(list.map((r) => r.id).join(), 'r0,r1,r2', '„Cofnij”: ten sam przepis na tej samej pozycji');
    assertEqual(JSON.stringify(list[1]), before, '„Cofnij”: identyczny rekord (to samo id, te same pola i znaczniki czasu)');
    assertTrue(!!(await IS.History.getBaseline('r1')), '„Cofnij”: linia bazowa diff wraca');
    assertEqual(await IS.Webhook.getSecret('r1', 'https://hook.test/x'), '', 'sekret webhooka NIE wraca (usuwany celowo)');
    assertTrue(/wpisać ponownie/.test(toastAct().textContent), 'komunikat po cofnięciu: nagłówek trzeba wpisać ponownie');
    // --- konfiguracja webhooka (bez sekretu) ---
    await IS.Webhook.setSecret('r1', 'https://hook.test/x', 'tajne-456');
    await W.IonOptions.renderWebhooks();
    const cfgBefore = JSON.stringify(IS.Webhook.normalizeConfig(local.data.ionscrape_recipes['sklep.test'][1].webhook));
    doc.querySelector('.ion-webhook-row[data-recipe-id="r1"] .btn-wh-delete').click();
    await sleep(80);
    assertTrue(!IS.Webhook.normalizeConfig(local.data.ionscrape_recipes['sklep.test'][1].webhook).url, 'webhook usunięty');
    assertTrue(/NIE wartość nagłówka/.test(toastAct().textContent), 'komunikat webhooka: sekret nie wróci');
    await undo();
    assertEqual(JSON.stringify(IS.Webhook.normalizeConfig(local.data.ionscrape_recipes['sklep.test'][1].webhook)), cfgBefore, '„Cofnij”: ta sama konfiguracja webhooka (adres, tryb, nazwa nagłówka)');
    assertEqual(await IS.Webhook.getSecret('r1', 'https://hook.test/x'), '', 'webhook: wartość nagłówka NIE wraca');
    // --- przebieg w historii ---
    await IS.History.addRun({ recipeName: 'Stary', finishedAt: Date.now() - 3000, status: 'done' }, [{ a: 1 }]);
    const mid = await IS.History.addRun({ recipeName: 'Środkowy', finishedAt: Date.now() - 2000, status: 'done' }, [{ a: 2 }, { a: 3 }]);
    await IS.History.addRun({ recipeName: 'Nowy', finishedAt: Date.now() - 1000, status: 'done' }, [{ a: 4 }]);
    await W.IonOptions.renderHistory();
    const runBefore = JSON.stringify(await IS.History.getRun(mid.id));
    doc.querySelector(`.ion-history-row[data-run-id="${mid.id}"] .btn-history-delete`).click();
    await sleep(80);
    assertTrue(!(await IS.History.getRun(mid.id)), 'przebieg usunięty');
    await undo();
    assertEqual(JSON.stringify(await IS.History.getRun(mid.id)), runBefore, '„Cofnij”: ten sam przebieg (id, metadane, wiersze)');
    assertEqual((await IS.History.listRuns()).map((r) => r.recipeName).join(), 'Nowy,Środkowy,Stary', '„Cofnij”: ta sama pozycja w historii');
    // --- migawka ---
    const snap = await IS.DiagSnapshots.save({ html: '<p>migawka</p>', url: 'https://sklep.test/a', title: 'A' }, { reason: 'test', recipeName: 'Alfa' }, { force: true });
    await W.IonOptionsAlerts.renderSnapshots();
    const snapBefore = JSON.stringify(await IS.DiagSnapshots.get(snap.id));
    doc.querySelector(`.ion-snapshot-row[data-snapshot-id="${snap.id}"] .btn-snap-delete`).click();
    await sleep(80);
    assertTrue(!(await IS.DiagSnapshots.get(snap.id)), 'migawka usunięta');
    await undo();
    assertEqual(JSON.stringify(await IS.DiagSnapshots.get(snap.id)), snapBefore, '„Cofnij”: ta sama migawka (id, HTML)');
    // --- alert danych (odrzucenie) ---
    await IS.DataAlerts.addAlerts([{ code: 'empty', message: 'Pusto', severity: 'warn' }], { recipeId: 'r1', recipeName: 'Alfa' });
    await W.IonOptionsAlerts.renderAlerts();
    const alertBefore = JSON.stringify((await IS.DataAlerts.listAlerts())[0]);
    doc.querySelector('.ion-alert-row .btn-alert-dismiss').click();
    await sleep(80);
    assertTrue((await IS.DataAlerts.listAlerts())[0].dismissed, 'alert odrzucony');
    await undo();
    assertEqual(JSON.stringify((await IS.DataAlerts.listAlerts())[0]), alertBefore, '„Cofnij”: ten sam alert (id), znów aktywny');
    // --- adnotacja, reguła, tag (warstwa nad stroną) ---
    const AN = IS.Annotations;
    await AN.Store.saveAnnotation({ scope: 'domain', target: { host: 'a.test' }, tags: ['lead'], note: 'n1' });
    await AN.Store.saveAnnotation({ scope: 'domain', target: { host: 'b.test' }, tags: ['odrzucone'] });
    await AN.Store.saveAnnotation({ scope: 'domain', target: { host: 'c.test' }, tags: ['lead', 'odrzucone'], rating: 3 });
    await AN.Store.saveRule({ host: 'a.test', kind: 'selector', selector: '.reklama', mode: 'hide' });
    await AN.Store.saveRule({ host: 'a.test', kind: 'tag', tag: 'odrzucone', mode: 'dim' });
    await W.IonAnnotationsView.render();
    const d0 = await AN.Store.load();
    const annB = d0.annotations.find((a) => a.target.host === 'b.test');
    const annA = d0.annotations.find((a) => a.target.host === 'a.test');
    doc.querySelector(`.lyo-ann-row[data-id="${annA.id}"] .lyo-ann-delete`).click();
    await sleep(80);
    assertTrue(!(await AN.Store.load()).annotations.some((a) => a.id === annA.id), 'adnotacja usunięta od razu');
    await undo();
    let d1 = await AN.Store.load();
    assertEqual(JSON.stringify(d1.annotations), JSON.stringify(d0.annotations), '„Cofnij”: ta sama adnotacja (id, pozycja, pola)');
    const ruleSel = d0.rules.find((r) => r.kind === 'selector');
    doc.querySelector(`.lyo-rule-row[data-id="${ruleSel.id}"] .lyo-rule-delete`).click();
    await sleep(80);
    await undo();
    d1 = await AN.Store.load();
    assertEqual(JSON.stringify(d1.rules), JSON.stringify(d0.rules), '„Cofnij”: ta sama reguła ukrywania (id, pozycja)');
    doc.querySelector('.lyo-tag-row[data-tag="odrzucone"] .lyo-tag-delete').click();
    await sleep(80);
    const dDel = await AN.Store.load();
    assertTrue(!dDel.tags.some((x) => x.name === 'odrzucone') && !dDel.annotations.some((a) => a.id === annB.id) && !dDel.rules.some((r) => r.kind === 'tag'), 'usunięcie tagu: kaskada (pusta adnotacja i reguła „po tagu” znikają)');
    await undo();
    d1 = await AN.Store.load();
    assertEqual(JSON.stringify(d1.tags), JSON.stringify(d0.tags), '„Cofnij” tagu: słownik tagów jak przed (pozycja, kolor)');
    assertEqual(JSON.stringify(d1.annotations), JSON.stringify(d0.annotations), '„Cofnij” tagu: adnotacje z tagiem z powrotem (także usunięta pusta — to samo id)');
    assertEqual(JSON.stringify(d1.rules), JSON.stringify(d0.rules), '„Cofnij” tagu: reguła „po tagu” wraca');
    // Cofnięcie, gdy rekord już istnieje (np. dodany ponownie) — bez duplikatu.
    const r2 = local.data.ionscrape_recipes['sklep.test'][2];
    assertTrue(!(await IS.Storage.restoreRecipe('sklep.test', r2, 0)).ok && local.data.ionscrape_recipes['sklep.test'].length === 3, 'przywrócenie istniejącego id odrzucone (bez duplikatu)');
    o.cleanup();
  }

  suite('v0.1.46 (4) operacje zbiorcze i domena — bez „Cofnij”, wprost „nieodwracalne”');
  {
    const o = await bootOptions({ ionscrape_domains: { 'sklep.test': { origin: 'https://sklep.test/*', active: true } } });
    const { doc, window: W } = o;
    const IS = W.IonScrape;
    await IS.History.addRun({ recipeName: 'X', status: 'done' }, [{ a: 1 }]);
    await W.IonOptions.renderHistory();
    const notes = [...doc.querySelectorAll('.ion-irreversible-note')];
    assertTrue(notes.length === 3 && notes.every((n) => /nieodwracalne/.test(n.textContent)), 'historia, migawki, „Wyczyść wszystkie dane”: tekst „nieodwracalne”');
    assertTrue(!!doc.getElementById('btn-wipe-all').closest('#wipe-card').querySelector('.ion-irreversible-note'), 'notka przy „Wyczyść wszystkie dane”');
    const clear = doc.getElementById('btn-clear-history');
    clear.click();
    assertTrue(/nieodwracalne/.test(clear.textContent) && clear.classList.contains('ion-confirming'), 'cała historia: potwierdzenie „Kliknij ponownie — nieodwracalne”');
    const toasts0 = doc.querySelectorAll('#ion-toasts .ion-toast').length;
    clear.click();
    await sleep(80);
    assertEqual((await IS.History.listRuns()).length, 0, 'cała historia usunięta po potwierdzeniu');
    assertEqual(doc.querySelectorAll('#ion-toasts .ion-toast-action').length, 0, 'operacja zbiorcza bez „Cofnij”');
    assertTrue(doc.querySelectorAll('#ion-toasts .ion-toast').length === toasts0, 'brak powiadomienia z cofnięciem');
    const snapClear = doc.getElementById('btn-snap-clear');
    snapClear.click();
    assertTrue(/nieodwracalne/.test(snapClear.textContent), 'wszystkie migawki: „nieodwracalne”');
    // Domena: cofnięcie wymagałoby chrome.permissions.request (gest) — zostaje dwuklik.
    const rm = doc.querySelector('.btn-remove-domain');
    rm.click();
    assertTrue(rm.classList.contains('ion-confirming'), 'domena: dwuetapowe potwierdzenie (bez „Cofnij”)');
    rm.click();
    await sleep(60);
    assertEqual(doc.querySelectorAll('#ion-toasts .ion-toast-action').length, 0, 'domena: brak „Cofnij” (ponowna zgoda wymaga gestu w oknie Chrome)');
    o.cleanup();
  }
};

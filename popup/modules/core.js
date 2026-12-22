/*
 * IonScrape — rdzeń panelu narzędzia: współdzielony stan, cache elementów DOM
 * i drobne narzędzia używane przez wszystkie moduły kroków.
 *
 * Wszystkie moduły popupu to klasyczne skrypty dopisujące się do jednej
 * przestrzeni `window.IonPopup` (ten sam wzorzec co `window.IonScrape`
 * w content scriptach). Dzięki temu nie potrzebujemy bundlera, a moduły
 * mogą wołać się nawzajem przez `IonPopup.*` niezależnie od kolejności
 * ładowania — wywołania i tak następują dopiero po starcie aplikacji.
 */
(function (global) {
  const MSG = IonScrape.MSG;
  const Storage = IonScrape.Storage;
  // Napisy UI z _locales (leniwie — strings.js może nie być wczytany w testach).
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  const P = {
    MSG,
    Storage,
    Permissions: IonScrape.Permissions,

    RecipeSchema: IonScrape.RecipeSchema,
    Tasks: IonScrape.Tasks,

    // Pliki content scriptu wstrzykiwane na kartę docelową. Kolejność ma
    // znaczenie: moduły niżej w liście korzystają z tych wyżej. (Ta sama
    // lista jest w background/taskRunner.js — config.contentFiles.)
    CONTENT_FILES: [
      'shared/messaging.js',
      // Napisy UI (chrome.i18n + fallback PL) — jako pierwsze, bo korzystają z
      // nich moduły niżej (komunikaty na stronie, statusy, powody odrzuceń).
      'shared/strings.js',
      'shared/storage.js',
      'content/selectorEngine.js',
      'content/overlay.js',
      'content/listDetector.js',
      'shared/fieldTypes.js',
      'shared/structuredData.js',
      'content/structuredData.js',
      'content/extractor.js',
      'content/paginator.js',
      'content/pageCleaner.js',
      'content/htmlSnapshot.js',
      'content/pageGuard.js',
      'shared/automation.js',
      'content/automation.js',
      // Baner „Stop” na stronie podczas automatyzacji/nagrywania (v0.1.46).
      'content/runBanner.js',
      'shared/extractors.js',
      'content/quickExtract.js',
      'shared/screenshot.js',
      'content/screenshot.js',
      'content/print.js',
      'shared/endpointSource.js',
      'shared/netHook.js',
      'content/netCapture.js',
      // „Warstwa nad stroną” (v0.1.43): bezpieczne wyrażenia (walidacja),
      // logika adnotacji i nakładka — przed content.js, który ją uruchamia.
      'shared/validation.js',
      'shared/annotations.js',
      'content/pageLayer.js',
      'content/content.js',
    ],

    state: {
      tab: null,
      hostname: null,
      origin: null,
      domainApproved: false,
      contentReady: false,
      recipes: [],
      recipe: null, // ustawiane niżej przez emptyRecipe()
      picking: null, // 'container' | 'field' | 'pagination' | null
      job: null, // { jobId (= id zadania w tle), status, phase, rowCount, pagesDone, detailDone, detailTotal, message, rows }
      frameId: 0, // ramka (iframe) karty docelowej, w której działa wskazywanie/ekstrakcja; 0 = główna
      frames: [], // dostępne ramki: [{ frameId, url, isTop, name, index }]
      detailPreviewTabId: null, // tymczasowa karta z przykładową podstroną
      highlightList: true, // czy delikatnie podświetlać wybraną listę na stronie
      ignoreTabSwitch: false, // patrz detailStep.js: nie przełączaj kontekstu panelu, gdy sami otworzyliśmy kartę podglądu podstrony
      previewingHighlight: false, // trwa podgląd kandydata z auto-wykrywania
    },

    // Cache elementów DOM. Celowo JEDEN obiekt, wypełniany przez
    // Object.assign w cacheElements() — nigdy nie podmieniany na nowy, żeby
    // referencje trzymane przez moduły pozostały ważne.
    els: {},
  };

  // Schemat przepisu (wartości domyślne, migracja, spłaszczenie) żyje w
  // shared/recipeSchema.js — wspólnym dla panelu, service workera i ustawień.
  P.emptyRecipe = function emptyRecipe() {
    return IonScrape.RecipeSchema.emptyRecipe();
  };

  P.state.recipe = P.emptyRecipe();

  // Uzupełnia pola, których mogło nie być w przepisach/szkicach zapisanych
  // przez wcześniejsze wersje wtyczki. Wołane wszędzie, gdzie wczytujemy
  // przepis z dysku.
  P.normalizeRecipe = function normalizeRecipe(recipe) {
    return IonScrape.RecipeSchema.normalize(recipe);
  };

  // ---------- Drobne narzędzia ----------

  P.qs = (sel) => document.querySelector(sel);

  P.escapeHtml = (str) =>
    String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  P.escapeAttr = (str) => P.escapeHtml(str);

  // Zdanie z _locales z wyróżnionymi fragmentami jako bezpieczny HTML:
  // richHtml('klucz', { tag: 'strong', text: 'x' }, …) — $1, $2… w napisie
  // zastępowane są elementami <tag>tekst</tag>; cała reszta jest escapowana.
  P.richHtml = function richHtml(key, ...parts) {
    const msg = t(key, ...parts.map((_, i) => `\u0001${i}\u0002`));
    return String(msg)
      .split(/(\u0001\d+\u0002)/)
      .map((seg) => {
        const m = /^\u0001(\d+)\u0002$/.exec(seg);
        if (!m) return P.escapeHtml(seg);
        const p = parts[Number(m[1])];
        const tag = /^(strong|em|code)$/.test(p.tag) ? p.tag : 'span';
        return `<${tag}>${P.escapeHtml(p.text)}</${tag}>`;
      })
      .join('');
  };

  P.sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  P.clampInt = function clampInt(value, min, max, fallback) {
    const n = parseInt(value, 10);
    if (Number.isNaN(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  };

  // Pokazuje/ukrywa <details> z podglądem HTML wskazanego elementu (z <mark>
  // podświetleniem id/class — patrz selectorEngine.js). `html` jest już
  // bezpiecznie zbudowane po stronie content scriptu (escapeHtml + literalny
  // <mark>), więc wstawienie przez innerHTML jest tu w porządku.
  P.renderSnippet = function renderSnippet(detailsEl, codeEl, html) {
    if (!html) {
      detailsEl.style.display = 'none';
      codeEl.innerHTML = '';
      return;
    }
    detailsEl.style.display = '';
    codeEl.innerHTML = html;
  };

  P.saveDraft = function saveDraft() {
    if (P.state.tab) Storage.saveDraft(P.state.tab.id, P.state.recipe);
  };

  // ---------- Komunikacja z kartą docelową ----------

  // Wiadomość do content scriptu w WYBRANEJ ramce karty docelowej
  // (state.frameId; 0 = główna strona).
  P.sendToTab = function sendToTab(message) {
    return new Promise((resolve) => {
      IonScrape.sendToTab(P.state.tab.id, message, (res) => resolve(res), P.state.frameId || 0);
    });
  };

  P.sendToSpecificTab = function sendToSpecificTab(tabId, message, frameId = 0) {
    return new Promise((resolve) => {
      IonScrape.sendToTab(tabId, message, (res) => resolve(res), frameId);
    });
  };

  // Polecenie dla service workera (zadania w tle). Zwraca odpowiedź albo null.
  P.sendToBackground = function sendToBackground(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (res) => {
          void chrome.runtime.lastError;
          resolve(res || null);
        });
      } catch {
        resolve(null);
      }
    });
  };

  P.ensureContentInjectedOnTab = async function ensureContentInjectedOnTab(tabId, frameId = 0) {
    try {
      // allFrames: wstrzykujemy też do ramek <iframe> — Chrome i tak
      // pominie ramki z domen, na które użytkownik nie dał zgody. W trybie
      // „wszystkie strony” (v0.1.48) Chrome by ich NIE pominął, więc cel
      // to ramka główna + ramki z domen jawnie zatwierdzonych.
      const target = await IonScrape.Permissions.injectionTarget(tabId);
      await chrome.scripting.insertCSS({ target, files: ['content/contentStyles.css'] });
      await chrome.scripting.executeScript({ target, files: P.CONTENT_FILES });
    } catch {
      try {
        await chrome.scripting.executeScript({ target: { tabId }, files: P.CONTENT_FILES });
      } catch {
        return false;
      }
    }
    for (let i = 0; i < 5; i++) {
      const res = await P.sendToSpecificTab(tabId, { type: MSG.PING }, frameId);
      if (res && res.ok) return true;
      await P.sleep(150);
    }
    return false;
  };

  P.ensureContentInjected = async function ensureContentInjected() {
    P.state.contentReady = await P.ensureContentInjectedOnTab(P.state.tab.id, P.state.frameId || 0);
  };

  P.waitForTabComplete = function waitForTabComplete(tabId, timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        chrome.tabs.onUpdated.removeListener(listener);
        clearTimeout(timer);
        resolve();
      };
      const listener = (id, info) => {
        if (id === tabId && info.status === 'complete') finish();
      };
      chrome.tabs.onUpdated.addListener(listener);
      const timer = setTimeout(finish, timeoutMs);
    });
  };

  // ---------- Odczyt aktywnego wariantu selektora (CSS albo XPath) ----------

  P.listSelectorValue = function listSelectorValue() {
    const l = P.state.recipe.list;
    return l.selectorType === 'xpath' ? l.itemSelectorXPath : l.itemSelector;
  };

  P.fieldSelectorValue = function fieldSelectorValue(field) {
    return field.selectorType === 'xpath' ? field.selectorXPath : field.selector;
  };

  P.paginationSelectorValue = function paginationSelectorValue() {
    const p = P.state.recipe.pagination;
    return p.selectorType === 'xpath' ? p.selectorXPath : p.selector;
  };

  // ---------- Budowanie przepisu do uruchomienia / zapisu ----------

  // Postać "spłaszczona" dla silnika: każde pole ma JEDEN aktywny selektor
  // (patrz shared/recipeSchema.js — ta sama funkcja służy harmonogramowi).
  P.buildRecipeForRun = function buildRecipeForRun() {
    return IonScrape.RecipeSchema.toRunRecipe(P.state.recipe);
  };

  // Do zapisu na stałe (przepisy) używamy PEŁNEGO kształtu edycyjnego
  // (selector + selectorXPath + selectorType dla każdego pola/paginacji),
  // a nie spłaszczonego buildRecipeForRun() — inaczej po wczytaniu przepisu
  // drugi wariant selektora (ten nieaktywny w momencie zapisu) byłby
  // bezpowrotnie utracony. Podglądy HTML pomijamy: to duże stringi, które
  // i tak trzeba przeliczyć na aktualnej stronie. Adres startowy (startUrl)
  // jest potrzebny harmonogramowi i "uruchom ponownie".
  P.cloneRecipeForSave = function cloneRecipeForSave() {
    const clone = IonScrape.RecipeSchema.cloneForSave(P.state.recipe);
    if (P.state.tab && P.state.tab.url) clone.startUrl = P.state.tab.url;
    return clone;
  };

  // Włącza/odświeża delikatne podświetlenie wybranej listy na stronie
  // (albo je chowa, gdy nie ma listy lub użytkownik wyłączył tę opcję).
  // Wywoływane po każdej zmianie selektora kontenera.
  P.refreshListHighlight = function refreshListHighlight() {
    if (!P.state.tab) return;
    // Lista „ze struktury” (v0.1.40) nie ma elementów na stronie — brak podświetlenia.
    const l = P.state.recipe.list;
    const wanted =
      P.state.highlightList !== false && l && l.itemSelector && l.selectorType !== 'struct'
        ? { itemSelector: P.listSelectorValue(), selectorType: l.selectorType }
        : null;
    P.sendToTab({ type: MSG.SET_LIST_HIGHLIGHT, list: wanted });
  };

  // Tymczasowo podświetla INNĄ listę niż aktualnie wybrana (podgląd
  // kandydata z auto-wykrywania przy najechaniu myszą). Nie rusza stanu
  // przepisu — endPreviewListHighlight() przywraca widok do tego, co
  // faktycznie jest wybrane.
  P.previewListHighlight = function previewListHighlight(listConfig) {
    if (!P.state.tab || P.state.highlightList === false) return;
    P.state.previewingHighlight = true;
    P.sendToTab({ type: MSG.SET_LIST_HIGHLIGHT, list: listConfig });
  };

  P.endPreviewListHighlight = function endPreviewListHighlight({ silent = false } = {}) {
    if (!P.state.previewingHighlight) return;
    P.state.previewingHighlight = false;
    if (!silent) P.refreshListHighlight();
  };

  // ---------- Powiększenie strony docelowej ----------

  P.ZOOM_MIN = 25;
  P.ZOOM_MAX = 200;

  // Ustawia powiększenie karty docelowej. Wymaga jedynie host permission,
  // którą i tak mamy dla zatwierdzonych domen — żadnego dodatkowego
  // uprawnienia w manifeście.
  P.setPageZoom = async function setPageZoom(percent) {
    if (!P.state.tab) return;
    const clamped = P.clampInt(percent, P.ZOOM_MIN, P.ZOOM_MAX, 100);
    try {
      await chrome.tabs.setZoom(P.state.tab.id, clamped / 100);
    } catch {
      return; // np. strona wewnętrzna przeglądarki
    }
    // Zmiana powiększenia przesuwa cały layout, więc ramki podświetlenia
    // trzeba przerysować — samo zdarzenie zoomu nie wywołuje MutationObserver.
    P.refreshListHighlight();
  };

  P.readPageZoom = async function readPageZoom() {
    if (!P.state.tab) return 100;
    try {
      const factor = await chrome.tabs.getZoom(P.state.tab.id);
      return Math.round(factor * 100);
    } catch {
      return 100;
    }
  };

  // ---------- Widżet "czyszczenie / transformacja" wartości pola ----------
  //
  // Współdzielony między zwykłymi polami (krok 2, fieldsStep.js) a polami
  // z podstron (krok 4, detailStep.js) — silnik ekstrakcji (extractor.js)
  // stosuje field.transform identycznie niezależnie od tego, skąd pole
  // pochodzi, więc UI też nie musi się dublować.

  P.transformRowMarkup = function transformRowMarkup() {
    return `
      <details class="ion-snippet-details" style="flex-basis:100%;">
        <summary>${P.escapeHtml(t('ppTrSummary'))}</summary>
        <div class="ion-field-row" style="margin-top:6px;">
          <label><input type="checkbox" class="field-trim" /> ${P.escapeHtml(t('ppTrTrim'))}</label>
          <label><input type="checkbox" class="field-strip-html" /> ${P.escapeHtml(t('ppTrStripHtml'))}</label>
        </div>
        <div class="ion-field-row">
          <input type="text" class="field-find" aria-label="${P.escapeAttr(t('ppTrFindPh'))}" placeholder="${P.escapeAttr(t('ppTrFindPh'))}" style="flex:1 1 90px;" />
          <input type="text" class="field-replace" aria-label="${P.escapeAttr(t('ppTrReplacePh'))}" placeholder="${P.escapeAttr(t('ppTrReplacePh'))}" style="flex:1 1 90px;" />
          <label><input type="checkbox" class="field-is-regex" /> ${P.escapeHtml(t('ppRegexLabel'))}</label>
        </div>
      </details>`;
  };

  P.defaultTransform = function defaultTransform() {
    return { trim: false, stripHtml: false, findReplace: { find: '', replace: '', isRegex: false } };
  };

  P.wireTransformRow = function wireTransformRow(li, field, onChange) {
    // Wstecznie kompatybilne z polami dodanymi przed tą funkcją.
    field.transform = field.transform || P.defaultTransform();
    field.transform.findReplace = field.transform.findReplace || { find: '', replace: '', isRegex: false };
    const t = field.transform;

    const trimCb = li.querySelector('.field-trim');
    const stripCb = li.querySelector('.field-strip-html');
    const findInput = li.querySelector('.field-find');
    const replaceInput = li.querySelector('.field-replace');
    const regexCb = li.querySelector('.field-is-regex');

    trimCb.checked = !!t.trim;
    stripCb.checked = !!t.stripHtml;
    findInput.value = t.findReplace.find || '';
    replaceInput.value = t.findReplace.replace || '';
    regexCb.checked = !!t.findReplace.isRegex;

    const handler = () => {
      t.trim = trimCb.checked;
      t.stripHtml = stripCb.checked;
      t.findReplace = { find: findInput.value, replace: replaceInput.value, isRegex: regexCb.checked };
      if (onChange) onChange();
    };
    trimCb.addEventListener('change', handler);
    stripCb.addEventListener('change', handler);
    findInput.addEventListener('input', handler);
    replaceInput.addEventListener('input', handler);
    regexCb.addEventListener('change', handler);
  };

  // Czyści bieżącą konfigurację i wyniki, wracając do stanu "pusty przepis".
  // Używane w dwóch miejscach: przycisk "Zacznij od nowa" (wtedy kasujemy też
  // zapisany szkic tej karty) oraz przełączenie na inną kartę (wtedy szkic
  // poprzedniej karty ZOSTAJE w storage, żeby wrócić po powrocie na nią).
  P.resetWorkspace = async function resetWorkspace({ clearStoredDraft = false } = {}) {
    if (clearStoredDraft && P.state.tab) {
      await Storage.clearDraft(P.state.tab.id);
      await Storage.clearActiveJob(P.state.tab.id);
    }
    P.state.recipe = P.emptyRecipe();
    P.state.job = null;
    P.state.frameId = 0;

    const els = P.els;
    if (els.recipeHealth) els.recipeHealth.textContent = '';
    if (els.autoDetectResults) {
      els.autoDetectResults.style.display = 'none';
      els.autoDetectResults.innerHTML = '';
    }
    if (els.previewWrap) els.previewWrap.innerHTML = '';
    if (els.runStatus) els.runStatus.textContent = '';
    if (els.detailStatus) els.detailStatus.textContent = '';
    if (els.exportRow) els.exportRow.style.display = 'none';
    if (els.saveRecipeRow) els.saveRecipeRow.style.display = 'none';
    if (els.recipeNameInput) els.recipeNameInput.value = '';
    if (els.paginationNextSummary) els.paginationNextSummary.textContent = '';
    if (els.btnRun) els.btnRun.style.display = '';
    if (els.btnStop) els.btnStop.style.display = 'none';
    if (els.btnPause) els.btnPause.style.display = 'none';
    if (els.frameStatus) els.frameStatus.textContent = '';
    if (P.resetMarkdown) P.resetMarkdown();
    if (P.resetQuick) P.resetQuick();
    if (P.resetStruct) P.resetStruct();
    if (P.resetBatch) P.resetBatch();
    if (P.resetLayer) P.resetLayer();
    if (P.hideFieldSuggest) P.hideFieldSuggest();
    if (els.exportStatus) els.exportStatus.textContent = '';
    if (clearStoredDraft && P.state.tab && Storage.clearActiveBatch) await Storage.clearActiveBatch(P.state.tab.id);
    if (P.renderAll) P.renderAll();
    if (P.refreshListHighlight) P.refreshListHighlight();
  };

  // ---------- Tryb wskazywania elementu na stronie ----------

  P.setPicking = function setPicking(mode, btn) {
    P.state.picking = mode;
    btn.dataset.originalLabel = btn.textContent;
    btn.textContent = t('ppPickingButton');
    btn.disabled = true;
  };

  P.clearPicking = function clearPicking(btn) {
    P.state.picking = null;
    btn.disabled = false;
    if (btn.dataset.originalLabel) {
      btn.textContent = btn.dataset.originalLabel;
      delete btn.dataset.originalLabel;
    }
  };

  global.IonPopup = P;
})(window);

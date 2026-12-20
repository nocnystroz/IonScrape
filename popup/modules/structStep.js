/*
 * IonScrape — karta „🧬 Dane strukturalne i podsłuch JSON” (v0.1.40).
 *
 *  1) Dane strukturalne strony (JSON-LD, microdata, RDFa, meta/OpenGraph,
 *     stany aplikacji z <script type="application/json">, data-* z JSON):
 *     lista bloków, drzewo z wyszukiwaniem, ścieżka klikalna → pole „ze
 *     struktury” albo lista (wiersz = element tablicy / cała strona),
 *     pobranie .json, schowek, eksport spłaszczonych właściwości.
 *  2) Podsłuch odpowiedzi JSON (fetch/XHR) — hook w MAIN world wstrzykiwany
 *     JAWNIE przyciskiem (executeScript z func, bez eval), jednorazowy token,
 *     dane tylko w pamięci karty; lista, filtr, grupowanie po szablonie URL,
 *     drzewo, .json, URL/cURL bez nagłówków, eksport tablicy rekordów.
 *  3) Endpoint JSON jako źródło przepisu (source 'endpoint').
 *
 * Wszystko działa tylko na zatwierdzonej domenie (zgoda sprawdzana przed
 * każdą akcją) i w ramce wybranej w karcie. Dane ze strony renderujemy
 * wyłącznie przez textContent (modules/jsonTree.js).
 */
(function () {
  const P = window.IonPopup;
  const { MSG, Permissions, Storage, state, els } = P;
  const t = (...a) => IonScrape.t(...a);
  const SD = () => IonScrape.StructData;
  const ES = () => IonScrape.EndpointSource;
  const NH = () => IonScrape.NetHook;
  const NET_POLL_MS = 2000;
  const HOOK_OPTIONS = { maxBytes: 2 * 1024 * 1024, bufferMax: 50, sniff: true };

  function freshStruct() {
    return {
      busy: false,
      frameId: null, // null = ramka z kroku 1
      scope: 'page',
      scopeSelector: null,
      dataset: null,
      items: null, // pierwsze elementy bieżącej listy (ścieżki względne)
      itemCount: 0,
      active: null, // id bloku albo 'item'
      selection: null, // { path, value, segments, relative }
      net: { token: null, frameId: 0, active: false, early: false, entries: [], selected: null, selSegs: null, pollTimer: null },
      ep: { fields: [] },
    };
  }
  state.sd = freshStruct();

  // ---------------- Pomocnicze ----------------

  function frameId() {
    return state.sd.frameId == null ? state.frameId || 0 : state.sd.frameId;
  }

  function send(message, fid) {
    return P.sendToSpecificTab(state.tab.id, message, fid === undefined ? frameId() : fid);
  }

  function setStatus(text) {
    if (els.sdStatus) els.sdStatus.textContent = text || '';
  }
  function setNetStatus(text) {
    if (els.netStatus) els.netStatus.textContent = text || '';
  }
  function setEpStatus(text) {
    if (els.epStatus) els.epStatus.textContent = text || '';
  }

  function isHttpUrl(url) {
    return /^https?:\/\//i.test(String(url || ''));
  }

  async function ensureAccess(onFail = setStatus) {
    if (!state.tab || !state.origin || !(await Permissions.contains([state.origin]))) {
      state.domainApproved = false;
      onFail(t('sdErrorNoAccess'));
      return false;
    }
    const fid = frameId();
    let ok = !!(await send({ type: MSG.PING }, fid));
    if (!ok) ok = await P.ensureContentInjectedOnTab(state.tab.id, fid);
    if (!ok) {
      onFail(t('sdErrorNoContent'));
      return false;
    }
    return true;
  }

  function kb(bytes) {
    return Math.max(1, Math.round((bytes || 0) / 1024));
  }

  function fieldNameFromPath(path, existing) {
    const FT = IonScrape.FieldTypes;
    const segs = SD().tokenize(String(path).replace(/^[a-z]+:#?\d*/i, '')).segments || [];
    const lastKey = [...segs].reverse().find((s) => s.key !== undefined);
    let base = lastKey ? lastKey.key : String(path).split(':').pop() || t('ppDefaultFieldBase');
    base = FT.sanitizeFieldName(String(base).replace(/^@/, '').replace(/[:\s]+/g, '_'), t('ppDefaultFieldBase')).slice(0, 40);
    let name = base;
    for (let i = 2; existing.includes(name); i++) name = `${base}_${i}`;
    return name;
  }

  function downloadJson(obj, base) {
    const Ex = IonScrape.Export;
    const name = Ex.safeFilenamePart(base);
    Ex.downloadBlob(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json;charset=utf-8' }), `${name}.json`);
    return `${name}.json`;
  }

  function exportTable(format, columns, rows, base) {
    const Ex = IonScrape.Export;
    const name = Ex.filenameFromTitle(base);
    if (format === 'csv') Ex.exportCsv(rows, columns, name);
    else if (format === 'json') Ex.exportJson(rows, name);
    else if (format === 'xlsx') Ex.exportXlsx(rows, columns, name);
    else if (format === 'md') Ex.exportMarkdown(rows, columns, name);
    return `${name}.${format}`;
  }

  // ---------------- Render karty ----------------

  P.renderStructCard = function renderStructCard() {
    if (!els.structCard) return;
    if (!isHttpUrl(state.tab && state.tab.url)) {
      els.structCard.style.display = 'none';
      return;
    }
    els.structCard.style.display = '';
    const disabled = !state.domainApproved;
    for (const b of [els.btnSdLoad, els.btnSdPickScope, els.btnNetStart, els.btnNetReload]) if (b) b.disabled = disabled || state.sd.busy;
    if (disabled) setStatus(t('sdErrorNoAccess'));
    else if (els.sdStatus.textContent === t('sdErrorNoAccess')) setStatus('');
    renderFrameSelect();
    renderNetButtons();
  };

  function renderFrameSelect() {
    const frames = state.frames || [];
    els.sdFrameRow.style.display = frames.length > 1 ? '' : 'none';
    if (frames.length <= 1) return;
    els.sdFrameSelect.textContent = '';
    for (const f of frames) {
      const o = document.createElement('option');
      o.value = String(f.frameId);
      o.textContent = IonScrape.Frames.label(f);
      els.sdFrameSelect.appendChild(o);
    }
    els.sdFrameSelect.value = String(frameId());
  }

  function blockTitle(b) {
    const src = SD().SOURCE_LABELS[b.source] || b.source;
    const type = b.type || t('ppSdNoType');
    const parts = [`${src} · ${type}`];
    if (b.label && b.label !== type) parts.push(b.label);
    parts.push(t('sdBlockSize', kb(b.size)));
    if (b.error) parts.push(t('sdBlockError', b.error));
    return parts.join(' · ');
  }

  function renderBlocks() {
    const sd = state.sd;
    const box = els.sdBlocks;
    box.textContent = '';
    const ds = sd.dataset;
    if (!ds) {
      els.sdTreeWrap.style.display = 'none';
      els.sdExportRow.style.display = 'none';
      return;
    }
    const addRow = (id, title, bad) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'ion-sd-block' + (sd.active === id ? ' ion-sd-active' : '') + (bad ? ' ion-sd-bad' : '');
      row.dataset.id = id;
      row.textContent = title;
      row.disabled = !!bad;
      row.addEventListener('click', () => selectBlock(id));
      box.appendChild(row);
    };
    if (sd.items && sd.items.length) addRow('item', t('sdListItemBlock', IonScrape.plural('cntItem', sd.itemCount)), false);
    for (const b of ds.blocks) addRow(b.id, blockTitle(b), !!b.error);
    els.sdExportRow.style.display = ds.blocks.some((b) => !b.error) ? '' : 'none';
  }

  function activeValue() {
    const sd = state.sd;
    if (sd.active === 'item') return sd.items ? sd.items[0] : null;
    const b = sd.dataset && sd.dataset.blocks.find((x) => x.id === sd.active);
    return b ? b.data : null;
  }

  function activeBlock() {
    const sd = state.sd;
    return sd.dataset && sd.active !== 'item' ? sd.dataset.blocks.find((x) => x.id === sd.active) || null : null;
  }

  function selectBlock(id) {
    state.sd.active = id;
    state.sd.selection = null;
    els.sdSearch.value = '';
    renderBlocks();
    renderTree();
    renderSelection();
  }

  function renderTree() {
    const value = activeValue();
    els.sdTreeWrap.style.display = state.sd.active ? '' : 'none';
    if (!state.sd.active) return;
    const q = els.sdSearch.value.trim();
    if (q) P.JsonTree.renderSearch(els.sdTree, value, q, onTreeSelect);
    else P.JsonTree.render(els.sdTree, value, { onSelect: onTreeSelect, expandDepth: 1 });
  }

  function onTreeSelect(segments, value) {
    const sd = state.sd;
    let path;
    const relative = sd.active === 'item';
    if (relative) {
      path = SD().segmentsToString(segments);
      // Klucz z wielkiej litery wyglądałby jak typ Schema.org — „$.” wymusza ścieżkę względną.
      if (/^[A-Z]/.test(path)) path = `$.${path}`;
    } else path = SD().pathForNode(sd.dataset, activeBlock(), segments);
    sd.selection = { path, value, segments, relative };
    renderSelection();
  }

  function renderSelection() {
    const s = state.sd.selection;
    els.sdPath.textContent = s ? s.path || '$' : '';
    els.sdValue.textContent = s ? SD().previewText(s.value, 300) : t('sdNoSelection');
    const can = !!(s && s.path);
    els.btnSdAddField.disabled = !can;
    els.btnSdSetList.disabled = !(s && Array.isArray(s.value) && !s.relative);
  }

  // ---------------- Akcje: dane strukturalne ----------------

  P.onStructLoad = async function onStructLoad() {
    const sd = state.sd;
    if (sd.busy) return null;
    if (!(await ensureAccess())) return null;
    if (sd.scope === 'element' && !sd.scopeSelector) {
      setStatus(t('qxScopeNone'));
      return null;
    }
    sd.busy = true;
    setStatus(t('sdStatusWorking'));
    const msg = { type: MSG.STRUCT_COLLECT, scopeSelector: sd.scope === 'element' ? sd.scopeSelector : null };
    const l = state.recipe.list;
    if (l && l.selectorType === 'struct' && l.itemSelector !== '@page' && state.recipe.source !== 'endpoint') msg.listPath = l.itemSelector;
    else if (l && l.itemSelector && l.selectorType !== 'struct') msg.domList = { itemSelector: P.listSelectorValue(), selectorType: l.selectorType };
    const res = await send(msg);
    sd.busy = false;
    if (!res) return setStatus(t('sdErrorNoContent'));
    if (res.error === 'scope-not-found') return setStatus(t('sdErrorScope'));
    if (res.error) return setStatus(t('qxErrorFailed', res.error));
    sd.dataset = res.dataset;
    sd.items = (res.items || []).filter((x) => x !== null && x !== undefined);
    sd.itemCount = res.itemCount || 0;
    const st = res.dataset.stats || {};
    const parts = [];
    const n = res.dataset.blocks.length;
    if (!n) parts.push(t('sdStatusNone'));
    else parts.push(t('sdStatusDone', n, st.jsonld || 0, st.microdata || 0, st.rdfa || 0, st.meta || 0, (st.next || 0) + (st.appjson || 0), st.dataattr || 0, st.duplicates || 0));
    if (st.errors) parts.push(t('sdStatusErrors', st.errors));
    if (st.skippedJs) parts.push(t('sdStatusSkippedJs', st.skippedJs));
    setStatus(parts.join(' '));
    sd.active = sd.items.length ? 'item' : (res.dataset.blocks.find((b) => !b.error) || {}).id || null;
    sd.selection = null;
    renderBlocks();
    renderTree();
    renderSelection();
    return res.dataset;
  };

  P.onStructPickScope = async function onStructPickScope() {
    if (!(await ensureAccess())) return;
    const btn = els.btnSdPickScope;
    P.setPicking('struct-scope', btn);
    const res = await send({ type: MSG.QUICK_PICK, target: 'scope' });
    P.clearPicking(btn);
    if (!res || res.cancelled || res.error) return setStatus(res && res.error ? t('qxErrorFailed', res.error) : t('qxStatusPickCancelled'));
    state.sd.scope = 'element';
    state.sd.scopeSelector = res.selector;
    els.sdScopeElement.checked = true;
    setStatus(t('qxStatusScopeSet', res.label || res.selector));
  };

  function showRecipeCards() {
    els.fieldsCard.style.display = '';
    els.paginationCard.style.display = '';
    els.runCard.style.display = '';
  }

  function newStructField(name, path) {
    return {
      id: Storage.genId(),
      name,
      selector: path,
      selectorXPath: null,
      selectorType: 'struct',
      attribute: 'text',
      customAttribute: '',
      snippetHtml: '',
      verifiedUpTo: 1,
      verifyStatus: null,
      verifyWarning: null,
      transform: P.defaultTransform(),
      kind: 'selector',
      type: 'text',
      typeOptions: {},
      onError: 'empty',
      relative: { mode: 'none', label: '', offset: 1 },
    };
  }

  P.onStructAddField = function onStructAddField() {
    const s = state.sd.selection;
    if (!s || !s.path) return null;
    const recipe = state.recipe;
    if (s.relative && !recipe.list) {
      setStatus(t('sdPathRelativeNeedsList'));
      return null;
    }
    // Bez listy: pole bezwzględne → „cała strona = jeden wiersz”.
    if (!recipe.list) recipe.list = { itemSelector: '@page', itemSelectorXPath: null, selectorType: 'struct', matchCount: 1 };
    const name = fieldNameFromPath(s.path, recipe.fields.map((f) => f.name));
    const field = newStructField(name, s.path);
    if (typeof s.value === 'number') field.type = 'number';
    recipe.fields.push(field);
    P.renderAll();
    showRecipeCards();
    P.schedulePreview();
    P.saveDraft();
    setStatus(t('sdFieldAdded', name, s.path));
    return field;
  };

  P.onStructSetList = async function onStructSetList() {
    const s = state.sd.selection;
    if (!s || s.relative || !Array.isArray(s.value)) {
      setStatus(t('sdListNotArray'));
      return null;
    }
    const path = /\[\]$/.test(s.path) ? s.path : `${s.path}[]`;
    applyStructList(path, s.value.length);
    setStatus(t('sdListSet', path, IonScrape.plural('cntItem', s.value.length)));
    return state.recipe.list;
  };

  P.onStructPageRow = function onStructPageRow() {
    applyStructList('@page', 1);
    setStatus(t('sdListPageSummary'));
  };

  function applyStructList(path, count) {
    state.recipe.list = { itemSelector: path, itemSelectorXPath: null, selectorType: 'struct', matchCount: count, snippetHtml: '' };
    if (state.recipe.source === 'endpoint') {
      state.recipe.source = 'list';
      state.recipe.endpoint = null;
    }
    els.recipeHealth.textContent = '';
    P.renderAll();
    showRecipeCards();
    P.saveDraft();
    P.refreshListHighlight();
    P.schedulePreview();
  }

  P.openStructPicker = async function openStructPicker() {
    P.renderStructCard();
    if (els.structCard.scrollIntoView) els.structCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return P.onStructLoad();
  };

  // Eksport / zrzut
  function exportName(suffix) {
    return `${t('ppFileStructData', state.hostname || t('ppFilePage'))}${suffix ? ' ' + suffix : ''}`;
  }

  P.onStructJsonAll = function onStructJsonAll() {
    if (!state.sd.dataset) return null;
    const f = downloadJson(SD().exportDataset(state.sd.dataset), exportName(''));
    setStatus(t('sdExported', f));
    return f;
  };

  P.onStructJsonBlock = function onStructJsonBlock() {
    const b = activeBlock();
    if (!b) return null;
    const f = downloadJson(SD().exportDataset(state.sd.dataset, [b.id]), exportName(b.type || b.source));
    setStatus(t('sdExported', f));
    return f;
  };

  P.onStructCopy = async function onStructCopy() {
    const v = activeValue();
    if (v === null || v === undefined) return false;
    const ok = await P.copyTextToClipboard(JSON.stringify(v, null, 2));
    setStatus(ok ? t('sdCopied') : t('sdCopyFailed'));
    return ok;
  };

  P.exportStructFlat = function exportStructFlat(format) {
    if (!state.sd.dataset) return null;
    const flat = SD().flattenBlocks(state.sd.dataset.blocks);
    if (!flat.rows.length) return null;
    const f = exportTable(format, flat.columns, flat.rows, exportName(''));
    setStatus(t('sdExported', f));
    return flat;
  };

  // ---------------- Podsłuch JSON ----------------

  function renderNetButtons() {
    const n = state.sd.net;
    if (!els.btnNetStart) return;
    els.btnNetStart.style.display = n.active ? 'none' : '';
    els.btnNetReload.style.display = n.active ? 'none' : '';
    els.btnNetStop.style.display = n.active ? '' : 'none';
  }

  async function injectHook(token, fid) {
    try {
      const res = await chrome.scripting.executeScript({
        target: { tabId: state.tab.id, frameIds: [fid] },
        world: 'MAIN',
        injectImmediately: true,
        func: NH().mainWorldHook,
        args: [token, HOOK_OPTIONS],
      });
      const r = res && res[0] && res[0].result;
      return r && r.ok ? { ok: true, early: !!r.early } : { ok: false, error: (r && r.error) || t('ppSdNoResult') };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  }

  function waitForLoading(tabId, timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        chrome.tabs.onUpdated.removeListener(listener);
        clearTimeout(timer);
        resolve(v);
      };
      const listener = (id, info) => {
        if (id === tabId && info && info.status === 'loading') finish(true);
      };
      chrome.tabs.onUpdated.addListener(listener);
      const timer = setTimeout(() => finish(false), timeoutMs);
    });
  }

  // reload=false: hook od teraz; reload=true: przeładuj kartę i wstrzyknij
  // hook przy pierwszym zdarzeniu „loading” (injectImmediately), potem
  // content script po załadowaniu odbiera bufor hooka.
  P.onNetStart = async function onNetStart({ reload = false } = {}) {
    const n = state.sd.net;
    if (n.active || state.sd.busy) return null;
    const fid = frameId();
    if (reload && fid !== 0) {
      setNetStatus(t('netErrorFrameReload'));
      return null;
    }
    if (!(await ensureAccess(setNetStatus))) return null;
    const token = NH().makeToken(window.crypto);
    state.sd.busy = true;
    try {
      const armed = await send({ type: MSG.NET_ARM, token }, fid);
      if (!armed || !armed.ok) {
        setNetStatus(t('netErrorInject', (armed && armed.error) || t('sdErrorNoContent')));
        return null;
      }
      n.token = token;
      n.frameId = fid;
      let note = '';
      if (!reload) {
        const r = await injectHook(token, fid);
        if (!r.ok) {
          await send({ type: MSG.NET_DISARM }, fid);
          n.token = null;
          setNetStatus(t('netErrorInject', r.error));
          return null;
        }
        n.early = false;
      } else {
        setNetStatus(t('netStatusReloading'));
        const tabId = state.tab.id;
        const loading = waitForLoading(tabId, 15000);
        const hooked = loading.then((ok) => (ok ? injectHook(token, 0) : { ok: false, error: t('ppSdNoLoadEvent') }));
        await chrome.tabs.reload(tabId);
        const early = await hooked;
        await P.waitForTabComplete(tabId, 20000);
        await P.ensureContentInjectedOnTab(tabId, 0);
        await send({ type: MSG.NET_ARM, token }, 0); // nowy content script — ten sam token, pull bufora
        await P.sleep(50);
        const st = await send({ type: MSG.NET_STATUS, pull: true }, 0);
        if (!early.ok || !(st && st.status && st.status.hook)) {
          // Hook nie wszedł na starcie (albo trafił do starego dokumentu) — wstrzyknij teraz.
          const late = await injectHook(token, 0);
          await send({ type: MSG.NET_STATUS, pull: true }, 0);
          if (!late.ok) {
            await send({ type: MSG.NET_DISARM }, 0);
            n.token = null;
            setNetStatus(t('netErrorInject', late.error));
            return null;
          }
          note = t('netStatusLateFallback');
          n.early = false;
        } else n.early = !!st.status.hook.early || !!early.early;
      }
      n.active = true;
      renderNetButtons();
      await P.refreshNetList();
      if (note) setNetStatus(`${note} ${els.netStatus.textContent}`);
      scheduleNetPoll();
      return { token, early: n.early };
    } finally {
      state.sd.busy = false;
    }
  };

  P.onNetStop = async function onNetStop() {
    const n = state.sd.net;
    if (!n.token) return null;
    let res = null;
    try {
      const out = await chrome.scripting.executeScript({
        target: { tabId: state.tab.id, frameIds: [n.frameId || 0] },
        world: 'MAIN',
        func: NH().mainWorldStop,
        args: [n.token],
      });
      res = out && out[0] && out[0].result;
    } catch {
      res = null;
    }
    await send({ type: MSG.NET_DISARM }, n.frameId || 0);
    n.active = false;
    n.token = null;
    clearTimeout(n.pollTimer);
    renderNetButtons();
    const how = res && res.ok ? (res.restored || res.absent ? t('netStatusRestored') : t('netStatusNoop')) : '';
    setNetStatus(t('netStatusStopped', how));
    return res;
  };

  function scheduleNetPoll() {
    const n = state.sd.net;
    clearTimeout(n.pollTimer);
    if (!n.active) return;
    n.pollTimer = setTimeout(async () => {
      if (!state.sd.net.active || !state.tab) return;
      if (els.structCard && els.structCard.style.display !== 'none') await P.refreshNetList({ quiet: true });
      scheduleNetPoll();
    }, NET_POLL_MS);
  }

  function netStatusText(status) {
    const n = state.sd.net;
    if (!status || !status.armed) return t('netStatusOff');
    if (!status.hook) return t('netStatusWaiting');
    return t('netStatusOn', n.early ? t('netStatusEarly') : t('netStatusLate'), IonScrape.plural('cntResponse', status.entries), kb(status.totalBytes));
  }

  P.refreshNetList = async function refreshNetList({ quiet = false } = {}) {
    if (!state.tab) return [];
    const n = state.sd.net;
    const res = await send({ type: MSG.NET_LIST, filter: els.netFilter.value || '' }, n.frameId == null ? frameId() : n.frameId);
    if (!res || !res.entries) {
      if (!quiet) setNetStatus(t('sdErrorNoContent'));
      return [];
    }
    n.entries = res.entries;
    setNetStatus(netStatusText(res.status));
    renderNetList();
    return res.entries;
  };

  function entrySummary(e) {
    if (!e.summary) return e.parseError ? '⚠️' : '';
    return e.summary.kind === 'array' ? t('netItems', e.summary.count) : e.summary.kind === 'object' ? t('netKeys', e.summary.count) : '';
  }

  function shortUrl(url) {
    try {
      const u = new URL(url);
      const s = u.pathname + u.search;
      return s.length > 90 ? s.slice(0, 87) + '…' : s;
    } catch {
      return String(url).slice(0, 90);
    }
  }

  function entryRow(e) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'ion-net-row' + (state.sd.net.selected && state.sd.net.selected.id === e.id ? ' ion-sd-active' : '');
    row.dataset.id = String(e.id);
    const flags = [];
    if (e.truncated) flags.push(t('netTruncated'));
    if (e.evicted) flags.push(t('netEvicted'));
    row.textContent = `${e.method} ${e.status} ${shortUrl(e.url)} · ${t('sdBlockSize', kb(e.size))} ${entrySummary(e)}${flags.length ? ' · ' + flags.join(', ') : ''}`;
    row.title = e.url;
    row.addEventListener('click', () => P.onNetSelect(e.id));
    return row;
  }

  function renderNetList() {
    const n = state.sd.net;
    const box = els.netList;
    box.textContent = '';
    if (!n.entries.length) {
      const empty = document.createElement('div');
      empty.className = 'ion-muted';
      empty.textContent = t('netEmpty');
      box.appendChild(empty);
      return;
    }
    if (!els.netGroup.checked) {
      for (const e of [...n.entries].reverse()) box.appendChild(entryRow(e));
      return;
    }
    const groups = new Map();
    for (const e of n.entries) {
      const k = `${e.method} ${e.template}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(e);
    }
    for (const [k, list] of groups) {
      const det = document.createElement('details');
      det.className = 'ion-net-group';
      const sum = document.createElement('summary');
      sum.textContent = `${k} — ${IonScrape.plural('cntResponse', list.length)}`;
      det.appendChild(sum);
      for (const e of [...list].reverse()) det.appendChild(entryRow(e));
      box.appendChild(det);
    }
  }

  P.onNetSelect = async function onNetSelect(id) {
    const n = state.sd.net;
    const res = await send({ type: MSG.NET_GET, id }, n.frameId == null ? frameId() : n.frameId);
    if (!res || !res.entry) return null;
    n.selected = res.entry;
    n.selSegs = null;
    els.netSearch.value = '';
    renderNetList();
    renderNetDetail();
    prefillEndpoint(res.entry);
    return res.entry;
  };

  function renderNetDetail() {
    const e = state.sd.net.selected;
    els.netDetail.style.display = e ? '' : 'none';
    if (!e) return;
    els.netDetailHead.textContent = `${e.method} ${e.status} ${e.url} · ${e.contentType || '?'} · ${t('sdBlockSize', kb(e.size))} · ${e.durationMs} ms`;
    const sens = SD().sensitiveParams(e.url);
    els.netSensitive.style.display = sens.length ? '' : 'none';
    els.netSensitive.textContent = sens.length ? t('netSensitive', sens.join(', ')) : '';
    renderNetTree();
    els.netPath.textContent = '';
    els.netValue.textContent = e.json === null ? t('netNoBody', e.error || (e.evicted ? t('netEvicted') : t('netTruncated'))) : t('sdNoSelection');
  }

  function renderNetTree() {
    const e = state.sd.net.selected;
    if (!e || e.json === null || e.json === undefined) {
      els.netTree.textContent = '';
      return;
    }
    const q = els.netSearch.value.trim();
    const onSel = (segs, value) => {
      state.sd.net.selSegs = segs;
      els.netPath.textContent = SD().segmentsToString(segs) || '$';
      els.netValue.textContent = SD().previewText(value, 300);
    };
    if (q) P.JsonTree.renderSearch(els.netTree, e.json, q, onSel);
    else P.JsonTree.render(els.netTree, e.json, { onSelect: onSel, expandDepth: 1 });
  }

  function netRecords() {
    const e = state.sd.net.selected;
    if (!e || e.json === null || e.json === undefined) return null;
    return ES().extractRecords(e.json, els.epRecords.value.trim());
  }

  P.exportNet = function exportNet(format) {
    const e = state.sd.net.selected;
    const rec = netRecords();
    if (!rec || !rec.records.length) {
      setNetStatus(rec && rec.error ? t('epInvalid', rec.error) : t('netEmpty'));
      return null;
    }
    const flat = SD().flattenRecords(rec.records);
    const f = exportTable(format, flat.columns, flat.rows, `${state.hostname || t('ppFilePage')} ${SD().urlTemplate(e.url).split('/').pop() || 'json'}`);
    setNetStatus(t('sdExported', f));
    return flat;
  };

  P.onNetJson = function onNetJson() {
    const e = state.sd.net.selected;
    if (!e || e.json === null || e.json === undefined) return null;
    const f = downloadJson(e.json, `${state.hostname || t('ppFilePage')} ${SD().urlTemplate(e.url).split('/').pop() || t('ppFileResponse')}`);
    setNetStatus(t('sdExported', f));
    return f;
  };

  P.onNetCopy = async function onNetCopy(kind) {
    const e = state.sd.net.selected;
    if (!e) return false;
    // Bez nagłówków autoryzacyjnych i ciasteczek — wtyczka ich nie zna (podsłuch ich nie czyta).
    const CGH = IonScrape.Codegen && IonScrape.Codegen.Http;
    const text = kind === 'curl' ? SD().toCurl(e) : (kind === 'fetch' || kind === 'python') && CGH ? CGH.fromCapturedEntry(e, kind) : e.url;
    const ok = await P.copyTextToClipboard(text);
    setNetStatus(ok ? t('sdCopied') : t('sdCopyFailed'));
    return ok ? text : false;
  };

  P.onNetClear = async function onNetClear() {
    const n = state.sd.net;
    await send({ type: MSG.NET_CLEAR }, n.frameId == null ? frameId() : n.frameId);
    n.selected = null;
    renderNetDetail();
    return P.refreshNetList();
  };

  // ---------------- Endpoint JSON jako źródło przepisu ----------------

  function prefillEndpoint(entry) {
    const sug = ES().suggestTemplate(entry.url);
    els.epUrl.value = sug.url;
    els.epMode.value = sug.mode;
    els.epFrom.value = String(sug.from);
    els.epStep.value = String(sug.step);
    const cands = entry.json !== null && entry.json !== undefined ? SD().findRecordArrays(entry.json) : [];
    els.epRecordsSuggest.textContent = '';
    const auto = document.createElement('option');
    auto.value = '';
    auto.textContent = t('epRecordsAuto');
    els.epRecordsSuggest.appendChild(auto);
    for (const c of cands) {
      const o = document.createElement('option');
      o.value = c.path;
      o.textContent = `${c.path} (${c.length})`;
      els.epRecordsSuggest.appendChild(o);
    }
    els.epRecords.value = Array.isArray(entry.json) ? '[]' : cands[0] ? cands[0].path : '';
    state.sd.ep.fields = [];
    renderEpFields();
    setEpStatus('');
  }

  function readEpConfig() {
    return ES().normalizeConfig({
      url: els.epUrl.value.trim(),
      recordsPath: els.epRecords.value.trim(),
      paging: {
        mode: els.epMode.value,
        from: els.epFrom.value,
        step: els.epStep.value,
        cursorPath: els.epCursorPath.value.trim(),
        maxPages: els.epMaxPages.value,
        delayMs: els.epDelay.value,
      },
    });
  }

  // Segmenty węzła względem rekordu (prefiks ścieżki rekordów, „[]” = dowolny indeks).
  function relativeToRecord(recordsPath, segs) {
    const tok = SD().tokenize(recordsPath || '[]');
    if (!tok.ok) return null;
    const prefix = tok.segments;
    if (!segs || segs.length <= prefix.length) return null;
    for (let i = 0; i < prefix.length; i++) {
      const p = prefix[i];
      const s = segs[i];
      if (p.all) {
        if (s.index === undefined && !s.all) return null;
      } else if (p.key !== undefined) {
        if (s.key !== p.key) return null;
      } else if (p.index !== undefined && s.index !== p.index) return null;
    }
    return segs.slice(prefix.length);
  }

  function epFieldNames() {
    return state.sd.ep.fields.map((f) => f.name);
  }

  P.onEpAddField = function onEpAddField() {
    const n = state.sd.net;
    const rp = els.epRecords.value.trim() || (netRecords() || {}).path || '[]';
    const rel = relativeToRecord(rp, n.selSegs);
    if (!rel || !rel.length) {
      setEpStatus(t('epNotInRecord', rp));
      return null;
    }
    const path = SD().segmentsToString(rel);
    const f = { name: fieldNameFromPath(path, epFieldNames()), path };
    state.sd.ep.fields.push(f);
    renderEpFields();
    return f;
  };

  P.onEpAllFields = function onEpAllFields() {
    const rec = netRecords();
    if (!rec || !rec.records.length) {
      setEpStatus(rec && rec.error ? t('epInvalid', rec.error) : t('netEmpty'));
      return [];
    }
    const flat = SD().flatten(rec.records[0], { maxKeys: 40 }).values;
    for (const path of Object.keys(flat)) {
      if (state.sd.ep.fields.some((f) => f.path === path)) continue;
      state.sd.ep.fields.push({ name: fieldNameFromPath(path, epFieldNames()), path });
    }
    renderEpFields();
    return state.sd.ep.fields;
  };

  function renderEpFields() {
    const box = els.epFields;
    box.textContent = '';
    state.sd.ep.fields.forEach((f, i) => {
      const li = document.createElement('li');
      li.className = 'ion-field-row';
      const name = document.createElement('input');
      name.type = 'text';
      name.className = 'ep-field-name';
      name.value = f.name;
      name.addEventListener('input', () => {
        f.name = P.sanitizeNameInput ? P.sanitizeNameInput(name.value) : name.value;
      });
      const path = document.createElement('input');
      path.type = 'text';
      path.className = 'ep-field-path ion-selector-input';
      path.spellcheck = false;
      path.value = f.path;
      path.addEventListener('input', () => {
        f.path = path.value;
      });
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'ion-btn danger';
      rm.textContent = '✕';
      rm.addEventListener('click', () => {
        state.sd.ep.fields.splice(i, 1);
        renderEpFields();
      });
      li.append(name, path, rm);
      box.appendChild(li);
    });
  }

  function epRecipe() {
    const cfg = readEpConfig();
    const fields = state.sd.ep.fields.filter((f) => f.name && f.path).map((f) => newStructField(f.name, f.path));
    const r = P.RecipeSchema.emptyEndpointRecipe(cfg, fields);
    r.startUrl = state.tab && state.tab.url;
    return r;
  }

  function epCheck() {
    const cfg = readEpConfig();
    const err = ES().validate(cfg, state.tab && state.tab.url);
    if (err) {
      setEpStatus(t('epInvalid', err));
      return false;
    }
    if (!state.sd.ep.fields.length) {
      setEpStatus(t('epNoFields'));
      return false;
    }
    return true;
  }

  P.onEpPreview = async function onEpPreview() {
    if (!epCheck()) return null;
    if (!(await ensureAccess(setEpStatus))) return null;
    const recipe = P.RecipeSchema.toRunRecipe(epRecipe());
    const res = await send({ type: MSG.ENDPOINT_PREVIEW, recipe, refresh: true }, 0);
    if (!res || !res.ok) {
      setEpStatus(t('epInvalid', (res && res.error) || t('sdErrorNoContent')));
      return null;
    }
    const rows = res.rows.slice(0, 20);
    const columns = IonScrape.Export.collectColumns ? IonScrape.Export.collectColumns(rows) : Object.keys(rows[0] || {});
    renderPreviewTable(els.epPreview, columns, rows);
    setEpStatus(t('epPreviewRows', IonScrape.plural('cntRecord', res.recordCount), IonScrape.plural('cntRow', rows.length)));
    return res;
  };

  function renderPreviewTable(container, columns, rows) {
    container.textContent = '';
    const table = document.createElement('table');
    table.className = 'ion-preview-table';
    const head = document.createElement('tr');
    for (const c of columns) {
      const th = document.createElement('th');
      th.textContent = c;
      head.appendChild(th);
    }
    const thead = document.createElement('thead');
    thead.appendChild(head);
    const tbody = document.createElement('tbody');
    for (const r of rows) {
      const tr = document.createElement('tr');
      for (const c of columns) {
        const td = document.createElement('td');
        td.textContent = String(r[c] ?? '');
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.append(thead, tbody);
    container.appendChild(table);
  }

  P.onEpUse = function onEpUse() {
    if (!epCheck()) return null;
    const r = epRecipe();
    r.id = state.recipe && state.recipe.source === 'endpoint' ? state.recipe.id : r.id;
    r.name = (state.recipe && state.recipe.source === 'endpoint' && state.recipe.name) || '';
    state.recipe = P.normalizeRecipe(r);
    state.job = null;
    P.renderAll();
    showRecipeCards();
    P.saveDraft();
    P.refreshListHighlight();
    setEpStatus(t('epUsed'));
    return state.recipe;
  };

  P.onEpRun = async function onEpRun() {
    if (!P.onEpUse()) return null;
    return P.onRun();
  };

  // ---------------- Reset i zdarzenia ----------------

  // Przełączenie karty / „Zacznij od nowa”: czyścimy widok panelu. Hook na
  // stronie (jeśli włączony) działa do „Zatrzymaj” albo przeładowania strony.
  P.resetStruct = function resetStruct() {
    if (state.sd && state.sd.net) clearTimeout(state.sd.net.pollTimer);
    state.sd = freshStruct();
    if (!els.sdBlocks) return;
    els.sdBlocks.textContent = '';
    els.sdTree.textContent = '';
    els.sdTreeWrap.style.display = 'none';
    els.sdExportRow.style.display = 'none';
    els.netList.textContent = '';
    els.netDetail.style.display = 'none';
    setStatus('');
    setNetStatus('');
    renderNetButtons();
  };

  P.bindStructEvents = function bindStructEvents() {
    els.btnSdLoad.addEventListener('click', () => P.onStructLoad());
    els.btnSdPickScope.addEventListener('click', P.onStructPickScope);
    const onScope = () => {
      state.sd.scope = els.sdScopeElement.checked ? 'element' : 'page';
    };
    els.sdScopePage.addEventListener('change', onScope);
    els.sdScopeElement.addEventListener('change', onScope);
    els.sdFrameSelect.addEventListener('change', () => {
      state.sd.frameId = parseInt(els.sdFrameSelect.value, 10) || 0;
      state.sd.scopeSelector = null;
      state.sd.dataset = null;
      renderBlocks();
    });
    let searchTimer = null;
    els.sdSearch.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(renderTree, 200);
    });
    els.btnSdAddField.addEventListener('click', P.onStructAddField);
    els.btnSdSetList.addEventListener('click', P.onStructSetList);
    els.btnSdPageRow.addEventListener('click', P.onStructPageRow);
    els.btnSdJsonAll.addEventListener('click', P.onStructJsonAll);
    els.btnSdJsonBlock.addEventListener('click', P.onStructJsonBlock);
    els.btnSdCopy.addEventListener('click', P.onStructCopy);
    els.btnSdExportCsv.addEventListener('click', () => P.exportStructFlat('csv'));
    els.btnSdExportJson.addEventListener('click', () => P.exportStructFlat('json'));
    els.btnSdExportXlsx.addEventListener('click', () => P.exportStructFlat('xlsx'));
    els.btnSdExportMd.addEventListener('click', () => P.exportStructFlat('md'));
    if (els.btnSdPicker) els.btnSdPicker.addEventListener('click', () => P.openStructPicker());

    els.btnNetStart.addEventListener('click', () => P.onNetStart({ reload: false }));
    els.btnNetReload.addEventListener('click', () => P.onNetStart({ reload: true }));
    els.btnNetStop.addEventListener('click', P.onNetStop);
    els.btnNetRefresh.addEventListener('click', () => P.refreshNetList());
    els.btnNetClear.addEventListener('click', P.onNetClear);
    let filterTimer = null;
    els.netFilter.addEventListener('input', () => {
      clearTimeout(filterTimer);
      filterTimer = setTimeout(() => P.refreshNetList(), 250);
    });
    els.netGroup.addEventListener('change', renderNetList);
    let netSearchTimer = null;
    els.netSearch.addEventListener('input', () => {
      clearTimeout(netSearchTimer);
      netSearchTimer = setTimeout(renderNetTree, 200);
    });
    els.btnNetJson.addEventListener('click', P.onNetJson);
    els.btnNetCopyUrl.addEventListener('click', () => P.onNetCopy('url'));
    els.btnNetCopyCurl.addEventListener('click', () => P.onNetCopy('curl'));
    // „Kopiuj jako fetch / Python requests” (v0.1.41, shared/codegen/http.js)
    if (els.btnNetCopyFetch) els.btnNetCopyFetch.addEventListener('click', () => P.onNetCopy('fetch'));
    if (els.btnNetCopyPython) els.btnNetCopyPython.addEventListener('click', () => P.onNetCopy('python'));
    els.btnNetExportCsv.addEventListener('click', () => P.exportNet('csv'));
    els.btnNetExportJson.addEventListener('click', () => P.exportNet('json'));
    els.btnNetExportXlsx.addEventListener('click', () => P.exportNet('xlsx'));
    els.btnNetExportMd.addEventListener('click', () => P.exportNet('md'));
    els.epRecordsSuggest.addEventListener('change', () => {
      els.epRecords.value = els.epRecordsSuggest.value;
    });
    els.btnEpAddField.addEventListener('click', P.onEpAddField);
    els.btnEpAllFields.addEventListener('click', P.onEpAllFields);
    els.btnEpPreview.addEventListener('click', P.onEpPreview);
    els.btnEpUse.addEventListener('click', P.onEpUse);
    els.btnEpRun.addEventListener('click', P.onEpRun);
  };

  P.cacheStructElements = function cacheStructElements() {
    const q = P.qs;
    Object.assign(els, {
      structCard: q('#struct-card'),
      sdFrameRow: q('#sd-frame-row'),
      sdFrameSelect: q('#sd-frame-select'),
      btnSdLoad: q('#btn-sd-load'),
      sdScopePage: q('#sd-scope-page'),
      sdScopeElement: q('#sd-scope-element'),
      btnSdPickScope: q('#btn-sd-pick-scope'),
      sdStatus: q('#sd-status'),
      sdBlocks: q('#sd-blocks'),
      sdTreeWrap: q('#sd-tree-wrap'),
      sdSearch: q('#sd-search'),
      sdTree: q('#sd-tree'),
      sdPath: q('#sd-path'),
      sdValue: q('#sd-value'),
      btnSdAddField: q('#btn-sd-add-field'),
      btnSdSetList: q('#btn-sd-set-list'),
      btnSdPageRow: q('#btn-sd-page-row'),
      sdExportRow: q('#sd-export-row'),
      btnSdJsonAll: q('#btn-sd-json-all'),
      btnSdJsonBlock: q('#btn-sd-json-block'),
      btnSdCopy: q('#btn-sd-copy'),
      btnSdExportCsv: q('#btn-sd-export-csv'),
      btnSdExportJson: q('#btn-sd-export-json'),
      btnSdExportXlsx: q('#btn-sd-export-xlsx'),
      btnSdExportMd: q('#btn-sd-export-md'),
      btnSdPicker: q('#btn-sd-picker'),
      btnNetStart: q('#btn-net-start'),
      btnNetReload: q('#btn-net-reload'),
      btnNetStop: q('#btn-net-stop'),
      netStatus: q('#net-status'),
      netFilter: q('#net-filter'),
      netGroup: q('#net-group'),
      btnNetRefresh: q('#btn-net-refresh'),
      btnNetClear: q('#btn-net-clear'),
      netList: q('#net-list'),
      netDetail: q('#net-detail'),
      netDetailHead: q('#net-detail-head'),
      netSensitive: q('#net-sensitive'),
      netSearch: q('#net-search'),
      netTree: q('#net-tree'),
      netPath: q('#net-path'),
      netValue: q('#net-value'),
      btnNetJson: q('#btn-net-json'),
      btnNetCopyUrl: q('#btn-net-copy-url'),
      btnNetCopyCurl: q('#btn-net-copy-curl'),
      btnNetCopyFetch: q('#btn-net-copy-fetch'),
      btnNetCopyPython: q('#btn-net-copy-python'),
      btnNetExportCsv: q('#btn-net-export-csv'),
      btnNetExportJson: q('#btn-net-export-json'),
      btnNetExportXlsx: q('#btn-net-export-xlsx'),
      btnNetExportMd: q('#btn-net-export-md'),
      epBox: q('#ep-box'),
      epUrl: q('#ep-url'),
      epRecords: q('#ep-records'),
      epRecordsSuggest: q('#ep-records-suggest'),
      epMode: q('#ep-mode'),
      epFrom: q('#ep-from'),
      epStep: q('#ep-step'),
      epCursorPath: q('#ep-cursor-path'),
      epMaxPages: q('#ep-max-pages'),
      epDelay: q('#ep-delay'),
      btnEpAddField: q('#btn-ep-add-field'),
      btnEpAllFields: q('#btn-ep-all-fields'),
      epFields: q('#ep-fields'),
      btnEpPreview: q('#btn-ep-preview'),
      btnEpUse: q('#btn-ep-use'),
      btnEpRun: q('#btn-ep-run'),
      epStatus: q('#ep-status'),
      epPreview: q('#ep-preview'),
    });
  };
})();

/*
 * IonScrape — karta „⚡ Szybkie wyciąganie”: ekstraktory jednym kliknięciem
 * (e-maile, telefony, linki, obrazy) i tryb tabeli (wykrycie tabel, wybór,
 * podgląd, eksport, zapis jako przepis typu „table”).
 *
 * Zbieranie odbywa się w content scripcie (content/quickExtract.js +
 * czysta logika shared/extractors.js) w ramce wybranej w tej karcie, tylko
 * na zatwierdzonych domenach — przed każdą akcją sprawdzamy aktualną zgodę.
 * Eksport tą samą ścieżką co reszta (shared/export/*, download.js).
 *
 * Historia: wynik jednorazowego wyciągania trafia do historii przebiegów
 * TYLKO po zaznaczeniu przełącznika (source = 'extractor'), żeby klikanie
 * ekstraktorów nie wypychało z historii prawdziwych przebiegów przepisów.
 *
 * Napisy: shared/strings.js (IonScrape.t).
 */
(function () {
  const P = window.IonPopup;
  const { MSG, Permissions, Storage, state, els } = P;
  const t = (...a) => IonScrape.t(...a);

  const PREVIEW_ROWS = 20;
  const KIND_LABEL = { emails: 'qxKindEmails', phones: 'qxKindPhones', links: 'qxKindLinks', images: 'qxKindImages', tables: 'qxKindTables' };

  function freshQuick() {
    return {
      busy: false,
      kind: null,
      scope: 'page',
      scopeSelector: null,
      scopeLabel: '',
      frameId: null, // null = ta sama ramka co w kroku 1 (state.frameId)
      result: null, // { kind, sets: [{ name, columns, rows, selector? }], options, truncated }
      tables: [], // wykryte tabele (opis z content scriptu)
      selected: new Set(), // selektory zaznaczonych tabel
      active: 0, // indeks podglądanego zestawu (kilka tabel)
      highlighting: false,
    };
  }
  state.quick = freshQuick();

  // ---------------- Pomocnicze ----------------

  function frameId() {
    return state.quick.frameId == null ? state.frameId || 0 : state.quick.frameId;
  }

  function send(message) {
    return P.sendToSpecificTab(state.tab.id, message, frameId());
  }

  function setStatus(text) {
    if (els.qxStatus) els.qxStatus.textContent = text || '';
  }

  function isHttpUrl(url) {
    return /^https?:\/\//i.test(String(url || ''));
  }

  function kindButtons() {
    return [els.btnQxEmails, els.btnQxPhones, els.btnQxLinks, els.btnQxImages, els.btnQxTables].filter(Boolean);
  }

  function actionButtons() {
    return [...kindButtons(), els.btnQxPickScope, els.btnQxPickTable, els.btnQxTablesExtract, els.btnQxRecipeRun].filter(Boolean);
  }

  function setBusy(busy) {
    state.quick.busy = busy;
    for (const b of actionButtons()) b.disabled = busy || !state.domainApproved;
  }

  async function ensureAccess() {
    if (!state.tab || !state.origin || !(await Permissions.isApproved(state.origin))) {
      state.domainApproved = false;
      P.renderQuickCard();
      setStatus(t('qxErrorNoAccess'));
      return false;
    }
    const fid = frameId();
    let ok = !!(await send({ type: MSG.PING }));
    if (!ok) ok = await P.ensureContentInjectedOnTab(state.tab.id, fid);
    if (!ok) {
      setStatus(t('qxErrorNoContent'));
      return false;
    }
    return true;
  }

  function scopeSelector() {
    return state.quick.scope === 'element' ? state.quick.scopeSelector : null;
  }

  // Zakres „wskazany element” bez wskazanego elementu = nie zgadujemy.
  function scopeReady() {
    if (state.quick.scope === 'element' && !state.quick.scopeSelector) {
      setStatus(t('qxScopeNone') + ' — ' + t('qxPickScopeTitle'));
      return false;
    }
    return true;
  }

  P.readQuickOptions = function readQuickOptions(kind) {
    switch (kind) {
      case 'emails':
        return { obfuscated: !!els.qxEmailObfuscation.checked };
      case 'links':
        return { scope: els.qxLinksScope.value || 'all', skipSpecial: !!els.qxLinksSkipSpecial.checked };
      case 'images':
        return {
          skipSmall: !!els.qxImagesSkipSmall.checked,
          minSize: P.clampInt(els.qxImagesMin.value, 1, 2000, 50),
          skipDataUri: !!els.qxImagesSkipData.checked,
          cssBackgrounds: !!els.qxImagesCss.checked,
        };
      case 'tables':
        return {
          header: els.qxTablesHeader.value || 'auto',
          keepLinks: !!els.qxTablesKeepLinks.checked,
          skipHidden: !!els.qxTablesSkipHidden.checked,
        };
      default:
        return {};
    }
  };

  function statusFor(kind, res) {
    const s = res.stats || {};
    const n = (res.rows || []).length;
    let msg;
    if (kind === 'emails') msg = t('qxStatusEmails', n, s.mailto || 0, s.tekst || 0, s.cloudflare || 0, s.obfuskacja || 0, s.odrzucone || 0);
    else if (kind === 'phones') msg = t('qxStatusPhones', n, s.tel || 0, s.tekst || 0, s.odrzucone || 0);
    else if (kind === 'links') msg = t('qxStatusLinks', n, s['wewnętrzny'] || 0, s['zewnętrzny'] || 0, s.wszystkie || 0, s.pominięte || 0);
    else if (kind === 'images') msg = t('qxStatusImages', n, s.img || 0, s.css || 0, s.pominięte || 0);
    else msg = '';
    if (!n) msg += ' ' + t('qxStatusNone');
    if (res.truncated) msg += ' ' + t('qxStatusTruncated', IonScrape.plural('cntRow', n));
    return msg.trim();
  }

  function markActiveKind(kind) {
    for (const b of kindButtons()) b.classList.toggle('ion-qx-active', b.dataset.kind === kind);
  }

  // ---------------- Render ----------------

  P.renderQuickCard = function renderQuickCard() {
    if (!els.quickCard) return;
    if (!isHttpUrl(state.tab && state.tab.url)) {
      els.quickCard.style.display = 'none';
      return;
    }
    els.quickCard.style.display = '';
    setBusy(state.quick.busy);
    if (!state.domainApproved) setStatus(t('qxErrorNoAccess'));
    else if (els.qxStatus.textContent === t('qxErrorNoAccess')) setStatus('');
    P.renderQuickFrameSelect();
    renderScope();
    P.renderQuickRecipeBox();
  };

  function renderScope() {
    const q = state.quick;
    els.qxScopePage.checked = q.scope !== 'element';
    els.qxScopeElement.checked = q.scope === 'element';
    els.qxScopeLabel.textContent = q.scope === 'element' ? (q.scopeLabel ? t('qxStatusScopeSet', q.scopeLabel) : t('qxScopeNone')) : '';
  }

  P.renderQuickFrameSelect = function renderQuickFrameSelect() {
    if (!els.qxFrameRow) return;
    const frames = state.frames || [];
    els.qxFrameRow.style.display = frames.length > 1 ? '' : 'none';
    if (frames.length <= 1) return;
    els.qxFrameSelect.innerHTML = frames
      .map((f) => `<option value="${f.frameId}">${P.escapeHtml(IonScrape.Frames.label(f))}</option>`)
      .join('');
    els.qxFrameSelect.value = String(frameId());
  };

  function previewTableHtml(columns, rows) {
    const head = columns.map((c) => `<th>${P.escapeHtml(c)}</th>`).join('');
    const body = rows
      .map(
        (row) =>
          `<tr>${columns
            .map((c) => {
              const v = String(row[c] ?? '');
              return `<td title="${P.escapeAttr(v)}">${P.escapeHtml(v)}</td>`;
            })
            .join('')}</tr>`
      )
      .join('');
    return `<table class="ion-preview-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
  }

  P.renderQuickResult = function renderQuickResult() {
    const r = state.quick.result;
    const sets = r ? r.sets.filter((s) => s.rows.length) : [];
    els.qxResult.style.display = sets.length ? '' : 'none';
    if (!sets.length) {
      els.qxPreview.innerHTML = '';
      return;
    }
    if (state.quick.active >= sets.length) state.quick.active = 0;
    const multi = sets.length > 1;
    els.qxTableSwitchRow.style.display = multi ? '' : 'none';
    if (multi) {
      els.qxTableSwitch.innerHTML = sets
        .map((s, i) => `<option value="${i}">${P.escapeHtml(s.name)} (${s.rows.length})</option>`)
        .join('');
      els.qxTableSwitch.value = String(state.quick.active);
    }
    const set = sets[state.quick.active];
    els.qxPreview.innerHTML = previewTableHtml(set.columns, set.rows.slice(0, PREVIEW_ROWS));
    els.qxPreviewNote.textContent = t('qxPreviewShowing', Math.min(PREVIEW_ROWS, set.rows.length), IonScrape.plural('cntRow', set.rows.length));
    els.qxExportHint.style.display = multi ? '' : 'none';
    els.qxSaveTableRow.style.display = r.kind === 'tables' && sets.length === 1 && sets[0].selector ? '' : 'none';
  };

  function tableTitle(info) {
    return info.caption || t('qxTableLabel', info.index || '?');
  }

  P.renderQuickTables = function renderQuickTables() {
    const q = state.quick;
    els.qxTables.style.display = q.kind === 'tables' ? '' : 'none';
    if (q.kind !== 'tables') return;
    els.qxTablesList.innerHTML = q.tables
      .map((info, i) => {
        const badges = [];
        if (info.depth > 0) badges.push(t('qxTableNested'));
        if (info.kind === 'aria') badges.push(t('qxTableAria'));
        if (info.kind === 'css') badges.push(t('qxTableCss'));
        if (info.inShadow) badges.push(t('qxTableShadow'));
        const cols = (info.columns || []).join(' · ');
        return `
          <label class="ion-qx-table" data-idx="${i}">
            <input type="checkbox" class="qx-table-check" data-idx="${i}" ${q.selected.has(info.selector) ? 'checked' : ''} />
            <span class="ion-qx-table-body">
              <strong>${P.escapeHtml(tableTitle(info))}</strong>
              <span class="count">${P.escapeHtml(t('qxTableMeta', IonScrape.plural('cntRow', info.rows), IonScrape.plural('cntColumn', info.cols)))}</span>
              ${badges.map((b) => `<span class="ion-qx-badge">${P.escapeHtml(b)}</span>`).join('')}
              <span class="sample">${P.escapeHtml(cols)}</span>
              <span class="sample">${P.escapeHtml(info.preview || '')}</span>
            </span>
          </label>`;
      })
      .join('');
    els.qxTablesAll.checked = q.tables.length > 0 && q.tables.every((x) => q.selected.has(x.selector));
    els.qxTablesList.querySelectorAll('.ion-qx-table').forEach((row) => {
      const info = q.tables[parseInt(row.dataset.idx, 10)];
      // Najechanie na tabelę w panelu podświetla ją na stronie (ten sam
      // mechanizm co podgląd kandydata listy).
      row.addEventListener('mouseenter', () => P.highlightQuickTable(info.selector));
      row.addEventListener('mouseleave', () => P.endQuickHighlight());
      const cb = row.querySelector('.qx-table-check');
      cb.addEventListener('focus', () => P.highlightQuickTable(info.selector));
      cb.addEventListener('blur', () => P.endQuickHighlight());
      cb.addEventListener('change', () => {
        if (cb.checked) q.selected.add(info.selector);
        else q.selected.delete(info.selector);
        els.qxTablesAll.checked = q.tables.every((x) => q.selected.has(x.selector));
      });
    });
  };

  P.highlightQuickTable = function highlightQuickTable(selector) {
    if (!state.tab || !selector) return;
    state.quick.highlighting = true;
    send({ type: MSG.SET_LIST_HIGHLIGHT, list: { itemSelector: selector, selectorType: 'css' } });
  };

  P.endQuickHighlight = function endQuickHighlight() {
    if (!state.quick.highlighting || !state.tab) return;
    state.quick.highlighting = false;
    send({ type: MSG.SET_LIST_HIGHLIGHT, list: null });
    P.refreshListHighlight(); // przywraca podświetlenie wybranej listy (jeśli jest)
  };

  // ---------------- Akcje ----------------

  P.onQuickRun = async function onQuickRun(kind) {
    if (state.quick.busy) return null;
    if (!(await ensureAccess())) return null;
    if (!scopeReady()) return null;
    state.quick.kind = kind;
    markActiveKind(kind);
    if (kind === 'tables') return P.onQuickListTables();
    P.renderQuickTables();
    setBusy(true);
    setStatus(t('qxStatusWorking'));
    const options = P.readQuickOptions(kind);
    const startedAt = Date.now();
    const res = await send({ type: MSG.QUICK_EXTRACT, kind, scopeSelector: scopeSelector(), options });
    setBusy(false);
    if (!res) return setStatus(t('qxErrorNoContent'));
    if (res.error === 'scope-not-found') return setStatus(t('qxErrorScopeMissing'));
    if (res.error) return setStatus(t('qxErrorFailed', res.error));
    state.quick.active = 0;
    state.quick.result = { kind, sets: [{ name: t(KIND_LABEL[kind]), columns: res.columns, rows: res.rows || [] }], options, truncated: !!res.truncated };
    setStatus(statusFor(kind, res));
    P.renderQuickResult();
    await maybeAddHistory(startedAt);
    return state.quick.result;
  };

  P.onQuickListTables = async function onQuickListTables() {
    setBusy(true);
    setStatus(t('qxStatusWorking'));
    state.quick.result = null;
    P.renderQuickResult();
    const res = await send({ type: MSG.QUICK_TABLES, scopeSelector: scopeSelector(), options: P.readQuickOptions('tables') });
    setBusy(false);
    if (!res) return setStatus(t('qxErrorNoContent'));
    if (res.error === 'scope-not-found') return setStatus(t('qxErrorScopeMissing'));
    if (res.error) return setStatus(t('qxErrorFailed', res.error));
    const q = state.quick;
    q.tables = res.tables || [];
    q.selected = new Set(q.tables.length === 1 ? [q.tables[0].selector] : []);
    P.renderQuickTables();
    setStatus(q.tables.length ? t('qxStatusTables', q.tables.length) : t('qxStatusTablesNone'));
    return q.tables;
  };

  P.onQuickPickTable = async function onQuickPickTable() {
    if (!(await ensureAccess())) return;
    const btn = els.btnQxPickTable;
    P.setPicking('quick-table', btn);
    setStatus(t('qxStatusPicking'));
    const res = await send({ type: MSG.QUICK_PICK, target: 'table', options: P.readQuickOptions('tables') });
    P.clearPicking(btn);
    if (!res) return setStatus(t('qxErrorNoContent'));
    if (res.cancelled) return setStatus(t('qxStatusPickCancelled'));
    if (res.error === 'no-table') return setStatus(t('qxErrorNoTable'));
    if (res.error) return setStatus(t('qxErrorFailed', res.error));
    const q = state.quick;
    q.kind = 'tables';
    markActiveKind('tables');
    let info = q.tables.find((x) => x.selector === res.table.selector);
    if (!info) {
      info = { ...res.table, index: q.tables.length + 1 };
      q.tables.push(info);
    }
    q.selected.add(info.selector);
    P.renderQuickTables();
    setStatus(`${tableTitle(info)}: ${t('qxTableMeta', IonScrape.plural('cntRow', info.rows), IonScrape.plural('cntColumn', info.cols))}`);
  };

  P.onQuickExtractTables = async function onQuickExtractTables(selectorsOverride, optionsOverride) {
    if (!(await ensureAccess())) return null;
    const q = state.quick;
    const selectors = selectorsOverride || q.tables.filter((x) => q.selected.has(x.selector)).map((x) => x.selector);
    if (!selectors.length) {
      setStatus(t('qxTablesNoneSelected'));
      return null;
    }
    setBusy(true);
    setStatus(t('qxStatusWorking'));
    const options = optionsOverride || P.readQuickOptions('tables');
    const startedAt = Date.now();
    const res = await send({ type: MSG.QUICK_TABLE_DATA, selectors, options });
    setBusy(false);
    if (!res) return setStatus(t('qxErrorNoContent'));
    if (res.error) return setStatus(t('qxErrorFailed', res.error));
    const notes = [];
    const sets = [];
    for (const tbl of res.tables || []) {
      const info = q.tables.find((x) => x.selector === tbl.selector);
      const name = info ? tableTitle(info) : tbl.name;
      if (tbl.error) {
        notes.push(t('qxTableNotFound', name));
        continue;
      }
      sets.push({ name, columns: tbl.columns, rows: tbl.rows, selector: tbl.selector });
      if (tbl.truncated) notes.push(t('qxStatusTruncated', IonScrape.plural('cntRow', tbl.rows.length)));
    }
    q.active = 0;
    q.result = { kind: 'tables', sets, options };
    const total = sets.reduce((n, s) => n + s.rows.length, 0);
    setStatus([t('qxStatusTableData', IonScrape.plural('cntTable', sets.length), IonScrape.plural('cntRow', total)), ...notes].join(' '));
    P.renderQuickResult();
    if (sets.length) await maybeAddHistory(startedAt);
    return q.result;
  };

  P.onQuickPickScope = async function onQuickPickScope() {
    if (!(await ensureAccess())) return;
    const btn = els.btnQxPickScope;
    P.setPicking('quick-scope', btn);
    setStatus(t('qxStatusPicking'));
    const res = await send({ type: MSG.QUICK_PICK, target: 'scope' });
    P.clearPicking(btn);
    if (!res) return setStatus(t('qxErrorNoContent'));
    if (res.cancelled) return setStatus(t('qxStatusPickCancelled'));
    if (res.error) return setStatus(t('qxErrorFailed', res.error));
    state.quick.scope = 'element';
    state.quick.scopeSelector = res.selector;
    state.quick.scopeLabel = res.label || res.selector;
    renderScope();
    setStatus(t('qxStatusScopeSet', state.quick.scopeLabel));
  };

  // ---------------- Eksport, schowek, historia ----------------

  function exportSets() {
    const r = state.quick.result;
    return r ? r.sets.filter((s) => s.rows.length) : [];
  }

  function baseName() {
    const r = state.quick.result;
    return IonScrape.Export.filenameFromTitle(`${state.hostname || t('ppFilePage')} ${t(KIND_LABEL[r.kind])}`);
  }

  // Jedna tabela/wynik: jeden plik. Kilka tabel: XLSX = jeden plik, arkusz
  // na tabelę; MD = jeden plik z sekcjami; CSV i JSON = plik na tabelę.
  P.exportQuick = function exportQuick(format) {
    const sets = exportSets();
    if (!sets.length) return [];
    const Ex = IonScrape.Export;
    const base = baseName();
    const files = [];
    const nameFor = (s, i) =>
      state.quick.result.kind === 'tables' ? Ex.filenameFromTitle(`${base} ${sets.length > 1 ? i + 1 + ' ' : ''}${s.name}`) : base;
    if (sets.length > 1 && format === 'xlsx') {
      Ex.exportXlsxSheets(sets.map((s) => ({ name: s.name, rows: s.rows, columns: s.columns })), base);
      files.push(`${base}.xlsx`);
    } else if (sets.length > 1 && format === 'md') {
      const text = sets.map((s) => `## ${s.name}\n\n${Ex.rowsToMarkdown(s.rows, s.columns)}`).join('\n');
      Ex.downloadBlob(new Blob([text], { type: 'text/markdown;charset=utf-8' }), `${base}.md`);
      files.push(`${base}.md`);
    } else {
      sets.forEach((s, i) => {
        const name = nameFor(s, i);
        if (format === 'csv') Ex.exportCsv(s.rows, s.columns, name);
        else if (format === 'json') Ex.exportJson(s.rows, name);
        else if (format === 'xlsx') Ex.exportXlsx(s.rows, s.columns, name);
        else if (format === 'md') Ex.exportMarkdown(s.rows, s.columns, name);
        files.push(`${name}.${format}`);
      });
    }
    setStatus(t('qxStatusExported', files.join(', ')));
    return files;
  };

  P.onQuickCopy = async function onQuickCopy() {
    const sets = exportSets();
    if (!sets.length) return false;
    const X = IonScrape.Extractors;
    const text =
      sets.length === 1 ? X.rowsToTsv(sets[0].rows, sets[0].columns) : sets.map((s) => `${s.name}\n${X.rowsToTsv(s.rows, s.columns)}`).join('\n\n');
    const ok = await P.copyTextToClipboard(text);
    const n = sets.reduce((a, s) => a + s.rows.length, 0);
    setStatus(ok ? t('qxStatusCopied', IonScrape.plural('cntRow', n)) : t('qxStatusCopyFailed'));
    return ok;
  };

  async function maybeAddHistory(startedAt) {
    if (!els.qxHistory || !els.qxHistory.checked || !IonScrape.History) return;
    const r = state.quick.result;
    const sets = exportSets();
    if (!sets.length) return;
    // Kilka tabel w jednym wpisie: techniczna kolumna __tabela (tylko wtedy).
    const rows = sets.length === 1 ? sets[0].rows : sets.flatMap((s) => s.rows.map((row) => ({ __tabela: s.name, ...row })));
    try {
      await IonScrape.History.addRun(
        {
          recipeName: t('qxHistoryName', t(KIND_LABEL[r.kind])),
          hostname: state.hostname,
          url: state.tab.url,
          startedAt,
          finishedAt: Date.now(),
          status: 'done',
          rowCount: rows.length,
          pagesDone: 1,
          source: 'extractor',
        },
        rows
      );
      els.qxStatus.textContent += ' ' + t('qxStatusHistory');
    } catch {
      /* historia jest dodatkiem — błąd zapisu nie psuje wyniku */
    }
  }

  // ---------------- Tryb tabeli jako przepis ----------------

  function frameDescriptor() {
    const info = (state.frames || []).find((f) => f.frameId === frameId());
    return IonScrape.Frames.descriptor(info);
  }

  P.onQuickSaveTable = async function onQuickSaveTable() {
    const sets = exportSets();
    const r = state.quick.result;
    if (!r || r.kind !== 'tables' || sets.length !== 1 || !sets[0].selector) {
      setStatus(t('qxSaveTableNeedOne'));
      return null;
    }
    const set = sets[0];
    const name = els.qxSaveTableName.value.trim() || `${set.name} — ${state.hostname}`;
    const recipe = P.RecipeSchema.emptyTableRecipe({ selector: set.selector, ...r.options, caption: set.name });
    recipe.name = name;
    recipe.startUrl = state.tab.url;
    recipe.frame = frameDescriptor();
    const saved = P.RecipeSchema.cloneForSave(recipe);
    await Storage.saveRecipe(state.hostname, saved);
    P.sendToBackground({ type: MSG.SCHEDULES_CHANGED });
    await P.loadRecipes();
    els.qxSaveTableName.value = '';
    setStatus(t('qxSaveTableDone', name));
    return saved;
  };

  // Wczytany przepis typu „table” (pasek przepisów) — pokazuje ramkę
  // z akcjami i ustawia opcje tabeli z przepisu.
  P.renderQuickRecipeBox = function renderQuickRecipeBox() {
    if (!els.qxRecipeBox) return;
    const rcp = state.recipe;
    const isTable = !!(rcp && rcp.source === 'table' && rcp.table);
    els.qxRecipeBox.style.display = isTable ? '' : 'none';
    if (!isTable) return;
    els.qxRecipeLabel.textContent = t('qxRecipeLoaded', rcp.name || t('ppUnnamed'), rcp.table.caption || rcp.table.selector);
    els.qxTablesHeader.value = rcp.table.header || 'auto';
    els.qxTablesKeepLinks.checked = !!rcp.table.keepLinks;
    els.qxTablesSkipHidden.checked = rcp.table.skipHidden !== false;
  };

  P.onQuickRecipeRun = async function onQuickRecipeRun() {
    const rcp = state.recipe;
    if (!rcp || rcp.source !== 'table' || !rcp.table) return null;
    state.quick.frameId = null; // ramka z przepisu (refreshFrames ustawia state.frameId)
    state.quick.kind = 'tables';
    markActiveKind('tables');
    state.quick.tables = [{ selector: rcp.table.selector, caption: rcp.table.caption || rcp.name, index: 1, rows: 0, cols: 0 }];
    state.quick.selected = new Set([rcp.table.selector]);
    const res = await P.onQuickExtractTables([rcp.table.selector], {
      header: rcp.table.header,
      keepLinks: rcp.table.keepLinks,
      skipHidden: rcp.table.skipHidden,
    });
    if (res && !res.sets.length) setStatus(t('qxRecipeMissing'));
    return res;
  };

  P.checkTableRecipeHealth = async function checkTableRecipeHealth() {
    const rcp = state.recipe;
    if (!rcp || rcp.source !== 'table' || !rcp.table || !state.tab) return;
    const res = await send({ type: MSG.QUICK_TABLE_DATA, selectors: [rcp.table.selector], options: rcp.table });
    const tbl = res && res.tables && res.tables[0];
    const ok = !!tbl && !tbl.error;
    els.recipeHealth.textContent = ok ? `✅ ${t('qxTableMeta', IonScrape.plural('cntRow', tbl.rows.length), IonScrape.plural('cntColumn', (tbl.columns || []).length))}` : t('qxRecipeMissing');
    els.recipeHealth.className = 'ion-muted' + (ok ? '' : ' ion-recipe-health-bad');
  };

  P.onQuickRecipeSave = async function onQuickRecipeSave() {
    const rcp = state.recipe;
    if (!rcp || rcp.source !== 'table' || !rcp.table) return null;
    rcp.table = { ...rcp.table, ...P.readQuickOptions('tables') };
    const saved = P.cloneRecipeForSave();
    await Storage.saveRecipe(state.hostname, saved);
    P.saveDraft();
    P.sendToBackground({ type: MSG.SCHEDULES_CHANGED });
    await P.loadRecipes();
    setStatus(t('qxRecipeSaved', rcp.name || ''));
    return saved;
  };

  // ---------------- Reset i zdarzenia ----------------

  P.resetQuick = function resetQuick() {
    if (state.quick && state.quick.highlighting) P.endQuickHighlight();
    state.quick = freshQuick();
    if (!els.qxResult) return;
    els.qxResult.style.display = 'none';
    els.qxPreview.innerHTML = '';
    els.qxTables.style.display = 'none';
    els.qxTablesList.innerHTML = '';
    markActiveKind(null);
    setStatus('');
    renderScope();
    P.renderQuickRecipeBox();
  };

  P.bindQuickEvents = function bindQuickEvents() {
    for (const b of kindButtons()) b.addEventListener('click', () => P.onQuickRun(b.dataset.kind));
    els.btnQxPickScope.addEventListener('click', P.onQuickPickScope);
    const onScope = () => {
      state.quick.scope = els.qxScopeElement.checked ? 'element' : 'page';
      renderScope();
    };
    els.qxScopePage.addEventListener('change', onScope);
    els.qxScopeElement.addEventListener('change', onScope);
    els.qxFrameSelect.addEventListener('change', () => {
      const id = parseInt(els.qxFrameSelect.value, 10) || 0;
      if (state.quick.highlighting) P.endQuickHighlight();
      state.quick.frameId = id;
      // Zakres i lista tabel dotyczą konkretnej ramki.
      state.quick.scopeSelector = null;
      state.quick.scopeLabel = '';
      state.quick.tables = [];
      state.quick.selected = new Set();
      P.renderQuickTables();
      renderScope();
    });
    els.btnQxPickTable.addEventListener('click', P.onQuickPickTable);
    els.btnQxTablesExtract.addEventListener('click', () => P.onQuickExtractTables());
    els.qxTablesAll.addEventListener('change', () => {
      const q = state.quick;
      q.selected = new Set(els.qxTablesAll.checked ? q.tables.map((x) => x.selector) : []);
      P.renderQuickTables();
    });
    els.qxTableSwitch.addEventListener('change', () => {
      state.quick.active = parseInt(els.qxTableSwitch.value, 10) || 0;
      P.renderQuickResult();
    });
    els.btnQxExportCsv.addEventListener('click', () => P.exportQuick('csv'));
    els.btnQxExportJson.addEventListener('click', () => P.exportQuick('json'));
    els.btnQxExportXlsx.addEventListener('click', () => P.exportQuick('xlsx'));
    els.btnQxExportMd.addEventListener('click', () => P.exportQuick('md'));
    els.btnQxCopy.addEventListener('click', P.onQuickCopy);
    els.btnQxSaveTable.addEventListener('click', P.onQuickSaveTable);
    els.btnQxRecipeRun.addEventListener('click', P.onQuickRecipeRun);
    els.btnQxRecipeBatch.addEventListener('click', () => P.onBatchOpen());
    els.btnQxRecipeSave.addEventListener('click', P.onQuickRecipeSave);
  };
})();

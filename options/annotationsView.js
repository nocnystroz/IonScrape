/*
 * IonScrape — Ustawienia → „🧩 Warstwa nad stroną” (v0.1.43):
 * ustawienia nakładki, słownik tagów (dodaj / zmień nazwę / kolor / usuń
 * z kaskadą), lista adnotacji z filtrem (tag, domena, tekst, ocena),
 * edycja i usuwanie, reguły ukrywania wg domen oraz eksport/import pliku
 * JSON (obwoluta „ionscrape-annotations”) i eksport CSV/XLSX.
 *
 * Wszystko lokalnie (shared/annotations.js → chrome.storage.local). Import
 * NIE nadaje zgód na domeny — ten widok w ogóle nie woła chrome.permissions.
 * Dane z adnotacji wyświetlane wyłącznie jako tekst (textContent).
 */
(function () {
  const AN = () => IonScrape.Annotations;
  const t = (...a) => IonScrape.t(...a);
  const view = { filter: { tag: '', domain: '', text: '', minRating: 0 }, limit: 100, data: null };

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, props = {}, ...children) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'text') n.textContent = v;
      else if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'style') n.setAttribute('style', v);
      else if (k.startsWith('aria-')) n.setAttribute(k, v);
      else n[k] = v;
    }
    for (const c of children) if (c) n.appendChild(c);
    return n;
  }

  function setStatus(text) {
    const s = $('lyo-status');
    if (s) s.textContent = text || '';
  }

  async function render() {
    if (!$('layer-opt-card')) return null;
    const d = (view.data = await AN().Store.load());
    renderSettings(d);
    renderUsage(d);
    renderTags(d);
    renderFilters(d);
    renderList(d);
    renderRules(d);
    return d;
  }

  function renderSettings(d) {
    $('lyo-overlay').checked = d.settings.overlay;
    $('lyo-hide').checked = d.settings.hide;
    $('lyo-autoload').value = d.settings.autoLoad;
    $('lyo-strip-www').checked = d.settings.stripWww;
  }

  function renderUsage(d) {
    const u = AN().usage(d.annotations);
    $('lyo-usage').textContent = t('lyOptUsage', u.count, u.maxCount, Math.round(u.bytes / 1024), Math.round(u.maxBytes / 1024), d.rules.length, d.tags.length);
  }

  function renderTags(d) {
    const box = $('lyo-tags');
    box.textContent = '';
    for (const tag of d.tags) {
      const name = el('input', { type: 'text', value: tag.name, maxLength: 40, class: 'lyo-tag-name', style: 'width:120px;', 'aria-label': t('lyOptTagNamePh') });
      const color = el('input', { type: 'color', value: tag.color, class: 'lyo-tag-color', 'aria-label': t('ppColorAria') });
      color.addEventListener('change', async () => {
        await AN().Store.recolorTag(tag.name, color.value);
        await render();
      });
      const rename = el('button', {
        type: 'button',
        class: 'ion-btn secondary lyo-tag-rename',
        text: t('lyOptTagRename'),
        onclick: async () => {
          const res = await AN().Store.renameTag(tag.name, name.value);
          setStatus(res.ok ? '' : `⚠️ ${res.error}`);
          await render();
        },
      });
      const used = AN().tagUsage(d.annotations, tag.name);
      // v0.1.46: zamiast dwuetapowego potwierdzenia — usunięcie z „Cofnij”
      // (wraca tag, jego miejsce w słowniku, tag w adnotacjach i reguły „po tagu”).
      const del = el('button', {
        type: 'button',
        class: 'ion-btn danger lyo-tag-delete',
        text: t('lyOptTagDelete'),
        title: t('lyOptTagDeleteConfirm', tag.name, used),
        onclick: () => deleteTag(tag.name),
      });
      const row = el('div', { class: 'ion-field-row lyo-tag-row' }, color, name, el('span', { class: 'ion-muted', text: IonScrape.plural('cntAnnotation', used) }), rename, del);
      row.dataset.tag = tag.name;
      box.appendChild(row);
    }
  }

  function renderFilters(d) {
    const sel = $('lyo-f-tag');
    const cur = view.filter.tag;
    sel.textContent = '';
    sel.appendChild(el('option', { value: '', text: t('lyOptFilterAll') }));
    for (const tag of d.tags) sel.appendChild(el('option', { value: tag.name, text: tag.name }));
    sel.value = cur;
  }

  function annRow(a, d) {
    const row = el('div', { class: 'ion-task-row lyo-ann-row' });
    row.dataset.id = a.id;
    const scope = { domain: t('lyScopeDomain'), page: t('lyScopePage'), entity: t('lyScopeEntity'), element: t('lyScopeElement') }[a.scope];
    row.appendChild(el('div', { class: 'ion-wrap-anywhere', text: `${scope}: ${AN().describeTarget(a)}` }));
    const tags = el('input', { type: 'text', value: a.tags.join(', '), class: 'lyo-ann-tags', placeholder: t('lyOptEditTags'), style: 'width:200px;' });
    const note = el('textarea', { value: a.note, class: 'lyo-ann-note', rows: 2, maxLength: AN().LIMITS.note, style: 'width:100%;box-sizing:border-box;' });
    const rating = el('select', { class: 'lyo-ann-rating' });
    for (let i = 0; i <= 5; i++) rating.appendChild(el('option', { value: String(i), text: i ? '★'.repeat(i) : '—' }));
    rating.value = String(a.rating || 0);
    const save = el('button', {
      type: 'button',
      class: 'ion-btn secondary lyo-ann-save',
      text: t('lyOptSave'),
      onclick: async () => {
        const res = await AN().Store.saveAnnotation({ ...a, tags: tags.value.split(','), note: note.value, rating: parseInt(rating.value, 10) || 0 });
        setStatus(res.ok ? '' : `⚠️ ${res.error}`);
        await render();
      },
    });
    const del = el('button', {
      type: 'button',
      class: 'ion-btn danger lyo-ann-delete',
      text: t('lyOptDelete'),
      onclick: () => deleteAnnotation(a.id),
    });
    row.appendChild(el('div', { class: 'ion-field-row' }, tags, rating, save, del));
    row.appendChild(note);
    row.style.borderLeft = `4px solid ${a.color || (a.tags[0] ? AN().tagColor(d.tags, a.tags[0]) : AN().DEFAULT_COLOR)}`;
    return row;
  }

  function filtered(d) {
    return AN()
      .filterItems(d.annotations, view.filter)
      .sort((x, y) => (y.updatedAt || 0) - (x.updatedAt || 0));
  }

  function renderList(d) {
    const box = $('lyo-list');
    box.textContent = '';
    const list = filtered(d);
    if (!list.length) box.appendChild(el('div', { class: 'ion-muted', text: t('lyOptEmpty') }));
    for (const a of list.slice(0, view.limit)) box.appendChild(annRow(a, d));
    $('lyo-shown').textContent = t('lyOptShown', Math.min(view.limit, list.length), list.length);
    $('btn-lyo-more').style.display = list.length > view.limit ? '' : 'none';
  }

  function renderRules(d) {
    const box = $('lyo-rules');
    box.textContent = '';
    if (!d.rules.length) {
      box.appendChild(el('div', { class: 'ion-muted', text: t('lyOptRulesEmpty') }));
      return;
    }
    const byHost = new Map();
    for (const r of d.rules) {
      if (!byHost.has(r.host)) byHost.set(r.host, []);
      byHost.get(r.host).push(r);
    }
    for (const [host, rules] of [...byHost.entries()].sort()) {
      box.appendChild(el('div', { class: 'ion-section-subtitle', text: host }));
      for (const r of rules) {
        const cb = el('input', { type: 'checkbox', checked: r.enabled, class: 'lyo-rule-enabled' });
        cb.addEventListener('change', async () => {
          await AN().Store.setRuleEnabled(r.id, cb.checked);
          await render();
        });
        const del = el('button', {
          type: 'button',
          class: 'ion-btn danger lyo-rule-delete',
          text: t('lyOptDelete'),
          onclick: () => deleteRule(r.id),
        });
        const row = el('div', { class: 'ion-field-row lyo-rule-row' }, cb, el('span', { class: 'ion-wrap-anywhere', text: AN().describeRule(r) }), del);
        row.dataset.id = r.id;
        box.appendChild(row);
      }
    }
  }

  // ---------- Usuwanie z „Cofnij” (v0.1.46, IonLayout.undoToast) ----------
  // Cofnięcie przywraca DOKŁADNIE ten sam rekord (to samo id) na jego pozycję.

  async function deleteAnnotation(id) {
    const d = await AN().Store.load();
    const index = d.annotations.findIndex((a) => a.id === id);
    if (index < 0) return null;
    const record = d.annotations[index];
    await AN().Store.deleteAnnotation(id);
    await render();
    return window.IonLayout.undoToast(
      t('lyOptAnnDeleted', AN().describeTarget(record).slice(0, 80)),
      async () => {
        const res = await AN().Store.restoreAnnotation(record, index);
        await render();
        return res;
      },
      { restoredMessage: t('lyOptAnnRestored') }
    );
  }

  async function deleteRule(id) {
    const d = await AN().Store.load();
    const index = d.rules.findIndex((r) => r.id === id);
    if (index < 0) return null;
    const record = d.rules[index];
    await AN().Store.deleteRule(id);
    await render();
    return window.IonLayout.undoToast(
      t('lyOptRuleDeleted', AN().describeRule(record).slice(0, 80)),
      async () => {
        const res = await AN().Store.restoreRule(record, index);
        await render();
        return res;
      },
      { restoredMessage: t('lyOptRuleRestored') }
    );
  }

  async function deleteTag(name) {
    const d = await AN().Store.load();
    const snap = AN().Store.tagSnapshot(d, name);
    if (!snap.tag) return null;
    const res = await AN().Store.deleteTag(name);
    await render();
    return window.IonLayout.undoToast(
      t('lyOptTagDeleted', snap.tag.name, (res.stats && res.stats.touched) || 0, (res.stats && res.stats.rulesRemoved) || 0),
      async () => {
        const r = await AN().Store.restoreTag(snap);
        await render();
        return r;
      },
      { restoredMessage: t('lyOptTagRestored', snap.tag.name) }
    );
  }

  // ---------- Eksport / import ----------

  function downloadJson(obj, name) {
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
    IonScrape.Export.downloadBlob(blob, `${name}.json`);
  }

  async function exportJson(kind = 'all') {
    const d = await AN().Store.load();
    const include = kind === 'annotations' ? { annotations: true, tags: true, rules: false } : kind === 'rules' ? { annotations: false, tags: false, rules: true } : { annotations: true, tags: true, rules: true };
    const out = AN().buildExport(d, { include });
    downloadJson(out, AN().exportFilename(kind === 'rules' ? 'reguly-ukrywania' : kind === 'annotations' ? 'adnotacje' : 'warstwa'));
    return out;
  }

  async function exportTable(format) {
    const d = await AN().Store.load();
    const rows = AN().toExportRows(filtered(d));
    const cols = IonScrape.Export.collectColumns(rows);
    const name = AN().exportFilename('adnotacje');
    if (format === 'xlsx' && IonScrape.Export.exportXlsx) IonScrape.Export.exportXlsx(rows, cols, name);
    else IonScrape.Export.exportCsv(rows, cols, name);
    return rows;
  }

  async function importText(text, mode) {
    const parsed = AN().parseImport(text);
    if (!parsed.ok) {
      setStatus(t('lyOptImportFailed', parsed.error));
      return parsed;
    }
    const res = await AN().Store.importParsed(parsed, mode || 'merge');
    if (!res.ok) setStatus(t('lyOptImportFailed', res.error));
    else setStatus(t('lyOptImported', res.stats.annotations, res.stats.rules, res.stats.tags, parsed.rejected + res.stats.skippedRules));
    await render();
    return res;
  }

  function readFile(file) {
    return new Promise((resolve) => {
      if (!file) return resolve(null);
      if (file.size > AN().LIMITS.importBytes) return resolve({ tooBig: true });
      const r = new FileReader();
      r.onload = () => resolve({ text: String(r.result || '') });
      r.onerror = () => resolve(null);
      r.readAsText(file);
    });
  }

  async function importFile(input) {
    const file = input && input.files && input.files[0];
    const res = await readFile(file);
    if (input) input.value = '';
    if (!res) return null;
    if (res.tooBig) {
      setStatus(t('lyOptImportFailed', t('lyImpTooBig', Math.round(AN().LIMITS.importBytes / 1024 / 1024))));
      return null;
    }
    return importText(res.text, $('lyo-import-mode').value);
  }

  function bind() {
    if (!$('layer-opt-card')) return;
    const saveSettings = async () => {
      await AN().Store.saveSettings({ overlay: $('lyo-overlay').checked, hide: $('lyo-hide').checked, autoLoad: $('lyo-autoload').value, stripWww: $('lyo-strip-www').checked });
      await render();
    };
    for (const id of ['lyo-overlay', 'lyo-hide', 'lyo-autoload', 'lyo-strip-www']) $(id).addEventListener('change', saveSettings);
    $('btn-lyo-add-tag').addEventListener('click', async () => {
      const res = await AN().Store.addTag($('lyo-new-tag').value, $('lyo-new-tag-color').value);
      setStatus(res.ok ? '' : `⚠️ ${res.error}`);
      if (res.ok) $('lyo-new-tag').value = '';
      await render();
    });
    const refilter = () => {
      view.filter = { tag: $('lyo-f-tag').value, domain: $('lyo-f-domain').value, text: $('lyo-f-text').value, minRating: parseInt($('lyo-f-rating').value, 10) || 0 };
      view.limit = 100;
      if (view.data) renderList(view.data);
    };
    $('lyo-f-tag').addEventListener('change', refilter);
    $('lyo-f-rating').addEventListener('change', refilter);
    $('lyo-f-domain').addEventListener('input', refilter);
    $('lyo-f-text').addEventListener('input', refilter);
    $('btn-lyo-more').addEventListener('click', () => {
      view.limit += 100;
      if (view.data) renderList(view.data);
    });
    $('btn-lyo-export-all').addEventListener('click', () => exportJson('all'));
    $('btn-lyo-export-ann').addEventListener('click', () => exportJson('annotations'));
    $('btn-lyo-export-rules').addEventListener('click', () => exportJson('rules'));
    $('btn-lyo-export-csv').addEventListener('click', () => exportTable('csv'));
    $('btn-lyo-export-xlsx').addEventListener('click', () => exportTable('xlsx'));
    $('btn-lyo-import').addEventListener('click', () => $('lyo-import-file').click());
    $('lyo-import-file').addEventListener('change', (e) => importFile(e.target));
  }

  window.IonAnnotationsView = { render, bind, exportJson, exportTable, importText, importFile, deleteAnnotation, deleteRule, deleteTag, view };
})();

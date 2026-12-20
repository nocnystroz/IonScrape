/*
 * IonScrape — lokalne migawki diagnostyczne HTML (v0.1.39).
 *
 * Zapisywane WYŁĄCZNIE, gdy użytkownik włączy przełącznik w Ustawieniach
 * (domyślnie wyłączony), przy: odrzuceniu strony przez strażnika
 * (logowanie/CAPTCHA/blokada…), błędzie przebiegu albo alercie danych.
 * Treść powstaje w content scripcie (content/htmlSnapshot.js →
 * diagnosticSnapshot: bez skryptów/stylów, bez wartości pól formularzy,
 * bez haseł, przycięta). Nic nie jest wysyłane poza przeglądarkę.
 *
 * Układ w chrome.storage.local (budżet jak historia — bez unlimitedStorage):
 *   ionscrape_settings.diagnostics  -> { snapshots, maxCount, maxBytesPerSnapshot, totalBytes }
 *   ionscrape_snapshots_index       -> Meta[] (najnowsze pierwsze, bez HTML)
 *   ionscrape_snapshot_<id>         -> string (HTML)
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  const SETTINGS_KEY = 'ionscrape_settings';
  const INDEX_KEY = 'ionscrape_snapshots_index';
  const PREFIX = 'ionscrape_snapshot_';
  const DEFAULTS = { snapshots: false, maxCount: 20, maxBytesPerSnapshot: 200 * 1024, totalBytes: 1024 * 1024 };
  const LIMITS = { maxCount: [1, 100], maxBytesPerSnapshot: [16 * 1024, 512 * 1024], totalBytes: [64 * 1024, 2 * 1024 * 1024] };

  function S() {
    return global.IonScrape.Storage;
  }

  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  function utf8Length(s) {
    const str = String(s || '');
    return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(str).length : str.length * 2;
  }

  function clampSettings(raw) {
    const out = { ...DEFAULTS, snapshots: !!(raw && raw.snapshots) };
    for (const [k, [min, max]] of Object.entries(LIMITS)) {
      const n = parseInt(raw && raw[k], 10);
      if (!Number.isNaN(n)) out[k] = Math.min(max, Math.max(min, n));
    }
    return out;
  }

  async function getSettings() {
    const all = await S().get(SETTINGS_KEY, {});
    return clampSettings(all.diagnostics || {});
  }

  async function saveSettings(partial) {
    const all = await S().get(SETTINGS_KEY, {});
    all.diagnostics = clampSettings({ ...(all.diagnostics || {}), ...(partial || {}) });
    await S().set(SETTINGS_KEY, all);
    await prune();
    return all.diagnostics;
  }

  async function list() {
    return S().get(INDEX_KEY, []);
  }

  // snap: { html, url, title, truncated } (z content scriptu),
  // ctx: { reason, category, recipeId, recipeName, taskId }.
  // Zwraca meta albo null (wyłączone / pusto).
  async function save(snap, ctx = {}, { now = Date.now(), force = false } = {}) {
    const settings = await getSettings();
    if (!settings.snapshots && !force) return null;
    if (!snap || !snap.html) return null;
    let html = String(snap.html);
    let truncated = !!snap.truncated;
    if (utf8Length(html) > settings.maxBytesPerSnapshot) {
      // Ostatnia linia obrony (content script już przyciął): ucinamy znakowo.
      let cut = Math.floor(settings.maxBytesPerSnapshot * 0.9);
      html = html.slice(0, cut);
      while (utf8Length(html) > settings.maxBytesPerSnapshot - 64 && cut > 0) {
        cut = Math.floor(cut * 0.9);
        html = html.slice(0, cut);
      }
      html += `\n<!-- ${t('opSnapTruncated')} -->`;
      truncated = true;
    }
    const id = S().genId();
    const meta = {
      id,
      at: now,
      url: String(snap.url || '').slice(0, 1000),
      title: String(snap.title || '').slice(0, 200),
      reason: String(ctx.reason || '').slice(0, 300),
      category: ctx.category || null,
      recipeId: ctx.recipeId || null,
      recipeName: String(ctx.recipeName || '').slice(0, 200),
      taskId: ctx.taskId || null,
      bytes: utf8Length(html),
      truncated,
    };
    const index = await list();
    index.unshift(meta);
    await S().setMany({ [INDEX_KEY]: index, [PREFIX + id]: html });
    await prune();
    const after = await list();
    return after.find((m) => m.id === id) || null;
  }

  async function get(id) {
    const meta = (await list()).find((m) => m.id === id) || null;
    if (!meta) return null;
    return { meta, html: await S().get(PREFIX + id, '') };
  }

  async function remove(id) {
    const index = await list();
    await S().set(INDEX_KEY, index.filter((m) => m.id !== id));
    await S().removeKeys([PREFIX + id]);
  }

  // „Cofnij” usunięcia migawki (Ustawienia, v0.1.46): ten sam wpis i HTML.
  async function restore(snap) {
    const meta = snap && snap.meta;
    if (!meta || !meta.id) return { ok: false, error: 'bad-record' };
    const index = await list();
    if (index.some((m) => m.id === meta.id)) return { ok: false, error: 'exists' };
    let at = index.findIndex((m) => (m.at || 0) < (meta.at || 0));
    if (at < 0) at = index.length;
    index.splice(at, 0, meta);
    await S().setMany({ [INDEX_KEY]: index, [PREFIX + meta.id]: snap.html || '' });
    return { ok: true };
  }

  async function clearAll() {
    const index = await list();
    await S().removeKeys(index.map((m) => PREFIX + m.id));
    await S().set(INDEX_KEY, []);
  }

  // Limit liczby i łącznego rozmiaru — najstarsze wypadają pierwsze.
  async function prune() {
    const settings = await getSettings();
    const index = await list();
    const keep = [];
    const drop = [];
    let total = 0;
    for (const m of index) {
      if (keep.length >= settings.maxCount || total + (m.bytes || 0) > settings.totalBytes) drop.push(m);
      else {
        keep.push(m);
        total += m.bytes || 0;
      }
    }
    if (drop.length) {
      await S().set(INDEX_KEY, keep);
      await S().removeKeys(drop.map((m) => PREFIX + m.id));
    }
    return drop.length;
  }

  async function usage() {
    const index = await list();
    return { count: index.length, bytes: index.reduce((s, m) => s + (m.bytes || 0), 0) };
  }

  global.IonScrape.DiagSnapshots = { DEFAULTS, LIMITS, INDEX_KEY, PREFIX, clampSettings, getSettings, saveSettings, list, save, get, remove, restore, clearAll, prune, usage };
})(typeof window !== 'undefined' ? window : self);

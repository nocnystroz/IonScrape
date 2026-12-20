/*
 * IonScrape — pobieranie obrazów z wyników (kolejka nad chrome.downloads).
 *
 * Zasady:
 *  - w wierszach i w storage trzymamy WYŁĄCZNIE adresy URL i nazwy plików —
 *    nigdy bajtów obrazów (każdy kilobajt zjadałby budżet historii),
 *  - pobieranie idzie przez istniejące uprawnienie `downloads` (bez nowych
 *    uprawnień i bez zgody na domenę obrazów); Chrome nie pozwala przy tym
 *    ustawić nagłówków (np. Referer), więc serwery z ochroną przed
 *    hotlinkowaniem mogą odmówić — taki plik trafia do raportu jako nieudany,
 *  - nic nie jest wysyłane do zewnętrznych usług: jedyne żądania to
 *    pobrania obrazów z adresów znalezionych na stronie,
 *  - deduplikacja po URL (bez #fragmentu), pomijanie data:/blob:/pustych,
 *    limity: liczba plików, rozmiar (jeśli Chrome go zna — wtedy pobieranie
 *    jest anulowane), współbieżność i odstęp między plikami,
 *  - błąd jednego pliku nie przerywa kolejki (raport: pobrane/nieudane).
 *
 * plan() i run() to czysta logika (funkcja pobierająca jest wstrzykiwana) —
 * ten sam moduł działa w panelu i w service workerze.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  // Napisy UI (shared/strings.js; leniwie — moduł bywa ładowany bez niego w testach).
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'svg', 'bmp', 'ico', 'tif', 'tiff', 'jfif'];
  const DEFAULT_PATTERN = '{nr}-{nazwa}.{rozszerzenie}';
  const DEFAULT_FOLDER = 'IonScrape/{przepis}-{data}';
  const LIMITS = {
    maxFiles: [1, 5000, 200],
    maxMb: [0, 500, 20],
    concurrency: [1, 4, 2],
    delayMs: [0, 60000, 300],
    timeoutMs: [1000, 600000, 120000],
  };

  function clampInt(v, [min, max, def]) {
    const n = parseInt(v, 10);
    if (Number.isNaN(n)) return def;
    return Math.min(max, Math.max(min, n));
  }

  function emptyConfig() {
    return {
      auto: false, // pobieraj automatycznie po każdym udanym przebiegu (także w tle)
      fields: [], // kolumny z adresami obrazów; puste = wszystkie pola typu „obraz”
      folder: DEFAULT_FOLDER,
      filenamePattern: DEFAULT_PATTERN,
      maxFiles: LIMITS.maxFiles[2],
      maxMb: LIMITS.maxMb[2],
      concurrency: LIMITS.concurrency[2],
      delayMs: LIMITS.delayMs[2],
      addColumn: true,
    };
  }

  function normalizeConfig(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const s = (v, max, def) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : def);
    return {
      auto: !!r.auto,
      fields: (Array.isArray(r.fields) ? r.fields : [])
        .map((x) => (typeof x === 'string' ? x.slice(0, 100) : ''))
        .filter(Boolean)
        .slice(0, 20),
      folder: s(r.folder, 200, DEFAULT_FOLDER),
      filenamePattern: s(r.filenamePattern, 200, DEFAULT_PATTERN),
      maxFiles: clampInt(r.maxFiles, LIMITS.maxFiles),
      maxMb: clampInt(r.maxMb, LIMITS.maxMb),
      concurrency: clampInt(r.concurrency, LIMITS.concurrency),
      delayMs: clampInt(r.delayMs, LIMITS.delayMs),
      addColumn: r.addColumn !== false,
    };
  }

  // ASCII-slug (polskie znaki → łacińskie), do nazw plików i katalogów.
  function slug(v, max = 60) {
    return (
      String(v == null ? '' : v)
        .replace(/ł/g, 'l')
        .replace(/Ł/g, 'L')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, max)
        .replace(/-+$/, '') || ''
    );
  }

  // Bezpieczny segment ścieżki dla chrome.downloads (względny, bez „..”,
  // bez znaków zarezerwowanych w Windows/macOS).
  function safeSegment(s, max = 80) {
    let out = String(s || '')
      .replace(/[\u0000-\u001f<>:"/\\|?*\u007f]+/g, '-')
      .replace(/^[.\s]+|[.\s]+$/g, '')
      .replace(/\.{2,}/g, '.')
      .slice(0, max)
      .trim();
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(out)) out = '_' + out;
    return out;
  }

  function stamp(now) {
    const d = new Date(now);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
  }

  function buildFolder(pattern, { recipeName = '', now = Date.now() } = {}) {
    const filled = String(pattern || DEFAULT_FOLDER)
      .replace(/\{przepis\}/g, slug(recipeName) || slug(t('cxImgFallbackRecipe')) || 'recipe')
      .replace(/\{data\}/g, stamp(now));
    const segs = filled
      .split(/[\\/]+/)
      .map((x) => safeSegment(x, 80))
      .filter((x) => x && x !== '.' && x !== '..');
    return segs.length ? segs.join('/') : 'IonScrape';
  }

  // Nazwa i rozszerzenie z adresu obrazu.
  function urlParts(url) {
    let pathname = '';
    try {
      pathname = new URL(url).pathname;
    } catch {
      pathname = String(url || '');
    }
    let last = pathname.split('/').filter(Boolean).pop() || '';
    try {
      last = decodeURIComponent(last);
    } catch {
      /* zostaw */
    }
    const m = /^(.*?)(?:\.([A-Za-z0-9]{2,5}))?$/.exec(last);
    const ext = m && m[2] && IMAGE_EXTS.includes(m[2].toLowerCase()) ? m[2].toLowerCase().replace('jpeg', 'jpg') : '';
    return { base: slug(m ? m[1] : last) || slug(t('cxImgFallbackImage')) || 'image', ext: ext || 'jpg' };
  }

  function dedupeKey(url) {
    try {
      const u = new URL(url);
      u.hash = '';
      return u.href;
    } catch {
      return String(url || '');
    }
  }

  // Adresy w komórce: pojedynczy URL albo kilka rozdzielonych białymi znakami.
  function urlsInCell(value) {
    if (value === null || value === undefined || typeof value === 'object') return [];
    return String(value)
      .split(/\s+/)
      .map((x) => x.trim())
      .filter(Boolean);
  }

  function padNumber(n, total) {
    return String(n).padStart(Math.max(3, String(total).length), '0');
  }

  function fillPattern(pattern, { row, rowNumber, totalRows, counter, column, url }) {
    const { base, ext } = urlParts(url);
    let name = String(pattern || DEFAULT_PATTERN)
      .replace(/\{nr\}/g, padNumber(rowNumber, totalRows))
      .replace(/\{lp\}/g, padNumber(counter, totalRows))
      .replace(/\{kolumna\}/g, slug(column) || slug(t('cxImgFallbackImage')) || 'image')
      .replace(/\{nazwa\}/g, base)
      .replace(/\{(?:rozszerzenie|ext)\}/g, ext)
      .replace(/\{slug:([^{}]{1,100})\}/g, (m, f) => {
        const v = row && Object.prototype.hasOwnProperty.call(row, f) ? row[f] : '';
        return slug(v, 50) || slug(t('cxImgFallbackNoName')) || 'no-name';
      });
    name = name.replace(/[\\/]+/g, '-');
    name = safeSegment(name, 120) || `${padNumber(counter, totalRows)}.${ext}`;
    if (!/\.[A-Za-z0-9]{2,5}$/.test(name)) name += '.' + ext;
    return name;
  }

  // Kolumny z obrazami: z konfiguracji albo wszystkie pola typu „obraz”
  // (oraz pola z atrybutem src/image).
  function imageColumns(recipe, cfg) {
    const c = normalizeConfig(cfg || (recipe && recipe.images));
    if (c.fields.length) return c.fields;
    const all = [...((recipe && recipe.fields) || []), ...((recipe && recipe.detail && recipe.detail.fields) || [])];
    return all.filter((f) => f && f.name && (f.type === 'image' || f.attribute === 'image' || f.attribute === 'src')).map((f) => f.name);
  }

  // Plan pobrań. Zwraca { folder, items, skipped, refs, duplicates }.
  //   items:  [{ url, filename (ścieżka względna), rowIndex, column }]
  //   refs:   [{ rowIndex, column, url, filename }] — także dla duplikatów
  //   skipped:[{ url, rowIndex, column, reason }]
  function plan(rows, cfg, { recipeName = '', now = Date.now(), columns = null } = {}) {
    const c = normalizeConfig(cfg);
    const cols = columns && columns.length ? columns : c.fields;
    const folder = buildFolder(c.folder, { recipeName, now });
    const items = [];
    const skipped = [];
    const refs = [];
    const byKey = new Map();
    const usedNames = new Set();
    let duplicates = 0;
    const list = rows || [];
    list.forEach((row, rowIndex) => {
      for (const column of cols) {
        const cell = row ? row[column] : '';
        const urls = urlsInCell(cell);
        for (const url of urls) {
          if (/^data:/i.test(url)) {
            skipped.push({ url: url.slice(0, 40) + '…', rowIndex, column, reason: t('cxImgDataUri') });
            continue;
          }
          if (!/^https?:\/\//i.test(url)) {
            skipped.push({ url, rowIndex, column, reason: t('cxImgUnsupported') });
            continue;
          }
          const key = dedupeKey(url);
          if (byKey.has(key)) {
            duplicates++;
            refs.push({ rowIndex, column, url, filename: byKey.get(key) });
            continue;
          }
          if (items.length >= c.maxFiles) {
            skipped.push({ url, rowIndex, column, reason: t('cxImgFileLimit', c.maxFiles) });
            continue;
          }
          let name = fillPattern(c.filenamePattern, { row, rowNumber: rowIndex + 1, totalRows: list.length, counter: items.length + 1, column, url });
          if (usedNames.has(name.toLowerCase())) {
            const dot = name.lastIndexOf('.');
            const stem = name.slice(0, dot);
            const ext = name.slice(dot);
            let n = 2;
            while (usedNames.has(`${stem}-${n}${ext}`.toLowerCase())) n++;
            name = `${stem}-${n}${ext}`;
          }
          usedNames.add(name.toLowerCase());
          const filename = `${folder}/${name}`;
          byKey.set(key, filename);
          items.push({ url, filename, rowIndex, column });
          refs.push({ rowIndex, column, url, filename });
        }
      }
    });
    return { folder, items, skipped, refs, duplicates };
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  // Wykonuje plan. download(url, filename) → Promise<{ ok, error?, bytes? }>.
  // Zwraca { ok: [...], failed: [...], skipped, stopped }.
  async function run(p, { download, concurrency = 2, delayMs = 300, shouldStop = null, onProgress = null, wait = sleep } = {}) {
    const items = (p && p.items) || [];
    const okList = [];
    const failed = [];
    let next = 0;
    let stopped = false;
    const workers = Math.min(Math.max(1, concurrency | 0), 4, Math.max(1, items.length));
    async function worker() {
      for (;;) {
        if (shouldStop && shouldStop()) {
          stopped = true;
          return;
        }
        const i = next++;
        if (i >= items.length) return;
        const it = items[i];
        let res;
        try {
          res = await download(it.url, it.filename);
        } catch (err) {
          res = { ok: false, error: String((err && err.message) || err) };
        }
        if (res && res.ok) okList.push({ ...it, bytes: res.bytes || null });
        else failed.push({ ...it, error: (res && res.error) || t('cxImgUnknownErr') });
        if (onProgress) onProgress({ done: okList.length + failed.length, total: items.length, ok: okList.length, failed: failed.length });
        if (delayMs > 0 && next < items.length) await wait(delayMs);
      }
    }
    await Promise.all(Array.from({ length: workers }, worker));
    return { ok: okList, failed, skipped: (p && p.skipped) || [], duplicates: (p && p.duplicates) || 0, stopped };
  }

  // Funkcja pobierająca nad chrome.downloads: start pobrania, potem
  // obserwacja onChanged do stanu complete/interrupted (z limitem czasu).
  // Rozmiar: jeśli Chrome zna totalBytes/fileSize i przekracza limit —
  // pobranie jest anulowane i zgłaszane jako nieudane.
  function chromeDownloader(chromeApi, { maxBytes = 0, timeoutMs = LIMITS.timeoutMs[2] } = {}) {
    const dl = chromeApi && chromeApi.downloads;
    return (url, filename) =>
      new Promise((resolve) => {
        if (!dl || typeof dl.download !== 'function') return resolve({ ok: false, error: t('cxImgNoApi') });
        let id = null;
        let done = false;
        const early = [];
        const finish = (res) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          if (dl.onChanged && dl.onChanged.removeListener) dl.onChanged.removeListener(onChanged);
          resolve(res);
        };
        const handle = (delta) => {
          const total = (delta.totalBytes && delta.totalBytes.current) || (delta.fileSize && delta.fileSize.current) || 0;
          if (maxBytes > 0 && total > maxBytes) {
            try {
              if (dl.cancel) dl.cancel(id, () => void (chromeApi.runtime && chromeApi.runtime.lastError));
            } catch {
              /* ignoruj */
            }
            return finish({ ok: false, error: t('cxImgTooLarge', Math.round(total / 1024)) });
          }
          const st = delta.state && delta.state.current;
          if (st === 'complete') finish({ ok: true, bytes: total || null });
          else if (st === 'interrupted') finish({ ok: false, error: (delta.error && delta.error.current) || t('cxImgInterrupted') });
        };
        const onChanged = (delta) => {
          if (!delta) return;
          if (id === null) early.push(delta);
          else if (delta.id === id) handle(delta);
        };
        if (dl.onChanged && dl.onChanged.addListener) dl.onChanged.addListener(onChanged);
        const timer = setTimeout(() => finish({ ok: true, pending: true }), timeoutMs);
        try {
          dl.download({ url, filename, conflictAction: 'uniquify', saveAs: false }, (downloadId) => {
            const err = chromeApi.runtime && chromeApi.runtime.lastError;
            if (err || downloadId === undefined || downloadId === null) {
              return finish({ ok: false, error: (err && err.message) || t('cxImgRejected') });
            }
            id = downloadId;
            for (const d of early.splice(0)) if (d.id === id) handle(d);
            if (!dl.onChanged) finish({ ok: true, pending: true });
          });
        } catch (err) {
          finish({ ok: false, error: String((err && err.message) || err) });
        }
      });
  }

  // Kopie wierszy z kolumną „<kolumna> (plik)” = ścieżka lokalna pobranego
  // pliku (tylko dla pobranych; duplikaty wskazują na ten sam plik).
  function withFileColumns(rows, p, result) {
    const okNames = new Set(((result && result.ok) || []).map((x) => x.filename));
    const out = (rows || []).map((r) => ({ ...r }));
    const cells = new Map(); // "wiersz|kolumna" -> [nazwy]
    for (const ref of (p && p.refs) || []) {
      const key = `${ref.rowIndex}|${ref.column}`;
      if (!cells.has(key)) cells.set(key, []);
      const list = cells.get(key);
      if (okNames.has(ref.filename) && !list.includes(ref.filename)) list.push(ref.filename);
    }
    for (const [key, list] of cells) {
      const sep = key.indexOf('|');
      const row = out[parseInt(key.slice(0, sep), 10)];
      if (row) row[t('cxImgFileColumn', key.slice(sep + 1))] = list.join(' ');
    }
    return out;
  }

  function summarize(result) {
    if (!result) return '';
    const parts = [t('cxImgSumOk', result.ok.length), t('cxImgSumFailed', result.failed.length)];
    if (result.skipped && result.skipped.length) parts.push(t('cxImgSumSkipped', result.skipped.length));
    if (result.duplicates) parts.push(t('cxImgSumDup', result.duplicates));
    return t('cxImgSummary', parts.join(', '));
  }

  global.IonScrape.ImageDownload = {
    IMAGE_EXTS,
    DEFAULT_PATTERN,
    DEFAULT_FOLDER,
    // Przyrostek kolumny z lokalną ścieżką („ (plik)”) — w języku UI.
    get FILE_COLUMN_SUFFIX() {
      return t('cxImgFileColumn', '');
    },
    LIMITS,
    emptyConfig,
    normalizeConfig,
    slug,
    safeSegment,
    buildFolder,
    urlParts,
    dedupeKey,
    fillPattern,
    imageColumns,
    plan,
    run,
    chromeDownloader,
    withFileColumns,
    summarize,
  };
})(typeof window !== 'undefined' ? window : self);

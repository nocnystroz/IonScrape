/*
 * IonScrape — krok 5: „🖼️ Pobieranie obrazów z wyników”.
 *
 * Kolejka pobrań przez chrome.downloads (shared/imageDownload.js — ta sama
 * logika co automatyczne pobieranie w service workerze). Ustawienia żyją
 * w przepisie (recipe.images), więc po zapisaniu przepisu opcja „pobieraj
 * automatycznie” działa też w tle i z harmonogramu. W wierszach zostają
 * tylko adresy i — opcjonalnie — lokalne nazwy plików (kolumna „… (plik)”).
 */
(function () {
  const P = window.IonPopup;
  const { state, els } = P;
  const ID = IonScrape.ImageDownload;
  const t = (k, ...a) => IonScrape.t(k, ...a);

  let running = false;

  function cfg() {
    state.recipe.images = ID.normalizeConfig(state.recipe.images);
    return state.recipe.images;
  }

  // Kandydaci na kolumny z obrazami: pola typu „obraz”, atrybut src/image,
  // a także kolumny wyników, których wartości wyglądają na adresy obrazów.
  function candidateColumns() {
    const recipe = state.recipe;
    const fromRecipe = ID.imageColumns(recipe, { fields: [] });
    const rows = (state.job && state.job.rows) || [];
    const fromRows = IonScrape.Export.collectColumns(rows.slice(0, 50)).filter(
      (c) => !c.startsWith('__') && rows.slice(0, 50).some((r) => /^https?:\/\/\S+\.(?:jpe?g|png|gif|webp|avif|svg)(?:[?#]\S*)?$/i.test(String(r[c] || '')))
    );
    return [...new Set([...fromRecipe, ...fromRows])];
  }

  P.renderImagesCard = function renderImagesCard() {
    if (!els.imagesDetails) return;
    const hasRows = !!(state.job && state.job.rows && state.job.rows.length);
    const c = cfg();
    const cols = candidateColumns();
    els.imagesDetails.style.display = hasRows || cols.length || c.auto ? '' : 'none';
    const selected = c.fields.length ? c.fields : cols;
    els.imagesColumns.innerHTML = cols.length
      ? cols
          .map(
            (col) =>
              `<label><input type="checkbox" class="images-col" value="${P.escapeAttr(col)}"${selected.includes(col) ? ' checked' : ''} /> ${P.escapeHtml(col)}</label>`
          )
          .join('')
      : `<span class="ion-muted">${P.escapeHtml(t('imgNoColumns'))}</span>`;
    for (const cb of els.imagesColumns.querySelectorAll('.images-col')) cb.addEventListener('change', readForm);
    els.imagesFolder.value = c.folder;
    els.imagesPattern.value = c.filenamePattern;
    els.imagesMaxFiles.value = c.maxFiles;
    els.imagesMaxMb.value = c.maxMb;
    els.imagesConcurrency.value = c.concurrency;
    els.imagesDelay.value = c.delayMs;
    els.imagesAddColumn.checked = c.addColumn;
    els.imagesAuto.checked = c.auto;
    els.btnImagesDownload.disabled = running || !hasRows;
  };

  function readForm() {
    const checked = [...els.imagesColumns.querySelectorAll('.images-col')].filter((cb) => cb.checked).map((cb) => cb.value);
    const all = [...els.imagesColumns.querySelectorAll('.images-col')].map((cb) => cb.value);
    state.recipe.images = ID.normalizeConfig({
      auto: els.imagesAuto.checked,
      // Wszystkie zaznaczone = „wszystkie pola z obrazami” (puste — dopasuje się do zmian pól).
      fields: checked.length === all.length ? [] : checked,
      folder: els.imagesFolder.value,
      filenamePattern: els.imagesPattern.value,
      maxFiles: els.imagesMaxFiles.value,
      maxMb: els.imagesMaxMb.value,
      concurrency: els.imagesConcurrency.value,
      delayMs: els.imagesDelay.value,
      addColumn: els.imagesAddColumn.checked,
    });
    P.saveDraft();
  }

  P.onDownloadImages = async function onDownloadImages() {
    if (running) return null;
    const rows = (state.job && state.job.rows) || [];
    if (!rows.length) {
      els.imagesStatus.textContent = t('imgNoRows');
      return null;
    }
    readForm();
    const c = cfg();
    const columns = c.fields.length ? c.fields : candidateColumns();
    const plan = ID.plan(rows, c, { recipeName: state.recipe.name || state.hostname, columns });
    if (!plan.items.length) {
      els.imagesStatus.textContent = t('imgStatusNothing');
      return { plan, result: null };
    }
    running = true;
    els.btnImagesDownload.disabled = true;
    els.imagesStatus.textContent = t('imgStatusRunning', 0, plan.items.length, 0);
    let result;
    try {
      result = await ID.run(plan, {
        download: ID.chromeDownloader(chrome, { maxBytes: c.maxMb * 1024 * 1024 }),
        concurrency: c.concurrency,
        delayMs: c.delayMs,
        onProgress: (p) => {
          els.imagesStatus.textContent = t('imgStatusRunning', p.done, p.total, p.failed);
        },
      });
    } finally {
      running = false;
      els.btnImagesDownload.disabled = false;
    }
    if (P.noteAction) P.noteAction(!result.failed.length);
    // Kolumna z lokalną nazwą pliku trafia TYLKO do eksportu z panelu
    // (kopie wierszy) — wiersze zadania w storage zostają bez zmian.
    state.job.rowsWithFiles = c.addColumn ? ID.withFileColumns(rows, plan, result) : null;
    const problems = [...result.failed.map((f) => `${f.url} — ${f.error}`), ...result.skipped.map((s) => `${s.url} — ${s.reason}`)];
    els.imagesStatus.innerHTML = `${P.escapeHtml(t('imgStatusDone', ID.summarize(result), plan.folder))}${
      problems.length
        ? `<details><summary>${P.escapeHtml(t('imgFailedTitle', problems.length))}</summary><ul>${problems
            .slice(0, 100)
            .map((x) => `<li class="ion-wrap-anywhere">${P.escapeHtml(x)}</li>`)
            .join('')}</ul></details>`
        : ''
    }`;
    return { plan, result };
  };

  P.bindImagesEvents = function bindImagesEvents() {
    if (!els.imagesDetails) return;
    for (const el of [els.imagesFolder, els.imagesPattern, els.imagesMaxFiles, els.imagesMaxMb, els.imagesConcurrency, els.imagesDelay]) {
      el.addEventListener('change', readForm);
    }
    els.imagesAddColumn.addEventListener('change', readForm);
    els.imagesAuto.addEventListener('change', readForm);
    els.btnImagesDownload.addEventListener('click', P.onDownloadImages);
  };
})();

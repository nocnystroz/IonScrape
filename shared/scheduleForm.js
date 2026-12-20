/*
 * IonScrape — wspólny formularz "harmonogram + tryb diff" dla przepisu,
 * używany w panelu (przy zapisie przepisu) i na stronie ustawień (edycja
 * zapisanego przepisu). Czyste DOM, bez zależności od panelu.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  function dateLocale() {
    const IS = global.IonScrape;
    return IS && IS.uiLang && IS.uiLang() === 'en' ? 'en-US' : 'pl-PL';
  }

  function esc(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function markup() {
    const min = global.IonScrape.Schedule.MIN_INTERVAL_MINUTES;
    return `
      <div class="ion-schedule-form">
        <label><input type="checkbox" class="sf-enabled" /> ${esc(t('opSfEnabled'))}</label>
        <div class="ion-field-row sf-schedule-row">
          <label>${esc(t('opSfEvery'))} <input type="number" class="sf-every" min="1" max="999" value="1" style="width:56px;" /></label>
          <select class="sf-unit" aria-label="${esc(t('sfUnitAria'))}">
            <option value="minutes">${esc(t('opSfUnitMinutes'))}</option>
            <option value="hours">${esc(t('opSfUnitHours'))}</option>
            <option value="days">${esc(t('opSfUnitDays'))}</option>
          </select>
          <label title="${esc(t('opSfWindowTitle'))}">
            ${esc(t('opSfWindow'))} <input type="time" class="sf-window-start" /> – <input type="time" class="sf-window-end" />
          </label>
        </div>
        <div class="ion-muted sf-hint">${esc(t('opSfHint', min))}</div>
        <label title="${esc(t('opSfDiffTitle'))}"><input type="checkbox" class="sf-diff-enabled" /> ${esc(t('opSfDiffEnabled'))}</label>
        <div class="ion-field-row sf-diff-row">
          <label>${esc(t('opSfDiffKeys'))} <input type="text" class="sf-diff-keys" placeholder="${esc(t('opSfDiffKeysPh'))}" style="width:140px;" /></label>
        </div>
        <div class="ion-muted sf-status"></div>
      </div>`;
  }

  function fill(root, recipe) {
    const s = global.IonScrape.Schedule.normalize(recipe && recipe.schedule);
    const diff = (recipe && recipe.diff) || { enabled: false, keyFields: [] };
    root.querySelector('.sf-enabled').checked = s.enabled;
    root.querySelector('.sf-every').value = s.every;
    root.querySelector('.sf-unit').value = s.unit;
    root.querySelector('.sf-window-start').value = s.windowStart;
    root.querySelector('.sf-window-end').value = s.windowEnd;
    root.querySelector('.sf-diff-enabled').checked = !!diff.enabled;
    root.querySelector('.sf-diff-keys').value = (diff.keyFields || []).join(', ');
    const status = root.querySelector('.sf-status');
    const parts = [global.IonScrape.Schedule.describe(s)];
    if (s.enabled && s.nextRunAt) parts.push(t('opSfNext', new Date(s.nextRunAt).toLocaleString(dateLocale())));
    if (s.lastRunAt) parts.push(t('opSfLast', new Date(s.lastRunAt).toLocaleString(dateLocale())) + (s.lastResult ? ` (${esc(s.lastResult)})` : ''));
    status.textContent = parts.join(' · ');
    sync(root);
  }

  function sync(root) {
    root.querySelector('.sf-schedule-row').style.display = root.querySelector('.sf-enabled').checked ? '' : 'none';
    root.querySelector('.sf-diff-row').style.display = root.querySelector('.sf-diff-enabled').checked ? '' : 'none';
  }

  // Zwraca { schedule, diff } z formularza. Zmiana parametrów harmonogramu
  // kasuje nextRunAt (scheduler wyliczy nowy termin), zachowując lastRunAt.
  function read(root, previous) {
    const prev = global.IonScrape.Schedule.normalize(previous && previous.schedule);
    const schedule = global.IonScrape.Schedule.normalize({
      ...prev,
      enabled: root.querySelector('.sf-enabled').checked,
      every: root.querySelector('.sf-every').value,
      unit: root.querySelector('.sf-unit').value,
      windowStart: root.querySelector('.sf-window-start').value,
      windowEnd: root.querySelector('.sf-window-end').value,
    });
    const changed = ['enabled', 'every', 'unit', 'windowStart', 'windowEnd'].some((k) => schedule[k] !== prev[k]);
    if (changed) schedule.nextRunAt = null;
    const keyFields = root
      .querySelector('.sf-diff-keys')
      .value.split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return { schedule, diff: { enabled: root.querySelector('.sf-diff-enabled').checked, keyFields } };
  }

  function mount(container, recipe) {
    container.innerHTML = markup();
    const root = container.querySelector('.ion-schedule-form');
    root.querySelector('.sf-enabled').addEventListener('change', () => sync(root));
    root.querySelector('.sf-diff-enabled').addEventListener('change', () => sync(root));
    fill(root, recipe);
    return root;
  }

  // Walidacja inline (v0.1.46, IonLayout.Validate): „co ile” — liczba
  // całkowita ≥ 1, a w minutach ≥ MIN_INTERVAL_MINUTES (krótszy odstęp
  // harmonogram i tak wydłuża do minimum — teraz mówimy to przy polu).
  function validationFields() {
    return [
      [
        '.sf-every',
        (input) => {
          const form = input.closest('.ion-schedule-form');
          const unitSel = form && form.querySelector('.sf-unit');
          const enabled = form && form.querySelector('.sf-enabled');
          if (enabled && !enabled.checked) return { optional: true };
          if (unitSel && unitSel.value === 'minutes') return { min: global.IonScrape.Schedule.MIN_INTERVAL_MINUTES, unit: t('opUnitMin') };
          return { min: 1 };
        },
      ],
    ];
  }

  global.IonScrape.ScheduleForm = { markup, fill, read, mount, validationFields };
})(typeof window !== 'undefined' ? window : self);

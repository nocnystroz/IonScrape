/*
 * IonScrape — harmonogram uruchomień zapisanego przepisu (chrome.alarms).
 *
 * Kształt (recipe.schedule):
 *   { enabled, every, unit: 'minutes'|'hours'|'days',
 *     windowStart: 'HH:MM'|'', windowEnd: 'HH:MM'|'',   // okno w czasie lokalnym
 *     lastRunAt, nextRunAt }
 *
 * Okno czasowe jest opcjonalne; okno "przez północ" (np. 22:00–06:00) jest
 * obsługiwane. Minimalny odstęp to MIN_INTERVAL_MINUTES — z szacunku dla
 * scrapowanych stron (i dlatego, że MV3 i tak nie gwarantuje alarmów
 * częstszych niż co 30 s).
 *
 * Czysta logika — rejestrację alarmów robi background/scheduler.js.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  const MIN_INTERVAL_MINUTES = 5;
  const UNITS = { minutes: 60 * 1000, hours: 60 * 60 * 1000, days: 24 * 60 * 60 * 1000 };
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);
  // Etykiety jednostek — getter tłumaczy w chwili odczytu (API UNIT_LABELS[unit] bez zmian).
  const UNIT_KEYS = { minutes: 'opUnitMin', hours: 'opUnitHours', days: 'opUnitDays' };
  const UNIT_LABELS = {};
  for (const [unit, key] of Object.entries(UNIT_KEYS)) Object.defineProperty(UNIT_LABELS, unit, { enumerable: true, get: () => t(key) });
  const ALARM_PREFIX = 'ionscrape-schedule:';
  const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

  function normalize(s) {
    const src = s || {};
    const every = Math.max(1, parseInt(src.every, 10) || 1);
    const unit = UNITS[src.unit] ? src.unit : 'hours';
    return {
      enabled: !!src.enabled,
      every,
      unit,
      windowStart: TIME_RE.test(src.windowStart || '') ? src.windowStart : '',
      windowEnd: TIME_RE.test(src.windowEnd || '') ? src.windowEnd : '',
      lastRunAt: src.lastRunAt || null,
      nextRunAt: src.nextRunAt || null,
      lastResult: src.lastResult || '',
    };
  }

  function intervalMs(s) {
    const n = normalize(s);
    return Math.max(MIN_INTERVAL_MINUTES * UNITS.minutes, n.every * UNITS[n.unit]);
  }

  function minutesOf(hhmm) {
    const m = TIME_RE.exec(hhmm || '');
    return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : null;
  }

  function hasWindow(s) {
    const n = normalize(s);
    return n.windowStart !== '' && n.windowEnd !== '' && n.windowStart !== n.windowEnd;
  }

  function isInWindow(s, ts) {
    if (!hasWindow(s)) return true;
    const n = normalize(s);
    const d = new Date(ts);
    const t = d.getHours() * 60 + d.getMinutes();
    const start = minutesOf(n.windowStart);
    const end = minutesOf(n.windowEnd);
    return start < end ? t >= start && t < end : t >= start || t < end;
  }

  // Najbliższy moment >= ts, który leży w oknie.
  function nextWindowStart(s, ts) {
    if (isInWindow(s, ts)) return ts;
    const n = normalize(s);
    const start = minutesOf(n.windowStart);
    const d = new Date(ts);
    const today = new Date(d.getFullYear(), d.getMonth(), d.getDate(), Math.floor(start / 60), start % 60, 0, 0).getTime();
    if (today > ts) return today;
    const t = new Date(today);
    t.setDate(t.getDate() + 1);
    return t.getTime();
  }

  // Następne uruchomienie: odstęp liczony od ostatniego uruchomienia (albo
  // od teraz, gdy przepis jeszcze nie był uruchamiany), nigdy w przeszłości,
  // przesunięte na początek okna, jeśli wypada poza nim.
  function computeNextRun(s, now = Date.now()) {
    const n = normalize(s);
    if (!n.enabled) return null;
    const base = n.lastRunAt ? n.lastRunAt + intervalMs(n) : now + intervalMs(n);
    const candidate = Math.max(base, now + 1000);
    return nextWindowStart(n, candidate);
  }

  function describe(s) {
    const n = normalize(s);
    if (!n.enabled) return t('opSchedOff');
    let text = t('opSchedEvery', n.every, UNIT_LABELS[n.unit]);
    if (intervalMs(n) > n.every * UNITS[n.unit]) text += ` (${t('opSchedMinInterval', MIN_INTERVAL_MINUTES)})`;
    if (hasWindow(n)) text += ', ' + t('opSchedWindow', n.windowStart, n.windowEnd);
    return text;
  }

  function alarmName(recipeId) {
    return ALARM_PREFIX + recipeId;
  }

  function recipeIdFromAlarm(name) {
    return typeof name === 'string' && name.startsWith(ALARM_PREFIX) ? name.slice(ALARM_PREFIX.length) : null;
  }

  global.IonScrape.Schedule = {
    MIN_INTERVAL_MINUTES,
    UNITS,
    UNIT_LABELS,
    ALARM_PREFIX,
    normalize,
    intervalMs,
    hasWindow,
    isInWindow,
    nextWindowStart,
    computeNextRun,
    describe,
    alarmName,
    recipeIdFromAlarm,
  };
})(typeof window !== 'undefined' ? window : self);

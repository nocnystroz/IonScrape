/**
 * IonScrape → Google Sheets: odbiorca webhooka `ionscrape-webhook/1`
 * (Google Apps Script, aplikacja internetowa). Wersja: IonScrape 0.1.47.
 *
 * PL — jak użyć (szczegóły: README → „Google Sheets”):
 *  1. Arkusz Google → Rozszerzenia → Apps Script → wklej ten plik, zmień SECRET.
 *  2. Wdróż → Nowe wdrożenie → Aplikacja internetowa: „Wykonuj jako: ja”,
 *     „Kto ma dostęp: każdy” → skopiuj adres …/exec.
 *  3. IonScrape → krok 5 → 🪝 Webhook: adres `…/exec?key=SECRET`, zapisz,
 *     zgoda Chrome na script.google.com, „📡 Wyślij testowy ping”.
 * EN — how to use: Sheet → Extensions → Apps Script → paste, change SECRET;
 *  Deploy → Web app (execute as me, access: anyone) → copy …/exec; in
 *  IonScrape set the webhook URL to `…/exec?key=SECRET`.
 *
 * Uwaga / Note: Apps Script odpowiada na POST przekierowaniem 302, a IonScrape
 * celowo nie podąża za przekierowaniami (`redirect: 'manual'`) — historia
 * pokaże „przekierowanie”, choć wiersze są już w arkuszu. Bez ponowień, więc
 * bez duplikatów. / Apps Script answers POST with a 302; IonScrape does not
 * follow redirects, so the history shows “redirect” although the rows are in
 * the sheet (no retries, hence no duplicates).
 *
 * Apps Script nie widzi własnych nagłówków żądania — dlatego sekret w `?key=`.
 * Wiersze dopisywane jednym setValues (szybko; webhook ma timeout 15 s).
 */
const SECRET = 'zmien-mnie-na-dlugi-losowy-ciag';
const SHEET_NAME = 'IonScrape';
const META = ['__przebieg', '__paczka']; // kiedy zakończono przebieg, id paczki

function doGet() {
  return json({ ok: true, service: 'ionscrape-sheets' });
}

function doPost(e) {
  if (!e || !e.parameter || e.parameter.key !== SECRET) return json({ ok: false, error: 'bad-key' });
  let body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return json({ ok: false, error: 'bad-json' });
  }
  if (!body || body.schema !== 'ionscrape-webhook/1') return json({ ok: false, error: 'bad-schema' });
  if (body.test) return json({ ok: true, test: true }); // „📡 testowy ping” — nic nie dopisujemy

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(SHEET_NAME) || ss.insertSheet(SHEET_NAME);
    let header = sheet.getLastRow() > 0 ? sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String) : [];
    const wanted = (body.columns || []).concat(META);
    const missing = wanted.filter((c) => header.indexOf(c) < 0);
    if (missing.length) {
      header = header.concat(missing);
      sheet.getRange(1, 1, 1, header.length).setValues([header]);
    }
    const run = body.run || {};
    const batch = body.batch || {};
    const rows = (body.rows || []).map((r) =>
      header.map((c) => {
        if (c === '__przebieg') return run.finishedAt || '';
        if (c === '__paczka') return `${batch.id || ''}#${batch.index || ''}`;
        const v = r[c];
        if (v === null || v === undefined) return '';
        return typeof v === 'object' ? JSON.stringify(v) : v;
      })
    );
    if (rows.length) sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, header.length).setValues(rows);
    return json({ ok: true, rows: rows.length });
  } finally {
    lock.releaseLock();
  }
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

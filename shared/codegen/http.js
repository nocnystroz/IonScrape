/*
 * IonScrape — generator skryptów: endpoint JSON bez przeglądarki
 * (Node.js fetch, curl) oraz „Kopiuj jako fetch / curl / Python requests”
 * dla odpowiedzi z panelu podsłuchu JSON.
 *
 * Wtyczka NIE zna nagłówków autoryzacyjnych ani ciasteczek (podsłuch ich
 * nie odczytuje) — wygenerowany kod ich nie zawiera, a komentarz mówi,
 * gdzie użytkownik ma SAM wstawić własne dane uwierzytelniające (najlepiej
 * ze zmiennej środowiskowej, nie wpisane w plik).
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  const CG = (global.IonScrape.Codegen = global.IonScrape.Codegen || {});
  // Napisy (shared/strings.js) — leniwie. Komunikaty CZASU DZIAŁANIA skryptu
  // idą przez ionMsg i tabelę ION_MSG (codegen.js), nie przez t().
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);
  // Tekst wielowierszowy (\n w napisie) → linie komentarza z prefiksem.
  const commentLines = (text, prefix) => String(text).split('\n').map((l) => `${prefix} ${l}`);

  /* eslint-disable no-undef */

  // Nagłówki żądania: tylko Accept. Uwierzytelnienie — ze zmiennych środowiskowych.
  function ionRequestHeaders() {
    const headers = { Accept: 'application/json' };
    // DANE UWIERZYTELNIAJĄCE wstaw SAM — wtyczka ich nie zna i nie zapisuje. Np.:
    //   API_AUTH_HEADER="Authorization: Bearer …" node skrypt.mjs
    const h = process.env.API_AUTH_HEADER;
    if (h && h.includes(':')) headers[h.slice(0, h.indexOf(':')).trim()] = h.slice(h.indexOf(':') + 1).trim();
    return headers;
  }

  async function ionMainFetch() {
    const ep = CONFIG.endpoint;
    const state = { rows: [], seen: new Set() };
    const visited = new Set();
    let cursor = null;
    const maxPages = ep.paging.mode === 'none' ? 1 : ep.paging.maxPages;
    for (let i = 0; i < maxPages; i++) {
      const url = ionEndpointUrl(ep, i, cursor);
      if (visited.has(url)) break;
      visited.add(url);
      if (i > 0) await ionSleep(ep.paging.delayMs);
      const res = await fetch(url, { headers: ionRequestHeaders(), redirect: 'follow', signal: AbortSignal.timeout(30000) });
      if ([401, 403, 429].includes(res.status)) {
        console.error(ionMsg('httpAuthStop', res.status));
        break;
      }
      if (!res.ok) {
        console.error(ionMsg('httpEnd', res.status));
        break;
      }
      const json = await res.json();
      const records = ionRecords(json, ep.recordsPath);
      let added = 0;
      for (const rec of records) {
        const raw = Object.fromEntries(CONFIG.fields.map((f) => [f.name, ionRecordValue(rec, f.path)]));
        const row = ionNormalizeRow(raw, CONFIG, { pageUrl: url, sourceUrl: CONFIG.startUrl, pageNumber: i + 1, rowNumber: state.rows.length + 1, now: Date.now() });
        if (CONFIG.dedupe.enabled) {
          const key = ionRowKey(row, CONFIG.dedupe.keyFields);
          if (state.seen.has(key)) continue;
          state.seen.add(key);
        }
        state.rows.push(row);
        added++;
      }
      console.log(ionMsg('requestDone', i + 1, records.length, added));
      if (!records.length || (i > 0 && CONFIG.dedupe.enabled && added === 0)) break;
      if (ep.paging.mode === 'cursor') {
        cursor = ionGetPath(json, ep.paging.cursorPath);
        if (cursor === undefined || cursor === null || cursor === '') break;
      }
    }
    const columns = ionColumns(state.rows);
    await writeFile(CONFIG.output.csv, ionToCsv(state.rows, columns), 'utf8');
    await writeFile(CONFIG.output.json, JSON.stringify(state.rows, null, 2), 'utf8');
    console.log(ionMsg('saved', state.rows.length, CONFIG.output.csv, CONFIG.output.json));
  }

  /* eslint-enable no-undef */

  // Komunikaty (ION_MSG) skryptu fetch (Node).
  const MSG_NAMES = ['httpAuthStop', 'httpEnd', 'requestDone', 'saved'];

  function fetchNode(plan, ctx) {
    const R = CG.JsRuntime;
    return [
      '#!/usr/bin/env node',
      CG.comment(ctx.header, '//'),
      '//',
      `// ${t('genRunNodeNoBrowser')}`,
      `//   node ${CG.filenameFor({ name: plan.name }, 'fetch-node')}`,
      ...commentLines(t('genFetchSessionNote'), '//'),
      '',
      "import { writeFile } from 'node:fs/promises';",
      '',
      `// -------- ${t('genSecConfig')} --------`,
      `const CONFIG = ${CG.jsLiteral(plan.config)};`,
      '',
      `// -------- ${t('genSecMessages')} --------`,
      `const ION_MSG = ${CG.jsLiteral(CG.runtimeMessages(MSG_NAMES, 'js'))};`,
      '',
      CG.ionMsg.toString(),
      '',
      `// -------- ${t('genSecHelpers')} --------`,
      ...[...R.helpers, ...R.endpointHelpers].map((f) => f.toString() + '\n'),
      `// -------- ${t('genSecRun')} --------`,
      ionRequestHeaders.toString(),
      '',
      ionMainFetch.toString(),
      '',
      'ionMainFetch().catch((err) => {',
      '  console.error(err);',
      '  process.exitCode = 1;',
      '});',
      '',
    ].join('\n');
  }

  function int(v, def) {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? n : def;
  }

  function curlScript(plan, ctx) {
    const ep = plan.config.endpoint || { url: '', paging: { mode: 'none', from: 1, step: 1, maxPages: 1, delayMs: 1000 } };
    const pg = ep.paging;
    const delayS = Math.max(0.5, int(pg.delayMs, 1000) / 1000);
    return [
      '#!/usr/bin/env bash',
      CG.comment(ctx.header, '#'),
      '#',
      ...commentLines(t('genCurlIntro'), '#'),
      `# ${t('genCurlAuth')}`,
      "#   export API_AUTH_HEADER='Authorization: Bearer …'",
      '',
      'set -euo pipefail',
      '',
      `URL_TEMPLATE=${CG.shQuote(ep.url)}`,
      `MODE=${CG.shQuote(pg.mode)}`,
      `FROM=${int(pg.from, 1)}`,
      `STEP=${int(pg.step, 1)}`,
      `MAX_PAGES=${pg.mode === 'none' ? 1 : int(pg.maxPages, 1)}`,
      `DELAY_S=${delayS}`,
      '',
      'if [ "$MODE" = "cursor" ]; then',
      `  echo ${CG.shQuote(t('genCurlCursorTodo'))} >&2`,
      'fi',
      '',
      'for ((i = 0; i < MAX_PAGES; i++)); do',
      '  n=$((FROM + i * STEP))',
      '  url="${URL_TEMPLATE//\\{n\\}/$n}"',
      '  url="${url//\\{offset\\}/$n}"',
      '  url="${url//\\{cursor\\}/}"',
      '  echo "→ $url" >&2',
      '  curl --fail --silent --show-error --proto \'=https,http\' --max-time 30 \\',
      "    -H 'Accept: application/json' ${API_AUTH_HEADER:+-H \"$API_AUTH_HEADER\"} \\",
      '    -o "strona-$((i + 1)).json" "$url"',
      '  [ "$MODE" = "none" ] && break',
      '  sleep "$DELAY_S"',
      'done',
      '',
    ].join('\n');
  }

  // ---------- „Kopiuj jako …” dla odpowiedzi z podsłuchu JSON ----------

  function methodOf(entry) {
    const m = String((entry && entry.method) || 'GET').toUpperCase();
    return /^[A-Z]{3,10}$/.test(m) ? m : 'GET';
  }

  function sensitiveNote(url) {
    const r = CG.redactUrl(url);
    return r.redacted.length ? t('genCapSecretWarn', r.redacted.map((x) => CG.commentSafe(x, 30)).join(', ')) : '';
  }

  /**
   * Fragment kodu dla przechwyconej odpowiedzi. kind: 'fetch' | 'python' | 'curl'.
   * Bez nagłówków autoryzacyjnych i ciasteczek (wtyczka ich nie zna).
   */
  function fromCapturedEntry(entry, kind) {
    const url = String((entry && entry.url) || '');
    const method = methodOf(entry);
    const warn = sensitiveNote(url) || null;
    const bodyNote = method !== 'GET' && method !== 'HEAD' ? t('genCapBodyTodo') : null;
    if (kind === 'python') {
      return [
        `# ${t('genCapHeader')}`,
        warn ? `# ${warn}` : null,
        bodyNote ? `# ${bodyNote}` : null,
        `# ${t('genCapRunPy')}`,
        'import os',
        '',
        'import requests',
        '',
        'headers = {"Accept": "application/json"}',
        `# ${t('genCapAuthHint')}`,
        '# headers["Authorization"] = "Bearer " + os.environ["API_TOKEN"]',
        `resp = requests.request(${CG.pyString(method)}, ${CG.pyString(url)}, headers=headers, timeout=30)`,
        'resp.raise_for_status()',
        'print(resp.json())',
        '',
      ]
        .filter((x) => x !== null)
        .join('\n');
    }
    if (kind === 'curl') {
      const SD = global.IonScrape.StructData;
      return SD ? SD.toCurl(entry) : `curl ${method !== 'GET' ? `-X ${method} ` : ''}${CG.shQuote(url)} -H 'Accept: application/json'`;
    }
    return [
      `// ${t('genCapHeader')}`,
      warn ? `// ${warn}` : null,
      bodyNote ? `// ${bodyNote}` : null,
      '(async () => {',
      "  const headers = { Accept: 'application/json' };",
      `  // ${t('genCapAuthHint')}`,
      "  // headers.Authorization = 'Bearer ' + process.env.API_TOKEN;",
      `  const res = await fetch(${CG.jsString(url)}, { method: ${CG.jsString(method)}, headers });`,
      '  console.log(res.status, await res.json());',
      '})();',
      '',
    ]
      .filter((x) => x !== null)
      .join('\n');
  }

  CG.Http = { fetchNode, curlScript, fromCapturedEntry };
})(typeof window !== 'undefined' ? window : self);

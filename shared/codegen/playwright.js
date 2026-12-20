/*
 * IonScrape — generator skryptów: cele Playwright (JavaScript i Python).
 *
 * Kod przebiegu dla JS to PRAWDZIWE funkcje (wklejane przez toString, jak w
 * jsRuntime.js) — wtyczka ich nie wywołuje. Odwołują się do identyfikatorów
 * istniejących dopiero w skrypcie wyjściowym (CONFIG, chromium, writeFile,
 * ionPage, funkcje ion*). Dla Pythona — stały tekst (String.raw).
 * Wartości z przepisu trafiają wyłącznie do literału CONFIG.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  const CG = (global.IonScrape.Codegen = global.IonScrape.Codegen || {});
  // Napisy (shared/strings.js) — leniwie. Komunikaty CZASU DZIAŁANIA skryptu
  // idą przez ionMsg/ion_msg i tabelę ION_MSG (codegen.js), nie przez t().
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  /* eslint-disable no-undef */

  // Ramka (iframe) z przepisu: po adresie, potem po nazwie; inaczej strona główna.
  function ionTargetFrame(page) {
    const fr = CONFIG.frame;
    if (!fr) return page.mainFrame();
    const frames = page.frames();
    const hit = frames.find((f) => f.url() === fr.url) || (fr.name ? frames.find((f) => f.name() === fr.name) : null);
    if (!hit) console.warn(ionMsg('frameMissing'));
    return hit || page.mainFrame();
  }

  // Adres strony nr index (0 = pierwsza) dla paginacji „wzorzec URL”, albo null po końcu zakresu.
  function ionPatternUrl(index) {
    const up = CONFIG.pagination.urlPattern;
    const step = up.step || 1;
    const n = up.from + index * step;
    if (up.to !== null && up.to !== undefined && (step > 0 ? n > up.to : n < up.to)) return null;
    return up.pattern.split('{n}').join(String(n));
  }

  // Przejście na następną stronę listy. Zwraca false, gdy to koniec.
  async function ionGoToNextPage(page, pageNumber, visited) {
    const p = CONFIG.pagination;
    if (p.mode === 'url-pattern') {
      const url = ionPatternUrl(pageNumber);
      if (!url || visited.has(url)) return false;
      visited.add(url);
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      return true;
    }
    const frame = ionTargetFrame(page);
    if (p.mode === 'next-href') {
      const href = await frame.evaluate(ionPage, { action: 'nextHref', cfg: CONFIG });
      if (!href || visited.has(href)) return false;
      visited.add(href);
      await page.goto(href, { waitUntil: 'domcontentloaded' });
      return true;
    }
    if (p.mode === 'click-next') {
      const handle = await frame.evaluateHandle(ionPage, { action: 'nextElement', cfg: CONFIG });
      const el = handle.asElement();
      if (!el) return false;
      await el.click({ timeout: p.stepTimeoutMs });
      // Klik może przeładować stronę albo doładować listę skryptem — czekamy na jedno i drugie.
      await page.waitForLoadState('domcontentloaded', { timeout: p.stepTimeoutMs }).catch(() => {});
      await ionSleep(Math.min(p.stepTimeoutMs, 1500));
      return true;
    }
    if (p.mode === 'infinite-scroll') {
      // OSTROŻNY SZKIELET: przewiń na dół i odczekaj; koniec, gdy nie przybywa nowych wierszy.
      await frame.evaluate(ionPage, { action: 'scroll', cfg: CONFIG });
      await ionSleep(Math.min(p.stepTimeoutMs, 3000));
      return true;
    }
    return false;
  }

  // Normalizacja + deduplikacja. Zwraca liczbę NOWYCH wierszy.
  function ionAddRows(rawRows, state, ctx) {
    let added = 0;
    for (const raw of rawRows) {
      const row = ionNormalizeRow(raw, CONFIG, { ...ctx, rowNumber: state.rows.length + 1, now: Date.now() });
      if (CONFIG.dedupe.enabled) {
        const key = ionRowKey(row, CONFIG.dedupe.keyFields);
        if (state.seen.has(key)) continue;
        state.seen.add(key);
      }
      state.rows.push(row);
      added++;
    }
    return added;
  }

  async function ionScrapeList(page, startUrl, state) {
    const p = CONFIG.pagination;
    const usePattern = p.enabled && p.mode === 'url-pattern' && p.urlPattern && p.urlPattern.pattern;
    const first = usePattern ? ionPatternUrl(0) : startUrl;
    await page.goto(first, { waitUntil: 'domcontentloaded' });
    // Automatyzacja kliknięć (kroki z przepisu) PRZED zbieraniem.
    if (CONFIG.automation && CONFIG.automation.enabled) {
      await ionRunAutomation(page, state.input);
      if (CONFIG.automation.runBefore === 'only') return;
    }
    const visited = new Set([first, page.url()]);
    const maxPages = p.enabled ? p.maxPages : 1;
    for (let pageNumber = 1; pageNumber <= maxPages; pageNumber++) {
      const frame = ionTargetFrame(page);
      const res = CONFIG.source === 'table' ? await frame.evaluate(ionPage, { action: 'table', cfg: CONFIG }) : await frame.evaluate(ionPage, { action: 'extract', cfg: CONFIG });
      const added = ionAddRows(res.rows, state, { pageUrl: page.url(), sourceUrl: startUrl, pageNumber });
      console.log(ionMsg('pageDone', pageNumber, res.rows.length, added));
      if (!p.enabled || pageNumber >= maxPages) break;
      if (pageNumber > 1 && added === 0) {
        console.log(ionMsg('noNewRows'));
        break;
      }
      await ionSleep(p.delayMs);
      if (!(await ionGoToNextPage(page, pageNumber, visited))) break;
    }
  }

  // Endpoint JSON: żądanie wykonuje STRONA (fetch z sesją przeglądarki tego
  // kontekstu, ta sama domena) — jak w IonScrape, bez własnych nagłówków.
  async function ionScrapeEndpoint(page, state) {
    const ep = CONFIG.endpoint;
    await page.goto(CONFIG.startUrl, { waitUntil: 'domcontentloaded' });
    const visited = new Set();
    let cursor = null;
    const maxPages = ep.paging.mode === 'none' ? 1 : ep.paging.maxPages;
    for (let i = 0; i < maxPages; i++) {
      const url = ionEndpointUrl(ep, i, cursor);
      if (visited.has(url)) break;
      visited.add(url);
      if (i > 0) await ionSleep(ep.paging.delayMs);
      const res = await page.evaluate(async (u) => {
        const r = await fetch(u, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
        return { status: r.status, json: r.ok ? await r.json() : null };
      }, url);
      if ([401, 403, 429].includes(res.status)) {
        console.error(ionMsg('httpStopped', res.status));
        break;
      }
      if (!res.json) break;
      const records = ionRecords(res.json, ep.recordsPath);
      const raw = records.map((rec) => Object.fromEntries(CONFIG.fields.map((f) => [f.name, ionRecordValue(rec, f.path)])));
      const added = ionAddRows(raw, state, { pageUrl: url, sourceUrl: CONFIG.startUrl, pageNumber: i + 1 });
      console.log(ionMsg('requestDone', i + 1, records.length, added));
      if (!records.length || (i > 0 && CONFIG.dedupe.enabled && added === 0)) break;
      if (ep.paging.mode === 'cursor') {
        cursor = ionGetPath(res.json, ep.paging.cursorPath);
        if (cursor === undefined || cursor === null || cursor === '') break;
      }
    }
  }

  async function ionMain() {
    const browser = await chromium.launch({ headless: true });
    // DANE UWIERZYTELNIAJĄCE: skrypt nie zawiera haseł ani ciasteczek. Jeśli strona wymaga
    // logowania, zaloguj się sam (headless: false), zapisz stan: context.storageState({ path })
    // do pliku POZA repozytorium i wczytaj go tutaj: browser.newContext({ storageState: 'stan.json' }).
    const context = await browser.newContext();
    const page = await context.newPage();
    const state = { rows: [], seen: new Set(), input: null };
    try {
      if (CONFIG.source === 'endpoint') await ionScrapeEndpoint(page, state);
      else {
        // Lista wartości wejściowych automatyzacji: cała sekwencja dla każdej wartości.
        const auto = CONFIG.automation;
        const inputs = auto && auto.enabled && auto.inputs.values.length ? auto.inputs.values : [null];
        for (const input of inputs) {
          state.input = input;
          for (let i = 0; i < CONFIG.urls.length; i++) {
            if (i > 0) await ionSleep(CONFIG.delayMs);
            console.log(ionMsg('urlProgress', i + 1, CONFIG.urls.length, CONFIG.urls[i]));
            await ionScrapeList(page, CONFIG.urls[i], state);
          }
        }
      }
    } finally {
      await browser.close();
    }
    const columns = ionColumns(state.rows);
    await writeFile(CONFIG.output.csv, ionToCsv(state.rows, columns), 'utf8');
    await writeFile(CONFIG.output.json, JSON.stringify(state.rows, null, 2), 'utf8');
    console.log(ionMsg('saved', state.rows.length, CONFIG.output.csv, CONFIG.output.json));
  }

  /* eslint-enable no-undef */

  const JS_FLOW = [ionTargetFrame, ionPatternUrl, ionGoToNextPage, ionAddRows, ionScrapeList, ionScrapeEndpoint, ionMain];

  // Komunikaty (ION_MSG) przebiegu Playwright + interpretera kroków automatyzacji.
  const MSG_NAMES = ['frameMissing', 'pageDone', 'noNewRows', 'httpStopped', 'requestDone', 'urlProgress', 'saved'];

  function msgNames() {
    return [...MSG_NAMES, ...(CG.Automation ? CG.Automation.MSG_NAMES : [])];
  }

  function section(title) {
    return `// ${'-'.repeat(8)} ${title} ${'-'.repeat(Math.max(4, 70 - title.length))}`;
  }

  function js(plan, ctx) {
    const R = CG.JsRuntime;
    const helpers = [...R.helpers, ...(plan.source === 'endpoint' ? R.endpointHelpers : [])];
    return [
      '#!/usr/bin/env node',
      CG.comment(ctx.header, '//'),
      '//',
      `// ${t('genRunNode18')}`,
      '//   npm install playwright && npx playwright install chromium',
      `//   node ${CG.filenameFor({ name: plan.name }, 'playwright-js')}`,
      '',
      "import { chromium } from 'playwright';",
      "import { writeFile } from 'node:fs/promises';",
      '',
      section(t('genSecConfig')),
      `const CONFIG = ${CG.jsLiteral(plan.config)};`,
      '',
      section(t('genSecMessages')),
      `const ION_MSG = ${CG.jsLiteral(CG.runtimeMessages(msgNames(), 'js'))};`,
      '',
      CG.ionMsg.toString(),
      '',
      section(t('genSecPageFn')),
      R.page.toString(),
      '',
      section(t('genSecHelpersJs')),
      ...helpers.map((f) => f.toString() + '\n'),
      section(t('genSecAutoJs')),
      ...(CG.Automation ? CG.Automation.JS_AUTO : []).map((f) => f.toString() + '\n'),
      section(t('genSecFlow')),
      ...JS_FLOW.map((f) => f.toString() + '\n'),
      'ionMain().catch((err) => {',
      '  console.error(err);',
      '  process.exitCode = 1;',
      '});',
      '',
    ].join('\n');
  }

  // ---------------- Python ----------------

  const PY_FLOW = String.raw`
def target_frame(page):
    """Ramka (iframe) z przepisu: po adresie, potem po nazwie; inaczej strona główna."""
    fr = CONFIG["frame"]
    if not fr:
        return page.main_frame
    for f in page.frames:
        if f.url == fr["url"]:
            return f
    if fr["name"]:
        for f in page.frames:
            if f.name == fr["name"]:
                return f
    print(ion_msg("frameMissing"), file=sys.stderr)
    return page.main_frame


def pattern_url(index):
    up = CONFIG["pagination"]["urlPattern"]
    step = up["step"] or 1
    n = up["from"] + index * step
    if up["to"] is not None and ((step > 0 and n > up["to"]) or (step < 0 and n < up["to"])):
        return None
    return up["pattern"].replace("{n}", str(n))


def go_to_next_page(page, page_number, visited):
    """Przejście na następną stronę listy. Zwraca False, gdy to koniec."""
    p = CONFIG["pagination"]
    if p["mode"] == "url-pattern":
        url = pattern_url(page_number)
        if not url or url in visited:
            return False
        visited.add(url)
        page.goto(url, wait_until="domcontentloaded")
        return True
    frame = target_frame(page)
    if p["mode"] == "next-href":
        href = frame.evaluate(PAGE_FN, {"action": "nextHref", "cfg": CONFIG})
        if not href or href in visited:
            return False
        visited.add(href)
        page.goto(href, wait_until="domcontentloaded")
        return True
    if p["mode"] == "click-next":
        el = frame.evaluate_handle(PAGE_FN, {"action": "nextElement", "cfg": CONFIG}).as_element()
        if not el:
            return False
        el.click(timeout=p["stepTimeoutMs"])
        # Klik może przeładować stronę albo doładować listę skryptem.
        try:
            page.wait_for_load_state("domcontentloaded", timeout=p["stepTimeoutMs"])
        except Exception:
            pass
        time.sleep(min(p["stepTimeoutMs"], 1500) / 1000)
        return True
    if p["mode"] == "infinite-scroll":
        # OSTROŻNY SZKIELET: przewiń na dół i odczekaj; koniec, gdy nie przybywa nowych wierszy.
        frame.evaluate(PAGE_FN, {"action": "scroll", "cfg": CONFIG})
        time.sleep(min(p["stepTimeoutMs"], 3000) / 1000)
        return True
    return False


def add_rows(raw_rows, state, ctx):
    """Normalizacja + deduplikacja. Zwraca liczbę NOWYCH wierszy."""
    added = 0
    for raw in raw_rows:
        row = normalize_row(raw, dict(ctx, rowNumber=len(state["rows"]) + 1))
        if CONFIG["dedupe"]["enabled"]:
            key = row_key(row, CONFIG["dedupe"]["keyFields"])
            if key in state["seen"]:
                continue
            state["seen"].add(key)
        state["rows"].append(row)
        added += 1
    return added


def scrape_list(page, start_url, state):
    p = CONFIG["pagination"]
    use_pattern = p["enabled"] and p["mode"] == "url-pattern" and p["urlPattern"] and p["urlPattern"]["pattern"]
    first = pattern_url(0) if use_pattern else start_url
    page.goto(first, wait_until="domcontentloaded")
    # Automatyzacja kliknięć (kroki z przepisu) PRZED zbieraniem.
    auto = CONFIG["automation"]
    if auto and auto["enabled"]:
        run_automation(page, state.get("input"))
        if auto["runBefore"] == "only":
            return
    visited = {first, page.url}
    max_pages = p["maxPages"] if p["enabled"] else 1
    for page_number in range(1, max_pages + 1):
        frame = target_frame(page)
        action = "table" if CONFIG["source"] == "table" else "extract"
        res = frame.evaluate(PAGE_FN, {"action": action, "cfg": CONFIG})
        added = add_rows(res["rows"], state, {"pageUrl": page.url, "sourceUrl": start_url, "pageNumber": page_number})
        print(ion_msg("pageDone", page_number, len(res["rows"]), added))
        if not p["enabled"] or page_number >= max_pages:
            break
        if page_number > 1 and added == 0:
            print(ion_msg("noNewRows"))
            break
        time.sleep(p["delayMs"] / 1000)
        if not go_to_next_page(page, page_number, visited):
            break


FETCH_FN = "async (u) => { const r = await fetch(u, { credentials: 'same-origin', headers: { Accept: 'application/json' } }); return { status: r.status, json: r.ok ? await r.json() : null }; }"


def scrape_endpoint(page, state):
    """Endpoint JSON: żądanie wykonuje STRONA (sesja przeglądarki, ta sama domena), bez własnych nagłówków."""
    ep = CONFIG["endpoint"]
    page.goto(CONFIG["startUrl"], wait_until="domcontentloaded")
    visited, cursor = set(), None
    max_pages = 1 if ep["paging"]["mode"] == "none" else ep["paging"]["maxPages"]
    for i in range(max_pages):
        url = endpoint_url(ep, i, cursor)
        if url in visited:
            break
        visited.add(url)
        if i > 0:
            time.sleep(ep["paging"]["delayMs"] / 1000)
        res = page.evaluate(FETCH_FN, url)
        if res["status"] in (401, 403, 429):
            print(ion_msg("httpStopped", res["status"]), file=sys.stderr)
            break
        if res["json"] is None:
            break
        records = records_of(res["json"], ep["recordsPath"])
        raw = [{f["name"]: record_value(rec, f["path"]) for f in CONFIG["fields"]} for rec in records]
        added = add_rows(raw, state, {"pageUrl": url, "sourceUrl": CONFIG["startUrl"], "pageNumber": i + 1})
        print(ion_msg("requestDone", i + 1, len(records), added))
        if not records or (i > 0 and CONFIG["dedupe"]["enabled"] and added == 0):
            break
        if ep["paging"]["mode"] == "cursor":
            cursor = get_path(res["json"], ep["paging"]["cursorPath"])
            if cursor in (None, ""):
                break


def main():
    state = {"rows": [], "seen": set(), "input": None}
    auto = CONFIG["automation"]
    inputs = auto["inputs"]["values"] if (auto and auto["enabled"] and auto["inputs"]["values"]) else [None]
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        # DANE UWIERZYTELNIAJĄCE: skrypt nie zawiera haseł ani ciasteczek. Jeśli strona wymaga
        # logowania, zaloguj się sam (headless=False), zapisz context.storage_state(path=...)
        # do pliku POZA repozytorium i wczytaj: browser.new_context(storage_state="stan.json").
        context = browser.new_context()
        page = context.new_page()
        try:
            if CONFIG["source"] == "endpoint":
                scrape_endpoint(page, state)
            else:
                for value in inputs:
                    state["input"] = value
                    for i, url in enumerate(CONFIG["urls"]):
                        if i > 0:
                            time.sleep(CONFIG["delayMs"] / 1000)
                        print(ion_msg("urlProgress", i + 1, len(CONFIG["urls"]), url))
                        scrape_list(page, url, state)
        finally:
            browser.close()
    write_outputs(state["rows"])


if __name__ == "__main__":
    main()
`;

  // Źródło funkcji ionPage jako wyrażenie JS dla Playwright Python
  // (page.evaluate(PAGE_FN, arg)). Stały kod — nie zawiera danych z przepisu.
  function pyPageFn() {
    const src = `(req) => (${CG.JsRuntime.page.toString()})(req)`;
    return src.includes('"""') || /\\$/.test(src) ? CG.pyString(src) : `r"""${src}"""`;
  }

  function pySection(title) {
    return `# -------- ${title} --------`;
  }

  function py(plan, ctx) {
    return [
      '#!/usr/bin/env python3',
      '# -*- coding: utf-8 -*-',
      CG.comment(ctx.header, '#'),
      '#',
      `# ${t('genRunPy')}`,
      `#   ${t('genRunUvPlaywright')}`,
      '#   playwright install chromium',
      `#   python3 ${CG.filenameFor({ name: plan.name }, 'playwright-py')}`,
      '',
      'import csv',
      'import datetime',
      'import json',
      'import re',
      'import sys',
      'import time',
      'import urllib.parse',
      '',
      'from playwright.sync_api import sync_playwright',
      '',
      pySection(t('genSecConfig')),
      `CONFIG = ${CG.pyLiteral(plan.config)}`,
      '',
      pySection(t('genSecPageFn')),
      `PAGE_FN = ${pyPageFn()}`,
      '',
      // Po PAGE_FN: literał CONFIG (aż do PAGE_FN) zostaje czystym ASCII.
      pySection(t('genSecMessages')),
      `ION_MSG = ${CG.pyLiteral(CG.runtimeMessages(msgNames(), 'py'))}`,
      '',
      '',
      CG.PY_MSG_FN.trim(),
      '',
      '',
      pySection(t('genSecHelpersPy')),
      CG.PY_HELPERS.trim(),
      '',
      '',
      pySection(t('genSecAutoPy')),
      (CG.Automation ? CG.Automation.PY_AUTO : '\ndef run_automation(page, value=None):\n    pass\n').trim(),
      '',
      '',
      pySection(t('genSecFlow')),
      PY_FLOW.trim(),
      '',
    ].join('\n');
  }

  CG.Playwright = { js, py, JS_FLOW };
})(typeof window !== 'undefined' ? window : self);

/*
 * IonScrape — generator skryptów: kroki automatyzacji kliknięć (v0.1.42)
 * dla celów Playwright JS/Python.
 *
 * Kroki trafiają do skryptu WYŁĄCZNIE jako dane (CONFIG.automation —
 * jsLiteral/pyLiteral w codegen.js), a stały interpreter (funkcje poniżej
 * dla JS, tekst PY_AUTO dla Pythona) wykonuje je przez API Playwrighta:
 * click / fill / selectOption / check / uncheck / press / hover / scroll /
 * wait* / goto / pętle / warunki. Wartości z przepisu nigdy nie są sklejane
 * z kodem — złośliwy selektor/tekst nie wstrzyknie kodu (test regresji).
 *
 * NIE ODWZOROWANO (komentarz w nagłówku skryptu): krok „zbierz dane”
 * w środku sekwencji (skrypt zbiera po sekwencji), kroki w ramkach (iframe),
 * pola wrażliwe (skrypt NIE wpisuje haseł — zaloguj się sam i użyj
 * storageState), strażnik CAPTCHA, potwierdzenie pierwszego uruchomienia.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  const CG = (global.IonScrape.Codegen = global.IonScrape.Codegen || {});
  // Napisy (shared/strings.js) — leniwie. Komunikaty CZASU DZIAŁANIA skryptu
  // idą przez ionMsg/ion_msg i tabelę ION_MSG (codegen.js), nie przez t().
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  /* eslint-disable no-undef */

  function ionAutoLocator(page, st) {
    if (st.selector) {
      // „>>>” (shadow DOM w IonScrape) = łańcuch „>>” w Playwright (CSS i tak przenika otwarte shadow rooty).
      const sel = st.selectorType === 'xpath' ? 'xpath=' + st.selector : st.selector.split(' >>> ').join(' >> ');
      return page.locator(sel).first();
    }
    return page.getByText(st.text, { exact: false }).first();
  }

  // Podstawia tylko znane zmienne {nazwa}; encode — do adresów.
  function ionAutoTemplate(text, vars, encode) {
    return String(text || '').replace(/\{([A-Za-z_][A-Za-z0-9_]{0,30})\}/g, (m, k) => {
      if (!Object.prototype.hasOwnProperty.call(vars, k)) return m;
      return encode ? encodeURIComponent(String(vars[k])) : String(vars[k]);
    });
  }

  async function ionAutoCond(page, st, vars) {
    const loc = st.selector || st.text ? ionAutoLocator(page, st) : null;
    const cond = st.type === 'loop' ? (st.mode === 'whileVisible' ? 'visible' : 'exists') : st.cond;
    if (cond === 'exists') return (await loc.count()) > 0;
    if (cond === 'notExists') return (await loc.count()) === 0;
    if (cond === 'visible') return (await loc.count()) > 0 && (await loc.isVisible());
    if (cond === 'containsText') {
      const text = loc ? await loc.textContent().catch(() => '') : await page.textContent('body');
      return String(text || '').toLowerCase().includes(ionAutoTemplate(st.value, vars, false).toLowerCase());
    }
    return false;
  }

  async function ionAutoStep(page, st, vars, state) {
    const t = { timeout: st.timeoutMs };
    const A = CONFIG.automation;
    if (['click', 'check', 'uncheck', 'press'].includes(st.type) && ++state.clicks > A.maxClicks) throw new Error(ionMsg('clickLimit', A.maxClicks));
    switch (st.type) {
      case 'click':
        await ionAutoLocator(page, st).click(t);
        if (st.waitNav) await page.waitForLoadState('domcontentloaded', t).catch(() => {});
        return;
      case 'type':
        if (st.manual) {
          console.warn(ionMsg('sensitive', st.selector));
          return;
        }
        await ionAutoLocator(page, st).fill(ionAutoTemplate(st.value, vars, false), t);
        return;
      case 'select':
        await ionAutoLocator(page, st).selectOption(st.by === 'label' ? { label: ionAutoTemplate(st.value, vars, false) } : { value: ionAutoTemplate(st.value, vars, false) }, t);
        return;
      case 'check':
        await ionAutoLocator(page, st).check(t);
        return;
      case 'uncheck':
        await ionAutoLocator(page, st).uncheck(t);
        return;
      case 'press':
        if (st.selector || st.text) await ionAutoLocator(page, st).press(st.key, t);
        else await page.keyboard.press(st.key);
        return;
      case 'hover':
        await ionAutoLocator(page, st).hover(t);
        return;
      case 'scroll':
        if (st.mode === 'element') await ionAutoLocator(page, st).scrollIntoViewIfNeeded(t);
        else if (st.mode === 'end') await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        else await page.mouse.wheel(0, st.px);
        return;
      case 'wait':
        if (st.mode === 'time') await ionSleep(st.ms);
        else if (st.mode === 'url') await page.waitForURL((u) => (st.value ? String(u).includes(st.value) : String(u) !== state.lastUrl), t);
        else if (st.mode === 'text') await page.getByText(ionAutoTemplate(st.value, vars, false)).first().waitFor({ state: 'visible', ...t });
        else await ionAutoLocator(page, st).waitFor({ state: { visible: 'visible', hidden: 'hidden', exists: 'attached' }[st.mode], ...t });
        return;
      case 'navigate': {
        const url = new URL(ionAutoTemplate(st.url, vars, true), page.url()).href;
        if (!/^https?:\/\//.test(url)) throw new Error(ionMsg('navHttpOnly'));
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        return;
      }
      case 'waitForNavigation':
        await page.waitForLoadState('domcontentloaded', t);
        return;
      default:
        console.warn(ionMsg('stepUnsupported', st.type));
    }
  }

  async function ionRunSteps(page, steps, vars, state) {
    const A = CONFIG.automation;
    for (const st of steps) {
      if (Date.now() - state.startedAt > A.maxTotalMs) throw new Error(ionMsg('maxTime'));
      if (st.type === 'comment') continue;
      if (st.unsupported) {
        console.warn(ionMsg('stepUnsupported', st.type));
        continue;
      }
      if (st.type === 'loop') {
        const limit = st.mode === 'count' ? Math.min(st.count, st.maxIterations) : st.maxIterations;
        const t0 = Date.now();
        for (let i = 1; i <= limit; i++) {
          if (st.mode !== 'count' && !(await ionAutoCond(page, st, vars))) break;
          if (Date.now() - t0 > st.maxMs) {
            console.warn(ionMsg('loopTimeout'));
            break;
          }
          await ionRunSteps(page, st.steps, { ...vars, wiersz: String(i), iteracja: String(i) }, state);
        }
        continue;
      }
      if (st.type === 'if') {
        const ok = await ionAutoCond(page, st, vars);
        await ionRunSteps(page, ok ? st.steps : st.elseSteps, vars, state);
        continue;
      }
      state.lastUrl = page.url();
      try {
        await ionAutoStep(page, st, vars, state);
      } catch (err) {
        if (st.optional || A.onError === 'skip') console.warn(ionMsg('stepSkipped', st.type, err.message));
        else throw err;
      }
      // STAŁY odstęp między krokami (bez losowania — skrypt nie udaje człowieka).
      await ionSleep(A.stepDelayMs);
    }
  }

  async function ionRunAutomation(page, input) {
    const A = CONFIG.automation;
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const value = input === null || input === undefined ? '' : String(input);
    const vars = { data: d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()), wiersz: '1', iteracja: '1', wartosc: value };
    vars[A.inputs.name] = value;
    console.log(value ? ionMsg('autoStepsValue', A.steps.length, value) : ionMsg('autoSteps', A.steps.length));
    await ionRunSteps(page, A.steps, vars, { startedAt: Date.now(), clicks: 0, lastUrl: page.url() });
  }

  /* eslint-enable no-undef */

  // Komunikaty (ION_MSG) używane przez interpreter kroków w skrypcie.
  const MSG_NAMES = ['clickLimit', 'sensitive', 'navHttpOnly', 'stepUnsupported', 'maxTime', 'loopTimeout', 'stepSkipped', 'autoSteps', 'autoStepsValue'];

  const JS_AUTO = [ionAutoLocator, ionAutoTemplate, ionAutoCond, ionAutoStep, ionRunSteps, ionRunAutomation];

  const PY_AUTO = String.raw`
def auto_locator(page, st):
    if st["selector"]:
        if st["selectorType"] == "xpath":
            sel = "xpath=" + st["selector"]
        else:
            sel = " >> ".join(st["selector"].split(" >>> "))
        return page.locator(sel).first
    return page.get_by_text(st["text"], exact=False).first


def auto_template(text, variables, encode=False):
    def repl(m):
        k = m.group(1)
        if k not in variables:
            return m.group(0)
        v = str(variables[k])
        return urllib.parse.quote(v, safe="") if encode else v
    return re.sub(r"\{([A-Za-z_][A-Za-z0-9_]{0,30})\}", repl, str(text or ""))


def auto_cond(page, st, variables):
    loc = auto_locator(page, st) if (st["selector"] or st["text"]) else None
    if st["type"] == "loop":
        cond = "visible" if st["mode"] == "whileVisible" else "exists"
    else:
        cond = st["cond"]
    if cond == "exists":
        return loc.count() > 0
    if cond == "notExists":
        return loc.count() == 0
    if cond == "visible":
        return loc.count() > 0 and loc.is_visible()
    if cond == "containsText":
        text = (loc.text_content() if loc else page.text_content("body")) or ""
        return auto_template(st["value"], variables).lower() in text.lower()
    return False


def auto_step(page, st, variables, state):
    a = CONFIG["automation"]
    t = st["timeoutMs"]
    if st["type"] in ("click", "check", "uncheck", "press"):
        state["clicks"] += 1
        if state["clicks"] > a["maxClicks"]:
            raise RuntimeError(ion_msg("clickLimit", a["maxClicks"]))
    kind = st["type"]
    if kind == "click":
        auto_locator(page, st).click(timeout=t)
        if st.get("waitNav"):
            try:
                page.wait_for_load_state("domcontentloaded", timeout=t)
            except Exception:
                pass
    elif kind == "type":
        if st.get("manual"):
            print(ion_msg("sensitive"), file=sys.stderr)
            return
        auto_locator(page, st).fill(auto_template(st["value"], variables), timeout=t)
    elif kind == "select":
        v = auto_template(st["value"], variables)
        if st["by"] == "label":
            auto_locator(page, st).select_option(label=v, timeout=t)
        else:
            auto_locator(page, st).select_option(value=v, timeout=t)
    elif kind == "check":
        auto_locator(page, st).check(timeout=t)
    elif kind == "uncheck":
        auto_locator(page, st).uncheck(timeout=t)
    elif kind == "press":
        if st["selector"] or st["text"]:
            auto_locator(page, st).press(st["key"], timeout=t)
        else:
            page.keyboard.press(st["key"])
    elif kind == "hover":
        auto_locator(page, st).hover(timeout=t)
    elif kind == "scroll":
        if st["mode"] == "element":
            auto_locator(page, st).scroll_into_view_if_needed(timeout=t)
        elif st["mode"] == "end":
            page.evaluate("() => window.scrollTo(0, document.body.scrollHeight)")
        else:
            page.mouse.wheel(0, st["px"])
    elif kind == "wait":
        mode = st["mode"]
        if mode == "time":
            time.sleep(st["ms"] / 1000)
        elif mode == "url":
            last = state["lastUrl"]
            page.wait_for_url(lambda u: (st["value"] in u) if st["value"] else (u != last), timeout=t)
        elif mode == "text":
            page.get_by_text(auto_template(st["value"], variables)).first.wait_for(state="visible", timeout=t)
        else:
            auto_locator(page, st).wait_for(state={"visible": "visible", "hidden": "hidden", "exists": "attached"}[mode], timeout=t)
    elif kind == "navigate":
        url = urllib.parse.urljoin(page.url, auto_template(st["url"], variables, encode=True))
        if not re.match(r"^https?://", url):
            raise RuntimeError(ion_msg("navHttpOnly"))
        page.goto(url, wait_until="domcontentloaded")
    elif kind == "waitForNavigation":
        page.wait_for_load_state("domcontentloaded", timeout=t)
    else:
        print(ion_msg("stepUnsupported", kind), file=sys.stderr)


def run_steps(page, steps, variables, state):
    a = CONFIG["automation"]
    for st in steps:
        if (time.time() - state["startedAt"]) * 1000 > a["maxTotalMs"]:
            raise RuntimeError(ion_msg("maxTime"))
        if st["type"] == "comment":
            continue
        if st.get("unsupported"):
            print(ion_msg("stepUnsupported", st["type"]), file=sys.stderr)
            continue
        if st["type"] == "loop":
            limit = min(st["count"], st["maxIterations"]) if st["mode"] == "count" else st["maxIterations"]
            t0 = time.time()
            for i in range(1, limit + 1):
                if st["mode"] != "count" and not auto_cond(page, st, variables):
                    break
                if (time.time() - t0) * 1000 > st["maxMs"]:
                    print(ion_msg("loopTimeout"), file=sys.stderr)
                    break
                run_steps(page, st["steps"], dict(variables, wiersz=str(i), iteracja=str(i)), state)
            continue
        if st["type"] == "if":
            ok = auto_cond(page, st, variables)
            run_steps(page, st["steps"] if ok else st["elseSteps"], variables, state)
            continue
        state["lastUrl"] = page.url
        try:
            auto_step(page, st, variables, state)
        except Exception as err:
            if st.get("optional") or a["onError"] == "skip":
                print(ion_msg("stepSkipped", st["type"], err), file=sys.stderr)
            else:
                raise
        # STAŁY odstęp między krokami (bez losowania — skrypt nie udaje człowieka).
        time.sleep(a["stepDelayMs"] / 1000)


def run_automation(page, value=None):
    a = CONFIG["automation"]
    value = "" if value is None else str(value)
    variables = {"data": datetime.date.today().isoformat(), "wiersz": "1", "iteracja": "1", "wartosc": value}
    variables[a["inputs"]["name"]] = value
    print(ion_msg("autoStepsValue", len(a["steps"]), value) if value else ion_msg("autoSteps", len(a["steps"])))
    run_steps(page, a["steps"], variables, {"startedAt": time.time(), "clicks": 0, "lastUrl": page.url})
`;

  // ---------------- Plan (dane do CONFIG.automation) ----------------

  // Krok w postaci dla skryptu: tylko potrzebne klucze; adresy przez redactUrl.
  function stepPlan(st, ctx) {
    const out = {
      type: st.type,
      selector: st.selector || '',
      selectorType: st.selectorType === 'xpath' ? 'xpath' : 'css',
      text: st.text || '',
      optional: !!st.optional,
      timeoutMs: st.timeoutMs || 10000,
    };
    if (st.frame) ctx.framed = true;
    switch (st.type) {
      case 'click':
        out.waitNav = !!st.waitNav;
        break;
      case 'type':
        out.manual = !!(st.sensitive || st.manual);
        out.value = out.manual ? '' : String(st.value || '');
        if (out.manual) ctx.sensitive = true;
        break;
      case 'select':
        out.by = st.by === 'label' ? 'label' : 'value';
        out.value = String(st.value || '');
        break;
      case 'press':
        out.key = st.key;
        break;
      case 'scroll':
        out.mode = st.mode;
        out.px = st.px;
        break;
      case 'wait':
        out.mode = st.mode;
        out.ms = st.ms;
        out.value = String(st.value || '');
        break;
      case 'navigate':
        out.url = ctx.clean(st.url || '');
        break;
      case 'loop':
        out.mode = st.mode;
        out.count = st.count;
        out.maxIterations = st.maxIterations;
        out.maxMs = st.maxMs;
        out.steps = (st.steps || []).map((c) => stepPlan(c, ctx));
        break;
      case 'if':
        out.cond = st.cond;
        out.value = String(st.value || '');
        out.steps = (st.steps || []).map((c) => stepPlan(c, ctx));
        out.elseSteps = (st.elseSteps || []).map((c) => stepPlan(c, ctx));
        break;
      case 'extract':
        out.unsupported = true;
        ctx.extract = true;
        break;
      default:
        break;
    }
    return out;
  }

  // run — automatyzacja w postaci uruchomieniowej (toRunConfig).
  function plan(run, { notes, unsupported, clean }) {
    if (!run || !run.steps || !run.steps.length) return null;
    if (!run.enabled) {
      notes.push(t('genNoteAutoDisabled'));
      return null;
    }
    const ctx = { clean, framed: false, sensitive: false, extract: false };
    const steps = run.steps.map((s) => stepPlan(s, ctx));
    notes.push(t('genNoteAuto', steps.length, t(run.runBefore === 'only' ? 'genAutoModeOnly' : 'genAutoModeExtract')));
    if (ctx.sensitive) notes.push(t('genNoteAutoSensitive'));
    if (ctx.framed) unsupported.push(t('genUnsAutoFrames'));
    if (ctx.extract) unsupported.push(t('genUnsAutoExtract'));
    unsupported.push(t('genUnsAutoGuard'));
    return {
      enabled: true,
      steps,
      runBefore: run.runBefore === 'only' ? 'only' : 'extract',
      onError: run.onError === 'skip' ? 'skip' : 'stop',
      stepDelayMs: Math.max(200, run.stepDelayMs || 500),
      maxTotalMs: run.maxTotalMs || 600000,
      maxClicks: run.maxClicks || 300,
      inputs: { name: (run.inputs && run.inputs.name) || 'wartosc', values: ((run.inputs && run.inputs.values) || []).slice() },
    };
  }

  CG.Automation = { JS_AUTO, PY_AUTO, MSG_NAMES, plan, stepPlan };
})(typeof window !== 'undefined' ? window : self);

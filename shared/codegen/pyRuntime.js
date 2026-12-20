/*
 * IonScrape — generator skryptów: KOD WYJŚCIOWY w Pythonie (v0.1.41).
 *
 * Stały tekst funkcji pomocniczych Pythona (odpowiedniki shared/codegen/
 * jsRuntime.js). To WYŁĄCZNIE tekst wklejany do wygenerowanego pliku .py —
 * wtyczka go nie wykonuje. Nie zawiera żadnych wartości z przepisu: te
 * trafiają do skryptu tylko jako literał CONFIG (Codegen.pyLiteral).
 * Składnię sprawdza test (python3 -m py_compile, jeśli python3 jest dostępny).
 *
 * Język: komunikaty błędów typów („brak liczby”…) trafiają do kolumny
 * danych __bledy i zostają po polsku (jak nazwy kolumn danych); komentarze
 * i docstringi to komentarze kodu (po polsku). Jedyny komunikat konsoli
 * (zapis plików) idzie przez ion_msg/ION_MSG (shared/codegen/codegen.js).
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  global.IonScrape.Codegen = global.IonScrape.Codegen || {};

  const HELPERS = String.raw`
def parse_number(value, locale="auto"):
    """Liczba z tekstu (PL/EN/auto) — UPROSZCZONA wersja normalizacji IonScrape."""
    if isinstance(value, bool):
        return None, "to nie liczba"
    if isinstance(value, (int, float)):
        return value, None
    s = str(value or "").replace("\u00a0", " ").replace("\u202f", " ").strip()
    m = re.search(r"[-\u2212]?\s*\d[\d .,']*", s)
    if not m:
        return None, "brak liczby"
    t = re.sub(r"[\s']", "", m.group(0))
    negative = t[:1] in ("-", "\u2212")
    t = t.lstrip("-\u2212").rstrip(".,")
    dots, commas = t.count("."), t.count(",")
    dec = None
    if dots and commas:
        dec = "." if t.rfind(".") > t.rfind(",") else ","
    elif dots or commas:
        sep = "." if dots else ","
        count = dots or commas
        forced = "," if locale == "pl" else "." if locale == "en" else None
        if forced:
            dec = sep if sep == forced or (count == 1 and not re.fullmatch(r"\d{1,3}[.,]\d{3}", t)) else None
        elif count == 1:
            a, b = t.split(sep)
            dec = None if len(b) == 3 and a not in ("0", "") else sep
    if dec:
        i = t.rfind(dec)
        n = re.sub(r"[.,]", "", t[:i]) + "." + t[i + 1:]
    else:
        n = re.sub(r"[.,]", "", t)
    try:
        v = float(n)
    except ValueError:
        return None, "niepoprawny format liczby"
    if v.is_integer() and "." not in n:
        v = int(v)
    return (-v if negative else v), None


def currency_of(s):
    for pattern, code in ((r"zł|pln", "PLN"), (r"€|eur", "EUR"), (r"\$|usd", "USD"), (r"£|gbp", "GBP"), (r"chf", "CHF"), (r"kč|czk", "CZK")):
        if re.search(pattern, s, re.I):
            return code
    return ""


def parse_date(value, order="dmy"):
    """Daty liczbowe (dmy/mdy/ymd) i ISO -> RRRR-MM-DD (z czasem: RRRR-MM-DDTGG:MM:SS)."""
    s = str(value or "").strip()
    m = re.search(r"(\d{4})-(\d{1,2})-(\d{1,2})", s)
    if m:
        y, mo, d = (int(x) for x in m.groups())
    else:
        m = re.search(r"(\d{1,4})[./-](\d{1,2})[./-](\d{1,4})", s)
        if not m:
            return None, "nierozpoznana data (nazwy miesięcy i daty względne odtwórz ręcznie)"
        a, b, c = (int(x) for x in m.groups())
        if order == "ymd" or len(m.group(1)) == 4:
            y, mo, d = a, b, c
        elif order == "mdy":
            mo, d, y = a, b, c
        else:
            d, mo, y = a, b, c
        if y < 100:
            y += 2000
    if not (1 <= mo <= 12 and 1 <= d <= 31):
        return None, "niepoprawna data"
    date = "%04d-%02d-%02d" % (y, mo, d)
    t = re.search(r"(\d{1,2}):(\d{2})(?::(\d{2}))?", s[m.end():])
    if t:
        return "%sT%02d:%s:%02d" % (date, int(t.group(1)), t.group(2), int(t.group(3) or 0)), None
    return date, None


def apply_transform(value, tr):
    """Czyszczenie: usuń HTML -> znajdź/zamień -> przytnij (jak w IonScrape).
    Uwaga: wyrażenia regularne JS i Pythona różnią się w szczegółach."""
    if value is None or not tr:
        return value
    v = str(value)
    if tr.get("stripHtml"):
        v = re.sub(r"\s+", " ", re.sub(r"<[^>]*>", " ", v))
    fr = tr.get("findReplace") or {}
    if fr.get("find"):
        if fr.get("isRegex"):
            try:
                v = re.sub(fr["find"], fr.get("replace") or "", v)
            except re.error:
                pass
        else:
            v = v.replace(fr["find"], fr.get("replace") or "")
    if tr.get("trim"):
        v = v.strip()
    return v


def apply_type(value, f):
    """Typ pola -> (wartość, błąd, dodatkowe kolumny)."""
    o = f.get("typeOptions") or {}
    t = f.get("type") or "text"
    if value is None or str(value).strip() == "" or t == "text":
        return ("" if value is None else value), None, None
    s = str(value)
    if t in ("number", "price", "percent"):
        src = re.sub(r"zł|pln|eur|usd|gbp|chf|czk|[€$£]", " ", s, flags=re.I) if t == "price" else s
        v, err = parse_number(src, o.get("locale") or "auto")
        if err:
            return "", err, None
        if t == "percent" and o.get("asFraction"):
            v = v / 100
        if o.get("decimals") is not None:
            v = round(v, o["decimals"])
        if t == "price":
            cur = currency_of(s) or o.get("defaultCurrency") or ""
            if o.get("currencyMode") == "column":
                return v, None, {f["name"] + "_waluta": cur}
            if o.get("currencyMode") == "suffix" and cur:
                return "%s %s" % (v, cur), None, None
        return v, None, None
    if t == "date":
        v, err = parse_date(s, o.get("order") or "dmy")
        return (v, None, None) if not err else ("", err, None)
    if t == "boolean":
        key = s.strip().lower()
        def as_list(x, default):
            return [p.strip().lower() for p in str(x).split(",") if p.strip()] if x else default
        if key in as_list(o.get("trueValues"), ["tak", "true", "1", "yes", "prawda", "dostępny", "in stock"]):
            return True, None, None
        if key in as_list(o.get("falseValues"), ["nie", "false", "0", "no", "fałsz", "brak", "niedostępny", "out of stock"]):
            return False, None, None
        return "", "nie rozpoznano wartości tak/nie", None
    if t == "enum":
        for e in o.get("map") or []:
            if str(e.get("from", "")).lower() == s.strip().lower():
                return e.get("to", ""), None, None
        return (s.strip(), None, None) if o.get("unmatched") == "keep" else ("", "wartość spoza listy", None)
    if t == "email":
        return re.sub(r"^mailto:", "", s, flags=re.I).split("?")[0].strip().lower(), None, None
    if t == "phone":
        return re.sub(r"[^\d+]", "", re.sub(r"^tel:", "", s, flags=re.I)), None, None
    return s, None, None  # url / image: adres jest już absolutny (strona)


def compute_field(row, c, ctx):
    """Pola obliczane (te same operacje co w IonScrape, bez eval)."""
    def get(n):
        v = row.get(n)
        return "" if v is None else v
    def text(v):
        return "" if v is None or isinstance(v, (dict, list)) else str(v)
    def num(x):
        if x in row:
            v = row[x]
            return v if isinstance(v, (int, float)) and not isinstance(v, bool) else parse_number(v)[0]
        return float(str(x).replace(",", ".")) if re.fullmatch(r"-?\d+([.,]\d+)?", str(x).strip()) else None
    op = c.get("op")
    if op == "template":
        out = re.sub(r"\{([^{}]{1,100})\}", lambda m: text(get(m.group(1).strip())), c.get("template") or "")
        return re.sub(r"[ \t]{2,}", " ", out).strip()
    if op == "join":
        vals = [text(get(n)) for n in c.get("fields") or []]
        if c.get("skipEmpty", True):
            vals = [v for v in vals if v.strip()]
        return (" " if c.get("separator") is None else c["separator"]).join(vals)
    if op == "coalesce":
        for n in c.get("fields") or []:
            if text(get(n)).strip():
                return get(n)
        return ""
    if op == "copy":
        return get(c.get("source"))
    if op == "const":
        return c.get("value", "")
    if op == "case":
        s = text(get(c.get("source")))
        mode = c.get("mode")
        return s.upper() if mode == "upper" else s.title() if mode == "title" else s[:1].upper() + s[1:].lower() if mode == "sentence" else s.lower()
    if op == "substring":
        s = text(get(c.get("source")))
        start = c.get("start") or 0
        start = max(0, len(s) + start) if start < 0 else start
        return s[start:] if c.get("length") is None else s[start:start + c["length"]]
    if op == "math":
        a = num(c.get("a"))
        b = 0 if c.get("operator") == "round" else num(c.get("b"))
        if a is None or b is None:
            return ""
        operator = c.get("operator")
        if operator == "/" and b == 0:
            return ""
        r = a + b if operator == "+" else a - b if operator == "-" else a * b if operator == "*" else a / b if operator == "/" else a
        d = c.get("decimals")
        return round(r, d if d is not None else (0 if operator == "round" else 10))
    if op == "regex":
        # Uwaga: składnia wyrażeń JS (IonScrape) i Pythona różni się w szczegółach.
        try:
            m = re.search(c.get("pattern") or "", text(get(c.get("source")))[:10000], re.I if c.get("ignoreCase") else 0)
        except re.error:
            return ""
        if not m:
            return ""
        g = c.get("group", 1)
        return (m.group(g) if g <= (m.re.groups or 0) else m.group(0) if not m.re.groups else "") or ""
    if op == "context":
        now = datetime.datetime.now().isoformat(timespec="seconds")
        return {"now": now, "today": now[:10], "pageUrl": ctx.get("pageUrl", ""), "sourceUrl": ctx.get("sourceUrl") or ctx.get("pageUrl", ""),
                "rowNumber": ctx.get("rowNumber", ""), "pageNumber": ctx.get("pageNumber", "")}.get(c.get("what"), "")
    return ""


def normalize_row(raw, ctx):
    """Surowy wiersz -> typy, pola obliczane i kolumna __bledy."""
    row, errors = {}, []
    for f in CONFIG["fields"]:
        cleaned = apply_transform(raw.get(f["name"]), f.get("transform"))
        v, err, extra = apply_type(cleaned, f)
        row[f["name"]] = cleaned if err and f.get("onError") == "raw" else v
        if extra:
            row.update(extra)
        if err:
            errors.append("%s: %s" % (f["name"], err))
    for f in CONFIG["computed"]:
        v, err, _ = apply_type(compute_field(row, f["compute"], ctx), f)
        row[f["name"]] = v
        if err:
            errors.append("%s: %s" % (f["name"], err))
    if errors:
        row["__bledy"] = " | ".join(errors)
    return row


def row_key(row, key_fields):
    """Klucz deduplikacji: wybrane pola albo cały wiersz (bez kolumn technicznych __*)."""
    keys = key_fields or [k for k in row if not k.startswith("__")]
    return json.dumps([row.get(k) for k in keys], ensure_ascii=False, sort_keys=True, default=str)


def columns_of(rows):
    cols = []
    for r in rows:
        for k in r:
            if k not in cols:
                cols.append(k)
    return cols


def write_outputs(rows):
    """Zapis wyników do plików CSV (UTF-8 z BOM, dla Excela) i JSON — lokalnie."""
    cols = columns_of(rows)
    with open(CONFIG["output"]["csv"], "w", newline="", encoding="utf-8-sig") as fh:
        w = csv.DictWriter(fh, fieldnames=cols, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)
    with open(CONFIG["output"]["json"], "w", encoding="utf-8") as fh:
        json.dump(rows, fh, ensure_ascii=False, indent=2)
    print(ion_msg("saved", len(rows), CONFIG["output"]["csv"], CONFIG["output"]["json"]))


def get_path(obj, path):
    """Ścieżka w JSON w zapisie IonScrape (items[], offers[0].price, tags[], $).
    UPROSZCZENIE: bez typów Schema.org (Product.name) i bez cudzysłowów w kluczach."""
    p = re.sub(r"^\$\.?", "", str(path or "").strip())
    if not p or p == "[]":
        return obj
    cur, many = [obj], False
    for seg in p.split("."):
        m = re.fullmatch(r"([^\[\]]*)((?:\[\d*\])*)", seg)
        if not m:
            return None
        nxt = []
        for c in cur:
            v = c.get(m.group(1)) if m.group(1) and isinstance(c, dict) else (c if not m.group(1) else None)
            vs = [v]
            for idx in re.findall(r"\[\d*\]", m.group(2)):
                out = []
                for x in vs:
                    if not isinstance(x, list):
                        continue
                    if idx == "[]":
                        many = True
                        out.extend(x)
                    else:
                        i = int(idx[1:-1])
                        out.append(x[i] if i < len(x) else None)
                vs = out
            nxt.extend(vs)
        cur = nxt
    return [x for x in cur if x is not None] if many else (cur[0] if cur else None)


def records_of(data, records_path):
    if records_path:
        r = get_path(data, records_path)
        return r if isinstance(r, list) else ([] if r is None else [r])
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        for v in data.values():
            if isinstance(v, list) and v and isinstance(v[0], dict):
                return v
    return []


def record_value(rec, path):
    v = get_path(rec, path)
    if isinstance(v, list):
        return " | ".join(json.dumps(x, ensure_ascii=False) if isinstance(x, (dict, list)) else str(x) for x in v)
    if isinstance(v, dict):
        return json.dumps(v, ensure_ascii=False)
    return v


def endpoint_url(ep, page_index, cursor=None):
    n = ep["paging"]["from"] + page_index * ep["paging"]["step"]
    url = ep["url"].replace("{n}", str(n)).replace("{offset}", str(n))
    return url.replace("{cursor}", "" if cursor is None else urllib.parse.quote(str(cursor), safe=""))
`;

  global.IonScrape.Codegen.PY_HELPERS = HELPERS;
})(typeof window !== 'undefined' ? window : self);

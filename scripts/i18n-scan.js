#!/usr/bin/env node
/*
 * IonScrape — inwentaryzacja napisów (lokalizacja PL/EN).
 *
 * Moduł z dwiema rolami:
 *  1) biblioteka dla testu tests/i18n.test.js (tokenizer literałów JS,
 *     wykrywanie polskich napisów, użycia kluczy t('…') / data-str="…"),
 *  2) CLI:  node scripts/i18n-scan.js [--all]
 *     wypisuje polskie literały w kodzie produkcyjnym wtyczki, które NIE są
 *     na liście dozwolonych wyjątków (scripts/i18n-allowlist.json) — czyli
 *     kandydatów do przeniesienia do _locales. Z --all wypisuje także
 *     dozwolone wyjątki (z powodem).
 *
 * Bez zależności (tylko Node) — wtyczka nie ma bundlera, skrypt nie trafia
 * do paczki ZIP.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// Katalogi z kodem produkcyjnym (to, co ładuje Chrome). lib/ to biblioteki
// wendorowane (SheetJS, Turndown, Readability) — nie skanujemy.
const PROD_DIRS = ['background', 'content', 'popup', 'options', 'shared'];
// Pliki, które SĄ źródłem napisów (wygenerowana mapa fallback) — pomijane.
const SKIP_FILES = new Set(['shared/strings.js']);

function listProdFiles(exts = ['.js', '.html']) {
  const out = [];
  const walk = (rel) => {
    const abs = path.join(ROOT, rel);
    for (const name of fs.readdirSync(abs).sort()) {
      const r = path.posix.join(rel, name);
      const st = fs.statSync(path.join(ROOT, r));
      if (st.isDirectory()) walk(r);
      else if (exts.includes(path.extname(name)) && !SKIP_FILES.has(r)) out.push(r);
    }
  };
  for (const d of PROD_DIRS) walk(d);
  return out;
}

// --- Tokenizer literałów JS ------------------------------------------------
// Uproszczony leksykalnie, ale wystarczający dla kodu wtyczki: pomija
// komentarze, rozpoznaje '…', "…", `…${…}…` (z zagnieżdżeniem) i literały
// regex (po operatorze / nawiasie / słowie kluczowym). Zwraca części
// statyczne szablonów jako osobne literały (kind: 'template').
const REGEX_PREV_KEYWORDS = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);

function tokenizeStrings(code) {
  const out = [];
  let i = 0;
  let line = 1;
  const n = code.length;
  let lastSig = ''; // ostatni znaczący znak/słowo (do odróżnienia regex od dzielenia)
  const stack = []; // dla szablonów: liczba otwartych { w ${ … }

  const push = (value, kind, startLine) => out.push({ value, kind, line: startLine });

  function readQuoted(q) {
    const startLine = line;
    let s = '';
    i++;
    while (i < n && code[i] !== q) {
      if (code[i] === '\\') {
        const nx = code[i + 1];
        if (nx === '\n') line++;
        s += code[i] + (nx || '');
        i += 2;
        continue;
      }
      if (code[i] === '\n') line++; // niepoprawne, ale nie gubimy licznika
      s += code[i++];
    }
    i++;
    push(unescape(s), q === '"' ? 'double' : 'single', startLine);
    lastSig = 'str';
  }

  function readTemplateChunk() {
    // i wskazuje na pierwszy znak PO ` albo po } zamykającym ${…}
    const startLine = line;
    let s = '';
    while (i < n) {
      const c = code[i];
      if (c === '\\') {
        s += c + (code[i + 1] || '');
        if (code[i + 1] === '\n') line++;
        i += 2;
        continue;
      }
      if (c === '`') {
        i++;
        push(unescape(s), 'template', startLine);
        lastSig = 'str';
        return 'end';
      }
      if (c === '$' && code[i + 1] === '{') {
        i += 2;
        push(unescape(s), 'template', startLine);
        stack.push(0);
        lastSig = '(';
        return 'expr';
      }
      if (c === '\n') line++;
      s += c;
      i++;
    }
    push(unescape(s), 'template', startLine);
    return 'end';
  }

  function readRegex() {
    i++;
    let inClass = false;
    while (i < n) {
      const c = code[i];
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === '\n') break;
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) {
        i++;
        break;
      }
      i++;
    }
    while (i < n && /[a-z]/i.test(code[i])) i++;
    lastSig = 'regex';
  }

  while (i < n) {
    const c = code[i];
    if (c === '\n') {
      line++;
      i++;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      i++;
      continue;
    }
    if (c === '/' && code[i + 1] === '/') {
      while (i < n && code[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && code[i + 1] === '*') {
      i += 2;
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) {
        if (code[i] === '\n') line++;
        i++;
      }
      i += 2;
      continue;
    }
    if (c === "'" || c === '"') {
      readQuoted(c);
      continue;
    }
    if (c === '`') {
      i++;
      readTemplateChunk();
      continue;
    }
    if (c === '{' && stack.length) {
      stack[stack.length - 1]++;
      lastSig = '{';
      i++;
      continue;
    }
    if (c === '}' && stack.length) {
      if (stack[stack.length - 1] === 0) {
        stack.pop();
        i++;
        readTemplateChunk();
        continue;
      }
      stack[stack.length - 1]--;
      lastSig = '}';
      i++;
      continue;
    }
    if (c === '/') {
      const regexAllowed = !lastSig || /^[(,=:[!&|?{};+\-*%<>~^]$/.test(lastSig) || REGEX_PREV_KEYWORDS.has(lastSig);
      if (regexAllowed) {
        readRegex();
        continue;
      }
      lastSig = '/';
      i++;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let w = '';
      while (i < n && /[\w$]/.test(code[i])) w += code[i++];
      lastSig = w;
      continue;
    }
    if (/[0-9]/.test(c)) {
      while (i < n && /[\w.]/.test(code[i])) i++;
      lastSig = 'num';
      continue;
    }
    lastSig = c;
    i++;
  }
  return out;
}

function unescape(s) {
  return s.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/gs, (m, e) => {
    if (e[0] === 'u' && e[1] === '{') return String.fromCodePoint(parseInt(e.slice(2, -1), 16));
    if (e[0] === 'u' && e.length === 5) return String.fromCharCode(parseInt(e.slice(1), 16));
    if (e[0] === 'x' && e.length === 3) return String.fromCharCode(parseInt(e.slice(1), 16));
    return { n: '\n', t: '\t', r: '\r', '\n': '' }[e] ?? e;
  });
}

// --- Wykrywanie polskiego napisu ------------------------------------------
const PL_DIACRITICS = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/;
// Częste polskie słowa BEZ znaków diakrytycznych (żeby złapać „Zapisz”,
// „Brak danych”). Celowo bez słów dwuznacznych z angielskim (start, limit…).
const PL_WORDS = new Set(
  (
    'nie jest brak lub oraz albo przez dla tylko zapisz dodaj pobierz wczytaj anuluj zamknij pole pola strona strony stron ' +
    'przepis przepisu przepisy przepisow wiersz wiersze wierszy lista listy ustawienia zgoda zgody domena domeny domen adres adresy ' +
    'adresu plik pliku pliki wynik wyniki przebieg przebiegu przebiegi tak nowy nowa nowe kolumna kolumny elementy elementu ' +
    'uruchom zatrzymaj czekaj wpisz wybierz zaznacz harmonogram historia historii blad bledy tekst liczba cena obraz obrazy telefon ' +
    'zakres partia partii podstrona podstrony paginacja paginacji wiecej kopiuj schowka katalog nazwa selektor tabela tabele tabeli ' +
    'sekund minut godzin dni dzien ponownie zostanie zostaw kliknij wskaz najpierw teraz potem jako oraz przed albo ' +
    'odswiez karta karty karte zrzut druk ramka ramki ramke wartosc wartosci przycisk szukaj filtruj pokaz ukryj ' +
    'wlacz wylacz wlaczony wylaczony aktywny zablokowany gotowe trwa czeka zakonczono przerwano anulowano ' +
    'klasa klasy opis krok kroki notatka ocena tagi zapisano otworz edytuj wyslij'
  ).split(/\s+/)
);

function looksPolish(s) {
  if (!s || !/[A-Za-zÀ-ž]/.test(s)) return false;
  if (PL_DIACRITICS.test(s)) return true;
  const words = s.toLowerCase().match(/[a-z]+/g) || [];
  return words.some((w) => PL_WORDS.has(w));
}

// --- HTML -----------------------------------------------------------------
// Teksty węzłów i atrybuty widoczne dla użytkownika (title, placeholder,
// aria-label, alt, value przycisków). Bez jsdom — prosty skaner, wystarczy
// do HTML wtyczki (bez skryptów inline).
const HTML_ATTRS = ['title', 'placeholder', 'aria-label', 'alt', 'label'];

function scanHtml(html) {
  const found = [];
  const noComments = html.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
  const lineAt = (idx) => noComments.slice(0, idx).split('\n').length;
  // Teksty między tagami (poza <script>/<style>).
  const stripped = noComments.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, (m) => m.replace(/[^\n]/g, ' '));
  const textRe = />([^<]+)</g;
  let m;
  while ((m = textRe.exec(stripped))) {
    const txt = m[1].replace(/\s+/g, ' ').trim();
    if (txt && /[A-Za-zÀ-ž]/.test(txt)) found.push({ value: decodeEntities(txt), kind: 'text', line: lineAt(m.index) });
  }
  const attrRe = new RegExp(`\\s(${HTML_ATTRS.join('|')})="([^"]*)"`, 'g');
  while ((m = attrRe.exec(stripped))) {
    const v = m[2].trim();
    if (v && /[A-Za-zÀ-ž]/.test(v)) found.push({ value: decodeEntities(v), kind: `attr:${m[1]}`, line: lineAt(m.index) });
  }
  return found;
}

function decodeEntities(s) {
  return s.replace(/&(amp|lt|gt|quot|nbsp|#39);/g, (m, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', '#39': "'" })[e]);
}

// --- Użycia kluczy --------------------------------------------------------
// t('klucz') / L('klucz', …) / IonScrape.t("klucz") / IS.t('klucz'),
// data-str*="klucz" w HTML i w szablonach JS, __MSG_klucz__ w manifeście.
const CALL_RE = /(?:^|[^\w$.])(?:IonScrape\.t|IS\.t|S\.t|t|L|tr|msg)\(\s*['"`]([A-Za-z0-9_]+)['"`]/g;
const ATTR_RE = /data-str(?:-title|-placeholder|-aria|-rich)?=["']([A-Za-z0-9_]+)["']/g;

function findKeyUsages(code) {
  const keys = [];
  let m;
  CALL_RE.lastIndex = 0;
  while ((m = CALL_RE.exec(code))) keys.push(m[1]);
  ATTR_RE.lastIndex = 0;
  while ((m = ATTR_RE.exec(code))) keys.push(m[1]);
  return keys;
}

// --- Wyjątki --------------------------------------------------------------
function loadAllowlist() {
  const p = path.join(ROOT, 'scripts', 'i18n-allowlist.json');
  if (!fs.existsSync(p)) return { files: {}, literals: [] };
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

// Czy literał jest dozwolonym wyjątkiem? Lista ma dwie formy:
//  files:    { "ścieżka": "powód" } — cały plik wyłączony (np. dane do
//            rozpoznawania polskich dat, słowniki wykrywania CAPTCHA),
//  literals: [{ file, match (regex źródłowy), reason }] — pojedyncze literały.
function isAllowed(allow, file, value) {
  if (allow.files && Object.prototype.hasOwnProperty.call(allow.files, file)) return true;
  for (const rule of allow.literals || []) {
    if (rule.file !== '*' && rule.file !== file) continue;
    if (new RegExp(rule.match, 'u').test(value)) return true;
  }
  return false;
}

// Zwraca polskie literały w kodzie produkcyjnym: [{ file, line, value, kind, allowed }].
function scanProd() {
  const allow = loadAllowlist();
  const out = [];
  for (const file of listProdFiles()) {
    const code = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const items = file.endsWith('.html') ? scanHtml(code) : tokenizeStrings(code);
    for (const it of items) {
      if (!looksPolish(it.value)) continue;
      out.push({ file, line: it.line, value: it.value, kind: it.kind, allowed: isAllowed(allow, file, it.value) });
    }
  }
  return out;
}

module.exports = { ROOT, listProdFiles, tokenizeStrings, looksPolish, scanHtml, findKeyUsages, loadAllowlist, isAllowed, scanProd };

if (require.main === module) {
  const all = process.argv.includes('--all');
  const res = scanProd();
  const byFile = new Map();
  for (const r of res) {
    if (!all && r.allowed) continue;
    if (!byFile.has(r.file)) byFile.set(r.file, []);
    byFile.get(r.file).push(r);
  }
  for (const [file, list] of byFile) {
    console.log(`\n## ${file} (${list.length})`);
    for (const r of list) console.log(`  ${r.line}${r.allowed ? ' [wyjątek]' : ''}: ${JSON.stringify(r.value).slice(0, 160)}`);
  }
  const notAllowed = res.filter((r) => !r.allowed).length;
  console.log(`\nPolskie literały: ${res.length} (wyjątki: ${res.length - notAllowed}, do przeniesienia: ${notAllowed})`);
}

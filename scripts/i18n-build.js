#!/usr/bin/env node
/*
 * IonScrape — budowanie mapy napisów fallback z _locales.
 *
 * JEDYNYM źródłem napisów są pliki _locales/<język>/messages.json (format
 * chrome.i18n). Ten skrypt generuje z _locales/pl/messages.json mapę STR
 * wklejaną do shared/strings.js (między znacznikami <i18n-generated>) —
 * fallback dla środowisk bez chrome.i18n (testy jsdom, świat MAIN strony).
 * Ręcznie edytujesz WYŁĄCZNIE messages.json; potem:
 *
 *   node scripts/i18n-build.js          # regeneruje shared/strings.js
 *   node scripts/i18n-build.js --check  # tylko sprawdza (kod wyjścia 1 = rozjazd)
 *
 * Test tests/i18n.test.js sprawdza, że shared/strings.js jest zsynchronizowany.
 *
 * Mapa fallback trzyma napisy w postaci „po rozwinięciu placeholderów”:
 * $NAZWA$ → treść placeholdera ($1, $2…), a „$$” zostaje (runtime zamienia
 * je na „$” tak jak chrome.i18n.getMessage).
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const LOCALES = path.join(ROOT, '_locales');
const STRINGS_JS = path.join(ROOT, 'shared', 'strings.js');
const BEGIN = '// <i18n-generated>';
const END = '// </i18n-generated>';
const LANGS = ['pl', 'en', 'fr', 'es', 'de', 'it', 'ja', 'tr', 'ro', 'uk', 'pt_BR', 'pt_PT'];

const KEY_RE = /^[A-Za-z0-9_]+$/;
const PH_NAME_RE = /^[A-Za-z0-9_@]+$/;

function messagesPath(lang) {
  return path.join(LOCALES, lang, 'messages.json');
}

function readMessages(lang) {
  return JSON.parse(fs.readFileSync(messagesPath(lang), 'utf8'));
}

function writeMessages(lang, obj) {
  fs.mkdirSync(path.dirname(messagesPath(lang)), { recursive: true });
  fs.writeFileSync(messagesPath(lang), `${JSON.stringify(obj, null, 2)}\n`);
}

// Rozwija $NAZWA$ → treść placeholdera (jak ładowanie paczki w Chrome).
// Rzuca błąd przy niezdefiniowanym placeholderze — Chrome w takim wypadku
// w ogóle nie załaduje rozszerzenia („Variable $X$ used but not defined”).
function resolveMessage(entry, key = '?') {
  const phs = {};
  for (const [name, def] of Object.entries(entry.placeholders || {})) phs[name.toLowerCase()] = def.content;
  const msg = String(entry.message);
  let out = '';
  let i = 0;
  while (i < msg.length) {
    const c = msg[i];
    if (c === '$' && msg[i + 1] === '$') {
      out += '$$';
      i += 2;
      continue;
    }
    if (c === '$') {
      const end = msg.indexOf('$', i + 1);
      const name = end > i ? msg.slice(i + 1, end) : '';
      if (name && PH_NAME_RE.test(name)) {
        const content = phs[name.toLowerCase()];
        if (content === undefined) throw new Error(`${key}: placeholder $${name}$ użyty, ale niezdefiniowany`);
        out += content;
        i = end + 1;
        continue;
      }
      out += c;
      i++;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

// Numery podstawień ($1…$9) w napisie po rozwinięciu (bez „$$”).
function substitutionIndexes(resolved) {
  const set = new Set();
  const s = resolved.replace(/\$\$/g, '');
  const re = /\$([1-9])/g;
  let m;
  while ((m = re.exec(s))) set.add(Number(m[1]));
  return [...set].sort((a, b) => a - b);
}

// Zamiana napisu „pozycyjnego” ($1, $2…, dosłowne $) na wpis chrome.i18n:
// $1 → $NAZWA$ (placeholders.nazwa.content = "$1"), dosłowne „$” → „$$”.
function toChromeEntry(positional, phNames = [], description = '', examples = []) {
  const entry = { message: '' };
  const placeholders = {};
  let msg = '';
  const s = String(positional);
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '$' && /[1-9]/.test(s[i + 1] || '')) {
      const n = Number(s[i + 1]);
      const name = (phNames[n - 1] || `arg${n}`).replace(/[^A-Za-z0-9_]/g, '_').toLowerCase();
      msg += `$${name.toUpperCase()}$`;
      if (!placeholders[name]) {
        placeholders[name] = { content: `$${n}` };
        if (examples[n - 1] !== undefined && examples[n - 1] !== '') placeholders[name].example = String(examples[n - 1]);
      }
      i++;
      continue;
    }
    if (c === '$') {
      msg += '$$';
      continue;
    }
    msg += c;
  }
  entry.message = msg;
  if (description) entry.description = description;
  if (Object.keys(placeholders).length) entry.placeholders = placeholders;
  return entry;
}

// Odwrotność toChromeEntry: wpis → napis pozycyjny (dosłowne „$$” → „$”).
function toPositional(entry, key) {
  return resolveMessage(entry, key).replace(/\$\$/g, '$');
}

function placeholderNames(entry) {
  const names = [];
  for (const [name, def] of Object.entries(entry.placeholders || {})) {
    const m = /^\$([1-9])$/.exec(def.content);
    if (m) names[Number(m[1]) - 1] = name;
  }
  return names;
}

function buildMap(lang = 'pl') {
  const msgs = readMessages(lang);
  const map = {};
  for (const [key, entry] of Object.entries(msgs)) map[key] = resolveMessage(entry, key);
  return map;
}

function generatedBlock() {
  const map = buildMap('pl');
  const lines = Object.entries(map).map(([k, v]) => `    ${k}: ${JSON.stringify(v)},`);
  return [
    BEGIN,
    '  // NIE EDYTUJ RĘCZNIE — generowane przez scripts/i18n-build.js z _locales/pl/messages.json.',
    '  // Fallback dla środowisk bez chrome.i18n (testy jsdom, świat MAIN strony).',
    '  const STR = {',
    ...lines,
    '  };',
    `  ${END}`,
  ].join('\n');
}

function currentStringsJs() {
  return fs.readFileSync(STRINGS_JS, 'utf8');
}

function renderStringsJs(src = currentStringsJs()) {
  const a = src.indexOf(BEGIN);
  const b = src.indexOf(END);
  if (a < 0 || b < 0) throw new Error('shared/strings.js: brak znaczników <i18n-generated>');
  return src.slice(0, a) + generatedBlock() + src.slice(b + END.length);
}

function isInSync() {
  const src = currentStringsJs();
  return renderStringsJs(src) === src;
}

module.exports = {
  ROOT,
  LANGS,
  KEY_RE,
  messagesPath,
  readMessages,
  writeMessages,
  resolveMessage,
  substitutionIndexes,
  toChromeEntry,
  toPositional,
  placeholderNames,
  buildMap,
  renderStringsJs,
  isInSync,
  STRINGS_JS,
};

if (require.main === module) {
  if (process.argv.includes('--check')) {
    if (!isInSync()) {
      console.error('shared/strings.js NIE jest zsynchronizowany z _locales/pl/messages.json — uruchom: node scripts/i18n-build.js');
      process.exit(1);
    }
    console.log('shared/strings.js zsynchronizowany z _locales/pl/messages.json.');
  } else {
    fs.writeFileSync(STRINGS_JS, renderStringsJs());
    console.log(`Zapisano shared/strings.js (${Object.keys(buildMap('pl')).length} napisów).`);
  }
}

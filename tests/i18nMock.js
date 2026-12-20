/*
 * Atrapa chrome.i18n dla testów — ładuje PRAWDZIWE pliki
 * _locales/<język>/messages.json i odtwarza semantykę Chrome:
 *  - przy „ładowaniu paczki” rozwija placeholdery $NAZWA$ (bez rozróżniania
 *    wielkości liter) do ich treści ("$1"…); niezdefiniowany placeholder =
 *    błąd ładowania (Chrome odrzuca wtedy całe rozszerzenie),
 *  - getMessage(klucz, podstawienia) podstawia $1…$9 (brakujące = puste),
 *    „$$” → „$”, nieznany klucz → "" (pusty napis),
 *  - getUILanguage() zwraca język atrapy.
 * Implementacja celowo NIEZALEŻNA od shared/strings.js (fallback), żeby
 * testy porównujące oba tory coś znaczyły.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const cache = new Map();

function loadBundle(lang) {
  if (cache.has(lang)) return cache.get(lang);
  const file = path.join(ROOT, '_locales', lang, 'messages.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const bundle = new Map();
  for (const [key, entry] of Object.entries(raw)) {
    if (!/^[A-Za-z0-9_]+$/.test(key)) throw new Error(`[${lang}] niepoprawny klucz: ${key}`);
    if (typeof entry.message !== 'string') throw new Error(`[${lang}] ${key}: brak "message"`);
    const phs = new Map(Object.entries(entry.placeholders || {}).map(([n, d]) => [n.toLowerCase(), d.content]));
    const msg = entry.message.replace(/\$\$|\$([A-Za-z0-9_@]+)\$/g, (m, name) => {
      if (m === '$$') return '$$';
      if (!phs.has(name.toLowerCase())) throw new Error(`[${lang}] ${key}: Variable $${name}$ used but not defined.`);
      return phs.get(name.toLowerCase());
    });
    bundle.set(key.toLowerCase(), msg);
  }
  cache.set(lang, bundle);
  return bundle;
}

function substitute(msg, subs) {
  let out = '';
  for (let i = 0; i < msg.length; i++) {
    if (msg[i] !== '$') {
      out += msg[i];
      continue;
    }
    if (i + 1 >= msg.length) break;
    if (msg[i + 1] === '$') {
      while (msg[i + 1] === '$') {
        out += '$';
        i++;
      }
      continue;
    }
    const d = msg[i + 1];
    if (d >= '1' && d <= '9') {
      const v = subs[Number(d) - 1];
      if (v !== undefined) out += v;
    }
    i++;
  }
  return out;
}

// Zwraca obiekt zgodny z chrome.i18n. `lang` można zmieniać w locie:
// mock.setLanguage('en').
function makeI18n(lang = 'pl') {
  let current = lang;
  const calls = [];
  return {
    calls,
    setLanguage(l) {
      current = l;
    },
    getUILanguage: () => current,
    getMessage(key, substitutions) {
      calls.push(key);
      const bundle = loadBundle(current);
      const msg = bundle.get(String(key).toLowerCase());
      if (msg === undefined) return '';
      let subs = substitutions === undefined ? [] : Array.isArray(substitutions) ? substitutions : [substitutions];
      if (subs.length > 9) throw new Error('Substitutions array too long (max 9)');
      subs = subs.map((s) => String(s));
      return substitute(msg, subs);
    },
  };
}

module.exports = { makeI18n, loadBundle };

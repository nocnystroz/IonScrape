#!/usr/bin/env node
/*
 * IonScrape — dopisywanie napisów do _locales z pliku-fragmentu.
 *
 *   node scripts/i18n-merge.js fragment.json [kolejny.json…]
 *
 * Fragment to wygodniejszy do pisania zapis (podstawienia pozycyjne $1…$9,
 * dosłowny „$” bez ucieczki):
 *
 *   {
 *     "batchSaved": {
 *       "pl": "Zapisano $1 z $2 plików",
 *       "en": "Saved $1 of $2 files",
 *       "ph": ["count", "total"],          // nazwy placeholderów dla $1, $2… (opcjonalne)
 *       "ex": ["3", "10"],                 // przykłady (opcjonalne)
 *       "d": "Panel → partia URL-i: status" // opis dla tłumacza (opcjonalny)
 *     }
 *   }
 *
 * Zasady: nowy klucz wymaga "pl" i "en" z tym samym zbiorem $n. Dla
 * istniejącego klucza: podanie innego "pl" wymaga "replace": true; same
 * "en"/"ph"/"d" aktualizują wpis (np. tłumaczenie). Po scaleniu skrypt
 * regeneruje mapę fallback w shared/strings.js. Blokada pliku pozwala
 * uruchamiać go równolegle.
 */
const fs = require('fs');
const path = require('path');
const B = require('./i18n-build');

const LOCK = path.join(B.ROOT, '_locales', '.merge.lock');

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withLock(fn) {
  const started = Date.now();
  for (;;) {
    try {
      fs.mkdirSync(path.dirname(LOCK), { recursive: true });
      fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' });
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        if (Date.now() - fs.statSync(LOCK).mtimeMs > 60000) fs.unlinkSync(LOCK); // osierocona blokada
      } catch {
        /* ignoruj */
      }
      if (Date.now() - started > 120000) throw new Error('Nie udało się uzyskać blokady _locales/.merge.lock');
      sleep(100);
    }
  }
  try {
    return fn();
  } finally {
    try {
      fs.unlinkSync(LOCK);
    } catch {
      /* ignoruj */
    }
  }
}

function sameIdx(a, b) {
  return JSON.stringify(B.substitutionIndexes(a)) === JSON.stringify(B.substitutionIndexes(b));
}

function mergeFragment(frag, msgs, errors, stats) {
  for (const [key, f] of Object.entries(frag)) {
    if (!B.KEY_RE.test(key)) {
      errors.push(`${key}: klucz może zawierać tylko [A-Za-z0-9_]`);
      continue;
    }
    const exists = Object.prototype.hasOwnProperty.call(msgs.pl, key);
    // Chrome traktuje nazwy wiadomości bez rozróżniania wielkości liter.
    const clash = !exists && Object.keys(msgs.pl).find((k) => k.toLowerCase() === key.toLowerCase());
    if (clash) {
      errors.push(`${key}: koliduje z istniejącym kluczem ${clash} (Chrome nie rozróżnia wielkości liter w kluczach)`);
      continue;
    }
    const oldPl = exists ? B.toPositional(msgs.pl[key], key) : null;
    const oldEn = exists && msgs.en[key] ? B.toPositional(msgs.en[key], key) : null;
    const pl = f.pl !== undefined ? String(f.pl) : oldPl;
    const en = f.en !== undefined ? String(f.en) : oldEn;
    if (pl == null || en == null) {
      errors.push(`${key}: nowy klucz wymaga "pl" i "en"`);
      continue;
    }
    if (exists && f.pl !== undefined && pl !== oldPl && !f.replace) {
      errors.push(`${key}: klucz już istnieje z innym tekstem PL („${oldPl.slice(0, 60)}”) — użyj innej nazwy albo "replace": true`);
      continue;
    }
    if (!pl.trim() || !en.trim()) {
      errors.push(`${key}: pusty napis`);
      continue;
    }
    if (!sameIdx(pl, en)) {
      errors.push(`${key}: różne podstawienia PL ${JSON.stringify(B.substitutionIndexes(pl))} vs EN ${JSON.stringify(B.substitutionIndexes(en))}`);
      continue;
    }
    const ph = f.ph || (exists ? B.placeholderNames(msgs.pl[key]) : []);
    const ex = f.ex || [];
    const d = f.d !== undefined ? f.d : exists ? msgs.pl[key].description || '' : '';
    const dEn = f.dEn !== undefined ? f.dEn : d;
    msgs.pl[key] = B.toChromeEntry(pl, ph, d, ex);
    msgs.en[key] = B.toChromeEntry(en, ph, dEn, ex);
    stats[exists ? 'updated' : 'added']++;
  }
}

function main(files) {
  return withLock(() => {
    const msgs = {};
    for (const l of B.LANGS) msgs[l] = fs.existsSync(B.messagesPath(l)) ? B.readMessages(l) : {};
    const errors = [];
    const stats = { added: 0, updated: 0 };
    for (const file of files) {
      const frag = JSON.parse(fs.readFileSync(file, 'utf8'));
      mergeFragment(frag, msgs, errors, stats);
    }
    if (errors.length) {
      console.error(`Błędy (${errors.length}) — nic nie zapisano:\n  ${errors.join('\n  ')}`);
      process.exitCode = 1;
      return;
    }
    for (const l of B.LANGS) B.writeMessages(l, msgs[l]);
    fs.writeFileSync(B.STRINGS_JS, B.renderStringsJs());
    console.log(`Scalono: dodano ${stats.added}, zaktualizowano ${stats.updated}. Kluczy: ${Object.keys(msgs.pl).length}. shared/strings.js zregenerowany.`);
  });
}

module.exports = { mergeFragment };

if (require.main === module) {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error('Użycie: node scripts/i18n-merge.js fragment.json [...]');
    process.exit(2);
  }
  main(files);
}

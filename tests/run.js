#!/usr/bin/env node
/*
 * Runner testów IonScrape.  Uruchomienie:  npm test
 *
 * Testy ładują REALNE pliki wtyczki do środowiska jsdom (tą samą metodą, co
 * chrome.scripting.executeScript wstrzykuje je na stronę), więc sprawdzają
 * kod produkcyjny, a nie jego kopię.
 */
const { summary } = require('./helpers');

const SUITES = [
  './selectorEngine.test.js',
  './listDetector.test.js',
  './extractor.test.js',
  './paginator.test.js',
  './listHighlight.test.js',
  './contentScript.test.js',
  './background.test.js',
  './export.test.js',
  './permissions.test.js',
  './popup.test.js',
];

(async () => {
  console.log('IonScrape — testy jednostkowe');
  for (const file of SUITES) {
    const run = require(file);
    await run();
  }
  process.exit(summary() ? 0 : 1);
})().catch((err) => {
  console.error('\nRunner przerwany błędem:', err);
  process.exit(1);
});

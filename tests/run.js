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
  './shared.test.js',
  './fieldTypes.test.js',
  './shadowDom.test.js',
  './background.test.js',
  './taskRunner.test.js',
  './typesBackground.test.js',
  './urlList.test.js',
  './batch.test.js',
  './export.test.js',
  './extractors.test.js',
  './quickExtract.test.js',
  './markdown.test.js',
  './screenshot.test.js',
  './permissions.test.js',
  './popup.test.js',
  './quickPanel.test.js',
  './fieldsPanel.test.js',
  './options.test.js',
  './validation.test.js',
  './structuredData.test.js',
  './netHook.test.js',
  './endpoint.test.js',
  './structPanel.test.js',
  './codegen.test.js',
  './webhook.test.js',
  './automation.test.js',
  './automationRunner.test.js',
  './automationPanel.test.js',
  './annotations.test.js',
  './pageLayer.test.js',
  './layerPanel.test.js',
  './i18n.test.js',
  './wipe.test.js',
  './uxShell.test.js',
  './ux046.test.js',
  './release047.test.js',
  './release048.test.js',
  './rating.test.js',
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

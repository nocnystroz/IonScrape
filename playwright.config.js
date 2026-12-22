// Konfiguracja dymnego testu E2E (v0.1.47): prawdziwy Chromium z Playwrighta
// z załadowaną wtyczką. Uruchomienie: npm run test:e2e (patrz e2e/README.md).
// Plik i katalog e2e/ NIE trafiają do paczki ZIP (scripts/build-zip.sh).
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: 'e2e-report' }]] : 'list',
  use: { trace: 'retain-on-failure' },
});

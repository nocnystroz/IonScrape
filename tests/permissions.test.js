/*
 * Testy logiki uprawnień domenowych — najważniejszej z punktu widzenia
 * bezpieczeństwa części wtyczki (whitelist "jedna domena na raz").
 */
const fs = require('fs');
const path = require('path');
const { suite, assertEqual, assertDeepEqual, assertTrue } = require('./helpers');

const ROOT = path.join(__dirname, '..');

function loadPermissions() {
  const win = {};
  new Function('window', 'URL', fs.readFileSync(path.join(ROOT, 'shared/permissions.js'), 'utf8'))(win, URL);
  return win.IonScrape.Permissions;
}

module.exports = function run() {
  suite('permissions — budowanie wzorca origin z URL');

  const P = loadPermissions();

  assertEqual(P.originFromUrl('https://example.com/a/b?c=1'), 'https://example.com/*', 'https URL → wzorzec origin');
  assertEqual(P.originFromUrl('http://sub.example.co.uk/x'), 'http://sub.example.co.uk/*', 'zachowuje protokół i pełną nazwę hosta');
  assertEqual(P.originFromUrl('chrome://extensions'), null, 'strony wewnętrzne przeglądarki są odrzucane');
  assertEqual(P.originFromUrl('file:///home/user/a.html'), null, 'file:// jest odrzucane');
  assertEqual(P.originFromUrl('nieprawidłowy'), null, 'niepoprawny URL zwraca null zamiast rzucać wyjątkiem');

  suite('permissions — walidacja ręcznie wpisanej domeny');

  // Regresja bezpieczeństwa: bez walidacji wpisanie "*" budowało wzorzec
  // "https://*/*", czyli prośbę o dostęp do WSZYSTKICH stron — całkowicie
  // omijając sens whitelisty "jedna domena na raz".
  assertDeepEqual(P.originsForHostname('*'), [], 'gwiazdka jest odrzucana');
  assertDeepEqual(P.originsForHostname('*.com'), [], 'wildcard w domenie jest odrzucany');
  assertDeepEqual(P.originsForHostname(''), [], 'pusta wartość jest odrzucana');
  assertDeepEqual(P.originsForHostname('   '), [], 'same białe znaki są odrzucane');
  assertDeepEqual(P.originsForHostname('exa mple.com'), [], 'nazwa hosta ze spacją jest odrzucana');

  assertDeepEqual(
    P.originsForHostname('example.com'),
    ['https://example.com/*', 'http://example.com/*'],
    'poprawna domena daje wzorce https i http'
  );
  assertTrue(P.originsForHostname('sub.example.co.uk').length === 2, 'poddomena wielopoziomowa jest akceptowana');
  assertTrue(P.originsForHostname('localhost').length === 2, 'localhost jest akceptowany');
  assertTrue(P.originsForHostname('127.0.0.1').length === 2, 'adres IP jest akceptowany');
  assertDeepEqual(
    P.originsForHostname('https://example.com/sciezka'),
    ['https://example.com/*', 'http://example.com/*'],
    'protokół i ścieżka są obcinane z wklejonego adresu'
  );

  suite('permissions — nazwa hosta ze wzorca origin');

  assertEqual(P.hostnameFromOrigin('https://example.com/*'), 'example.com', 'wyciąga nazwę hosta ze wzorca');
  assertTrue(P.isValidHostname('example.com'), 'poprawna domena przechodzi walidację');
  assertTrue(!P.isValidHostname('*'), 'gwiazdka nie przechodzi walidacji');
};

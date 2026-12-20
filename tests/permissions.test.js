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

  // Uprawnienia manifestu — zasada prywatności: żadnego stałego dostępu do
  // stron. v0.1.33 dodaje WYŁĄCZNIE "alarms" (harmonogram i keepalive
  // zadań w tle); to uprawnienie nie daje dostępu do żadnych danych stron.
  suite('manifest — uprawnienia');
  {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
    assertTrue(manifest.permissions.includes('alarms'), 'manifest deklaruje „alarms” (harmonogram + keepalive zadań)');
    assertTrue(!manifest.host_permissions, 'BRAK stałych host_permissions — dostęp do domen tylko po zgodzie użytkownika');
    assertTrue(!manifest.content_scripts, 'BRAK statycznych content_scripts — wstrzykiwanie tylko dynamiczne po zgodzie');
    assertTrue(!manifest.permissions.includes('unlimitedStorage'), 'bez „unlimitedStorage” — historia mieści się w budżecie chrome.storage.local');
    assertTrue(!manifest.permissions.includes('tabs') && !manifest.permissions.includes('webNavigation'), 'bez szerokich uprawnień „tabs”/„webNavigation”');
    assertEqual(JSON.stringify(manifest.optional_host_permissions), JSON.stringify(['http://*/*', 'https://*/*']), 'domeny wyłącznie jako opcjonalne uprawnienia (zgoda per domena)');
  }

  // v0.1.35 (zrzuty ekranu i druk): JEDYNE nowe uprawnienie to
  // „contextMenus” (menu PPM). Zrzut działa przez captureVisibleTab
  // + activeTab — bez `debugger` (który dawałby pełną kontrolę nad kartą
  // i ostrzeżenie „wtyczka debuguje tę przeglądarkę”).
  suite('manifest — zrzuty ekranu bez „debugger” (regresja)');
  {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
    const all = [...(manifest.permissions || []), ...(manifest.optional_permissions || [])];
    assertTrue(!all.includes('debugger'), 'manifest NIE deklaruje uprawnienia „debugger” (ani wymaganego, ani opcjonalnego)');
    assertTrue(manifest.permissions.includes('contextMenus'), 'manifest deklaruje „contextMenus” (menu PPM: zrzut/druk)');
    assertTrue(!all.includes('tabCapture') && !all.includes('desktopCapture') && !all.includes('offscreen'), 'bez „tabCapture”/„desktopCapture”/„offscreen” — wystarcza captureVisibleTab + activeTab');
    assertTrue(!all.includes('<all_urls>') && !(manifest.host_permissions || []).length, 'bez <all_urls> i bez stałych host_permissions');
    // Kod też nie może sięgać po chrome.debugger (np. „na próbę”).
    const walk = (dir) =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
        const p = path.join(dir, d.name);
        if (d.isDirectory()) return ['lib', 'node_modules', 'tests', '.git'].includes(d.name) ? [] : walk(p);
        return d.name.endsWith('.js') ? [p] : [];
      });
    const offenders = walk(ROOT).filter((f) => /chrome\.debugger\b/.test(fs.readFileSync(f, 'utf8')));
    assertDeepEqual(offenders.map((f) => path.relative(ROOT, f)), [], 'żaden plik wtyczki nie używa chrome.debugger');
  }

  {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
    assertDeepEqual(
      manifest.permissions,
      ['storage', 'activeTab', 'scripting', 'downloads', 'sidePanel', 'alarms', 'contextMenus'],
      'pełna lista uprawnień jest dokładnie taka, jak oczekiwana (nowe uprawnienie = świadoma zmiana testu)'
    );
    // v0.1.39: alerty danych przez badge na ikonie (chrome.action) i listę w Ustawieniach —
    // świadomie BEZ uprawnienia „notifications” (minimalne uprawnienia).
    assertTrue(!(manifest.permissions || []).includes('notifications') && !(manifest.optional_permissions || []).includes('notifications'), 'bez uprawnienia „notifications” — alerty tylko w panelu, Ustawieniach i na badge');
    assertTrue(!(manifest.permissions || []).includes('debugger'), 'bez „debugger”');
  }

  // v0.1.40 (dane strukturalne + podsłuch JSON): podsłuch działa przez hook
  // w MAIN world wstrzykiwany chrome.scripting (już posiadane „scripting”),
  // BEZ webRequest/declarativeNetRequest/webNavigation/debugger/tabs — i bez
  // żadnego nowego uprawnienia.
  suite('manifest — podsłuch JSON bez webRequest/debugger/declarativeNetRequest (regresja)');
  {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
    const all = [...(manifest.permissions || []), ...(manifest.optional_permissions || [])];
    const forbidden = all.filter((p) => /^(webRequest|webRequestBlocking|webRequestAuthProvider|declarativeNetRequest.*|webNavigation|debugger|tabs|unlimitedStorage|proxy|cookies|<all_urls>)$/.test(p));
    assertDeepEqual(forbidden, [], 'brak webRequest*/declarativeNetRequest*/webNavigation/debugger/tabs/cookies/unlimitedStorage');
    assertTrue(!manifest.host_permissions && !manifest.content_scripts, 'bez stałych host_permissions i bez content_scripts w manifeście');
    assertTrue(!manifest.declarative_net_request && !manifest.externally_connectable && !manifest.web_accessible_resources, 'bez reguł DNR, externally_connectable i web_accessible_resources (strona nie ma kanału do wtyczki)');
    assertDeepEqual(manifest.permissions, ['storage', 'activeTab', 'scripting', 'downloads', 'sidePanel', 'alarms', 'contextMenus'], 'lista uprawnień bez zmian w v0.1.40');
    const walk = (dir) =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
        const p = path.join(dir, d.name);
        if (d.isDirectory()) return ['lib', 'node_modules', 'tests', '.git', 'dist', 'temp'].includes(d.name) ? [] : walk(p);
        return d.name.endsWith('.js') ? [p] : [];
      });
    const files = walk(ROOT).map((f) => ({ rel: path.relative(ROOT, f), code: fs.readFileSync(f, 'utf8') }));
    const apis = files.filter((f) => /chrome\.(webRequest|declarativeNetRequest|webNavigation|debugger|cookies|proxy)/.test(f.code)).map((f) => f.rel);
    assertDeepEqual(apis, [], 'kod wtyczki nie używa chrome.webRequest/declarativeNetRequest/webNavigation/debugger/cookies/proxy');
    // Wstrzyknięcie do MAIN world wyłącznie jako FUNKCJA (func), nigdy tekst kodu.
    const mainWorld = files.filter((f) => /world:\s*'MAIN'/.test(f.code));
    assertDeepEqual(mainWorld.map((f) => f.rel).sort(), ['popup/modules/structStep.js'], 'MAIN world używa tylko panel (karta podsłuchu)');
    const blocks = mainWorld.flatMap((f) => f.code.split('executeScript(').slice(1).map((x) => x.slice(0, 400))).filter((x) => /world:\s*'MAIN'/.test(x));
    assertTrue(blocks.length >= 2 && blocks.every((x) => /func:\s*NH\(\)\.mainWorld(Hook|Stop)/.test(x) && !/code\s*:/.test(x)), 'każde executeScript z world MAIN podaje func: NetHook.mainWorldHook/Stop (bez „code”)');
    assertTrue(!files.some((f) => /registerContentScripts/.test(f.code)), 'bez dynamicznej rejestracji content scriptów (registerContentScripts)');
  }
};

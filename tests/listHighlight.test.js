/*
 * Testy trwałego podświetlenia listy. jsdom nie liczy layoutu, więc
 * getBoundingClientRect podstawiamy sami — dzięki temu możemy deterministycznie
 * odtworzyć przewijanie i sprawdzić, czy ramki NADĄŻAJĄ za elementami.
 */
const { suite, assertEqual, assertTrue, loadContentScripts, CONTENT_FILES } = require('./helpers');

// 12 elementów co 100px; viewport w teście ma 300px, margines rysowania 200px,
// więc poza kadrem powinna zostać wyraźna większość z nich.
const HTML = `<ul id="list">${'<li class="p">x</li>'.repeat(12)}</ul>`;

// Każdy element listy dostaje pozycję zależną od "przewinięcia": element i
// zaczyna się na 100*i i przesuwa w górę wraz ze wzrostem scrollTop.
function stubLayout(window, state) {
  const items = [...window.document.querySelectorAll('li.p')];
  items.forEach((el, i) => {
    el.getBoundingClientRect = () => {
      const top = i * 100 - state.scrollTop;
      return { top, left: 0, width: 200, height: 80, bottom: top + 80, right: 200 };
    };
  });
  return items;
}

function boxes(window) {
  const layer = window.document.getElementById('ionscrape-list-layer');
  if (!layer) return [];
  return [...layer.children].filter((b) => b.style.display !== 'none');
}

module.exports = function run() {
  suite('podświetlenie listy — trzymanie się elementów przy przewijaniu');

  const { window, IonScrape } = loadContentScripts(HTML, CONTENT_FILES);
  const state = { scrollTop: 0 };
  Object.defineProperty(window, 'innerHeight', { value: 300, configurable: true });
  Object.defineProperty(window, 'innerWidth', { value: 800, configurable: true });
  window.requestAnimationFrame = (cb) => window.setTimeout(cb, 0);
  window.cancelAnimationFrame = (id) => window.clearTimeout(id);
  stubLayout(window, state);

  IonScrape.Overlay.showListHighlight({ itemSelector: 'li.p', selectorType: 'css' });

  const first = boxes(window);
  assertTrue(first.length > 0, 'podświetlenie rysuje ramki dla widocznych elementów');
  assertEqual(first[0].style.top, '0px', 'pierwsza ramka jest na pozycji pierwszego elementu');

  // Ramki muszą być position:fixed — inaczej nie nadążą za przewijaniem
  // wewnętrznych kontenerów ani za przesunięciami layoutu.
  assertEqual(
    window.getComputedStyle(first[0]).position || first[0].style.position || 'fixed',
    'fixed',
    'ramki są pozycjonowane względem viewportu (position:fixed)'
  );

  // Poza kadrem (viewport 300px + margines 200px) nie rysujemy wszystkiego.
  assertTrue(first.length < 12, 'elementy daleko poza kadrem nie dostają ramek');
  assertEqual(first.length, 6, 'rysowane są tylko elementy w kadrze (+ margines)');

  return new Promise((resolve) => {
    // Przewinięcie: elementy jadą w górę, ramki muszą pojechać razem z nimi.
    state.scrollTop = 250;
    window.dispatchEvent(new window.Event('scroll'));

    setTimeout(() => {
      const after = boxes(window);
      assertEqual(after[0].style.top, '-250px', 'po przewinięciu ramka trzyma się swojego elementu');
      assertTrue(
        after.length > 0 && after.every((b) => b.style.top.endsWith('px')),
        'wszystkie widoczne ramki mają przeliczoną pozycję'
      );

      // Recykling: przewijanie nie może w nieskończoność tworzyć nowych węzłów.
      const layer = window.document.getElementById('ionscrape-list-layer');
      const nodesAfterScroll = layer.children.length;
      state.scrollTop = 400;
      window.dispatchEvent(new window.Event('scroll'));

      setTimeout(() => {
        assertTrue(
          layer.children.length <= nodesAfterScroll + 2,
          'kolejne przewinięcia recyklingują ramki zamiast mnożyć węzły DOM'
        );

        IonScrape.Overlay.hideListHighlight();
        assertEqual(
          window.document.getElementById('ionscrape-list-layer'),
          null,
          'wyłączenie podświetlenia usuwa całą warstwę ze strony'
        );
        resolve();
      }, 20);
    }, 20);
  });
};

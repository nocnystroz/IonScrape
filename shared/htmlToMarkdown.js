/*
 * IonScrape — konwersja HTML → Markdown w PANELU (strona rozszerzenia), na
 * HTML-u przekazanym przez content script (content/htmlSnapshot.js).
 * NIE w service workerze — tam nie ma DOMParser.
 *
 * Biblioteki zwendorowane w /lib (bez CDN, ładowane przez <script> w
 * popup.html): Turndown + turndown-plugin-gfm (MIT) i @mozilla/readability
 * (Apache-2.0). Licencje: lib/TURNDOWN-LICENSE, lib/TURNDOWN-PLUGIN-GFM-LICENSE,
 * lib/READABILITY-LICENSE.
 *
 * DOMParser tworzy dokument „bezwładny”: skrypty się nie wykonują, zasoby
 * się nie ładują, a sam dokument nigdy nie trafia do DOM panelu.
 *
 * Tryby:
 *  - 'element' → samo Turndown na wskazanym fragmencie,
 *  - 'page'    → Readability (treść główna artykułu), potem Turndown;
 *                gdy Readability nic nie znajdzie — Turndown na <body>.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  function libs() {
    return {
      Turndown: global.TurndownService,
      gfm: global.turndownPluginGfm && global.turndownPluginGfm.gfm,
      Readability: global.Readability,
      DOMParser: global.DOMParser,
    };
  }

  function createTurndown() {
    const { Turndown, gfm } = libs();
    if (typeof Turndown !== 'function') throw new Error((global.IonScrape.t || ((k) => k))('cxMdNoTurndown'));
    const td = new Turndown({
      headingStyle: 'atx',
      codeBlockStyle: 'fenced',
      bulletListMarker: '-',
      emDelimiter: '_',
      hr: '---',
    });
    if (gfm) td.use(gfm);
    td.remove(['script', 'style', 'noscript', 'template']);
    return td;
  }

  function parse(html, url) {
    const { DOMParser } = libs();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    // Adres bazowy = adres strony (linki są już absolutne, ale Readability
    // i tak „naprawia” adresy względem baseURI dokumentu).
    if (url && doc.head) {
      for (const b of [...doc.querySelectorAll('base')]) b.remove();
      const base = doc.createElement('base');
      base.setAttribute('href', url);
      doc.head.insertBefore(base, doc.head.firstChild);
    }
    return doc;
  }

  function header(title, url, withTitle) {
    const t = global.IonScrape.t || ((k) => k);
    const lines = [];
    if (withTitle && title) lines.push(`# ${String(title).replace(/\s+/g, ' ').trim()}`, '');
    if (url) lines.push(`${t('mdSourceLabel')}: <${url}>`, '');
    return lines.join('\n');
  }

  /*
   * convert({ html, url, title, mode }) → { markdown, title, usedReadability }
   */
  function convert({ html, url, title, mode }) {
    const td = createTurndown();
    if (mode === 'element') {
      const doc = parse(`<!doctype html><html><head></head><body>${html}</body></html>`, url);
      const body = td.turndown(doc.body).trim();
      return { markdown: body ? `${header(title, url, false)}\n${body}\n` : '', title, usedReadability: false };
    }

    const doc = parse(html, url);
    const { Readability } = libs();
    let article = null;
    if (typeof Readability === 'function') {
      try {
        article = new Readability(doc).parse();
      } catch {
        article = null;
      }
    }
    let body;
    let finalTitle = title;
    if (article && article.content) {
      const articleDoc = parse(`<!doctype html><html><head></head><body>${article.content}</body></html>`, url);
      body = td.turndown(articleDoc.body).trim();
      finalTitle = article.title || title;
    } else {
      // Readability zmienia dokument — do zapasowej ścieżki parsujemy od nowa.
      const fresh = parse(html, url);
      body = td.turndown(fresh.body || fresh.documentElement).trim();
    }
    return {
      markdown: body ? `${header(finalTitle, url, true)}\n${body}\n` : '',
      title: finalTitle,
      usedReadability: !!(article && article.content),
    };
  }

  global.IonScrape.HtmlToMarkdown = { convert, createTurndown };
})(window);

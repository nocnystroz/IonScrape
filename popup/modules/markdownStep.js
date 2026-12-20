/*
 * IonScrape — „Zapisz stronę lub element jako Markdown” oraz „Otwórz w
 * r.jina.ai”.
 *
 * Markdown: content script robi migawkę HTML (na klonie: czyszczenie z
 * popupów, absolutne adresy, bez script/style — content/htmlSnapshot.js),
 * a konwersja (Readability + Turndown) odbywa się TUTAJ, w panelu
 * (shared/htmlToMarkdown.js). Działa wyłącznie na zatwierdzonych domenach —
 * przed każdą akcją sprawdzamy aktualną zgodę, tak jak reszta wtyczki.
 *
 * r.jina.ai: jedna z DWÓCH funkcji (obok webhooka, v0.1.41), która kieruje dane do zewnętrznej
 * usługi — i tylko po jego kliknięciu. Otwiera zwykłą kartę
 * (chrome.tabs.create, bez nowych uprawnień); sama wtyczka niczego nie
 * wysyła.
 *
 * Wszystkie napisy: shared/strings.js (IonScrape.t).
 */
(function () {
  const P = window.IonPopup;
  const { MSG, Permissions, state, els } = P;
  const t = (...a) => IonScrape.t(...a);

  const PREVIEW_CHARS = 4000;
  const JINA_PREFIX = 'https://r.jina.ai/';

  state.markdown = null; // { text, title }

  function setStatus(text) {
    els.mdStatus.textContent = text || '';
  }

  function isHttpUrl(url) {
    return /^https?:\/\//i.test(String(url || ''));
  }

  P.renderMarkdownCard = function renderMarkdownCard() {
    if (!els.markdownCard) return;
    const url = state.tab && state.tab.url;
    if (!isHttpUrl(url)) {
      els.markdownCard.style.display = 'none';
      return;
    }
    els.markdownCard.style.display = '';
    const allowed = !!state.domainApproved;
    els.btnMdPick.disabled = !allowed || state.picking === 'markdown';
    els.btnMdPage.disabled = !allowed;
    if (!allowed) setStatus(t('mdErrorNoAccess'));
    else if (els.mdStatus.textContent === t('mdErrorNoAccess')) setStatus('');
  };

  P.resetMarkdown = function resetMarkdown() {
    state.markdown = null;
    if (!els.mdResult) return;
    els.mdResult.style.display = 'none';
    els.mdPreview.textContent = '';
    setStatus('');
  };

  // Zgoda na domenę sprawdzana NA BIEŻĄCO (mogła zostać cofnięta
  // w Ustawieniach) + upewnienie się, że content script jest na karcie.
  async function ensureAccess() {
    if (!state.origin || !(await Permissions.contains([state.origin]))) {
      state.domainApproved = false;
      setStatus(t('mdErrorNoAccess'));
      return false;
    }
    if (!state.contentReady) await P.ensureContentInjected();
    if (!state.contentReady) {
      setStatus(t('mdErrorNoContent'));
      return false;
    }
    return true;
  }

  function handleSnapshot(res) {
    if (!res) return setStatus(t('mdErrorNoContent'));
    if (res.cancelled) return setStatus(t('mdStatusCancelled'));
    if (res.error === 'too-large') return setStatus(t('mdErrorTooLarge', res.sizeMb));
    if (res.error) return setStatus(t('mdErrorConvert', res.error));

    let out;
    try {
      out = IonScrape.HtmlToMarkdown.convert({ html: res.html, url: res.url, title: res.title, mode: res.mode });
    } catch (err) {
      return setStatus(t('mdErrorConvert', (err && err.message) || String(err)));
    }
    if (!out.markdown) return setStatus(t('mdErrorEmpty'));

    state.markdown = { text: out.markdown, title: res.title || out.title || state.hostname };
    els.mdPreview.textContent =
      out.markdown.length > PREVIEW_CHARS ? `${out.markdown.slice(0, PREVIEW_CHARS)}\n…` : out.markdown;
    els.mdResult.style.display = '';
    const parts = [t('mdStatusDone', IonScrape.plural('cntChar', out.markdown.length))];
    if (res.removed) parts.push(t('mdStatusRemoved', res.removed));
    if (res.mode === 'page' && !out.usedReadability) parts.push(t('mdStatusNoArticle'));
    setStatus(parts.join(' '));
  }

  P.onMarkdownPickElement = async function onMarkdownPickElement() {
    if (!(await ensureAccess())) return;
    const btn = els.btnMdPick;
    P.setPicking('markdown', btn);
    setStatus(t('mdStatusPicking'));
    const res = await P.sendToTab({ type: MSG.PICK_ELEMENT_HTML, clean: els.mdClean.checked });
    P.clearPicking(btn);
    if (res && !res.cancelled && !res.error) setStatus(t('mdStatusWorking'));
    handleSnapshot(res);
  };

  P.onMarkdownPage = async function onMarkdownPage() {
    if (!(await ensureAccess())) return;
    setStatus(t('mdStatusWorking'));
    const res = await P.sendToTab({ type: MSG.GET_PAGE_HTML, clean: els.mdClean.checked });
    handleSnapshot(res);
  };

  P.onMarkdownDownload = function onMarkdownDownload() {
    if (!state.markdown) return;
    const filename = IonScrape.Export.downloadMarkdownText(state.markdown.text, state.markdown.title);
    setStatus(t('mdStatusDownloaded', filename));
  };

  // Schowek: navigator.clipboard (strona rozszerzenia z gestem użytkownika),
  // a gdy niedostępny — klasyczny execCommand('copy') na ukrytym textarea.
  P.copyTextToClipboard = async function copyTextToClipboard(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // spadamy do execCommand
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand && document.execCommand('copy');
      ta.remove();
      return !!ok;
    } catch {
      return false;
    }
  };

  P.onMarkdownCopy = async function onMarkdownCopy() {
    if (!state.markdown) return;
    const ok = await P.copyTextToClipboard(state.markdown.text);
    setStatus(t(ok ? 'mdStatusCopied' : 'mdStatusCopyFailed'));
  };

  // Wyłącznie w reakcji na kliknięcie (podpięte tylko jako handler
  // przycisku). Adres czytamy świeżo z karty — strona mogła już zmienić URL.
  P.onOpenInJina = async function onOpenInJina() {
    if (!state.tab) return;
    let url = state.tab.url;
    try {
      const fresh = await chrome.tabs.get(state.tab.id);
      if (fresh && fresh.url) url = fresh.url;
    } catch {
      // karta mogła zostać zamknięta — zostajemy przy znanym adresie
    }
    if (!isHttpUrl(url)) {
      setStatus(t('jinaErrorUnsupported'));
      return;
    }
    await chrome.tabs.create({ url: JINA_PREFIX + url, active: true });
  };

  P.bindMarkdownEvents = function bindMarkdownEvents() {
    els.btnMdPick.addEventListener('click', P.onMarkdownPickElement);
    els.btnMdPage.addEventListener('click', P.onMarkdownPage);
    els.btnMdDownload.addEventListener('click', P.onMarkdownDownload);
    els.btnMdCopy.addEventListener('click', P.onMarkdownCopy);
    els.btnOpenJina.addEventListener('click', P.onOpenInJina);
  };
})();

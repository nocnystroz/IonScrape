/*
 * IonScrape — pasek „Oceń / Zgłoś błąd / ✕” na dole panelu (shared/rating.js).
 * Pojawia się wyłącznie po udanej akcji (plik zapisany, coś skopiowane,
 * obrazy pobrane) i nigdy po błędzie. Nie jest oknem modalnym i nie zabiera
 * fokusu. Każdy widzi to samo — bez pytania o zadowolenie.
 */
(function (global) {
  const P = global.IonPopup;
  const BAD = ['error', 'blocked', 'rejected'];
  let bar = null;

  function hide() {
    if (bar) bar.hidden = true;
  }

  const failedState = () => [P.state.job, P.state.batch].some((x) => x && BAD.includes(x.status));

  // Wynik akcji użytkownika: porażka chowa pasek, sukces może go pokazać.
  P.noteAction = async function noteAction(ok, now = Date.now()) {
    const R = IonScrape.Rating;
    if (!ok || failedState()) return hide();
    const s = await R.recordUse(now);
    if (bar && R.reviewUrl() && R.isEligible(s, now) && !failedState()) bar.hidden = false;
  };

  P.mountRatingBar = async function mountRatingBar(root) {
    const R = IonScrape.Rating;
    bar = root.querySelector('#ion-ratebar');
    if (!bar) return;
    const rate = bar.querySelector('#ion-ratebar-rate');
    const bug = bar.querySelector('#ion-ratebar-bug');
    rate.href = R.reviewUrl();
    bug.href = global.IonLayout.bugReportUrl();
    // auxclick: otwarcie linku środkowym przyciskiem też się liczy.
    const onOpen = (link, action) => {
      link.addEventListener('click', () => action());
      link.addEventListener('auxclick', (e) => e.button === 1 && action());
    };
    onOpen(rate, () => R.disable());
    onOpen(bug, () => R.snooze());
    bar.querySelector('#ion-ratebar-close').addEventListener('click', () => R.snooze());
    R.onDismiss(hide);
    // Kliknięcie „Oceń” w Ustawieniach albo w drugiej karcie narzędzia.
    const changed = chrome.storage.onChanged;
    if (changed) {
      changed.addListener((changes, area) => {
        const next = area === 'local' && changes[R.KEY] && changes[R.KEY].newValue;
        if (next && !R.isEligible(next)) hide();
      });
    }

    // Wszystkie eksporty i kopiowania przechodzą przez te dwie funkcje.
    IonScrape.Export.onResult = (ok) => P.noteAction(ok);
    const copy = P.copyTextToClipboard;
    P.copyTextToClipboard = async (text) => {
      const ok = await copy(text);
      await P.noteAction(ok);
      return ok;
    };
    // Błąd zgłoszony później (toast, stan przebiegu) chowa widoczny pasek.
    const toast = P.toast;
    P.toast = (message, opts = {}) => {
      if (opts.tone === 'error' || opts.tone === 'warn') hide();
      return toast(message, opts);
    };
    const renderRunStatus = P.renderRunStatus;
    P.renderRunStatus = (...args) => {
      if (failedState()) hide();
      return renderRunStatus(...args);
    };

    await R.recordUse();
  };
})(window);

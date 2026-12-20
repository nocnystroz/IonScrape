/*
 * IonScrape — automatyczna wysyłka wyników na webhook PO ZAKOŃCZONYM
 * przebiegu w tle (także z harmonogramu). Hak w taskRunner.finalize(),
 * wołany PO zapisie historii i ostatnim checkpoincie zadania — przerwanie
 * workera w trakcie wysyłki nie powtórzy przebiegu ani wysyłki.
 *
 * Zasady (shared/webhook.js):
 *  - tylko przebieg zakończony statusem „done”, tylko gdy przepis ma
 *    webhook WŁĄCZONY i jawnie włączony tryb automatyczny ('auto'),
 *  - service worker NIGDY nie prosi o zgodę (nie ma gestu użytkownika):
 *    sprawdza chrome.permissions.contains dla originu webhooka; brak zgody
 *    = wysyłka pominięta z jasnym statusem w historii, dane zostają lokalnie,
 *  - wartość własnego nagłówka czytana w chwili wysyłki z osobnego klucza
 *    storage (powiązana z id przepisu i dokładnym adresem),
 *  - w historii zostaje wyłącznie wynik (status, HTTP, paczki), bez treści
 *    odpowiedzi i bez nagłówka.
 */
(function (global) {
  const IS = global.IonScrape;
  // Napisy UI (shared/strings.js) — leniwie, w chwili użycia.
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  function manifestVersion() {
    try {
      return (chrome.runtime.getManifest && chrome.runtime.getManifest().version) || '';
    } catch {
      return '';
    }
  }

  function shouldSend(task, status) {
    if (!task || task.parentId || status !== 'done') return false;
    const cfg = task.recipe && task.recipe.webhook;
    return !!(cfg && IS.Webhook && IS.Webhook.isAuto(cfg));
  }

  // Zwraca wynik wysyłki (albo null, gdy nic nie było do zrobienia).
  async function afterRun(task, status, rows, historyId) {
    if (!shouldSend(task, status)) return null;
    const W = IS.Webhook;
    const cfg = W.normalizeConfig(task.recipe.webhook);
    if (historyId) await IS.History.setWebhookResult(historyId, { status: 'sending', trigger: 'auto', origin: (W.permissionOrigin(cfg.url) || '').replace(/\/\*$/, ''), message: t('bgWhSending') });
    let result;
    try {
      const secret = cfg.headerName ? await W.getSecret(task.recipeId, cfg.url) : '';
      result = await W.send({
        config: cfg,
        secret,
        // Klasyfikacja regułami (v0.1.43) — kolumna dopisana do KOPII
        // wierszy (historia/diff jej nie widzą). Adnotacje NIGDY tu nie trafiają.
        rows: IS.Classify ? IS.Classify.applyRows(rows || [], task.recipe.classify).rows : rows || [],
        meta: {
          recipeId: task.recipeId,
          recipeName: task.recipeName,
          hostname: task.hostname,
          url: task.startUrl,
          startedAt: task.startedAt || task.createdAt,
          finishedAt: task.finishedAt,
          status,
          source: task.source,
        },
        trigger: 'auto',
        version: manifestVersion(),
        // Z tła WYŁĄCZNIE sprawdzenie zgody — nigdy permissions.request.
        hasPermission: (origin) => IS.Permissions.contains([origin]),
      });
    } catch (err) {
      result = { status: 'error', trigger: 'auto', message: t('bgWhUnexpected', String((err && err.message) || err).slice(0, 120)) };
    }
    if (historyId) await IS.History.setWebhookResult(historyId, result);
    task.webhookResult = IS.History.webhookMeta(result);
    return task.webhookResult;
  }

  IS.WebhookRunner = { afterRun, shouldSend };
})(typeof window !== 'undefined' ? window : self);

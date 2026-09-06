/*
 * IonScrape — krok 2: pola do zebrania z każdego elementu listy.
 * Wskazywanie, edycja selektora, transformacje wartości i weryfikacja
 * selektora na innym elemencie listy ("wrapper induction").
 */
(function () {
  const P = window.IonPopup;
  const { MSG, Storage, state, els } = P;

  // Ile instancji listy maksymalnie warto potwierdzić ręcznie
  // (oryginał + 2 kolejne).
  const MAX_VERIFY_SAMPLES = 3;

  P.onPickField = async function onPickField() {
    if (!state.recipe.list) return;
    P.setPicking('field', els.btnPickField);
    const res = await P.sendToTab({ type: MSG.START_PICK_FIELD, list: state.recipe.list });
    P.clearPicking(els.btnPickField);
    if (!res || res.cancelled) return;
    P.applyFieldResult(res);
  };

  P.applyFieldResult = function applyFieldResult(res) {
    state.recipe.fields.push({
      id: Storage.genId(),
      name: 'pole' + (state.recipe.fields.length + 1),
      selector: res.selector,
      selectorXPath: res.selectorXPath,
      selectorType: 'css',
      attribute: res.suggestedAttribute || 'text',
      customAttribute: '',
      snippetHtml: res.snippetHtml || '',
      verifiedUpTo: 1,
      verifyStatus: null,
      verifyWarning: null,
      transform: { trim: false, stripHtml: false, findReplace: { find: '', replace: '', isRegex: false } },
    });
    P.renderFieldsList();
    P.schedulePreview();
    P.saveDraft();
  };

  function renderFieldTransformRow(li, field) {
    // Wstecznie kompatybilne z polami dodanymi przed tą funkcją.
    field.transform = field.transform || {
      trim: false,
      stripHtml: false,
      findReplace: { find: '', replace: '', isRegex: false },
    };
    field.transform.findReplace = field.transform.findReplace || { find: '', replace: '', isRegex: false };
    const t = field.transform;

    const trimCb = li.querySelector('.field-trim');
    const stripCb = li.querySelector('.field-strip-html');
    const findInput = li.querySelector('.field-find');
    const replaceInput = li.querySelector('.field-replace');
    const regexCb = li.querySelector('.field-is-regex');

    trimCb.checked = !!t.trim;
    stripCb.checked = !!t.stripHtml;
    findInput.value = t.findReplace.find || '';
    replaceInput.value = t.findReplace.replace || '';
    regexCb.checked = !!t.findReplace.isRegex;

    const onChange = () => {
      t.trim = trimCb.checked;
      t.stripHtml = stripCb.checked;
      t.findReplace = { find: findInput.value, replace: replaceInput.value, isRegex: regexCb.checked };
      P.schedulePreview();
      P.saveDraft();
    };
    trimCb.addEventListener('change', onChange);
    stripCb.addEventListener('change', onChange);
    findInput.addEventListener('input', onChange);
    replaceInput.addEventListener('input', onChange);
    regexCb.addEventListener('change', onChange);
  }

  function renderFieldVerifyRow(li, field) {
    field.verifiedUpTo = field.verifiedUpTo || 1; // wstecznie kompatybilne ze starszymi przepisami
    const btn = li.querySelector('.field-verify');
    const status = li.querySelector('.field-verify-status');
    const listCount = (state.recipe.list && state.recipe.list.matchCount) || 0;
    const maxSamples = Math.min(MAX_VERIFY_SAMPLES, listCount);

    if (field.verifiedUpTo >= maxSamples) {
      btn.style.display = 'none';
    } else {
      btn.style.display = '';
      btn.textContent = `🔍 Zweryfikuj na innym elemencie listy (${field.verifiedUpTo}/${maxSamples})`;
    }

    if (field.verifyStatus === 'ok') {
      status.textContent = `✅ Potwierdzono na ${field.verifiedUpTo} elementach`;
      status.style.color = '';
    } else if (field.verifyStatus === 'warn') {
      status.textContent = `⚠️ ${field.verifyWarning || 'Selektor może nie pasować do wszystkich elementów — sprawdź ręcznie.'}`;
      status.style.color = 'var(--ion-danger)';
    } else {
      status.textContent = '';
    }

    btn.onclick = () => onVerifyField(li, field, btn, status);
  }

  async function onVerifyField(li, field, btn, status) {
    const list = state.recipe.list;
    if (!list) return;
    const originalText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Kliknij to samo pole na innej karcie/wierszu listy… (Esc = anuluj)';
    const res = await P.sendToTab({
      type: MSG.VERIFY_FIELD,
      list,
      field: { selector: field.selector, selectorXPath: field.selectorXPath, selectorType: field.selectorType },
    });
    btn.disabled = false;
    btn.textContent = originalText;

    if (!res || res.cancelled) return;
    if (res.error === 'not-enough-items') {
      status.textContent = `Lista ma tylko ${res.available} widocznych elementów — nie ma czego dalej sprawdzać.`;
      btn.style.display = 'none';
      return;
    }
    if (res.sameAsOriginal) {
      status.textContent = 'To ten sam element, z którego pochodzi pole — kliknij inną kartę/wiersz na liście.';
      return;
    }

    if (field.selectorType === 'css' && res.generalized) field.selector = res.selector;
    if (field.selectorType === 'xpath' && res.generalized) field.selectorXPath = res.selectorXPath;
    field.verifiedUpTo += 1;
    field.verifyStatus = res.verified ? 'ok' : 'warn';
    field.verifyWarning = res.warning || null;
    if (res.snippetHtml) {
      field.snippetHtml = res.snippetHtml;
      const details = li.querySelector('.field-snippet-details');
      details.style.display = '';
      details.querySelector('.field-snippet-code').innerHTML = res.snippetHtml;
    }

    li.querySelector('.field-selector').value = P.fieldSelectorValue(field);
    renderFieldVerifyRow(li, field);
    P.schedulePreview();
    P.saveDraft();
  }

  function fieldRowMarkup(field) {
    return `
      <input type="text" class="field-name" value="${P.escapeAttr(field.name)}" />
      <select class="field-attr">
        <option value="text">Tekst</option>
        <option value="href">Link (href)</option>
        <option value="src">Obraz (src)</option>
        <option value="html">HTML</option>
        <option value="custom">Atrybut…</option>
      </select>
      <input type="text" class="field-custom-attr" placeholder="np. data-id" style="display:none; width:70px;" />
      <button class="ion-btn secondary field-toggle-xpath" type="button" title="Przełącz CSS/XPath">${field.selectorType.toUpperCase()}</button>
      <button class="ion-btn danger field-remove" type="button">✕</button>
      <input type="text" class="field-selector ion-selector-input" style="flex-basis:100%;" spellcheck="false" value="${P.escapeAttr(P.fieldSelectorValue(field))}" />
      <div class="ion-field-verify-row" style="flex-basis:100%; display:flex; align-items:center; gap:6px;">
        <button class="ion-btn secondary field-verify" type="button">🔍 Zweryfikuj na kolejnym elemencie</button>
        <span class="field-verify-status ion-muted"></span>
      </div>
      <details class="ion-snippet-details field-snippet-details" style="flex-basis:100%; display:${field.snippetHtml ? '' : 'none'};">
        <summary>Podgląd HTML ▾</summary>
        <pre class="ion-code-snippet"><code class="field-snippet-code">${field.snippetHtml || ''}</code></pre>
      </details>
      <details class="ion-snippet-details" style="flex-basis:100%;">
        <summary>⚙️ Czyszczenie / transformacja ▾</summary>
        <div class="ion-field-row" style="margin-top:6px;">
          <label><input type="checkbox" class="field-trim" /> Przytnij białe znaki</label>
          <label><input type="checkbox" class="field-strip-html" /> Usuń tagi HTML</label>
        </div>
        <div class="ion-field-row">
          <input type="text" class="field-find" placeholder="Znajdź…" style="flex:1 1 90px;" />
          <input type="text" class="field-replace" placeholder="Zamień na…" style="flex:1 1 90px;" />
          <label><input type="checkbox" class="field-is-regex" /> regex</label>
        </div>
      </details>`;
  }

  P.renderFieldsList = function renderFieldsList() {
    els.fieldsList.innerHTML = '';
    state.recipe.fields.forEach((field) => {
      const li = document.createElement('li');
      li.className = 'ion-field-row';
      li.dataset.fieldId = field.id;
      li.innerHTML = fieldRowMarkup(field);

      renderFieldVerifyRow(li, field);
      renderFieldTransformRow(li, field);

      const attrSelect = li.querySelector('.field-attr');
      const customAttrInput = li.querySelector('.field-custom-attr');
      const isKnownAttr = ['text', 'href', 'src', 'html'].includes(field.attribute);
      attrSelect.value = isKnownAttr ? field.attribute : 'custom';
      if (!isKnownAttr) {
        customAttrInput.style.display = '';
        customAttrInput.value = field.attribute;
      }

      li.querySelector('.field-name').addEventListener('input', (e) => {
        field.name = e.target.value;
        P.schedulePreview();
        P.saveDraft();
      });
      attrSelect.addEventListener('change', (e) => {
        const v = e.target.value;
        if (v === 'custom') {
          customAttrInput.style.display = '';
          field.attribute = customAttrInput.value || 'data-';
        } else {
          customAttrInput.style.display = 'none';
          field.attribute = v;
        }
        P.schedulePreview();
        P.saveDraft();
        // Zmiana atrybutu na href/inny decyduje o dostępności kroku
        // "dane z podstron", więc trzeba przeliczyć jego widoczność.
        P.renderDetailCardVisibility();
      });
      customAttrInput.addEventListener('input', (e) => {
        field.attribute = e.target.value;
        P.schedulePreview();
        P.saveDraft();
      });
      li.querySelector('.field-toggle-xpath').addEventListener('click', (e) => {
        field.selectorType = field.selectorType === 'css' ? 'xpath' : 'css';
        e.target.textContent = field.selectorType.toUpperCase();
        li.querySelector('.field-selector').value = P.fieldSelectorValue(field);
        P.schedulePreview();
        P.saveDraft();
      });
      li.querySelector('.field-selector').addEventListener('input', (e) => {
        if (field.selectorType === 'xpath') field.selectorXPath = e.target.value;
        else field.selector = e.target.value;
        P.schedulePreview();
        P.saveDraft();
      });
      li.querySelector('.field-remove').addEventListener('click', () => {
        state.recipe.fields = state.recipe.fields.filter((f) => f.id !== field.id);
        P.renderFieldsList();
        P.schedulePreview();
        P.saveDraft();
      });

      els.fieldsList.appendChild(li);
    });
    P.renderDetailCardVisibility();
  };
})();

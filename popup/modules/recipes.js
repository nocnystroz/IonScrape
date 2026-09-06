/*
 * IonScrape — zapisane przepisy (recipes): lista, wczytywanie, usuwanie,
 * zapis oraz szybki "recheck" po wczytaniu.
 */
(function () {
  const P = window.IonPopup;
  const { MSG, Storage, state, els } = P;

  P.loadRecipes = async function loadRecipes() {
    state.recipes = await Storage.getRecipesForDomain(state.hostname);
    P.renderRecipeBar();
  };

  P.renderRecipeBar = function renderRecipeBar() {
    if (!state.recipes.length) {
      els.recipeBar.innerHTML = '';
      return;
    }
    const options = state.recipes
      .map((r) => `<option value="${r.id}">${P.escapeHtml(r.name || '(bez nazwy)')}</option>`)
      .join('');
    els.recipeBar.innerHTML = `
      <div class="ion-recipe-bar">
        <select id="recipe-select"><option value="">— wczytaj zapisany przepis —</option>${options}</select>
        <button id="btn-load-recipe" class="ion-btn secondary" type="button">Wczytaj</button>
        <button id="btn-delete-recipe" class="ion-btn danger" type="button">Usuń</button>
      </div>`;
    document.getElementById('btn-load-recipe').addEventListener('click', P.onLoadRecipe);
    document.getElementById('btn-delete-recipe').addEventListener('click', P.onDeleteRecipe);
  };

  P.onLoadRecipe = function onLoadRecipe() {
    const id = document.getElementById('recipe-select').value;
    if (!id) return;
    const recipe = state.recipes.find((r) => r.id === id);
    if (!recipe) return;
    const expectedCount = recipe.list && recipe.list.matchCount;
    state.recipe = P.normalizeRecipe(JSON.parse(JSON.stringify(recipe)));
    P.renderAll();
    P.schedulePreview();
    P.saveDraft();
    P.refreshListHighlight();
    P.checkRecipeHealth(expectedCount);
  };

  // Szybki "recheck" zapisanego przepisu (odpowiedź na najczęściej zgłaszaną
  // słabość tego typu narzędzi — kruchość selektorów po zmianie strony):
  // porównuje aktualną liczbę dopasowań z tą zapisaną w przepisie i ostrzega,
  // jeśli wygląda na to, że strona się zmieniła.
  P.checkRecipeHealth = async function checkRecipeHealth(expectedCount) {
    if (!state.recipe.list) return;
    const res = await P.sendToTab({
      type: MSG.COUNT_MATCHES,
      list: { itemSelector: P.listSelectorValue(), selectorType: state.recipe.list.selectorType },
    });
    const count = res && !res.error ? res.count : 0;
    let message;
    if (count === 0) {
      message =
        '⚠️ Ten przepis nie znajduje już żadnych elementów — strona się prawdopodobnie zmieniła. Popraw selektor kontenera ręcznie.';
    } else if (expectedCount && Math.abs(count - expectedCount) / expectedCount > 0.4) {
      message = `⚠️ Liczba dopasowań zmieniła się znacząco od zapisania przepisu (było ${expectedCount}, teraz ${count}) — warto zweryfikować pola.`;
    } else {
      message = `✅ Przepis wygląda spójnie (${count} dopasowań).`;
    }
    els.recipeHealth.textContent = message;
    els.recipeHealth.className = 'ion-muted' + (count === 0 ? ' ion-recipe-health-bad' : '');
  };

  P.onDeleteRecipe = async function onDeleteRecipe() {
    const id = document.getElementById('recipe-select').value;
    if (!id) return;
    await Storage.deleteRecipe(state.hostname, id);
    await P.loadRecipes();
  };

  P.onSaveRecipe = async function onSaveRecipe() {
    const name = els.recipeNameInput.value.trim();
    if (!name) return;
    state.recipe.name = name;
    await Storage.saveRecipe(state.hostname, P.cloneRecipeForSave());
    await P.loadRecipes();
    els.recipeNameInput.value = '';
  };
})();

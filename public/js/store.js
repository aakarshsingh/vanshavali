// Central reactive state store for the Vanshavali frontend.
// Maintains a thin transitional window.__* compatibility bridge for untouched
// Stage C scripts (tree-render.js, mutate.js, history.js, context-menu.js,
// canvas.js, minimap.js, export.js) until Stage C removes those globals.

const INITIAL_STATE = Object.freeze({
  slug: 'mock',
  isMock: false,
  client: null,
  tree: null,
  persons: [],
  relationships: [],
  lang: 'en',
  locked: true,
  gate: Object.freeze({
    locked: null,
    require_for_view: false,
    require_for_edit: false,
    view_unlocked: true,
    edit_unlocked: true,
    is_admin: false,
  }),
  moderation: Object.freeze({
    enabled: false,
    admin: false,
    showYearsDeceased: false,
    showBirthYearLiving: false,
  }),
});

let currentState = INITIAL_STATE;
const listeners = new Set();

function syncLegacyGlobals(state) {
  if (typeof window === 'undefined') return;
  window.__state = Object.freeze({
    tree: state.tree,
    persons: state.persons,
    relationships: state.relationships,
    lang: state.lang,
  });
  window.__locked = state.locked;
  window.__moderation = state.moderation;
}

export function getState() {
  return currentState;
}

export function setState(partial) {
  const prev = currentState;
  const next = Object.freeze({ ...currentState, ...partial });
  currentState = next;
  syncLegacyGlobals(next);
  for (const fn of listeners) {
    try {
      fn(next, prev);
    } catch (err) {
      console.error('Store listener error:', err);
    }
  }
  return next;
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetStore() {
  currentState = INITIAL_STATE;
  syncLegacyGlobals(currentState);
  return currentState;
}

syncLegacyGlobals(currentState);

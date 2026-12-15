import '@testing-library/jest-dom';

// Node ≥ 25 expose un `localStorage` natif (expérimental) qui vaut `undefined`
// sans `--localstorage-file` et MASQUE celui de jsdom : on rétablit le stockage
// du navigateur simulé (jsdom), sur lequel reposent la session et le contexte.
const fenetreJsdom = (globalThis as { jsdom?: { window: Window } }).jsdom?.window;
for (const cle of ['localStorage', 'sessionStorage'] as const) {
  if (!globalThis[cle] && fenetreJsdom) {
    Object.defineProperty(globalThis, cle, { value: fenetreJsdom[cle], configurable: true, writable: true });
  }
}

globalThis.IntersectionObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() { return []; }
  root = null;
  rootMargin = '';
  thresholds = [];
} as unknown as IntersectionObserver;
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as ResizeObserver;
// jsdom ne fournit pas matchMedia ; useReveal et les composants animés le
// consultent (prefers-reduced-motion). Réponse neutre : aucune préférence.
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() { return false; },
    }) as unknown as MediaQueryList;
}
globalThis.requestAnimationFrame = (cb: FrameRequestCallback) =>
  setTimeout(cb, 16) as unknown as number;
globalThis.cancelAnimationFrame = (id: number) => clearTimeout(id);

// Audit WM-M9 — les dictionnaires sont chargés à la demande : le français
// (langue par défaut) est chargé avant tout test qui affiche des libellés.
import { chargerDictionnaire } from '../src/i18n';

await chargerDictionnaire('fr');

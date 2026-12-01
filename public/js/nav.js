/* ==========================================================================
   nav.js — screen changes that feel like an app, not a page reload
   ========================================================================== */

const reduceMotion = () =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

// Chrome (111+) supports the cross-document View Transitions API, which
// animates the old and new page snapshots for us.
const supportsViewTransition = () => 'startViewTransition' in document;

/**
 * Navigate to another screen. When View Transitions are unavailable we play a
 * short fade-out first so the switch never flashes a blank page.
 */
export function navigate(url, { replace = false, delay = 170 } = {}) {
  const go = () => (replace ? window.location.replace(url) : window.location.assign(url));
  if (document.body.classList.contains('is-leaving')) return;
  if (supportsViewTransition() || reduceMotion()) {
    go();
    return;
  }
  document.body.classList.add('is-leaving');
  setTimeout(go, delay);
}

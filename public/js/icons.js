/* ==========================================================================
   icons.js — inline vector icons used by result and celebration screens
   ========================================================================== */

const TROPHY = `
<svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">
  <path d="M19 9h26v11a13 13 0 0 1-26 0V9Z" fill="#ffcf5c"/>
  <path d="M19 13h-6a9 9 0 0 0 9 9" fill="none" stroke="#e09a00" stroke-width="3.5" stroke-linecap="round"/>
  <path d="M45 13h6a9 9 0 0 1-9 9" fill="none" stroke="#e09a00" stroke-width="3.5" stroke-linecap="round"/>
  <path d="M32 33v9" stroke="#e09a00" stroke-width="4" stroke-linecap="round"/>
  <path d="M21 55h22l-3.5-9h-15L21 55Z" fill="#ffcf5c"/>
  <rect x="20" y="53" width="24" height="5" rx="2.5" fill="#e09a00"/>
</svg>`;

const CARDS = `
<svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">
  <rect x="9" y="15" width="26" height="38" rx="5" fill="#5b6ee1" transform="rotate(-9 22 34)"/>
  <rect x="26" y="11" width="26" height="38" rx="5" fill="#f2f4ff"/>
  <circle cx="39" cy="30" r="8" fill="#e94b5f"/>
</svg>`;

const ICONS = { trophy: TROPHY, cards: CARDS };

export function iconMarkup(name) {
  return ICONS[name] || '';
}

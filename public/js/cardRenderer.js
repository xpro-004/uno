/* ==========================================================================
   cardRenderer.js — original SVG card artwork generated from card data
   ========================================================================== */

import { escapeHtml } from './utils.js';

const HEX = {
  red: '#ff4d5f',
  blue: '#3d8bff',
  green: '#35c46a',
  yellow: '#ffc531',
};

const LIGHT = {
  red: '#ff8b96',
  blue: '#8fc0ff',
  green: '#8fe9ab',
  yellow: '#ffe08a',
};

const DEEP = {
  red: '#a80f26',
  blue: '#0f3f96',
  green: '#0c6a33',
  yellow: '#b07500',
};

const FONT =
  "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";

const WILD_FACES = {
  wild: { light: '#3b4470', deep: '#12162c' },
  wild4: { light: '#3b4470', deep: '#12162c' },
};

let uidCounter = 0;
const nextId = () => {
  uidCounter += 1;
  return `cg${uidCounter}`;
};

export function colorHex(color) {
  return HEX[color] || '#8b94b5';
}

export function isWild(card) {
  return card && (card.type === 'wild' || card.type === 'wild4');
}

export function cardLabel(card) {
  if (!card) return 'Card';
  const colorName = card.color ? card.color[0].toUpperCase() + card.color.slice(1) : '';
  switch (card.type) {
    case 'number':
      return `${colorName} ${card.value}`;
    case 'skip':
      return `${colorName} Skip`;
    case 'reverse':
      return `${colorName} Reverse`;
    case 'draw2':
      return `${colorName} Draw Two`;
    case 'wild':
      return 'Wild';
    case 'wild4':
      return 'Wild Draw Four';
    default:
      return 'Card';
  }
}

/* --------------------------------------------------------------- symbols */

function pinwheel(cx, cy, r) {
  return `<g>
    <path d="M${cx} ${cy} L${cx} ${cy - r} A${r} ${r} 0 0 1 ${cx + r} ${cy} Z" fill="${HEX.red}"/>
    <path d="M${cx} ${cy} L${cx + r} ${cy} A${r} ${r} 0 0 1 ${cx} ${cy + r} Z" fill="${HEX.blue}"/>
    <path d="M${cx} ${cy} L${cx} ${cy + r} A${r} ${r} 0 0 1 ${cx - r} ${cy} Z" fill="${HEX.green}"/>
    <path d="M${cx} ${cy} L${cx - r} ${cy} A${r} ${r} 0 0 1 ${cx} ${cy - r} Z" fill="${HEX.yellow}"/>
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(255,255,255,.92)" stroke-width="${Math.max(
      1.4,
      r * 0.1,
    )}"/>
  </g>`;
}

function numberSymbol(value, ink) {
  return `<text x="0" y="3" text-anchor="middle" dominant-baseline="central" font-family="${FONT}" font-size="86" font-weight="900" fill="${ink}">${value}</text>`;
}

function skipSymbol(ink) {
  return `<g fill="none" stroke="${ink}" stroke-linecap="round">
      <circle cx="0" cy="0" r="29" stroke-width="9"/>
      <line x1="-20.5" y1="20.5" x2="20.5" y2="-20.5" stroke-width="9"/>
    </g>`;
}

function reverseSymbol(ink) {
  return `<g fill="none" stroke="${ink}" stroke-width="8.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M-26 8 L-26 -6 Q-26 -20 -12 -20 L9 -20"/>
      <path d="M1 -28 L13 -20 L1 -12"/>
      <path d="M26 -8 L26 6 Q26 20 12 20 L-9 20"/>
      <path d="M-1 12 L-13 20 L-1 28"/>
    </g>`;
}

function draw2Symbol(ink) {
  return `<g fill="none" stroke="${ink}" stroke-width="6">
      <rect x="-30" y="-36" width="27" height="39" rx="5" transform="rotate(-12 -16 -16)"/>
      <rect x="3" y="-33" width="27" height="39" rx="5" transform="rotate(12 16 -13)"/>
    </g>
    <text x="0" y="33" text-anchor="middle" dominant-baseline="central" font-family="${FONT}" font-size="36" font-weight="900" fill="${ink}">+2</text>`;
}

function wildSymbol() {
  return pinwheel(0, 0, 34);
}

function wild4Symbol(ink) {
  return `${pinwheel(0, -17, 25)}
    <text x="0" y="27" text-anchor="middle" dominant-baseline="central" font-family="${FONT}" font-size="42" font-weight="900" fill="${ink}">+4</text>`;
}

function symbolMarkup(card, ink) {
  switch (card.type) {
    case 'number':
      return numberSymbol(card.value, ink);
    case 'skip':
      return skipSymbol(ink);
    case 'reverse':
      return reverseSymbol(ink);
    case 'draw2':
      return draw2Symbol(ink);
    case 'wild':
      return wildSymbol();
    case 'wild4':
      return wild4Symbol(ink);
    default:
      return '';
  }
}

/* ----------------------------------------------------------------- faces */

export function cardMarkup(card, { faceUp = true } = {}) {
  if (!faceUp || !card) return cardBackMarkup();

  const wild = isWild(card);
  const bodyId = nextId();
  const light = wild ? WILD_FACES[card.type].light : LIGHT[card.color];
  const deep = wild ? WILD_FACES[card.type].deep : DEEP[card.color];
  const ink = wild ? '#171c33' : DEEP[card.color];
  const label = escapeHtml(cardLabel(card));

  return `<svg viewBox="0 0 120 180" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${label}" focusable="false">
    <defs>
      <linearGradient id="${bodyId}" x1="0" y1="0" x2="0.4" y2="1">
        <stop offset="0" stop-color="${light}"/>
        <stop offset="0.55" stop-color="${wild ? deep : HEX[card.color]}"/>
        <stop offset="1" stop-color="${deep}"/>
      </linearGradient>
    </defs>
    <rect x="2" y="2" width="116" height="176" rx="16" fill="url(#${bodyId})" stroke="rgba(255,255,255,0.92)" stroke-width="3"/>
    <rect x="8.5" y="8.5" width="103" height="163" rx="11.5" fill="none" stroke="rgba(255,255,255,0.18)" stroke-width="1.4"/>
    <g transform="rotate(-20 60 90)">
      <ellipse cx="60" cy="90" rx="41" ry="59" fill="#ffffff" opacity="0.97"/>
      <ellipse cx="60" cy="90" rx="41" ry="59" fill="none" stroke="rgba(0,0,0,0.07)" stroke-width="1.4"/>
    </g>
    <g transform="translate(60 90)">${symbolMarkup(card, ink)}</g>
    <g transform="translate(21 27) scale(0.185)">${symbolMarkup(card, '#ffffff')}</g>
    <g transform="translate(99 153) scale(0.185) rotate(180)">${symbolMarkup(card, '#ffffff')}</g>
  </svg>`;
}

export function cardBackMarkup() {
  const id = nextId();
  return `<svg viewBox="0 0 120 180" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Face down card" focusable="false">
    <defs>
      <linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#2a3460"/>
        <stop offset="0.55" stop-color="#161d3c"/>
        <stop offset="1" stop-color="#0a0e20"/>
      </linearGradient>
      <pattern id="${id}p" width="11" height="11" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
        <circle cx="2" cy="2" r="1" fill="rgba(255,255,255,0.09)"/>
      </pattern>
    </defs>
    <rect x="2" y="2" width="116" height="176" rx="16" fill="url(#${id})" stroke="rgba(255,255,255,0.22)" stroke-width="2.6"/>
    <rect x="2" y="2" width="116" height="176" rx="16" fill="url(#${id}p)"/>
    <g transform="rotate(-18 60 90)">
      <ellipse cx="60" cy="86" rx="37" ry="54" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.16)" stroke-width="1.4"/>
    </g>
    ${pinwheel(60, 72, 24)}
    <text x="60" y="123" text-anchor="middle" font-family="${FONT}" font-size="23" font-weight="900" letter-spacing="2.5" fill="#ffffff">UNO</text>
    <text x="60" y="139" text-anchor="middle" font-family="${FONT}" font-size="6.4" font-weight="800" letter-spacing="3.2" fill="rgba(255,255,255,0.6)">PRIVATE TABLE</text>
  </svg>`;
}

/* --------------------------------------------------------------- elements */

export function createCardElement(
  card,
  { faceUp = true, interactive = false, playable = null, drawn = false } = {},
) {
  const element = document.createElement(interactive ? 'button' : 'div');
  element.className = 'playing-card';
  element.innerHTML = cardMarkup(card, { faceUp });
  if (interactive) {
    element.type = 'button';
    element.setAttribute('aria-label', `${cardLabel(card)}${playable ? ' — playable' : ''}`);
  } else {
    element.classList.add('is-static');
  }
  if (playable === true) element.classList.add('is-playable');
  if (playable === false) element.classList.add('is-disabled');
  if (drawn) element.classList.add('is-drawn');
  if (card) element.dataset.cardId = card.id;
  return element;
}

export function createCardBackElement(className = 'card-back') {
  const element = document.createElement('div');
  element.className = className;
  element.innerHTML = cardBackMarkup();
  return element;
}

/** Small stack of face-down cards representing an opponent's hand. */
export function createMiniHand(count, max = 6) {
  const wrap = document.createElement('div');
  wrap.className = 'mini-hand';
  const shown = Math.min(count, max);
  for (let i = 0; i < shown; i += 1) {
    const card = document.createElement('span');
    card.className = 'mini-card';
    wrap.appendChild(card);
  }
  return wrap;
}

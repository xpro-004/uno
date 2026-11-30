import { CARD_TYPES, COLORS, isWildCard } from './deck.js';

export const CARD_POINTS = Object.freeze({
  [CARD_TYPES.SKIP]: 20,
  [CARD_TYPES.REVERSE]: 20,
  [CARD_TYPES.DRAW2]: 20,
  [CARD_TYPES.WILD]: 50,
  [CARD_TYPES.WILD4]: 50,
});

export function cardValue(card) {
  if (card.type === CARD_TYPES.NUMBER) return card.value;
  return CARD_POINTS[card.type] ?? 0;
}

/**
 * Wild Draw Four is only legal when the player holds no card that matches the
 * currently active color. Matching numbers/symbols of other colors do not
 * prevent playing a Wild Draw Four.
 */
export function isWild4Legal(hand, activeColor) {
  if (!activeColor) return true;
  return !hand.some((card) => card.color === activeColor);
}

function matchesSymbol(card, topCard) {
  if (card.type !== topCard.type) return false;
  if (card.type === CARD_TYPES.NUMBER) return card.value === topCard.value;
  return true;
}

/**
 * Core matching rule. `hand` is the player's current hand (including `card`)
 * and is only needed for the Wild Draw Four legality check.
 */
export function isPlayable(card, topCard, activeColor, hand = []) {
  if (!card) return false;
  if (isWildCard(card)) {
    if (card.type === CARD_TYPES.WILD4) return isWild4Legal(hand, activeColor);
    return true;
  }
  if (card.color === activeColor) return true;
  if (!topCard) return false;
  // A wild card on top of the pile is governed purely by the chosen color.
  if (isWildCard(topCard)) return false;
  return matchesSymbol(card, topCard);
}

export function playableCards(hand, topCard, activeColor) {
  return hand.filter((card) => isPlayable(card, topCard, activeColor, hand));
}

export function isValidColor(color) {
  return COLORS.includes(color);
}

/** Picks the color a player holds most of, falling back to a random color. */
export function dominantColor(hand, fallback = 'red') {
  const counts = new Map(COLORS.map((color) => [color, 0]));
  for (const card of hand) {
    if (card.color && counts.has(card.color)) counts.set(card.color, counts.get(card.color) + 1);
  }
  let best = fallback;
  let bestCount = 0;
  for (const color of COLORS) {
    const count = counts.get(color);
    if (count > bestCount) {
      best = color;
      bestCount = count;
    }
  }
  return best;
}

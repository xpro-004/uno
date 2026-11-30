import { randomId } from '../utils/random.js';

export const COLORS = Object.freeze(['red', 'blue', 'green', 'yellow']);

export const CARD_TYPES = Object.freeze({
  NUMBER: 'number',
  SKIP: 'skip',
  REVERSE: 'reverse',
  DRAW2: 'draw2',
  WILD: 'wild',
  WILD4: 'wild4',
});

export const ACTION_TYPES = Object.freeze([
  CARD_TYPES.SKIP,
  CARD_TYPES.REVERSE,
  CARD_TYPES.DRAW2,
  CARD_TYPES.WILD,
  CARD_TYPES.WILD4,
]);

function makeCard(color, type, value = null) {
  return Object.freeze({ id: randomId(), color, type, value });
}

/**
 * Builds the classic 108 card UNO deck:
 *  - 76 number cards (one 0 and two 1-9 per color)
 *  - 24 colored action cards (two Skip/Reverse/Draw Two per color)
 *  - 8 wild cards (four Wild, four Wild Draw Four)
 */
export function createDeck() {
  const deck = [];
  for (const color of COLORS) {
    deck.push(makeCard(color, CARD_TYPES.NUMBER, 0));
    for (let value = 1; value <= 9; value += 1) {
      deck.push(makeCard(color, CARD_TYPES.NUMBER, value));
      deck.push(makeCard(color, CARD_TYPES.NUMBER, value));
    }
    for (const type of [CARD_TYPES.SKIP, CARD_TYPES.REVERSE, CARD_TYPES.DRAW2]) {
      deck.push(makeCard(color, type));
      deck.push(makeCard(color, type));
    }
  }
  for (let i = 0; i < 4; i += 1) {
    deck.push(makeCard(null, CARD_TYPES.WILD));
    deck.push(makeCard(null, CARD_TYPES.WILD4));
  }
  return deck;
}

export function isWildCard(card) {
  return card.type === CARD_TYPES.WILD || card.type === CARD_TYPES.WILD4;
}

/** Human readable card name used in chat announcements. */
export function describeCard(card) {
  const colorName = card.color ? card.color[0].toUpperCase() + card.color.slice(1) : '';
  switch (card.type) {
    case CARD_TYPES.NUMBER:
      return `${colorName} ${card.value}`;
    case CARD_TYPES.SKIP:
      return `${colorName} Skip`;
    case CARD_TYPES.REVERSE:
      return `${colorName} Reverse`;
    case CARD_TYPES.DRAW2:
      return `${colorName} Draw Two`;
    case CARD_TYPES.WILD:
      return 'Wild';
    case CARD_TYPES.WILD4:
      return 'Wild Draw Four';
    default:
      return 'Unknown card';
  }
}

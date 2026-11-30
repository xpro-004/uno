import test from 'node:test';
import assert from 'node:assert/strict';
import { CARD_TYPES, COLORS, createDeck, describeCard } from '../server/game/deck.js';
import { shuffle } from '../server/utils/random.js';

test('deck contains exactly 108 cards', () => {
  assert.equal(createDeck().length, 108);
});

test('deck distribution matches classic UNO', () => {
  const deck = createDeck();
  const numbers = deck.filter((card) => card.type === CARD_TYPES.NUMBER);
  const actions = deck.filter((card) =>
    [CARD_TYPES.SKIP, CARD_TYPES.REVERSE, CARD_TYPES.DRAW2].includes(card.type),
  );
  const wilds = deck.filter((card) =>
    [CARD_TYPES.WILD, CARD_TYPES.WILD4].includes(card.type),
  );

  assert.equal(numbers.length, 76);
  assert.equal(actions.length, 24);
  assert.equal(wilds.length, 8);

  for (const color of COLORS) {
    const colored = deck.filter((card) => card.color === color);
    assert.equal(colored.length, 25, `${color} should have 25 cards`);
    assert.equal(colored.filter((c) => c.type === CARD_TYPES.NUMBER && c.value === 0).length, 1);
    for (let value = 1; value <= 9; value += 1) {
      assert.equal(
        colored.filter((c) => c.type === CARD_TYPES.NUMBER && c.value === value).length,
        2,
      );
    }
    for (const type of [CARD_TYPES.SKIP, CARD_TYPES.REVERSE, CARD_TYPES.DRAW2]) {
      assert.equal(colored.filter((c) => c.type === type).length, 2);
    }
  }
  assert.equal(deck.filter((c) => c.type === CARD_TYPES.WILD).length, 4);
  assert.equal(deck.filter((c) => c.type === CARD_TYPES.WILD4).length, 4);
});

test('every card has a unique instance id', () => {
  const deck = createDeck();
  const ids = new Set(deck.map((card) => card.id));
  assert.equal(ids.size, deck.length);
});

test('shuffle preserves the multiset and does not mutate the input', () => {
  const deck = createDeck();
  const originalOrder = deck.map((card) => card.id).join(',');
  const shuffled = shuffle(deck);
  assert.equal(deck.map((card) => card.id).join(','), originalOrder);
  assert.deepEqual(
    shuffled.map((card) => card.id).sort(),
    deck.map((card) => card.id).sort(),
  );
  assert.notEqual(shuffled.map((card) => card.id).join(','), originalOrder);
});

test('describeCard produces readable names', () => {
  assert.equal(describeCard({ color: 'red', type: 'number', value: 7 }), 'Red 7');
  assert.equal(describeCard({ color: 'blue', type: 'skip' }), 'Blue Skip');
  assert.equal(describeCard({ color: null, type: 'wild4' }), 'Wild Draw Four');
});

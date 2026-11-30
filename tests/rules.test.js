import test from 'node:test';
import assert from 'node:assert/strict';
import { CARD_TYPES } from '../server/game/deck.js';
import {
  cardValue,
  dominantColor,
  isPlayable,
  isWild4Legal,
  playableCards,
} from '../server/game/cardRules.js';
import { makeCard } from './helpers/fakeClock.js';

const red9 = makeCard('t1', 'red', CARD_TYPES.NUMBER, 9);
const redSkip = makeCard('t2', 'red', CARD_TYPES.SKIP);
const wild = makeCard('t3', null, CARD_TYPES.WILD);
const wild4 = makeCard('t4', null, CARD_TYPES.WILD4);

test('number cards match by color', () => {
  const card = makeCard('a', 'red', CARD_TYPES.NUMBER, 3);
  assert.equal(isPlayable(card, red9, 'red', [card]), true);
});

test('number cards match by value across colors', () => {
  const card = makeCard('a', 'blue', CARD_TYPES.NUMBER, 9);
  assert.equal(isPlayable(card, red9, 'red', [card]), true);
});

test('non-matching number cards are rejected', () => {
  const card = makeCard('a', 'green', CARD_TYPES.NUMBER, 4);
  assert.equal(isPlayable(card, red9, 'red', [card]), false);
});

test('action cards match the same action across colors', () => {
  const card = makeCard('a', 'blue', CARD_TYPES.SKIP);
  assert.equal(isPlayable(card, redSkip, 'red', [card]), true);
});

test('action cards match the active color', () => {
  const card = makeCard('a', 'red', CARD_TYPES.REVERSE);
  assert.equal(isPlayable(card, redSkip, 'red', [card]), true);
});

test('wild is always playable', () => {
  assert.equal(isPlayable(wild, red9, 'red', [wild]), true);
  assert.equal(isPlayable(wild, redSkip, 'red', [wild]), true);
});

test('wild four is legal with no card of the active color', () => {
  const hand = [wild4, makeCard('b', 'blue', CARD_TYPES.NUMBER, 5)];
  assert.equal(isWild4Legal(hand, 'red'), true);
  assert.equal(isPlayable(wild4, red9, 'red', hand), true);
});

test('wild four is illegal while holding the active color', () => {
  const hand = [wild4, makeCard('b', 'red', CARD_TYPES.NUMBER, 5)];
  assert.equal(isWild4Legal(hand, 'red'), false);
  assert.equal(isPlayable(wild4, red9, 'red', hand), false);
});

test('a wild card on top of the pile is governed by the chosen color', () => {
  const blue = makeCard('a', 'blue', CARD_TYPES.NUMBER, 4);
  const green = makeCard('b', 'green', CARD_TYPES.NUMBER, 4);
  assert.equal(isPlayable(blue, wild, 'blue', [blue]), true);
  assert.equal(isPlayable(green, wild, 'blue', [green]), false);
});

test('card values follow UNO scoring', () => {
  assert.equal(cardValue(makeCard('a', 'red', CARD_TYPES.NUMBER, 7)), 7);
  assert.equal(cardValue(makeCard('b', 'red', CARD_TYPES.SKIP)), 20);
  assert.equal(cardValue(makeCard('c', 'red', CARD_TYPES.REVERSE)), 20);
  assert.equal(cardValue(makeCard('d', 'red', CARD_TYPES.DRAW2)), 20);
  assert.equal(cardValue(wild), 50);
  assert.equal(cardValue(wild4), 50);
});

test('playableCards filters the hand using server rules', () => {
  const hand = [
    makeCard('a', 'red', CARD_TYPES.NUMBER, 2),
    makeCard('b', 'blue', CARD_TYPES.NUMBER, 3),
    makeCard('c', 'blue', CARD_TYPES.NUMBER, 9),
    wild,
  ];
  const ids = playableCards(hand, red9, 'red').map((card) => card.id);
  assert.deepEqual(ids.sort(), ['a', 'c', 't3'].sort());
});

test('dominantColor picks the most held color', () => {
  const hand = [
    makeCard('a', 'green', CARD_TYPES.NUMBER, 1),
    makeCard('b', 'green', CARD_TYPES.NUMBER, 2),
    makeCard('c', 'blue', CARD_TYPES.NUMBER, 3),
  ];
  assert.equal(dominantColor(hand), 'green');
});

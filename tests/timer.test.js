import test from 'node:test';
import assert from 'node:assert/strict';
import { CARD_TYPES } from '../server/game/deck.js';
import { GameEngine } from '../server/game/engine.js';
import { createFakeClock, makeCard } from './helpers/fakeClock.js';

let seq = 0;
const card = (color, type, value = null) => {
  seq += 1;
  return makeCard(`t${seq}`, color, type, value);
};

function setup({ turnSeconds = 45 } = {}) {
  const clock = createFakeClock();
  const players = [
    { id: 'p1', name: 'Player1' },
    { id: 'p2', name: 'Player2' },
  ];
  const engine = new GameEngine({
    players,
    options: { turnSeconds },
    deps: { now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer },
  });
  engine.startRound();
  engine.drainEvents();
  return { engine, clock };
}

function setTable(engine, { top, color, hands, current }) {
  engine.discard = [top];
  engine.activeColor = color;
  engine.direction = 1;
  engine.awaitingColor = null;
  engine.pendingPlay = null;
  engine.pendingWild4 = null;
  engine.uno.reset();
  engine.status = 'playing';
  for (const [playerId, cards] of Object.entries(hands)) engine.hands.set(playerId, cards);
  engine.currentIndex = engine.players.findIndex((player) => player.id === current);
  engine.beginTurn();
  engine.drainEvents();
}

test('every turn gets an exact 45 second server deadline', () => {
  const { engine, clock } = setup();
  engine.beginTurn();
  assert.equal(engine.turnDeadline - clock.now(), 45_000);
});

test('a timeout draws exactly one card and passes the turn', () => {
  const { engine, clock } = setup();
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('red', CARD_TYPES.NUMBER, 2)] },
    current: 'p1',
  });
  const before = engine.hands.get('p1').length;
  clock.advance(45_000);
  assert.equal(engine.hands.get('p1').length, before + 1);
  assert.equal(engine.currentPlayer().id, 'p2');
  assert.equal(engine.status, 'playing');
});

test('a playable drawn card is still discarded on timeout', () => {
  const { engine, clock } = setup();
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('red', CARD_TYPES.NUMBER, 2)] },
    current: 'p1',
  });
  const playable = card('red', CARD_TYPES.NUMBER, 9);
  engine.deck.push(playable);
  clock.advance(45_000);
  assert.equal(engine.hands.get('p1').length, 2);
  assert.equal(engine.currentPlayer().id, 'p2');
  assert.notEqual(engine.topCard().id, playable.id);
});

test('timeouts never execute twice for one turn', () => {
  const { engine, clock } = setup();
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('red', CARD_TYPES.NUMBER, 2)] },
    current: 'p1',
  });
  const before = engine.hands.get('p1').length;
  clock.advance(45_000);
  assert.equal(engine.hands.get('p1').length, before + 1);
  clock.advance(1_000);
  assert.equal(engine.hands.get('p1').length, before + 1);
});

test('stale timeout callbacks are ignored', () => {
  const { engine, clock } = setup();
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('red', CARD_TYPES.NUMBER, 2)] },
    current: 'p1',
  });
  const staleTurn = engine.turnSeq;
  clock.advance(45_000);
  const p1Hand = engine.hands.get('p1').length;
  const result = engine.handleTimeout(staleTurn);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'STALE_TIMEOUT');
  assert.equal(engine.hands.get('p1').length, p1Hand);
});

test('each new turn resets the deadline', () => {
  const { engine, clock } = setup();
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('red', CARD_TYPES.NUMBER, 2)] },
    current: 'p1',
  });
  clock.advance(45_000);
  assert.equal(engine.currentPlayer().id, 'p2');
  assert.equal(engine.turnDeadline - clock.now(), 45_000);
});

test('reconnecting does not reset the remaining time', () => {
  const { engine, clock } = setup();
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('red', CARD_TYPES.NUMBER, 2)] },
    current: 'p1',
  });
  const deadline = engine.getStateFor('p1').turnDeadline;
  clock.advance(20_000);
  const restored = engine.getStateFor('p1');
  assert.equal(restored.turnDeadline, deadline);
  assert.equal(restored.turnDeadline - clock.now(), 25_000);
});

test('an action arriving after the deadline is rejected because the turn moved', () => {
  const { engine, clock } = setup();
  const hand = [card('blue', CARD_TYPES.NUMBER, 1), card('red', CARD_TYPES.NUMBER, 7)];
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: hand, p2: [card('red', CARD_TYPES.NUMBER, 2)] },
    current: 'p1',
  });
  clock.advance(45_000);
  const result = engine.playCard('p1', hand[1].id);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'NOT_YOUR_TURN');
});

test('timeout while choosing a color resolves the wild automatically', () => {
  const { engine, clock } = setup();
  const wild = card(null, CARD_TYPES.WILD);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [wild, card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('red', CARD_TYPES.NUMBER, 2)] },
    current: 'p1',
  });
  engine.playCard('p1', wild.id);
  assert.equal(engine.awaitingColor, 'p1');
  clock.advance(45_000);
  assert.equal(engine.awaitingColor, null);
  assert.ok(['red', 'blue', 'green', 'yellow'].includes(engine.activeColor));
  assert.equal(engine.currentPlayer().id, 'p2');
});

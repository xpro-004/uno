import test from 'node:test';
import assert from 'node:assert/strict';
import { CARD_TYPES } from '../server/game/deck.js';
import { GameEngine } from '../server/game/engine.js';
import { chooseCard, chooseColor, planAction, applyAction } from '../server/game/bot.js';
import { createFakeClock, makeCard } from './helpers/fakeClock.js';

let seq = 0;
const card = (color, type, value = null) => {
  seq += 1;
  return makeCard(`bc${seq}`, color, type, value);
};

function setup(playerCount = 2) {
  const clock = createFakeClock();
  const players = Array.from({ length: playerCount }, (_, index) => ({
    id: `p${index + 1}`,
    name: `Player${index + 1}`,
    isBot: index > 0,
  }));
  const engine = new GameEngine({
    players,
    deps: { now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer },
  });
  engine.startRound();
  engine.drainEvents();
  return { engine, clock, players };
}

function setTable(engine, { top, color, hands, current }) {
  engine.discard = [top];
  engine.activeColor = color;
  engine.direction = 1;
  engine.awaitingColor = null;
  engine.pendingPlay = null;
  engine.pendingWild4 = null;
  engine.drewThisTurn = false;
  engine.drawnCardId = null;
  engine.uno.reset();
  engine.status = 'playing';
  for (const [playerId, cards] of Object.entries(hands)) engine.hands.set(playerId, cards);
  engine.currentIndex = engine.players.findIndex((player) => player.id === current);
  engine.beginTurn();
  engine.drainEvents();
}

test('bots are flagged in the public state projection', () => {
  const { engine } = setup(3);
  const state = engine.getStateFor('p1');
  assert.deepEqual(
    state.players.map((player) => player.isBot),
    [false, true, true],
  );
});

test('a bot plays a card of the active color when it holds one', () => {
  const { engine } = setup(2);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    current: 'p2',
    hands: {
      p1: [card('blue', CARD_TYPES.NUMBER, 1)],
      p2: [card('red', CARD_TYPES.NUMBER, 9), card('blue', CARD_TYPES.NUMBER, 4)],
    },
  });

  const action = planAction(engine.getStateFor('p2'));
  assert.equal(action.type, 'play');
  assert.equal(action.cardId, engine.handOf('p2')[0].id);

  const result = applyAction(engine, 'p2');
  assert.equal(result.ok, true);
  assert.equal(engine.handOf('p2').length, 1);
  assert.equal(engine.currentPlayer().id, 'p1');
});

test('a bot draws when it has no playable card and plays the drawn card when legal', () => {
  const { engine } = setup(2);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    current: 'p2',
    hands: {
      p1: [card('blue', CARD_TYPES.NUMBER, 1)],
      p2: [card('blue', CARD_TYPES.NUMBER, 7)],
    },
  });
  // The deck pops from the end: a yellow 2 is drawn and cannot follow red 5.
  engine.deck = [card('red', CARD_TYPES.NUMBER, 3), card('yellow', CARD_TYPES.NUMBER, 2)];

  const draw = applyAction(engine, 'p2');
  assert.equal(draw.ok, true);
  assert.equal(draw.playable, false);
  assert.equal(engine.currentPlayer().id, 'p1');
});

test('a bot plays the card it just drew when it is legal', () => {
  const { engine } = setup(2);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    current: 'p2',
    hands: {
      p1: [card('blue', CARD_TYPES.NUMBER, 1)],
      p2: [card('blue', CARD_TYPES.NUMBER, 7)],
    },
  });
  engine.deck = [card('green', CARD_TYPES.NUMBER, 8), card('red', CARD_TYPES.NUMBER, 6)];

  const draw = applyAction(engine, 'p2');
  assert.equal(draw.ok, true);
  assert.equal(draw.playable, true);
  assert.equal(engine.currentPlayer().id, 'p2', 'the bot keeps the turn to play the drawn card');

  const play = applyAction(engine, 'p2');
  assert.equal(play.ok, true);
  assert.equal(engine.discard.at(-1).value, 6);
  assert.equal(engine.currentPlayer().id, 'p1');
});

test('a bot calls UNO before playing its second-to-last card', () => {
  const { engine } = setup(2);
  const keeper = card('red', CARD_TYPES.NUMBER, 2);
  const last = card('red', CARD_TYPES.NUMBER, 6);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    current: 'p2',
    hands: { p1: [card('blue', CARD_TYPES.NUMBER, 1)], p2: [keeper, last] },
  });

  const result = applyAction(engine, 'p2');
  assert.equal(result.ok, true);
  assert.equal(engine.handOf('p2').length, 1);
  assert.equal(engine.uno.window?.called, true, 'the bot should not be catchable');
  assert.equal(engine.catchUno('p1', 'p2').ok, false);
});

test('a bot declares the color it holds most of after a wild', () => {
  const { engine } = setup(2);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    current: 'p2',
    hands: {
      p1: [card('blue', CARD_TYPES.NUMBER, 1)],
      p2: [
        card(null, CARD_TYPES.WILD),
        card('green', CARD_TYPES.NUMBER, 3),
        card('green', CARD_TYPES.NUMBER, 4),
        card('yellow', CARD_TYPES.NUMBER, 2),
      ],
    },
  });

  const action = planAction(engine.getStateFor('p2'));
  assert.equal(action.type, 'play');
  assert.equal(action.color, 'green');

  applyAction(engine, 'p2');
  assert.equal(engine.activeColor, 'green');
});

test('a bot answers an opening wild by choosing a color instead of stalling', () => {
  const { engine } = setup(2);
  setTable(engine, {
    top: card(null, CARD_TYPES.WILD),
    color: null,
    current: 'p2',
    hands: {
      p1: [card('blue', CARD_TYPES.NUMBER, 1)],
      p2: [card('red', CARD_TYPES.NUMBER, 3), card('red', CARD_TYPES.NUMBER, 4)],
    },
  });
  engine.awaitingColor = 'p2';

  const action = planAction(engine.getStateFor('p2'));
  assert.equal(action.type, 'choose_color');
  assert.equal(action.color, 'red');
  assert.equal(applyAction(engine, 'p2').ok, true);
  assert.equal(engine.activeColor, 'red');
  assert.equal(engine.awaitingColor, null);
});

test('a bot accepts a Wild Draw Four instead of leaving the table stuck', () => {
  const { engine } = setup(2);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 7),
    color: 'red',
    current: 'p1',
    hands: {
      p1: [card(null, CARD_TYPES.WILD4), card('blue', CARD_TYPES.NUMBER, 2)],
      p2: [card('green', CARD_TYPES.NUMBER, 2), card('green', CARD_TYPES.NUMBER, 3)],
    },
  });

  assert.equal(engine.playCard('p1', engine.handOf('p1')[0].id, 'blue').ok, true);
  assert.equal(engine.pendingWild4?.challengerId, 'p2');

  const before = engine.handOf('p2').length;
  const action = planAction(engine.getStateFor('p2'));
  assert.equal(action.type, 'accept_wild4');
  assert.equal(applyAction(engine, 'p2').ok, true);
  assert.equal(engine.handOf('p2').length, before + 4);
  assert.equal(engine.pendingWild4, null);
});

test('chooseColor falls back to red when the hand holds no colored card', () => {
  assert.equal(chooseColor([card(null, CARD_TYPES.WILD)]), 'red');
});

test('chooseCard prefers an action card when the next player is nearly out', () => {
  const state = {
    status: 'playing',
    direction: 1,
    currentPlayerId: 'p1',
    players: [
      { id: 'p1', cardCount: 3 },
      { id: 'p2', cardCount: 2 },
    ],
    you: {
      id: 'p1',
      hand: [card('red', CARD_TYPES.NUMBER, 4), card('red', CARD_TYPES.DRAW2)],
      playableCardIds: [],
    },
  };
  state.you.playableCardIds = state.you.hand.map((held) => held.id);
  const picked = chooseCard(state);
  assert.equal(picked.type, CARD_TYPES.DRAW2);
});

test('a full CPU-vs-CPU round completes without an illegal move', () => {
  const clock = createFakeClock();
  const players = [
    { id: 'b1', name: 'Bot A', isBot: true },
    { id: 'b2', name: 'Bot B', isBot: true },
    { id: 'b3', name: 'Bot C', isBot: true },
  ];
  const engine = new GameEngine({
    players,
    deps: { now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer },
  });
  assert.equal(engine.startRound().ok, true);
  engine.drainEvents();

  let steps = 0;
  while (engine.status === 'playing' && steps < 4000) {
    const current = engine.currentPlayer();
    assert.ok(current, 'the engine must always have a current player');
    const result = applyAction(engine, current.id);
    assert.equal(result.ok, true, `bot move failed: ${JSON.stringify(result.error)}`);
    engine.drainEvents();
    steps += 1;
  }

  assert.equal(engine.status, 'round_over', 'the round should finish');
  assert.ok(steps < 4000, 'the round must not loop forever');
  const winner = engine.roundResult?.winnerId;
  assert.ok(winner, 'a winner is recorded');
  assert.equal(engine.handOf(winner).length, 0);
  assert.ok(engine.scores.get(winner) > 0, 'the winner is awarded points');
  const total = [...engine.scores.values()].reduce((sum, value) => sum + value, 0);
  assert.ok(engine.scores.get(winner) <= total);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { CARD_TYPES, createDeck } from '../server/game/deck.js';
import { GameEngine } from '../server/game/engine.js';
import { handValue } from '../server/game/scoring.js';
import { createFakeClock, makeCard } from './helpers/fakeClock.js';

let cardSeq = 0;
const card = (color, type, value = null) => {
  cardSeq += 1;
  return makeCard(`c${cardSeq}`, color, type, value);
};

function setup(playerCount = 3) {
  const clock = createFakeClock();
  const players = Array.from({ length: playerCount }, (_, index) => ({
    id: `p${index + 1}`,
    name: `Player${index + 1}`,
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
  engine.uno.reset();
  engine.status = 'playing';
  for (const [playerId, cards] of Object.entries(hands)) engine.hands.set(playerId, cards);
  engine.currentIndex = engine.players.findIndex((player) => player.id === current);
  engine.beginTurn();
  engine.drainEvents();
}

test('number card plays, moves to discard and passes the turn', () => {
  const { engine } = setup(3);
  const top = card('red', CARD_TYPES.NUMBER, 9);
  const play = card('red', CARD_TYPES.NUMBER, 3);
  setTable(engine, {
    top,
    color: 'red',
    hands: { p1: [play, card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('green', CARD_TYPES.NUMBER, 2)] },
    current: 'p1',
  });

  const result = engine.playCard('p1', play.id);
  assert.equal(result.ok, true);
  assert.equal(engine.topCard().id, play.id);
  assert.equal(engine.currentPlayer().id, 'p2');
});

test('skip advances past the next player', () => {
  const { engine } = setup(3);
  const skip = card('red', CARD_TYPES.SKIP);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [skip, card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('red', CARD_TYPES.NUMBER, 2)], p3: [card('red', CARD_TYPES.NUMBER, 3)] },
    current: 'p1',
  });
  assert.equal(engine.playCard('p1', skip.id).ok, true);
  assert.equal(engine.currentPlayer().id, 'p3');
});

test('reverse flips direction in a three player game', () => {
  const { engine } = setup(3);
  const reverse = card('red', CARD_TYPES.REVERSE);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [reverse, card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('red', CARD_TYPES.NUMBER, 2)], p3: [card('red', CARD_TYPES.NUMBER, 3)] },
    current: 'p1',
  });
  assert.equal(engine.playCard('p1', reverse.id).ok, true);
  assert.equal(engine.direction, -1);
  assert.equal(engine.currentPlayer().id, 'p3');
});

test('reverse acts as skip with two players', () => {
  const { engine } = setup(2);
  const reverse = card('red', CARD_TYPES.REVERSE);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [reverse, card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('red', CARD_TYPES.NUMBER, 2)] },
    current: 'p1',
  });
  assert.equal(engine.playCard('p1', reverse.id).ok, true);
  assert.equal(engine.direction, -1);
  assert.equal(engine.currentPlayer().id, 'p1');
});

test('draw two gives the next player two cards and skips them', () => {
  const { engine } = setup(3);
  const draw2 = card('red', CARD_TYPES.DRAW2);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [draw2, card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('red', CARD_TYPES.NUMBER, 2)], p3: [card('red', CARD_TYPES.NUMBER, 3)] },
    current: 'p1',
  });
  assert.equal(engine.playCard('p1', draw2.id).ok, true);
  assert.equal(engine.hands.get('p2').length, 3);
  assert.equal(engine.currentPlayer().id, 'p3');
});

test('wild requires a color and sets the active color', () => {
  const { engine } = setup(2);
  const wild = card(null, CARD_TYPES.WILD);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [wild, card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('red', CARD_TYPES.NUMBER, 2)] },
    current: 'p1',
  });
  const result = engine.playCard('p1', wild.id);
  assert.equal(result.ok, true);
  assert.equal(result.awaitingColor, true);
  assert.equal(engine.awaitingColor, 'p1');
  assert.equal(engine.currentPlayer().id, 'p1');

  const chosen = engine.chooseColor('p1', 'green');
  assert.equal(chosen.ok, true);
  assert.equal(engine.activeColor, 'green');
  assert.equal(engine.currentPlayer().id, 'p2');
});

test('wild can be played with the color in the same action', () => {
  const { engine } = setup(2);
  const wild = card(null, CARD_TYPES.WILD);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [wild, card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('red', CARD_TYPES.NUMBER, 2)] },
    current: 'p1',
  });
  assert.equal(engine.playCard('p1', wild.id, 'yellow').ok, true);
  assert.equal(engine.activeColor, 'yellow');
  assert.equal(engine.currentPlayer().id, 'p2');
});

test('illegal wild draw four is rejected', () => {
  const { engine } = setup(2);
  const wild4 = card(null, CARD_TYPES.WILD4);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [wild4, card('red', CARD_TYPES.NUMBER, 1)], p2: [card('red', CARD_TYPES.NUMBER, 2)] },
    current: 'p1',
  });
  const result = engine.playCard('p1', wild4.id, 'blue');
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ILLEGAL_WILD4');
  assert.equal(engine.hands.get('p1').length, 2);
});

test('legal wild draw four waits for the challenger to accept or challenge', () => {
  const { engine } = setup(2);
  const wild4 = card(null, CARD_TYPES.WILD4);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [wild4, card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('green', CARD_TYPES.NUMBER, 2)] },
    current: 'p1',
  });
  const result = engine.playCard('p1', wild4.id, 'blue');
  assert.equal(result.ok, true);
  assert.equal(engine.currentPlayer().id, 'p2');
  assert.equal(engine.pendingWild4.challengerId, 'p2');

  const accept = engine.drawCard('p2');
  assert.equal(accept.ok, true);
  assert.equal(engine.hands.get('p2').length, 5);
  assert.equal(engine.pendingWild4, null);
  assert.equal(engine.currentPlayer().id, 'p1');
});

test('a failed challenge penalises the challenger with six cards', () => {
  const { engine } = setup(3);
  const wild4 = card(null, CARD_TYPES.WILD4);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: {
      p1: [wild4, card('blue', CARD_TYPES.NUMBER, 1)],
      p2: [card('green', CARD_TYPES.NUMBER, 2)],
      p3: [card('green', CARD_TYPES.NUMBER, 3)],
    },
    current: 'p1',
  });
  engine.playCard('p1', wild4.id, 'blue');
  const result = engine.challenge('p2');
  assert.equal(result.ok, true);
  assert.equal(result.legal, true);
  assert.equal(engine.hands.get('p2').length, 7);
  assert.equal(engine.currentPlayer().id, 'p3');
});

test('a successful challenge penalises the offender with four cards', () => {
  const { engine } = setup(2);
  const wild4 = card(null, CARD_TYPES.WILD4);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [card('red', CARD_TYPES.NUMBER, 1)], p2: [card('green', CARD_TYPES.NUMBER, 2)] },
    current: 'p2',
  });
  // Simulate a pending Wild Draw Four whose snapshot proves it was illegal.
  engine.pendingWild4 = {
    challengerId: 'p2',
    offenderId: 'p1',
    snapshot: [wild4, card('red', CARD_TYPES.NUMBER, 7)],
    activeColorBefore: 'red',
    card: wild4,
  };
  const result = engine.challenge('p2');
  assert.equal(result.ok, true);
  assert.equal(result.legal, false);
  assert.equal(engine.hands.get('p1').length, 5);
  assert.equal(engine.currentPlayer().id, 'p2');
});

test('UNO penalty adds two cards when the call was missed', () => {
  const { engine } = setup(2);
  const last = card('red', CARD_TYPES.NUMBER, 3);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [last, card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('red', CARD_TYPES.NUMBER, 2), card('red', CARD_TYPES.NUMBER, 4)] },
    current: 'p1',
  });
  engine.playCard('p1', last.id);
  assert.equal(engine.hands.get('p1').length, 1);
  const catchResult = engine.catchUno('p2', 'p1');
  assert.equal(catchResult.ok, true);
  assert.equal(engine.hands.get('p1').length, 3);
});

test('a correct UNO call prevents the penalty', () => {
  const { engine } = setup(2);
  const last = card('red', CARD_TYPES.NUMBER, 3);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [last, card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('red', CARD_TYPES.NUMBER, 2), card('red', CARD_TYPES.NUMBER, 4)] },
    current: 'p1',
  });
  engine.playCard('p1', last.id);
  assert.equal(engine.callUno('p1').ok, true);
  const catchResult = engine.catchUno('p2', 'p1');
  assert.equal(catchResult.ok, false);
  assert.equal(catchResult.error.code, 'NO_UNO_PENALTY');
  assert.equal(engine.hands.get('p1').length, 1);
});

test('UNO can be called before playing the second-last card', () => {
  const { engine } = setup(2);
  const last = card('red', CARD_TYPES.NUMBER, 3);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [last, card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('red', CARD_TYPES.NUMBER, 2)] },
    current: 'p1',
  });
  assert.equal(engine.callUno('p1').ok, true);
  engine.playCard('p1', last.id);
  assert.equal(engine.catchUno('p2', 'p1').ok, false);
});

test('the penalty window closes once the next player acts', () => {
  const { engine } = setup(3);
  const last = card('red', CARD_TYPES.NUMBER, 3);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: {
      p1: [last, card('blue', CARD_TYPES.NUMBER, 1)],
      p2: [card('red', CARD_TYPES.NUMBER, 2), card('red', CARD_TYPES.NUMBER, 4)],
      p3: [card('red', CARD_TYPES.NUMBER, 6)],
    },
    current: 'p1',
  });
  engine.playCard('p1', last.id);
  // p2 draws (an action) which closes the window.
  engine.deck.push(card('blue', CARD_TYPES.NUMBER, 8));
  engine.drawCard('p2');
  const catchResult = engine.catchUno('p3', 'p1');
  assert.equal(catchResult.ok, false);
  assert.equal(catchResult.error.code, 'NO_UNO_PENALTY');
});

test('drawing a non-playable card ends the turn', () => {
  const { engine } = setup(2);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('green', CARD_TYPES.NUMBER, 2)] },
    current: 'p1',
  });
  engine.deck.push(card('green', CARD_TYPES.NUMBER, 9));
  const result = engine.drawCard('p1');
  assert.equal(result.playable, false);
  assert.equal(engine.hands.get('p1').length, 2);
  assert.equal(engine.currentPlayer().id, 'p2');
});

test('drawing a playable card lets the player play it immediately', () => {
  const { engine } = setup(2);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('green', CARD_TYPES.NUMBER, 2)] },
    current: 'p1',
  });
  const drawn = card('red', CARD_TYPES.NUMBER, 7);
  engine.deck.push(drawn);
  const result = engine.drawCard('p1');
  assert.equal(result.playable, true);
  assert.equal(engine.currentPlayer().id, 'p1');

  const playResult = engine.playCard('p1', drawn.id);
  assert.equal(playResult.ok, true);
  assert.equal(engine.currentPlayer().id, 'p2');
});

test('a player cannot draw twice in the same turn', () => {
  const { engine } = setup(2);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 5),
    color: 'red',
    hands: { p1: [card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('green', CARD_TYPES.NUMBER, 2)] },
    current: 'p1',
  });
  engine.deck.push(card('red', CARD_TYPES.NUMBER, 7));
  engine.drawCard('p1');
  const second = engine.drawCard('p1');
  assert.equal(second.ok, false);
  assert.equal(second.error.code, 'ALREADY_DREW');
});

test('round scoring awards the winner the sum of opponent hands', () => {
  const { engine } = setup(2);
  const last = card('red', CARD_TYPES.NUMBER, 5);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 9),
    color: 'red',
    hands: {
      p1: [last],
      p2: [card(null, CARD_TYPES.WILD), card('blue', CARD_TYPES.NUMBER, 3)],
    },
    current: 'p1',
  });
  const result = engine.playCard('p1', last.id);
  assert.equal(result.ok, true);
  assert.equal(engine.status, 'round_over');
  assert.equal(engine.scores.get('p1'), 53);
  assert.equal(engine.roundResult.pointsGained, 53);
});

test('reaching the winning score ends the match', () => {
  const { engine } = setup(2);
  engine.scores.set('p1', 450);
  const last = card('red', CARD_TYPES.NUMBER, 5);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 9),
    color: 'red',
    hands: { p1: [last], p2: [card(null, CARD_TYPES.WILD4), card('blue', CARD_TYPES.NUMBER, 3)] },
    current: 'p1',
  });
  engine.playCard('p1', last.id);
  assert.equal(engine.status, 'match_over');
  assert.equal(engine.matchResult.winnerId, 'p1');
  assert.equal(engine.scores.get('p1'), 503);
});

test('final draw two penalty is applied before scoring', () => {
  const { engine } = setup(2);
  const last = card('red', CARD_TYPES.DRAW2);
  setTable(engine, {
    top: card('red', CARD_TYPES.NUMBER, 9),
    color: 'red',
    hands: { p1: [last], p2: [card('blue', CARD_TYPES.NUMBER, 3)] },
    current: 'p1',
  });
  engine.playCard('p1', last.id);
  assert.equal(engine.hands.get('p2').length, 3);
  assert.equal(engine.scores.get('p1'), handValue(engine.hands.get('p2')));
});

test('the deck reshuffles the discard pile when exhausted', () => {
  const { engine } = setup(2);
  const top = card('red', CARD_TYPES.NUMBER, 5);
  const buried = [
    card('blue', CARD_TYPES.NUMBER, 1),
    card('green', CARD_TYPES.NUMBER, 2),
    card('yellow', CARD_TYPES.NUMBER, 3),
  ];
  setTable(engine, {
    top,
    color: 'red',
    hands: { p1: [card('blue', CARD_TYPES.NUMBER, 9)], p2: [card('green', CARD_TYPES.NUMBER, 2)] },
    current: 'p1',
  });
  engine.discard = [buried[0], buried[1], buried[2], top];
  engine.deck = [];
  const result = engine.drawCard('p1');
  assert.equal(result.ok, true);
  assert.equal(engine.hands.get('p1').length, 2);
  assert.equal(engine.discard.length, 1);
  assert.equal(engine.discard[0].id, top.id);
  assert.equal(engine.deck.length + engine.hands.get('p1').length - 1, 3);
});

test('private state only exposes the viewer hand', () => {
  const { engine } = setup(3);
  const state = engine.getStateFor('p1');
  assert.equal(state.you.hand.length, 7);
  assert.equal(state.players.find((p) => p.id === 'p2').cardCount, 7);
  assert.equal('hand' in state.players.find((p) => p.id === 'p2'), false);
  assert.equal(JSON.stringify(state).includes('p2-hand-leak'), false);
});

test('invalid actions are rejected', () => {
  const { engine } = setup(2);
  const top = card('red', CARD_TYPES.NUMBER, 5);
  setTable(engine, {
    top,
    color: 'red',
    hands: { p1: [card('blue', CARD_TYPES.NUMBER, 1)], p2: [card('red', CARD_TYPES.NUMBER, 2)] },
    current: 'p1',
  });
  assert.equal(engine.playCard('p2', top.id).error.code, 'NOT_YOUR_TURN');
  assert.equal(engine.playCard('p1', 'nope').error.code, 'CARD_NOT_IN_HAND');
  assert.equal(engine.playCard('p1', engine.hands.get('p1')[0].id).error.code, 'CARD_NOT_PLAYABLE');
  assert.equal(engine.chooseColor('p1', 'purple').error.code, 'INVALID_COLOR');
});

test('a wild as the opening card lets the first player choose a colour', () => {
  const clock = createFakeClock();
  const players = [
    { id: 'p1', name: 'Player1' },
    { id: 'p2', name: 'Player2' },
  ];
  // Cards are dealt from the end of the deck, so the flip card sits 15th from it.
  const ordered = createDeck();
  const flipIndex = ordered.length - 15;
  const wildIndex = ordered.findIndex((entry) => entry.type === CARD_TYPES.WILD);
  [ordered[flipIndex], ordered[wildIndex]] = [ordered[wildIndex], ordered[flipIndex]];

  const engine = new GameEngine({
    players,
    deps: {
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      createDeck: () => ordered.map((entry) => ({ ...entry })),
      shuffle: (cards) => cards,
    },
  });
  engine.startRound();
  engine.drainEvents();

  const first = engine.currentPlayer();
  assert.equal(engine.topCard().type, CARD_TYPES.WILD);
  assert.equal(engine.getStateFor(first.id).you.mustChooseColor, true);

  const chosen = engine.chooseColor(first.id, 'green');
  assert.equal(chosen.ok, true, JSON.stringify(chosen));
  assert.equal(engine.activeColor, 'green');
  assert.equal(engine.getStateFor(first.id).you.mustChooseColor, false);
  assert.equal(engine.currentPlayer().id, first.id, 'choosing a colour keeps the turn');
});

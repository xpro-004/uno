import { CARD_TYPES, createDeck, describeCard, isWildCard } from './deck.js';
import {
  dominantColor,
  isPlayable,
  isValidColor,
  playableCards,
} from './cardRules.js';
import { buildRankings, scoreRound } from './scoring.js';
import { TurnManager } from './turnManager.js';
import { UnoManager } from './unoManager.js';
import { resolveWild4Challenge } from './challenges.js';
import { secureRandomInt, shuffle } from '../utils/random.js';

const DEFAULT_OPTIONS = Object.freeze({
  turnSeconds: 45,
  winningScore: 500,
  initialHandSize: 7,
});

function fail(code, message) {
  return { ok: false, error: { code, message } };
}

/**
 * Authoritative UNO round engine.
 *
 * The engine never reads client-supplied state: every action is validated
 * against the server-side deck, hands, turn ownership and deadlines. It emits
 * semantic events that the room layer broadcasts; private hands are only ever
 * exposed through `getStateFor(playerId)`.
 */
export class GameEngine {
  constructor({ players, options = {}, deps = {} }) {
    if (!Array.isArray(players) || players.length < 2) {
      throw new Error('GameEngine requires at least two players');
    }
    this.opts = { ...DEFAULT_OPTIONS, ...options };
    this.now = deps.now || (() => Date.now());
    this.shuffle = deps.shuffle || shuffle;
    this.createDeck = deps.createDeck || createDeck;
    this.players = players.map((player) => ({
      id: player.id,
      name: player.name,
      isBot: Boolean(player.isBot),
    }));

    this.turnManager = new TurnManager({
      now: this.now,
      setTimer: deps.setTimer,
      clearTimer: deps.clearTimer,
      seconds: this.opts.turnSeconds,
    });
    this.uno = new UnoManager();

    this.scores = new Map(this.players.map((player) => [player.id, 0]));
    this.meta = new Map(
      this.players.map((player) => [player.id, { connected: true, isHost: false }]),
    );

    this.status = 'idle';
    this.roundNumber = 0;
    this.deck = [];
    this.discard = [];
    this.hands = new Map(this.players.map((player) => [player.id, []]));
    this.direction = 1;
    this.currentIndex = 0;
    this.activeColor = null;
    this.turnSeq = 0;
    this.turnDeadline = 0;
    this.awaitingColor = null;
    this.pendingPlay = null;
    this.pendingWild4 = null;
    this.drewThisTurn = false;
    this.drawnCardId = null;
    this.lastAction = null;
    this.roundResult = null;
    this.matchResult = null;
    this.events = [];
  }

  // ---------------------------------------------------------------- helpers

  emit(type, payload = null) {
    this.events.push({ type, payload });
  }

  drainEvents() {
    const drained = this.events;
    this.events = [];
    return drained;
  }

  updatePlayerMeta(playerId, patch) {
    const meta = this.meta.get(playerId);
    if (meta) Object.assign(meta, patch);
  }

  playerById(playerId) {
    return this.players.find((player) => player.id === playerId) || null;
  }

  currentPlayer() {
    return this.players[this.currentIndex] || null;
  }

  topCard() {
    return this.discard[this.discard.length - 1] || null;
  }

  nextIndex(steps = 1) {
    const count = this.players.length;
    return (((this.currentIndex + this.direction * steps) % count) + count) % count;
  }

  handOf(playerId) {
    return this.hands.get(playerId) || [];
  }

  // ------------------------------------------------------------------- deck

  reshuffleDiscardIntoDeck() {
    if (this.discard.length <= 1) return false;
    const top = this.discard[this.discard.length - 1];
    const rest = this.discard.slice(0, -1);
    this.discard = [top];
    this.deck = this.shuffle(rest);
    return true;
  }

  drawFromDeck(count) {
    const drawn = [];
    for (let i = 0; i < count; i += 1) {
      if (this.deck.length === 0 && !this.reshuffleDiscardIntoDeck()) break;
      if (this.deck.length === 0) break;
      drawn.push(this.deck.pop());
    }
    return drawn;
  }

  drawTo(playerId, count) {
    const drawn = this.drawFromDeck(count);
    const hand = this.hands.get(playerId);
    if (hand) hand.push(...drawn);
    // Drawing takes the player off one card, so any open UNO window is void.
    if (drawn.length > 0 && this.uno.window?.playerId === playerId) this.uno.close();
    return drawn;
  }

  // ------------------------------------------------------------ round setup

  startRound({ resetScores = false } = {}) {
    if (this.status === 'playing') {
      return fail('ROUND_IN_PROGRESS', 'A round is already in progress.');
    }
    if (this.players.length < 2) {
      return fail('NOT_ENOUGH_PLAYERS', 'At least two players are required.');
    }

    if (resetScores) {
      for (const player of this.players) this.scores.set(player.id, 0);
    }

    this.turnManager.disarm();
    this.turnSeq += 1;

    this.status = 'playing';
    this.roundNumber += 1;
    this.deck = this.shuffle(this.createDeck());
    this.discard = [];
    this.hands = new Map(this.players.map((player) => [player.id, []]));
    this.direction = 1;
    this.activeColor = null;
    this.awaitingColor = null;
    this.pendingPlay = null;
    this.pendingWild4 = null;
    this.drewThisTurn = false;
    this.drawnCardId = null;
    this.lastAction = null;
    this.roundResult = null;
    this.matchResult = null;
    this.uno.reset();

    for (let round = 0; round < this.opts.initialHandSize; round += 1) {
      for (const player of this.players) {
        this.hands.get(player.id).push(this.deck.pop());
      }
    }

    this.currentIndex = secureRandomInt(this.players.length);
    this.resolveInitialCard();
    this.beginTurn();

    this.emit('state');
    return { ok: true };
  }

  resolveInitialCard() {
    for (let guard = 0; guard < 200; guard += 1) {
      if (this.deck.length === 0) this.deck = this.shuffle(this.createDeck());
      const card = this.deck.pop();
      if (card.type === CARD_TYPES.WILD4) {
        // A Wild Draw Four cannot open a round: return it and flip again.
        this.deck.push(card);
        this.deck = this.shuffle(this.deck);
        continue;
      }
      this.discard.push(card);
      this.applyInitialEffect(card);
      return;
    }
    throw new Error('Unable to resolve an initial card');
  }

  applyInitialEffect(card) {
    const first = this.currentPlayer();
    this.activeColor = card.color;
    this.lastAction = { kind: 'initial', card, at: this.now() };

    switch (card.type) {
      case CARD_TYPES.SKIP:
        this.currentIndex = this.nextIndex(1);
        this.emit('chat:system', {
          text: `${first.name} was skipped by the starting card (${describeCard(card)}).`,
          kind: 'info',
        });
        break;
      case CARD_TYPES.REVERSE:
        this.direction = -1;
        if (this.players.length === 2) {
          this.currentIndex = this.nextIndex(1);
        }
        this.emit('chat:system', {
          text: `Play direction reversed by the starting card (${describeCard(card)}).`,
          kind: 'info',
        });
        break;
      case CARD_TYPES.DRAW2: {
        this.drawTo(first.id, 2);
        this.currentIndex = this.nextIndex(1);
        this.emit('chat:system', {
          text: `${first.name} drew 2 from the starting card and lost their turn.`,
          kind: 'info',
        });
        break;
      }
      case CARD_TYPES.WILD:
        // The wild is already on the pile, so only the colour is outstanding.
        this.awaitingColor = first.id;
        this.pendingPlay = null;
        this.emit('chat:system', {
          text: `${first.name} must choose a color for the starting Wild card.`,
          kind: 'info',
        });
        break;
      default:
        this.emit('chat:system', {
          text: `Round ${this.roundNumber} started with ${describeCard(card)}.`,
          kind: 'info',
        });
        break;
    }
  }

  beginTurn() {
    this.turnSeq += 1;
    this.drewThisTurn = false;
    this.drawnCardId = null;
    const current = this.currentPlayer();
    if (!current) return;
    this.turnDeadline = this.turnManager.arm({
      playerId: current.id,
      turnId: this.turnSeq,
      onTimeout: (turnId) => this.handleTimeout(turnId),
    });
    this.emit('game:turn_changed', {
      playerId: current.id,
      playerName: current.name,
      turnDeadline: this.turnDeadline,
      turnSeq: this.turnSeq,
      direction: this.direction,
      activeColor: this.activeColor,
    });
  }

  advance(steps = 1) {
    this.currentIndex = this.nextIndex(steps);
  }

  // --------------------------------------------------------------- actions

  playCard(playerId, cardId, chosenColor = null) {
    if (this.status !== 'playing') return fail('GAME_NOT_ACTIVE', 'The game is not active.');
    const current = this.currentPlayer();
    if (!current || current.id !== playerId) {
      return fail('NOT_YOUR_TURN', 'It is not your turn.');
    }
    if (this.pendingWild4) {
      return fail('MUST_RESPOND_WILD4', 'Resolve the Wild Draw Four before playing.');
    }
    if (this.awaitingColor === playerId) {
      return fail('MUST_CHOOSE_COLOR', 'Choose a color for your Wild card first.');
    }

    const hand = this.handOf(playerId);
    const index = hand.findIndex((card) => card.id === cardId);
    if (index === -1) return fail('CARD_NOT_IN_HAND', 'That card is not in your hand.');

    const card = hand[index];
    const handBefore = hand.slice();
    const prevColor = this.activeColor;

    if (isWildCard(card) && chosenColor && !isValidColor(chosenColor)) {
      return fail('INVALID_COLOR', 'Choose red, blue, green or yellow.');
    }

    if (card.type === CARD_TYPES.WILD4 && !isPlayable(card, this.topCard(), prevColor, hand)) {
      return fail(
        'ILLEGAL_WILD4',
        'You cannot play Wild Draw Four while holding a card of the active color.',
      );
    }
    if (!isPlayable(card, this.topCard(), prevColor, hand)) {
      return fail('CARD_NOT_PLAYABLE', 'That card cannot be played on the current pile.');
    }

    this.noteActionBy(playerId);

    // Move the card to the discard pile.
    hand.splice(index, 1);
    this.discard.push(card);
    this.lastAction = {
      kind: 'play',
      playerId,
      playerName: current.name,
      card,
      at: this.now(),
    };

    if (isWildCard(card) && !chosenColor) {
      if (hand.length === 0) {
        // Wild as the final card: the color is irrelevant for scoring.
        this.resolvePlayedCard({
          playerId,
          card,
          handBefore,
          prevColor,
          color: dominantColor(handBefore),
        });
        this.emit('state');
        return { ok: true, card, awaitingColor: false };
      }
      this.awaitingColor = playerId;
      this.pendingPlay = { card, handBefore, prevColor };
      this.emit('chat:system', {
        text: `${current.name} played ${describeCard(card)} and is choosing a color.`,
        kind: 'play',
      });
      this.emit('state');
      return { ok: true, card, awaitingColor: true };
    }

    this.resolvePlayedCard({ playerId, card, handBefore, prevColor, color: chosenColor });
    this.emit('state');
    return { ok: true, card, awaitingColor: false };
  }

  resolvePlayedCard({ playerId, card, handBefore, prevColor, color }) {
    const player = this.playerById(playerId);
    const hand = this.handOf(playerId);

    if (isWildCard(card)) {
      this.activeColor = color;
      this.awaitingColor = null;
      this.pendingPlay = null;
    } else {
      this.activeColor = card.color;
    }

    this.emit('chat:system', {
      text: `${player.name} played ${describeCard(card)}${
        isWildCard(card) ? ` and chose ${this.activeColor}` : ''
      }.`,
      kind: 'play',
    });

    if (hand.length === 0) {
      this.finishRound(player, card);
      return;
    }

    let advance = 1;
    switch (card.type) {
      case CARD_TYPES.SKIP: {
        const skipped = this.players[this.nextIndex(1)];
        advance = 2;
        this.emit('chat:system', {
          text: `${skipped.name} was skipped.`,
          kind: 'effect',
        });
        break;
      }
      case CARD_TYPES.REVERSE:
        this.direction *= -1;
        advance = this.players.length === 2 ? 2 : 1;
        this.emit('chat:system', {
          text:
            this.players.length === 2
              ? 'Reverse acted as a Skip.'
              : `Play direction is now ${this.direction === 1 ? 'clockwise' : 'counter-clockwise'}.`,
          kind: 'effect',
        });
        break;
      case CARD_TYPES.DRAW2: {
        const victim = this.players[this.nextIndex(1)];
        this.drawTo(victim.id, 2);
        advance = 2;
        this.emit('chat:system', {
          text: `${victim.name} drew 2 cards and lost their turn.`,
          kind: 'effect',
        });
        break;
      }
      case CARD_TYPES.WILD4: {
        const challenger = this.players[this.nextIndex(1)];
        this.pendingWild4 = {
          challengerId: challenger.id,
          offenderId: playerId,
          snapshot: handBefore,
          activeColorBefore: prevColor,
          card,
        };
        advance = 1;
        this.emit('game:wild4_pending', {
          challengerId: challenger.id,
          offenderId: playerId,
          drawCount: 4,
        });
        this.emit('chat:system', {
          text: `${challenger.name} must draw 4 or challenge the Wild Draw Four.`,
          kind: 'effect',
        });
        break;
      }
      default:
        break;
    }

    this.advance(advance);

    if (hand.length === 1) {
      const next = this.currentPlayer();
      const existing = this.uno.window;
      if (existing && existing.playerId === playerId && existing.called) {
        existing.nextPlayerId = next.id;
      } else {
        this.uno.open({ playerId, nextPlayerId: next.id });
        this.emit('game:uno_warning', { playerId, playerName: player.name });
      }
    }

    this.beginTurn();
  }

  drawCard(playerId) {
    if (this.status !== 'playing') return fail('GAME_NOT_ACTIVE', 'The game is not active.');
    const current = this.currentPlayer();
    if (!current || current.id !== playerId) {
      return fail('NOT_YOUR_TURN', 'It is not your turn.');
    }
    if (this.awaitingColor === playerId) {
      return fail('MUST_CHOOSE_COLOR', 'Choose a color for your Wild card first.');
    }
    if (this.pendingWild4) {
      if (this.pendingWild4.challengerId !== playerId) {
        return fail('MUST_RESPOND_WILD4', 'Waiting for the Wild Draw Four to resolve.');
      }
      return this.acceptWild4(playerId);
    }
    if (this.drewThisTurn) {
      return fail('ALREADY_DREW', 'You may only draw once per turn.');
    }

    this.noteActionBy(playerId);

    const [drawn] = this.drawTo(playerId, 1);
    this.drewThisTurn = true;
    this.drawnCardId = drawn ? drawn.id : null;

    const playable =
      drawn && isPlayable(drawn, this.topCard(), this.activeColor, this.handOf(playerId));

    this.emit('chat:system', {
      text: `${current.name} drew a card.`,
      kind: 'draw',
    });

    if (!playable) {
      this.endTurnInternal(1, 'draw');
      this.emit('state');
      return { ok: true, drawn, playable: false, turnEnded: true };
    }
    this.emit('state');
    return { ok: true, drawn, playable: true, turnEnded: false };
  }

  acceptWild4(playerId) {
    const pending = this.pendingWild4;
    if (!pending || pending.challengerId !== playerId) {
      return fail('NO_PENDING_WILD4', 'There is no Wild Draw Four to accept.');
    }
    this.pendingWild4 = null;
    this.noteActionBy(playerId);
    const player = this.playerById(playerId);
    const drawn = this.drawTo(playerId, 4);
    this.emit('game:wild4_resolved', {
      challengerId: playerId,
      accepted: true,
      drawCount: drawn.length,
    });
    this.emit('chat:system', {
      text: `${player.name} drew 4 cards from the Wild Draw Four.`,
      kind: 'effect',
    });
    this.emit('state');
    this.endTurnInternal(1, 'wild4_accepted');
    this.emit('state');
    return { ok: true, drawn, accepted: true };
  }

  chooseColor(playerId, color) {
    if (this.status !== 'playing') return fail('GAME_NOT_ACTIVE', 'The game is not active.');
    if (!isValidColor(color)) return fail('INVALID_COLOR', 'Choose red, blue, green or yellow.');
    if (this.awaitingColor !== playerId) {
      return fail('NOT_CHOOSING_COLOR', 'You are not choosing a color.');
    }
    const pending = this.pendingPlay;
    this.pendingPlay = null;
    this.awaitingColor = null;
    if (!pending) {
      // Opening wild: the card is already face up, only the colour was missing.
      this.activeColor = color;
      this.emit('state');
      return { ok: true, color, opening: true };
    }

    this.resolvePlayedCard({
      playerId,
      card: pending.card,
      handBefore: pending.handBefore,
      prevColor: pending.prevColor,
      color,
    });
    this.emit('state');
    return { ok: true, color };
  }

  endTurn(playerId) {
    if (this.status !== 'playing') return fail('GAME_NOT_ACTIVE', 'The game is not active.');
    const current = this.currentPlayer();
    if (!current || current.id !== playerId) {
      return fail('NOT_YOUR_TURN', 'It is not your turn.');
    }
    if (!this.drewThisTurn) {
      return fail('CANNOT_END_TURN', 'You can only end your turn after drawing.');
    }
    if (this.awaitingColor === playerId) {
      return fail('MUST_CHOOSE_COLOR', 'Choose a color for your Wild card first.');
    }
    this.noteActionBy(playerId);
    this.emit('state');
    this.endTurnInternal(1, 'pass');
    this.emit('state');
    return { ok: true };
  }

  callUno(playerId) {
    if (this.status !== 'playing') return fail('GAME_NOT_ACTIVE', 'The game is not active.');
    const player = this.playerById(playerId);
    if (!player) return fail('UNKNOWN_PLAYER', 'Unknown player.');
    const hand = this.handOf(playerId);
    const current = this.currentPlayer();

    const canPreCall = hand.length === 2 && current && current.id === playerId;
    const windowOpen = this.uno.isOpenFor(playerId) && hand.length === 1;

    if (!canPreCall && !windowOpen) {
      return fail('UNO_NOT_AVAILABLE', 'You can only call UNO when you are down to one card.');
    }
    if (!this.uno.markCalled(playerId)) {
      if (canPreCall) {
        // Remember the early call so it survives the card being played.
        this.uno.open({ playerId, nextPlayerId: playerId });
        this.uno.markCalled(playerId);
      } else {
        return fail('UNO_ALREADY_CALLED', 'UNO has already been called.');
      }
    }

    this.emit('game:uno_called', { playerId, playerName: player.name });
    this.emit('chat:system', { text: `${player.name} called UNO!`, kind: 'uno' });
    this.emit('state');
    return { ok: true };
  }

  catchUno(catcherId, targetId) {
    if (this.status !== 'playing') return fail('GAME_NOT_ACTIVE', 'The game is not active.');
    if (catcherId === targetId) return fail('CANNOT_CATCH_SELF', 'You cannot catch yourself.');
    const catcher = this.playerById(catcherId);
    const target = this.playerById(targetId);
    if (!catcher || !target) return fail('UNKNOWN_PLAYER', 'Unknown player.');
    if (!this.uno.canCatch(targetId)) {
      return fail('NO_UNO_PENALTY', 'There is no UNO penalty to apply.');
    }
    this.uno.markPenalized(targetId);
    const drawn = this.drawTo(targetId, 2);
    this.emit('game:uno_penalty', {
      playerId: targetId,
      playerName: target.name,
      catcherId,
      catcherName: catcher.name,
      drawCount: drawn.length,
    });
    this.emit('chat:system', {
      text: `${catcher.name} caught ${target.name} without UNO! +2 cards.`,
      kind: 'uno',
    });
    this.emit('state');
    return { ok: true };
  }

  challenge(playerId) {
    if (this.status !== 'playing') return fail('GAME_NOT_ACTIVE', 'The game is not active.');
    const current = this.currentPlayer();
    if (!current || current.id !== playerId) {
      return fail('NOT_YOUR_TURN', 'It is not your turn.');
    }
    const pending = this.pendingWild4;
    if (!pending) return fail('NO_PENDING_WILD4', 'There is nothing to challenge.');
    if (pending.challengerId !== playerId) {
      return fail('NOT_CHALLENGER', 'Only the next player may challenge.');
    }

    this.noteActionBy(playerId);
    this.pendingWild4 = null;

    const result = resolveWild4Challenge({
      snapshot: pending.snapshot,
      activeColorBefore: pending.activeColorBefore,
      challengerId: pending.challengerId,
      offenderId: pending.offenderId,
    });

    const challenger = this.playerById(pending.challengerId);
    const offender = this.playerById(pending.offenderId);

    this.emit('game:challenge_result', {
      legal: result.legal,
      challengerId: pending.challengerId,
      offenderId: pending.offenderId,
    });

    if (result.legal) {
      this.drawTo(pending.challengerId, 6);
      this.emit('chat:system', {
        text: `${challenger.name} challenged and lost — drawing 6 cards.`,
        kind: 'challenge',
      });
      this.emit('state');
      this.endTurnInternal(1, 'challenge_lost');
    } else {
      this.drawTo(pending.offenderId, 4);
      this.emit('chat:system', {
        text: `${offender.name}'s Wild Draw Four was illegal — drawing 4 cards. ${challenger.name} plays next.`,
        kind: 'challenge',
      });
      this.emit('state');
      this.beginTurn();
    }
    this.emit('state');
    return { ok: true, legal: result.legal };
  }

  endTurnInternal(steps, reason) {
    this.advance(steps);
    this.beginTurn();
    this.lastAction = this.lastAction ? { ...this.lastAction, reason } : null;
  }

  noteActionBy(playerId) {
    this.uno.closeIfNextActed(playerId);
  }

  // -------------------------------------------------------------- round end

  finishRound(winner, finalCard) {
    if (this.status !== 'playing') return;
    this.status = 'round_over';
    this.turnManager.disarm();
    this.turnDeadline = 0;
    this.turnSeq += 1;
    this.pendingWild4 = null;
    this.pendingPlay = null;
    this.awaitingColor = null;
    this.uno.close();

    // Final-card penalties apply before scoring.
    if (finalCard.type === CARD_TYPES.DRAW2) {
      const victim = this.players[this.nextIndex(1)];
      this.drawTo(victim.id, 2);
      this.emit('chat:system', {
        text: `${victim.name} drew 2 from the final card.`,
        kind: 'effect',
      });
    } else if (finalCard.type === CARD_TYPES.WILD4) {
      const victim = this.players[this.nextIndex(1)];
      this.drawTo(victim.id, 4);
      this.emit('chat:system', {
        text: `${victim.name} drew 4 from the final Wild Draw Four.`,
        kind: 'effect',
      });
    }

    const { gained, standings, scores } = scoreRound({
      winnerId: winner.id,
      hands: this.hands,
      scores: this.scores,
    });
    this.scores = scores;

    const rankings = buildRankings(this.players, this.scores);
    this.roundResult = {
      roundNumber: this.roundNumber,
      winnerId: winner.id,
      winnerName: winner.name,
      pointsGained: gained,
      standings,
      scores: Object.fromEntries(this.scores),
      rankings,
    };

    this.emit('game:round_finished', this.roundResult);
    this.emit('chat:system', {
      text: `${winner.name} won round ${this.roundNumber} and scored ${gained} points!`,
      kind: 'round',
    });

    if ((this.scores.get(winner.id) || 0) >= this.opts.winningScore) {
      this.status = 'match_over';
      this.matchResult = {
        winnerId: winner.id,
        winnerName: winner.name,
        scores: Object.fromEntries(this.scores),
        rankings,
        targetScore: this.opts.winningScore,
      };
      this.emit('game:match_finished', this.matchResult);
      this.emit('chat:system', {
        text: `${winner.name} reached ${this.opts.winningScore} points and won the match!`,
        kind: 'round',
      });
    }

    this.emit('state');
  }

  // --------------------------------------------------------------- timeouts

  handleTimeout(turnId) {
    if (this.status !== 'playing') return fail('GAME_NOT_ACTIVE', 'The game is not active.');
    if (turnId !== this.turnSeq) return fail('STALE_TIMEOUT', 'This turn has already ended.');
    const player = this.currentPlayer();
    if (!player) return fail('NO_CURRENT_PLAYER', 'No current player.');

    this.emit('game:timeout', { playerId: player.id, playerName: player.name });

    if (this.pendingWild4 && this.pendingWild4.challengerId === player.id) {
      this.acceptWild4(player.id);
      return { ok: true, reason: 'wild4_timeout' };
    }

    if (this.awaitingColor === player.id) {
      const pending = this.pendingPlay;
      const autoColor = dominantColor(this.handOf(player.id));
      this.awaitingColor = null;
      this.pendingPlay = null;
      this.emit('chat:system', {
        text: `${player.name} ran out of time — color chosen automatically (${autoColor}).`,
        kind: 'info',
      });
      if (pending) {
        this.resolvePlayedCard({
          playerId: player.id,
          card: pending.card,
          handBefore: pending.handBefore,
          prevColor: pending.prevColor,
          color: autoColor,
        });
        this.emit('state');
        return { ok: true, reason: 'color_timeout' };
      }
    }

    const drawn = this.drawTo(player.id, 1);
    this.emit('chat:system', {
      text: `${player.name} ran out of time and drew ${drawn.length} card.`,
      kind: 'timeout',
    });

    this.emit('state');
    this.endTurnInternal(1, 'timeout');
    this.emit('state');
    return { ok: true, reason: 'timeout' };
  }

  // ------------------------------------------------------------------ state

  getStateFor(viewerId) {
    const viewerHand = this.handOf(viewerId);
    const current = this.currentPlayer();
    const isTurn = Boolean(current && current.id === viewerId && this.status === 'playing');
    const awaitingColor = this.awaitingColor === viewerId;
    const pendingWild4 = Boolean(this.pendingWild4 && this.pendingWild4.challengerId === viewerId);

    const playableIds =
      isTurn && !this.pendingWild4 && !awaitingColor
        ? playableCards(viewerHand, this.topCard(), this.activeColor).map((card) => card.id)
        : [];

    const unoWindow = this.uno.snapshot();

    return {
      status: this.status,
      roundNumber: this.roundNumber,
      serverTime: this.now(),
      settings: {
        turnSeconds: this.opts.turnSeconds,
        winningScore: this.opts.winningScore,
      },
      you: {
        id: viewerId,
        name: this.playerById(viewerId)?.name || '',
        hand: viewerHand,
        playableCardIds: playableIds,
        canDraw:
          isTurn && !awaitingColor && !this.drewThisTurn && this.status === 'playing',
        canEndTurn: isTurn && this.drewThisTurn && !awaitingColor && !this.pendingWild4,
        mustChooseColor: awaitingColor,
        mustRespondWild4: pendingWild4,
        canChallenge: pendingWild4,
        drewThisTurn: this.drewThisTurn,
        drawnCardId: this.drawnCardId,
        mustCallUno: Boolean(unoWindow && unoWindow.playerId === viewerId && !unoWindow.called),
        unoCalled: Boolean(unoWindow && unoWindow.playerId === viewerId && unoWindow.called),
      },
      players: this.players.map((player) => ({
        id: player.id,
        name: player.name,
        isBot: Boolean(player.isBot),
        cardCount: this.handOf(player.id).length,
        score: this.scores.get(player.id) || 0,
        connected: this.meta.get(player.id)?.connected ?? true,
        isHost: this.meta.get(player.id)?.isHost ?? false,
        isCurrent: Boolean(current && current.id === player.id),
        unoCalled: Boolean(
          unoWindow && unoWindow.playerId === player.id && unoWindow.called,
        ),
      })),
      topCard: this.topCard(),
      activeColor: this.activeColor,
      direction: this.direction,
      currentPlayerId: current ? current.id : null,
      turnDeadline: this.turnDeadline,
      deckCount: this.deck.length,
      discardCount: this.discard.length,
      lastAction: this.lastAction,
      uno: unoWindow,
      pendingWild4: this.pendingWild4
        ? {
            challengerId: this.pendingWild4.challengerId,
            offenderId: this.pendingWild4.offenderId,
            drawCount: 4,
          }
        : null,
      roundResult: this.roundResult,
      matchResult: this.matchResult,
    };
  }

  /** Public state without any hands (used for logs / lobby previews). */
  getPublicState() {
    return {
      status: this.status,
      roundNumber: this.roundNumber,
      activeColor: this.activeColor,
      direction: this.direction,
      currentPlayerId: this.currentPlayer()?.id || null,
      turnDeadline: this.turnDeadline,
      deckCount: this.deck.length,
      discardCount: this.discard.length,
      topCard: this.topCard(),
      scores: Object.fromEntries(this.scores),
      players: this.players.map((player) => ({
        id: player.id,
        name: player.name,
        isBot: Boolean(player.isBot),
        cardCount: this.handOf(player.id).length,
      })),
    };
  }
}

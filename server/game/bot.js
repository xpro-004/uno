import { CARD_TYPES, isWildCard } from './deck.js';
import { dominantColor } from './cardRules.js';

/** Tuned to feel like a decent human: hoard wilds, punish a short next hand. */
const SCORE = Object.freeze({
  wild4: 18,
  wild: 12,
  action: 14,
  number: 6,
  nextPlayerShort: 30,
  colorAffinity: 2,
});

function nextPlayerOf(state) {
  const players = state.players || [];
  if (!players.length) return null;
  const index = players.findIndex((player) => player.id === state.you.id);
  if (index === -1) return null;
  const direction = state.direction === -1 ? -1 : 1;
  return players[(index + direction + players.length) % players.length] || null;
}

function scoreCard(card, state, nextPlayer) {
  let score = 0;
  if (card.type === CARD_TYPES.WILD4) score += SCORE.wild4;
  else if (card.type === CARD_TYPES.WILD) score += SCORE.wild;
  else if (card.type === CARD_TYPES.NUMBER) {
    score += SCORE.number + (Number(card.value) || 0) * 0.4;
  } else {
    score += SCORE.action;
  }

  if (nextPlayer && nextPlayer.cardCount <= 2) {
    if (card.type === CARD_TYPES.DRAW2 || card.type === CARD_TYPES.SKIP) {
      score += SCORE.nextPlayerShort;
    } else if (card.type === CARD_TYPES.WILD4) {
      score += SCORE.nextPlayerShort;
    }
  }

  if (card.color) {
    const sameColor = state.you.hand.filter((held) => held.color === card.color).length;
    score += (sameColor - 1) * SCORE.colorAffinity;
  }

  return score;
}

/**
 * Picks the card to play from the server-projected playable list.
 * Returns null when nothing can be played.
 */
export function chooseCard(state) {
  const playableIds = new Set(state.you?.playableCardIds || []);
  if (!playableIds.size) return null;
  const nextPlayer = nextPlayerOf(state);
  let best = null;
  let bestScore = -Infinity;
  for (const card of state.you.hand) {
    if (!playableIds.has(card.id)) continue;
    const score = scoreCard(card, state, nextPlayer);
    if (score > bestScore) {
      best = card;
      bestScore = score;
    }
  }
  return best;
}

/** Color to declare after a wild: the one the bot holds most of. */
export function chooseColor(hand, wildCard = null) {
  const remaining = wildCard ? hand.filter((card) => card.id !== wildCard.id) : hand;
  return dominantColor(remaining, 'red');
}

/**
 * Decides the next action for a CPU player, from the same state projection a
 * human client receives. Pure function: no engine access, no hidden knowledge.
 *
 * @returns {null | {type: 'choose_color'|'accept_wild4'|'play'|'draw'|'end_turn', cardId?: string, color?: string}}
 */
export function planAction(state) {
  if (!state || !state.you) return null;
  if (state.status !== 'playing') return null;

  if (state.you.mustChooseColor) {
    return { type: 'choose_color', color: chooseColor(state.you.hand) };
  }
  if (state.you.mustRespondWild4) {
    return { type: 'accept_wild4' };
  }
  if (state.currentPlayerId !== state.you.id) return null;

  const card = chooseCard(state);
  if (card) {
    return {
      type: 'play',
      cardId: card.id,
      color: isWildCard(card) ? chooseColor(state.you.hand, card) : undefined,
    };
  }
  if (state.you.canDraw) return { type: 'draw' };
  if (state.you.canEndTurn) return { type: 'end_turn' };
  return null;
}

/**
 * Executes one decided action against the authoritative engine.
 * Every call still goes through normal engine validation.
 */
export function applyAction(engine, botId) {
  const state = engine.getStateFor(botId);
  const action = planAction(state);
  if (!action) return { ok: false, error: { code: 'NO_ACTION', message: 'Nothing to do.' } };

  switch (action.type) {
    case 'choose_color':
      return engine.chooseColor(botId, action.color);
    case 'accept_wild4':
      return engine.acceptWild4(botId);
    case 'play': {
      // Down to two cards? Call UNO before the card lands so the bot is never
      // catchable — same window a human has.
      if (state.you.hand.length === 2) engine.callUno(botId);
      return engine.playCard(botId, action.cardId, action.color ?? null);
    }
    case 'draw':
      return engine.drawCard(botId);
    case 'end_turn':
      return engine.endTurn(botId);
    default:
      return { ok: false, error: { code: 'NO_ACTION', message: 'Unknown bot action.' } };
  }
}

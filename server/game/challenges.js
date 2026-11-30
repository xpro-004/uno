import { isWild4Legal } from './cardRules.js';

/**
 * Resolves a Wild Draw Four challenge using the server-side snapshot of the
 * offender's hand taken *before* the card was played.
 *
 *  - Legal play  -> challenger draws 6 cards and loses their turn.
 *  - Illegal play -> offender draws 4 cards, challenger keeps their turn.
 */
export function resolveWild4Challenge({ snapshot, activeColorBefore, challengerId, offenderId }) {
  const legal = isWild4Legal(snapshot, activeColorBefore);
  if (legal) {
    return {
      legal: true,
      outcome: 'challenger_penalized',
      draws: [{ playerId: challengerId, count: 6 }],
      challengerLosesTurn: true,
      offenderId,
      challengerId,
    };
  }
  return {
    legal: false,
    outcome: 'offender_penalized',
    draws: [{ playerId: offenderId, count: 4 }],
    challengerLosesTurn: false,
    offenderId,
    challengerId,
  };
}

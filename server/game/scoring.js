import { cardValue } from './cardRules.js';

export function handValue(cards) {
  return cards.reduce((total, card) => total + cardValue(card), 0);
}

/**
 * Computes round scores. The winner receives the sum of every opponent's
 * remaining hand value.
 */
export function scoreRound({ winnerId, hands, scores }) {
  const standings = [];
  let gained = 0;
  for (const [playerId, cards] of hands.entries()) {
    const value = handValue(cards);
    standings.push({ playerId, cardsLeft: cards.length, handValue: value });
    if (playerId !== winnerId) gained += value;
  }
  const nextScores = new Map(scores);
  nextScores.set(winnerId, (nextScores.get(winnerId) || 0) + gained);
  return { gained, standings, scores: nextScores };
}

export function buildRankings(players, scores) {
  return [...players]
    .map((player) => ({ playerId: player.id, name: player.name, score: scores.get(player.id) || 0 }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .map((entry, index) => ({ ...entry, rank: index + 1 }));
}

/* ==========================================================================
   result.js — renders the final match / round summary for the result page
   ========================================================================== */

import { getSession } from './connection.js';
import { $, initials, colorIndex } from './utils.js';
import { burstConfetti } from './animations.js';
import { iconMarkup } from './icons.js';

const panel = $('#resultPanel');
const actions = $('#resultActions');
const subtitle = $('#resultSubtitle');

function readResult() {
  try {
    const raw = sessionStorage.getItem('uno:lastResult');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function makeButton(label, className, href) {
  const link = document.createElement('a');
  link.className = `btn ${className}`;
  link.href = href;
  link.textContent = label;
  return link;
}

function renderEmpty() {
  subtitle.textContent = 'No finished games yet.';
  const wrap = document.createElement('div');
  wrap.className = 'stack';
  const title = document.createElement('h2');
  title.textContent = 'Nothing to show yet';
  const text = document.createElement('p');
  text.className = 'muted';
  text.textContent = 'Finish a round and the standings will appear here.';
  wrap.append(title, text);
  panel.appendChild(wrap);
  actions.appendChild(makeButton('Back to home', 'btn-primary', '/'));
}

function renderRankings(result) {
  const match = result.matchResult;
  const round = result.roundResult;
  if (!match && !round) {
    renderEmpty();
    return;
  }
  const players = result.players || [];
  const nameOf = (playerId) => players.find((player) => player.id === playerId)?.name || 'Player';

  const hero = document.createElement('div');
  hero.className = 'winner-hero';

  if (match) {
    const trophy = document.createElement('div');
    trophy.className = 'winner-trophy';
    trophy.innerHTML = iconMarkup('trophy');
    const title = document.createElement('h2');
    title.className = 'celebrate-title';
    title.textContent = `${match.winnerName} wins the match`;
    const sub = document.createElement('p');
    sub.className = 'celebrate-sub';
    sub.textContent = `Reached the ${match.targetScore}-point target`;
    hero.append(trophy, title, sub);
    subtitle.textContent = `Room ${result.roomCode} · match complete`;
    burstConfetti(3200);
  } else if (round) {
    const trophy = document.createElement('div');
    trophy.className = 'winner-trophy';
    trophy.innerHTML = iconMarkup('cards');
    const title = document.createElement('h2');
    title.className = 'celebrate-title';
    title.textContent = `${round.winnerName} won round ${round.roundNumber}`;
    const sub = document.createElement('p');
    sub.className = 'celebrate-sub';
    sub.textContent = `+${round.pointsGained} points this round`;
    hero.append(trophy, title, sub);
    subtitle.textContent = `Room ${result.roomCode} · latest round`;
  }
  panel.appendChild(hero);

  const list = document.createElement('div');
  list.className = 'standings';

  const entries = match
    ? match.rankings.map((entry) => ({
        playerId: entry.playerId,
        name: entry.name,
        score: entry.score,
        rank: entry.rank,
        detail: entry.playerId === match.winnerId ? 'Match winner' : '',
      }))
    : [...(round?.standings || [])]
        .sort((a, b) => b.handValue - a.handValue)
        .map((row, index) => ({
          playerId: row.playerId,
          name: nameOf(row.playerId),
          score: round.scores?.[row.playerId] ?? 0,
          rank: index + 1,
          detail:
            row.playerId === round.winnerId
              ? 'Round winner'
              : `${row.cardsLeft} cards · ${row.handValue} pts`,
        }));

  for (const entry of entries) {
    const row = document.createElement('div');
    row.className = 'standing-row';
    if (entry.detail.includes('winner')) row.classList.add('is-winner');

    const rank = document.createElement('span');
    rank.className = 'standing-rank';
    rank.textContent = match ? `#${entry.rank}` : String(entry.rank);
    row.appendChild(rank);

    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.style.setProperty('--avatar-size', '32px');
    avatar.dataset.color = String(colorIndex(entry.playerId));
    avatar.textContent = initials(entry.name);
    row.appendChild(avatar);

    const name = document.createElement('span');
    name.className = 'standing-name';
    name.textContent = entry.name;
    row.appendChild(name);

    if (entry.detail) {
      const detail = document.createElement('span');
      detail.className = 'standing-detail';
      detail.textContent = entry.detail;
      row.appendChild(detail);
    }

    const score = document.createElement('span');
    score.className = 'standing-score';
    score.textContent = String(entry.score);
    row.appendChild(score);

    list.appendChild(row);
  }
  panel.appendChild(list);
}

function renderActions() {
  const session = getSession();
  if (session?.roomCode) {
    actions.appendChild(makeButton('Back to table', 'btn-primary', '/game'));
  }
  actions.appendChild(makeButton('Home', 'btn-ghost', '/'));
}

function init() {
  const result = readResult();
  if (!result) {
    renderEmpty();
    renderActions();
    return;
  }
  renderRankings(result);
  renderActions();
}

init();

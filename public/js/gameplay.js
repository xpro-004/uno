/* ==========================================================================
   gameplay.js — live game table: rendering, actions, timer, chat, overlays
   ========================================================================== */

import {
  createSocket,
  getSession,
  clearSession,
  wireConnectionIndicator,
  handleSessionExpiry,
  wireOfflineBanner,
  wireSessionReplaced,
  reportError,
} from './connection.js';
import { $, toast, initials, colorIndex } from './utils.js';
import { iconMarkup } from './icons.js';
import {
  createCardElement,
  createCardBackElement,
  createMiniHand,
  cardLabel,
  colorHex,
} from './cardRenderer.js';
import { TurnTimer } from './timer.js';
import { ChatUI } from './chat.js';
import { animatePlay, animateDraw, shakeElement, burstConfetti } from './animations.js';
import { sound } from './audio.js';

const session = getSession();
if (!session?.roomCode) window.location.replace('/');

const els = {
  roomCode: $('#roomCodeLabel'),
  conn: $('#connIndicator'),
  settingsBtn: $('#settingsBtn'),
  exitBtn: $('#exitBtn'),
  opponents: $('#opponents'),
  turnPill: $('#turnPill'),
  directionChip: $('#directionChip'),
  directionLabel: $('[data-direction-label]'),
  drawBtn: $('#drawBtn'),
  drawPileBtn: $('#drawPileBtn'),
  drawStack: $('#drawStack'),
  drawCount: $('#drawCount'),
  discardStack: $('#discardStack'),
  colorHalo: $('#colorHalo'),
  activeColor: $('#activeColorChip'),
  timer: $('#timerRing'),
  youAvatar: $('#youAvatar'),
  youName: $('#youName'),
  youCount: $('#youCardCount'),
  youUno: $('#youUnoBadge'),
  hand: $('#hand'),
  handHint: $('#handHint'),
  unoBtn: $('#unoBtn'),
  chatBtn: $('#chatBtn'),
  chatUnread: $('#chatUnread'),
  chatPanel: $('#chatPanel'),
  chatClose: $('#chatClose'),
  colorModal: $('#colorModal'),
  colorPicker: $('#colorPicker'),
  wild4Modal: $('#wild4Modal'),
  wild4Card: $('#wild4Card'),
  wild4Accept: $('#wild4Accept'),
  wild4Challenge: $('#wild4Challenge'),
  resultOverlay: $('#resultOverlay'),
  resultContent: $('#resultContent'),
  settingsModal: $('#settingsModal'),
  soundToggle: $('#soundToggle'),
  leaveTableBtn: $('#leaveTableBtn'),
  closeSettings: $('#closeSettings'),
  toast: $('#toast'),
};

const ui = {
  game: null,
  room: null,
  myId: null,
  handSignature: '',
  lastTopCardId: null,
  lastDirection: 1,
  lastRoundKey: null,
  lastMatchKey: null,
  pendingWildCardId: null,
  colorMode: null,
  wild4Open: false,
  unread: 0,
  chatLoaded: false,
  chatCount: 0,
  soundOn: true,
};

let socket;
let timer;
let chat;

/* ------------------------------------------------------------------ helpers */

function button(label, className, onClick) {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = `btn ${className}`;
  element.textContent = label;
  element.addEventListener('click', onClick);
  return element;
}

function badge(text, className) {
  const element = document.createElement('span');
  element.className = `badge ${className}`;
  element.textContent = text;
  return element;
}

function isHostNow() {
  const players = ui.game?.players || ui.room?.players || [];
  return Boolean(players.find((player) => player.id === ui.myId)?.isHost);
}

function playerName(playerId) {
  const players = ui.game?.players || ui.room?.players || [];
  return players.find((player) => player.id === playerId)?.name || 'Player';
}

/* ------------------------------------------------------------------ sockets */

function bindSocket() {
  spawnAmbient();
  socket.on('game:state', (state) => applyState(state));

  socket.on('room:state', (state) => {
    ui.room = state;
    if (state.you) {
      ui.myId = state.you.id;
      chat.setPlayerId(ui.myId);
    }
    if (!ui.chatLoaded || state.chat.length > ui.chatCount) {
      chat.renderHistory(state.chat);
      ui.chatCount = state.chat.length;
      ui.chatLoaded = true;
    }
    if (state.status === 'waiting') {
      window.location.replace('/lobby');
    }
  });

  socket.on('game:started', (payload) => {
    ui.lastRoundKey = null;
    ui.lastMatchKey = null;
    els.resultOverlay.hidden = true;
    toast(`Round ${payload?.roundNumber || 1} starting`, 'info');
    sound.uno();
  });

  socket.on('game:round_finished', (result) => showRoundResult(result));
  socket.on('game:match_finished', (result) => showMatchResult(result));

  socket.on('game:uno_warning', (payload) => {
    toast(`${payload?.playerName || 'A player'} has UNO!`, 'info');
    sound.uno();
  });

  socket.on('game:uno_called', (payload) => {
    toast(`${payload?.playerName || 'A player'} called UNO!`, 'success');
  });

  socket.on('game:uno_penalty', (payload) => {
    toast(
      `${payload?.catcherName || 'Someone'} caught ${payload?.playerName || 'a player'} — +2 cards`,
      'error',
    );
    const seat = els.opponents.querySelector(`[data-player-id="${payload?.playerId}"]`);
    shakeElement(seat);
    sound.penalty();
  });

  socket.on('game:timeout', (payload) => {
    toast(`${payload?.playerName || 'A player'} ran out of time`, 'info');
  });

  socket.on('game:challenge_result', (payload) => {
    toast(
      payload?.legal
        ? 'Challenge failed — the challenger draws 6'
        : 'Bluff caught — the offender draws 4',
      payload?.legal ? 'error' : 'success',
    );
  });

  socket.on('game:wild4_pending', () => {
    toast('Wild Draw Four played — draw 4 or challenge', 'info');
  });

  socket.on('chat:receive', (message) => chat.onMessage(message));
  socket.on('chat:system', (message) => chat.onMessage(message));

  socket.on('player:disconnected', (payload) => {
    toast(`${payload?.name || 'A player'} disconnected`, 'error');
  });

  socket.on('player:reconnected', (payload) => {
    toast(`${payload?.name || 'A player'} reconnected`, 'success');
  });

  socket.on('room:host_changed', (payload) => {
    toast(`${payload?.hostName || 'A player'} is now the host`, 'info');
  });

  socket.on('player:kicked', () => {
    clearSession();
    toast('You were removed from the room', 'error');
    setTimeout(() => window.location.replace('/'), 1200);
  });

  socket.on('connection:error', (payload) => {
    if (['INVALID_SESSION', 'ROOM_NOT_FOUND', 'PLAYER_NOT_FOUND'].includes(payload?.code)) return;
    toast(payload?.message || 'Something went wrong', 'error');
  });

  socket.on('reconnected', () => toast('Reconnected', 'success'));
}

/* --------------------------------------------------------------- rendering */

function renderOpponents(state) {
  const others = state.players.filter((player) => player.id !== ui.myId);
  els.opponents.innerHTML = '';

  for (const player of others) {
    const seat = document.createElement('div');
    seat.className = 'seat';
    seat.dataset.playerId = player.id;
    if (player.isCurrent) seat.classList.add('is-current');
    if (!player.connected) seat.classList.add('is-offline');

    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.dataset.color = String(colorIndex(player.id));
    avatar.textContent = initials(player.name);
    seat.appendChild(avatar);

    const name = document.createElement('div');
    name.className = 'seat-name';
    name.textContent = player.name;
    name.title = player.name;
    seat.appendChild(name);

    const cards = document.createElement('div');
    cards.className = 'seat-cards';
    cards.appendChild(createMiniHand(player.cardCount));
    const count = document.createElement('span');
    count.textContent = String(player.cardCount);
    cards.appendChild(count);
    seat.appendChild(cards);

    const tags = document.createElement('div');
    tags.className = 'seat-tags';
    if (player.isBot) tags.appendChild(badge('CPU', 'badge-cpu'));
    if (player.isHost) tags.appendChild(badge('Host', 'badge-host'));
    if (player.unoCalled) tags.appendChild(badge('UNO', 'badge-uno'));
    if (!player.connected) tags.appendChild(badge('Offline', 'badge-offline'));
    if (tags.children.length) seat.appendChild(tags);

    if (
      state.uno &&
      !state.uno.called &&
      !state.uno.penalized &&
      state.uno.playerId === player.id
    ) {
      const catchBtn = document.createElement('button');
      catchBtn.type = 'button';
      catchBtn.className = 'catch-btn';
      catchBtn.textContent = 'CATCH!';
      catchBtn.setAttribute('aria-label', `Catch ${player.name} without UNO`);
      catchBtn.addEventListener('click', () => catchUno(player.id));
      seat.appendChild(catchBtn);
    }

    els.opponents.appendChild(seat);
  }
}

function renderPiles(state) {
  // Draw pile
  els.drawStack.innerHTML = '';
  if (state.deckCount > 0) {
    els.drawStack.classList.remove('is-empty');
    const stacks = Math.min(3, Math.max(1, state.deckCount));
    for (let index = 0; index < stacks; index += 1) {
      els.drawStack.appendChild(createCardBackElement('card-back'));
    }
  } else {
    els.drawStack.classList.add('is-empty');
    els.drawStack.textContent = 'Empty';
  }
  els.drawCount.textContent = String(state.deckCount);

  // Discard pile
  const top = state.topCard;
  if (top && top.id !== ui.lastTopCardId) {
    els.discardStack.innerHTML = '';
    const ghostA = document.createElement('div');
    ghostA.className = 'ghost';
    const ghostB = document.createElement('div');
    ghostB.className = 'ghost';
    els.discardStack.append(ghostA, ghostB);
    const card = createCardElement(top, { faceUp: true });
    card.classList.add('is-played');
    els.discardStack.appendChild(card);
    ui.lastTopCardId = top.id;
  }

  // Active color halo + chip
  const halo = `${colorHex(state.activeColor)}66`;
  els.colorHalo.style.setProperty('--halo', halo);
  els.discardStack.style.setProperty('--halo', halo);
  els.activeColor.dataset.color = state.activeColor || 'none';
  els.activeColor.title = state.activeColor ? `Active color: ${state.activeColor}` : 'No active color';

  // Direction
  els.directionChip.dataset.direction = String(state.direction);
  els.directionLabel.textContent = state.direction === 1 ? 'Clockwise' : 'Counter';
  if (state.direction !== ui.lastDirection) {
    els.directionChip.classList.add('direction-flip');
    setTimeout(() => els.directionChip.classList.remove('direction-flip'), 450);
    ui.lastDirection = state.direction;
  }
}

function renderStatus(state) {
  const current = state.players.find((player) => player.id === state.currentPlayerId);
  const isMyTurn = state.currentPlayerId === ui.myId && state.status === 'playing';
  els.turnPill.dataset.you = String(isMyTurn);
  els.turnPill.innerHTML = '';

  const chip = document.createElement('span');
  chip.className = 'color-chip';
  chip.dataset.color = state.activeColor || 'none';
  els.turnPill.appendChild(chip);

  const text = document.createElement('span');
  if (state.status === 'playing') {
    if (isMyTurn) {
      const strong = document.createElement('strong');
      strong.textContent = 'Your turn';
      text.appendChild(strong);
    } else if (current?.isBot) {
      text.textContent = `${current.name} is thinking`;
      text.classList.add('is-thinking');
    } else {
      text.textContent = `${current?.name || '—'}'s turn`;
    }
  } else if (state.status === 'round_over') {
    text.textContent = 'Round complete';
  } else if (state.status === 'match_over') {
    text.textContent = 'Match complete';
  } else {
    text.textContent = 'Waiting…';
  }
  els.turnPill.appendChild(text);
}

function renderHand(state) {
  const signature = state.you.hand.map((card) => card.id).join(',');
  const previousIds = new Set(
    [...els.hand.children].map((element) => element.dataset.cardId).filter(Boolean),
  );

  if (signature !== ui.handSignature) {
    ui.handSignature = signature;
    els.hand.innerHTML = '';
    for (const card of state.you.hand) {
      const element = createCardElement(card, { interactive: true });
      if (!previousIds.has(card.id)) element.classList.add('is-new');
      element.addEventListener('click', () => onCardClick(card));
      els.hand.appendChild(element);
    }
  }

  const cards = [...els.hand.children].filter((element) => element.dataset.cardId);
  layoutHand(cards.length);
  const middle = (cards.length - 1) / 2;
  cards.forEach((element, index) => {
    element.style.setProperty('--i', String(index));
    element.style.setProperty('--n', String(cards.length));
    element.style.setProperty('--lift', String(Math.round(Math.abs(index - middle) * 2.4)));
  });

  const playable = new Set(state.you.playableCardIds);
  for (const element of els.hand.children) {
    const id = element.dataset.cardId;
    const canPlay = playable.has(id);
    element.classList.toggle('is-playable', canPlay);
    element.classList.toggle('is-disabled', !canPlay);
    element.classList.toggle('is-drawn', state.you.drawnCardId === id);
    element.setAttribute('aria-disabled', String(!canPlay));
  }

  if (!state.you.hand.length) {
    const empty = document.createElement('div');
    empty.className = 'hand-empty';
    empty.textContent = 'No cards in hand';
    els.hand.appendChild(empty);
  }

  // Contextual hint under the hand
  if (state.status !== 'playing') {
    els.handHint.textContent = 'Round finished';
  } else if (state.you.mustRespondWild4) {
    els.handHint.textContent = 'Draw 4 or challenge the Wild Draw Four';
  } else if (state.you.mustChooseColor) {
    els.handHint.textContent = 'Choose a color for your Wild card';
  } else if (state.currentPlayerId === ui.myId && !state.you.playableCardIds.length) {
    els.handHint.textContent = 'No playable cards — draw one';
  } else if (state.currentPlayerId === ui.myId) {
    els.handHint.textContent = 'Tap a highlighted card to play';
  } else {
    els.handHint.textContent = '';
  }
}

/**
 * Fits the hand into the viewport: wider overlap and smaller cards as the hand
 * grows, so a 20-card hand never spills off a phone screen.
 */
function layoutHand(count) {
  if (!els.hand) return;
  const overlap = count <= 5 ? -0.24 : count <= 8 ? -0.4 : count <= 12 ? -0.52 : -0.62;
  const available = (els.hand.clientWidth || window.innerWidth) - 34;
  const slots = 1 + Math.max(0, count - 1) * (1 + overlap);
  const width = slots > 0 ? available / slots : 92;
  const clamped = Math.max(52, Math.min(104, Math.round(width)));
  els.hand.style.setProperty('--hand-card-w', `${clamped}px`);
  els.hand.style.setProperty('--hand-overlap', String(overlap));
  // a shrinking hand should not stay scrolled sideways
  if (els.hand.scrollWidth <= els.hand.clientWidth) els.hand.scrollLeft = 0;
}

function renderYou(state) {
  els.youName.textContent = state.you.name || session.name || 'You';
  els.youAvatar.textContent = initials(state.you.name || 'You');
  els.youAvatar.dataset.color = String(colorIndex(state.you.id));
  els.youCount.textContent = `${state.you.hand.length} cards`;
  els.youUno.hidden = !state.you.unoCalled;
}

function renderActions(state) {
  const myTurn = state.status === 'playing' && state.currentPlayerId === ui.myId;
  let label = 'Waiting…';
  let action = 'none';
  let enabled = false;

  if (state.status !== 'playing') {
    label = state.status === 'match_over' ? 'Match over' : 'Round over';
  } else if (state.you.mustRespondWild4) {
    label = 'Draw 4 cards';
    action = 'draw';
    enabled = true;
  } else if (myTurn && state.you.canEndTurn) {
    label = 'End turn';
    action = 'end';
    enabled = true;
  } else if (myTurn && state.you.canDraw) {
    label = 'Draw a card';
    action = 'draw';
    enabled = true;
  } else if (myTurn) {
    label = 'Choose a card';
  }

  els.drawBtn.textContent = label;
  els.drawBtn.dataset.action = action;
  els.drawBtn.disabled = !enabled;

  const unoAvailable =
    state.status === 'playing' &&
    (state.you.mustCallUno ||
      (myTurn && state.you.hand.length <= 2 && !state.you.unoCalled));
  els.unoBtn.disabled = !unoAvailable;
  els.unoBtn.classList.toggle('anim-uno', Boolean(state.you.mustCallUno && state.status === 'playing'));
}

function applyState(state) {
  const previous = ui.game;
  ui.game = state;
  ui.myId = state.you.id;
  chat.setPlayerId(ui.myId);

  if (state.roomCode) {
    els.roomCode.textContent = state.roomCode;
    document.title = `UNO · Room ${state.roomCode}`;
  }

  renderOpponents(state);
  renderPiles(state);
  renderStatus(state);
  renderHand(state);
  renderYou(state);
  renderActions(state);

  timer.setDeadline(state.turnDeadline, state.settings.turnSeconds);

  // Wild color selection pending?
  if (state.you.mustChooseColor && els.colorModal.hidden) {
    openColorPicker(null, 'choose');
  } else if (!state.you.mustChooseColor && ui.colorMode === 'choose') {
    els.colorModal.hidden = true;
    ui.colorMode = null;
  }

  // Wild Draw Four response pending?
  if (state.you.mustRespondWild4 && !ui.wild4Open) {
    openWild4();
  } else if (!state.you.mustRespondWild4 && ui.wild4Open) {
    closeWild4();
  }

  // Round / match overlays (also covers page refresh mid-result)
  if (state.status === 'match_over' && state.matchResult) {
    showMatchResult(state.matchResult);
  } else if (state.status === 'round_over' && state.roundResult) {
    showRoundResult(state.roundResult);
  }

  if (previous && previous.status === 'playing' && state.status !== 'playing') {
    timer.setDeadline(0);
  }
}

/* ------------------------------------------------------------------ actions */

async function playCard(cardId, color) {
  const cardElement = els.hand.querySelector(`[data-card-id="${cardId}"]`);
  try {
    await socket.request('game:play_card', color ? { cardId, color } : { cardId });
    sound.play();
    if (cardElement) animatePlay(cardElement, els.discardStack);
  } catch (error) {
    sound.error();
    reportError(error);
  }
}

function onCardClick(card) {
  const state = ui.game;
  if (!state || state.status !== 'playing') return;
  if (state.you.mustChooseColor) {
    openColorPicker(null, 'choose');
    return;
  }
  if (state.currentPlayerId !== ui.myId) {
    toast('Wait for your turn', 'info');
    return;
  }
  if (!state.you.playableCardIds.includes(card.id)) {
    sound.error();
    toast(`${cardLabel(card)} cannot be played right now`, 'error');
    return;
  }
  if (card.type === 'wild' || card.type === 'wild4') {
    openColorPicker(card, 'play');
    return;
  }
  playCard(card.id);
}

async function onDrawAction() {
  const action = els.drawBtn.dataset.action;
  if (action === 'end') {
    try {
      await socket.request('game:end_turn', {});
    } catch (error) {
      reportError(error);
    }
    return;
  }
  if (action !== 'draw') return;
  animateDraw(els.drawStack, els.hand);
  sound.draw();
  try {
    await socket.request('game:draw_card', {});
  } catch (error) {
    reportError(error);
  }
}

async function callUno() {
  try {
    await socket.request('game:call_uno', {});
    sound.uno();
    toast('UNO!', 'success');
  } catch (error) {
    reportError(error);
  }
}

async function catchUno(targetId) {
  try {
    await socket.request('game:catch_uno', { targetId });
    sound.penalty();
  } catch (error) {
    reportError(error);
  }
}

/* ------------------------------------------------------------- wild modals */

function openColorPicker(card, mode) {
  ui.pendingWildCardId = card?.id || null;
  ui.colorMode = mode;
  els.colorModal.hidden = false;
}

async function chooseColor(color) {
  const mode = ui.colorMode;
  const cardId = ui.pendingWildCardId;
  els.colorModal.hidden = true;
  ui.colorMode = null;
  ui.pendingWildCardId = null;

  if (mode === 'play' && cardId) {
    await playCard(cardId, color);
    return;
  }
  try {
    await socket.request('game:choose_color', { color });
    sound.play();
  } catch (error) {
    reportError(error);
  }
}

function openWild4() {
  ui.wild4Open = true;
  if (els.wild4Card && !els.wild4Card.children.length) {
    els.wild4Card.appendChild(
      createCardElement({ id: 'wild4-preview', color: null, type: 'wild4' }, { faceUp: true }),
    );
  }
  els.wild4Modal.hidden = false;
}

function closeWild4() {
  ui.wild4Open = false;
  els.wild4Modal.hidden = true;
}

/* ------------------------------------------------------------ result views */

function persistResult(patch = {}) {
  if (!ui.game) return;
  try {
    const raw = sessionStorage.getItem('uno:lastResult');
    const stored = raw ? JSON.parse(raw) : null;
    const sameRoom = stored && stored.roomCode === ui.game.roomCode ? stored : null;
    sessionStorage.setItem(
      'uno:lastResult',
      JSON.stringify({
        roomCode: ui.game.roomCode,
        at: Date.now(),
        players: ui.game.players,
        roundResult: patch.roundResult ?? sameRoom?.roundResult ?? ui.game.roundResult ?? null,
        matchResult: patch.matchResult ?? sameRoom?.matchResult ?? ui.game.matchResult ?? null,
      }),
    );
  } catch {
    /* ignore */
  }
}

function buildStandings(result) {
  const list = document.createElement('div');
  list.className = 'standings';
  const standings = [...(result.standings || [])].sort((a, b) => b.handValue - a.handValue);
  standings.forEach((row, index) => {
    const item = document.createElement('div');
    item.className = 'standing-row';
    if (row.playerId === result.winnerId) item.classList.add('is-winner');

    const rank = document.createElement('span');
    rank.className = 'standing-rank';
    rank.textContent = String(index + 1);
    item.appendChild(rank);

    const name = document.createElement('span');
    name.className = 'standing-name';
    name.textContent = playerName(row.playerId);
    item.appendChild(name);

    const detail = document.createElement('span');
    detail.className = 'standing-detail';
    detail.textContent =
      row.playerId === result.winnerId
        ? 'Round winner'
        : `${row.cardsLeft} cards · ${row.handValue} pts`;
    item.appendChild(detail);

    const score = document.createElement('span');
    score.className = 'standing-score';
    score.textContent = String(result.scores?.[row.playerId] ?? 0);
    item.appendChild(score);

    list.appendChild(item);
  });
  return list;
}

function buildRankings(match) {
  const list = document.createElement('div');
  list.className = 'standings';
  for (const entry of match.rankings || []) {
    const item = document.createElement('div');
    item.className = 'standing-row';
    if (entry.playerId === match.winnerId) item.classList.add('is-winner');

    const rank = document.createElement('span');
    rank.className = 'standing-rank';
    rank.textContent = `#${entry.rank}`;
    item.appendChild(rank);

    const name = document.createElement('span');
    name.className = 'standing-name';
    name.textContent = entry.name;
    item.appendChild(name);

    const detail = document.createElement('span');
    detail.className = 'standing-detail';
    detail.textContent = entry.playerId === match.winnerId ? 'Match winner' : '';
    item.appendChild(detail);

    const score = document.createElement('span');
    score.className = 'standing-score';
    score.textContent = String(entry.score);
    item.appendChild(score);

    list.appendChild(item);
  }
  return list;
}

function showRoundResult(result) {
  if (!result || !ui.game) return;
  const key = `round-${result.roundNumber}-${result.winnerId}-${result.pointsGained}`;
  if (ui.lastRoundKey === key) return;
  ui.lastRoundKey = key;
  persistResult({ roundResult: result });

  const winnerIsMe = result.winnerId === ui.myId;
  els.resultContent.innerHTML = '';

  const hero = document.createElement('div');
  hero.className = 'winner-hero';
  const trophy = document.createElement('div');
  trophy.className = 'winner-trophy';
  trophy.innerHTML = iconMarkup(winnerIsMe ? 'trophy' : 'cards');
  const title = document.createElement('h2');
  title.textContent = winnerIsMe
    ? 'You won the round!'
    : `${result.winnerName} won the round`;
  const points = document.createElement('div');
  points.className = 'points-burst';
  points.textContent = `+${result.pointsGained} points`;
  hero.append(trophy, title, points);
  els.resultContent.appendChild(hero);

  els.resultContent.appendChild(buildStandings(result));

  const actions = document.createElement('div');
  actions.className = 'overlay-actions';

  if (isHostNow()) {
    actions.appendChild(
      button('Next round', 'btn-primary', async () => {
        try {
          await socket.request('game:rematch', {});
          els.resultOverlay.hidden = true;
          ui.lastRoundKey = null;
        } catch (error) {
          reportError(error);
        }
      }),
    );
  } else {
    const waiting = document.createElement('p');
    waiting.className = 'hint';
    waiting.style.marginTop = '0.9rem';
    waiting.textContent = 'Waiting for the host to start the next round…';
    els.resultContent.appendChild(waiting);
  }

  actions.appendChild(button('Results', 'btn-ghost', () => window.location.assign('/result')));
  actions.appendChild(
    button('View table', 'btn-ghost', () => {
      els.resultOverlay.hidden = true;
    }),
  );
  els.resultContent.appendChild(actions);

  els.resultOverlay.hidden = false;
  if (winnerIsMe) {
    burstConfetti(2800);
    sound.win();
  } else {
    sound.uno();
  }
}

function showMatchResult(match) {
  if (!match || !ui.game) return;
  const key = `match-${match.winnerId}-${JSON.stringify(match.scores)}`;
  if (ui.lastMatchKey === key) return;
  ui.lastMatchKey = key;
  persistResult({ matchResult: match });

  const winnerIsMe = match.winnerId === ui.myId;
  els.resultContent.innerHTML = '';

  const hero = document.createElement('div');
  hero.className = 'winner-hero';
  const trophy = document.createElement('div');
  trophy.className = 'winner-trophy';
  trophy.innerHTML = iconMarkup('trophy');
  const title = document.createElement('h2');
  title.className = 'celebrate-title';
  title.textContent = winnerIsMe ? 'You win the match!' : `${match.winnerName} wins the match!`;
  const sub = document.createElement('p');
  sub.className = 'celebrate-sub';
  sub.textContent = `First to ${match.targetScore} points`;
  hero.append(trophy, title, sub);
  els.resultContent.appendChild(hero);

  els.resultContent.appendChild(buildRankings(match));

  const actions = document.createElement('div');
  actions.className = 'overlay-actions';

  if (isHostNow()) {
    actions.appendChild(
      button('Play again', 'btn-primary', async () => {
        try {
          await socket.request('game:rematch', {});
          els.resultOverlay.hidden = true;
          ui.lastMatchKey = null;
          ui.lastRoundKey = null;
        } catch (error) {
          reportError(error);
        }
      }),
    );
  }
  actions.appendChild(button('Full results', 'btn-ghost', () => window.location.assign('/result')));
  actions.appendChild(
    button('Leave table', 'btn-ghost', () => {
      leaveTable();
    }),
  );
  els.resultContent.appendChild(actions);

  els.resultOverlay.hidden = false;
  burstConfetti(3600);
  sound.win();
}

/* ---------------------------------------------------------------- ambience */

function spawnAmbient() {
  const layer = document.getElementById('ambient');
  if (!layer || layer.childElementCount) return;
  const tints = [
    'rgba(255, 197, 49, 0.55)',
    'rgba(61, 123, 255, 0.5)',
    'rgba(53, 196, 106, 0.45)',
    'rgba(255, 90, 110, 0.45)',
    'rgba(255, 255, 255, 0.4)',
  ];
  const count = window.innerWidth < 720 ? 10 : 18;
  for (let index = 0; index < count; index += 1) {
    const mote = document.createElement('i');
    const size = 3 + Math.random() * 7;
    mote.style.left = `${Math.random() * 100}%`;
    mote.style.bottom = `${Math.random() * 25}%`;
    mote.style.setProperty('--size', `${size.toFixed(1)}px`);
    mote.style.setProperty('--tint', tints[index % tints.length]);
    mote.style.setProperty('--dur', `${(16 + Math.random() * 16).toFixed(1)}s`);
    mote.style.setProperty('--delay', `${(-Math.random() * 24).toFixed(1)}s`);
    mote.style.setProperty('--drift', `${(Math.random() * 14 - 7).toFixed(1)}vw`);
    mote.style.setProperty('--peak', (0.25 + Math.random() * 0.45).toFixed(2));
    layer.appendChild(mote);
  }
}

/* --------------------------------------------------------------------- chat */

function updateUnread(count) {
  ui.unread = count;
  if (!els.chatUnread) return;
  els.chatUnread.hidden = count <= 0;
  els.chatUnread.textContent = count > 9 ? '9+' : String(count);
}

function setChatOpen(open) {
  els.chatPanel.classList.toggle('is-open', open);
  els.chatPanel.setAttribute('aria-hidden', String(!open));
  els.chatBtn.setAttribute('aria-expanded', String(open));
  chat.setOpen(open);
  if (open) {
    els.chatClose?.focus();
  } else {
    els.chatBtn.focus();
  }
}

/* ----------------------------------------------------------------- settings */

async function leaveTable() {
  try {
    await socket.request('room:leave', {});
  } catch {
    /* leaving anyway */
  }
  clearSession();
  socket.close();
  window.location.assign('/');
}

function openSettings() {
  els.settingsModal.hidden = false;
}

function closeSettings() {
  els.settingsModal.hidden = true;
}

/* --------------------------------------------------------------------- init */

function bindUi() {
  els.drawBtn.addEventListener('click', onDrawAction);
  els.drawPileBtn.addEventListener('click', () => {
    if (els.drawBtn.disabled) {
      toast('You cannot draw right now', 'info');
      return;
    }
    onDrawAction();
  });
  els.unoBtn.addEventListener('click', callUno);
  els.chatBtn.addEventListener('click', () => setChatOpen(true));
  els.chatClose?.addEventListener('click', () => setChatOpen(false));
  els.settingsBtn.addEventListener('click', openSettings);
  els.exitBtn.addEventListener('click', openSettings);
  els.closeSettings.addEventListener('click', closeSettings);
  els.leaveTableBtn.addEventListener('click', leaveTable);
  els.settingsModal.addEventListener('click', (event) => {
    if (event.target === els.settingsModal) closeSettings();
  });

  els.soundToggle.addEventListener('click', () => {
    ui.soundOn = !ui.soundOn;
    els.soundToggle.setAttribute('aria-checked', String(ui.soundOn));
    sound.setEnabled(ui.soundOn);
    if (ui.soundOn) sound.play();
  });

  for (const option of els.colorPicker.querySelectorAll('[data-color]')) {
    option.addEventListener('click', () => chooseColor(option.dataset.color));
  }

  els.colorModal.addEventListener('click', (event) => {
    if (event.target === els.colorModal) els.colorModal.hidden = true;
  });

  els.wild4Accept.addEventListener('click', async () => {
    closeWild4();
    animateDraw(els.drawStack, els.hand);
    try {
      await socket.request('game:draw_card', {});
    } catch (error) {
      reportError(error);
    }
  });

  els.wild4Challenge.addEventListener('click', async () => {
    closeWild4();
    try {
      await socket.request('game:challenge', {});
    } catch (error) {
      reportError(error);
    }
  });

  els.resultOverlay.addEventListener('click', (event) => {
    if (event.target === els.resultOverlay) els.resultOverlay.hidden = true;
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (!els.colorModal.hidden) els.colorModal.hidden = true;
      else if (!els.settingsModal.hidden) closeSettings();
      else if (els.chatPanel.classList.contains('is-open')) setChatOpen(false);
      else if (!els.resultOverlay.hidden) els.resultOverlay.hidden = true;
    }
  });

  window.addEventListener('beforeunload', () => {
    socket?.close();
  });
}

async function init() {
  socket = createSocket();
  wireConnectionIndicator(socket, els.conn);
  handleSessionExpiry(socket);
  wireSessionReplaced(socket);
  wireOfflineBanner(socket);
  timer = new TurnTimer(els.timer);
  timer.setServerNow(() => socket.serverNow());
  chat = new ChatUI({
    socket,
    root: els.chatPanel,
    onUnreadChange: updateUnread,
  });
  bindUi();
  bindSocket();

  try {
    await socket.connect();
  } catch (error) {
    reportError(error);
  }
}

if (session?.roomCode) init();

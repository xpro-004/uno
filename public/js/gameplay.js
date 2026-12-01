/* ==========================================================================
   gameplay.js — live game table: rendering, actions, timer, chat, overlays
   ========================================================================== */

import { navigate } from './nav.js';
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
  cardLabel,
  colorHex,
} from './cardRenderer.js';
import { TurnTimer } from './timer.js';
import { ChatUI } from './chat.js';
import {
  animatePlaySnapshot,
  snapshotCard,
  animateDraw,
  animateOpponentPlay,
  slamDiscard,
  turnPulse,
  penaltyFlash,
  popCount,
  dealIn,
  buzz,
  shakeElement,
  burstConfetti,
} from './animations.js';
import { sound, installAudioUnlock } from './audio.js';

const session = getSession();
if (!session?.roomCode) navigate('/', { replace: true });

const els = {
  roomCode: $('#roomCodeLabel'),
  conn: $('#connIndicator'),
  settingsBtn: $('#settingsBtn'),
  exitBtn: $('#exitBtn'),
  opponents: $('#opponents'),
  turnPill: $('#turnPill'),
  turnBanner: $('#turnBanner'),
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
  dealPending: false,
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
      navigate('/lobby', { replace: true });
    }
  });

  socket.on('game:started', (payload) => {
    ui.lastRoundKey = null;
    ui.lastMatchKey = null;
    els.resultOverlay.hidden = true;
    ui.dealPending = true;
    toast(`Round ${payload?.roundNumber || 1} starting`, 'info');
    sound.shuffle();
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
    setTimeout(() => navigate('/', { replace: true }), 1200);
  });

  socket.on('connection:error', (payload) => {
    if (['INVALID_SESSION', 'ROOM_NOT_FOUND', 'PLAYER_NOT_FOUND'].includes(payload?.code)) return;
    toast(payload?.message || 'Something went wrong', 'error');
  });

  socket.on('reconnected', () => toast('Reconnected', 'success'));
}

/* --------------------------------------------------------------- rendering */

/**
 * Build one opponent seat. Seats are reused across states (see renderOpponents)
 * so their animations survive updates and the DOM is not churned several times
 * per second while computers take their turns.
 */
function createSeat(player) {
  const seat = document.createElement('div');
  seat.className = 'seat';
  seat.dataset.playerId = player.id;

  const avatar = document.createElement('div');
  avatar.className = 'avatar';
  seat.appendChild(avatar);

  const name = document.createElement('div');
  name.className = 'seat-name';
  seat.appendChild(name);

  const cards = document.createElement('div');
  cards.className = 'seat-cards';
  const mini = document.createElement('div');
  mini.className = 'mini-hand';
  const count = document.createElement('span');
  count.className = 'seat-count';
  cards.append(mini, count);
  seat.appendChild(cards);

  const tags = document.createElement('div');
  tags.className = 'seat-tags';
  seat.appendChild(tags);

  const catchBtn = document.createElement('button');
  catchBtn.type = 'button';
  catchBtn.className = 'catch-btn';
  catchBtn.textContent = 'CATCH!';
  catchBtn.hidden = true;
  seat.appendChild(catchBtn);

  return seat;
}

function updateSeat(seat, player, state) {
  seat.classList.toggle('is-current', Boolean(player.isCurrent));
  seat.classList.toggle('is-offline', !player.connected);

  const avatar = seat.querySelector('.avatar');
  avatar.dataset.color = String(colorIndex(player.id));
  avatar.textContent = initials(player.name);

  const name = seat.querySelector('.seat-name');
  name.textContent = player.name;
  name.title = player.name;

  const mini = seat.querySelector('.mini-hand');
  const count = seat.querySelector('.seat-count');
  if (count.textContent !== String(player.cardCount)) {
    count.textContent = String(player.cardCount);
  }
  const shown = Math.min(player.cardCount, 6);
  if (mini.children.length !== shown) {
    mini.innerHTML = '';
    for (let i = 0; i < shown; i += 1) {
      const card = document.createElement('span');
      card.className = 'mini-card';
      mini.appendChild(card);
    }
  }

  const tags = seat.querySelector('.seat-tags');
  const tagKey = [
    player.isBot ? 'cpu' : '',
    player.isHost ? 'host' : '',
    player.unoCalled ? 'uno' : '',
    !player.connected ? 'offline' : '',
  ].join('|');
  if (tags.dataset.key !== tagKey) {
    tags.dataset.key = tagKey;
    tags.innerHTML = '';
    if (player.isBot) tags.appendChild(badge('CPU', 'badge-cpu'));
    if (player.isHost) tags.appendChild(badge('Host', 'badge-host'));
    if (player.unoCalled) tags.appendChild(badge('UNO', 'badge-uno'));
    if (!player.connected) tags.appendChild(badge('Offline', 'badge-offline'));
  }

  const canCatch =
    Boolean(state.uno) &&
    !state.uno.called &&
    !state.uno.penalized &&
    state.uno.playerId === player.id;
  const catchBtn = seat.querySelector('.catch-btn');
  catchBtn.hidden = !canCatch;
  if (canCatch) catchBtn.setAttribute('aria-label', `Catch ${player.name} without UNO`);
}

function renderOpponents(state) {
  const others = state.players.filter((player) => player.id !== ui.myId);
  const existing = new Map(
    [...els.opponents.children].map((seat) => [seat.dataset.playerId, seat]),
  );

  for (const [id, seat] of existing) {
    if (others.some((player) => player.id === id)) continue;
    existing.delete(id);
    seat.remove();
  }

  others.forEach((player, index) => {
    let seat = existing.get(player.id);
    if (!seat) {
      seat = createSeat(player);
      seat.classList.add('seat-enter');
      seat.addEventListener('click', (event) => {
        if (!event.target.closest('.catch-btn')) return;
        catchUno(player.id);
      });
      existing.set(player.id, seat);
    }
    updateSeat(seat, player, state);
    if (els.opponents.children[index] !== seat) {
      els.opponents.insertBefore(seat, els.opponents.children[index] || null);
    }
  });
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
    const previousTop = els.discardStack.querySelector('.playing-card');
    els.discardStack.innerHTML = '';
    // Keep the outgoing card visible for a beat so the pile reads as a stack
    // instead of the top card teleporting away.
    if (previousTop) {
      previousTop.classList.remove('is-slam', 'is-played');
      previousTop.classList.add('is-buried');
      els.discardStack.appendChild(previousTop);
      setTimeout(() => previousTop.remove(), 340);
    }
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

/**
 * Reconcile the hand by card id instead of rebuilding it.
 *
 * Rebuilding on every state meant each card was a fresh node, so the
 * `transition: transform` on `.hand .playing-card` could never run and the fan
 * snapped to its new shape after every play or draw. Keyed reuse keeps the
 * nodes alive: only `--i` / `--n` / `--lift` change, and CSS animates the move.
 */
function renderHand(state) {
  const hand = state.you.hand;
  const existing = new Map();
  for (const element of els.hand.querySelectorAll('[data-card-id]')) {
    existing.set(element.dataset.cardId, element);
  }
  const wanted = new Set(hand.map((card) => card.id));
  // Read layout before any DOM writes so the browser does not need a forced
  // reflow for every insert.
  const geometry = layoutHand(hand.length);

  // The placeholder must go before the insert loop, and must never pile up.
  for (const empty of els.hand.querySelectorAll('.hand-empty')) empty.remove();

  for (const [id, element] of existing) {
    if (wanted.has(id)) continue;
    existing.delete(id);
    element.remove();
  }

  hand.forEach((card, index) => {
    let element = existing.get(card.id);
    if (!element) {
      element = createCardElement(card, { interactive: true });
      element.classList.add('is-new');
      existing.set(card.id, element);
    }
    element.__card = card;
    // insertBefore reuses the node, so its CSS transition survives the reorder
    if (els.hand.children[index] !== element) {
      els.hand.insertBefore(element, els.hand.children[index] || null);
    }
  });

  const cards = [...els.hand.children].filter((element) => element.dataset.cardId);
  const { width, overlap } = geometry;
  const step = width * (1 + overlap);
  const middle = (cards.length - 1) / 2;
  const playable = new Set(state.you.playableCardIds);

  cards.forEach((element, index) => {
    setVar(element, '--i', index);
    setVar(element, '--n', cards.length);
    setVar(element, '--x', Math.round((index - middle) * step));
    // Slightly stronger arc so the fan reads more clearly
    setVar(element, '--lift', Math.round(Math.abs(index - middle) * 3.2));
    // Base z-index from left→right; playable cards get a large boost so they
    // always sit on top of neighbours and receive the correct tap.
    const canPlay = playable.has(element.dataset.cardId);
    const z = index + 1 + (canPlay ? 40 : 0);
    setVar(element, '--z', z);
    if (!element.dataset.jitter) {
      element.dataset.jitter = (Math.random() * 1.8 - 0.9).toFixed(2);
      setVar(element, '--jitter', `${element.dataset.jitter}deg`);
    }
  });

  for (const element of els.hand.children) {
    const id = element.dataset.cardId;
    if (!id) continue;
    const canPlay = playable.has(id);
    element.classList.toggle('is-playable', canPlay);
    element.classList.toggle('is-disabled', !canPlay);
    element.classList.toggle('is-drawn', state.you.drawnCardId === id);
    element.setAttribute('aria-disabled', String(!canPlay));
    element.setAttribute(
      'aria-label',
      `${cardLabel(element.__card)}${canPlay ? ' — playable' : ''}`,
    );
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
 * Fits the hand into the viewport: controlled overlap and smaller cards as the
 * hand grows. Overlap is capped so cards stay distinguishable and tappable.
 */
/**
 * Writing a custom property invalidates style for the element and its subtree.
 * A state push touches every card, so most writes would be no-ops that still
 * cost a recalculation - compare first (reading inline style is free).
 */
function setVar(element, name, value) {
  const next = String(value);
  if (element.style.getPropertyValue(name) === next) return;
  element.style.setProperty(name, next);
}

function layoutHand(count) {
  // Less aggressive overlap than before — keeps each card's visible strip wide
  // enough for reliable touch targets even at 15+ cards.
  const overlap =
    count <= 4
      ? -0.18
      : count <= 7
        ? -0.32
        : count <= 10
          ? -0.42
          : count <= 14
            ? -0.5
            : count <= 18
              ? -0.55
              : -0.58;
  if (!els.hand) return { width: 92, overlap };
  // Extra side padding accounts for rotation of the outermost cards
  const available = (els.hand.clientWidth || window.innerWidth) - 72;
  const slots = 1 + Math.max(0, count - 1) * (1 + overlap);
  const width = slots > 0 ? available / slots : 92;
  const minW = count > 14 ? 48 : count > 10 ? 54 : 58;
  const clamped = Math.max(minW, Math.min(104, Math.round(width)));
  setVar(els.hand, '--hand-card-w', `${clamped}px`);
  setVar(els.hand, '--hand-overlap', overlap);
  return { width: clamped, overlap };
}

let resizeFrame = 0;
window.addEventListener('resize', () => {
  if (resizeFrame) return;
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = 0;
    if (ui.game) renderHand(ui.game);
  });
});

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
  reactToTableChange(previous, state);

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

/* ----------------------------------------------------- table reaction pass */

// How hard a card lands: 0 = quiet, 1 = shockwave, 2 = heavy +2/+4 shake.
const CARD_IMPACT = { skip: 1, reverse: 1, draw2: 1, wild4: 2 };

function seatElement(playerId) {
  return els.opponents.querySelector(`[data-player-id="${playerId}"]`);
}

/** Sound + haptic that belongs to a specific card face. */
function cardFeedback(card) {
  if (!card) return;
  switch (card.type) {
    case 'skip':
      sound.skip();
      buzz([12, 26, 12]);
      break;
    case 'reverse':
      sound.reverse();
      buzz([12, 26, 12]);
      break;
    case 'draw2':
      sound.draw2();
      buzz([18, 30, 18]);
      break;
    case 'wild':
      sound.wild();
      buzz([10, 20, 10]);
      break;
    case 'wild4':
      sound.draw4();
      buzz([24, 40, 40]);
      break;
    default:
      sound.play();
      buzz(10);
  }
}

/** Big "YOUR TURN" sweep across the table, like a mobile game cut-in. */
function flashTurnBanner() {
  if (!els.turnBanner) return;
  els.turnBanner.classList.remove('is-shown');
  void els.turnBanner.offsetWidth;
  els.turnBanner.classList.add('is-shown');
  setTimeout(() => els.turnBanner.classList.remove('is-shown'), 1200);
}

function nudgeHand() {
  if (els.hand.classList.contains('is-my-turn')) {
    clearTimeout(nudgeHand.timer);
  } else {
    els.hand.classList.add('is-my-turn');
  }
  nudgeHand.timer = setTimeout(() => els.hand.classList.remove('is-my-turn'), 900);
}


/**
 * Turns the difference between two server states into motion and sound, so
 * every play, draw, turn change and UNO window is felt rather than just
 * redrawn. Driven purely by server state - never by optimistic guesses.
 */
function reactToTableChange(previous, state) {
  if (ui.dealPending && state.status === 'playing') {
    ui.dealPending = false;
    dealIn([...els.hand.querySelectorAll('.playing-card')], { step: 45 });
    dealIn([...els.opponents.querySelectorAll('.seat')], { step: 70 });
    sound.deal();
  }
  if (!previous) return;

  const newTop = state.topCard?.id !== previous.topCard?.id ? state.topCard : null;
  if (newTop && state.status === 'playing') {
    const actorId = previous.currentPlayerId;
    if (actorId !== ui.myId) animateOpponentPlay(seatElement(actorId), els.discardStack);
    slamDiscard(els.discardStack.querySelector('.playing-card'), {
      impact: CARD_IMPACT[newTop.type] ?? 0,
    });
    cardFeedback(newTop);
  }

  const previousCounts = new Map(previous.players.map((player) => [player.id, player.cardCount]));
  for (const player of state.players) {
    const before = previousCounts.get(player.id);
    if (before === undefined) continue;
    const delta = player.cardCount - before;
    if (delta <= 0) continue;

    if (player.id === ui.myId) {
      // A plain self-draw is already voiced by the draw button; penalties are not.
      if (delta >= 2) {
        sound.penalty();
        buzz([30, 40, 30]);
      }
      continue;
    }
    const seat = seatElement(player.id);
    popCount(seat?.querySelector('.seat-cards span'));
    if (delta >= 2) {
      penaltyFlash(seat);
      sound.penalty();
    } else {
      sound.draw();
    }
  }

  if (state.status === 'playing' && state.currentPlayerId !== previous.currentPlayerId) {
    if (state.currentPlayerId === ui.myId) {
      sound.turn();
      buzz([0, 18, 40, 18]);
      nudgeHand();
      flashTurnBanner();
    } else {
      turnPulse(seatElement(state.currentPlayerId));
      sound.otherTurn();
    }
  }

  const unoOpened =
    state.uno && !state.uno.called && previous.uno?.playerId !== state.uno.playerId;
  if (unoOpened) {
    turnPulse(seatElement(state.uno.playerId));
    sound.unoAlarm();
    buzz([0, 24, 50, 24]);
  }
}

/* ------------------------------------------------------------------ actions */

async function playCard(cardId, color) {
  // Snapshot first: the state broadcast may arrive before the ack, which
  // detaches the node we clicked.
  const snapshot = snapshotCard(els.hand.querySelector(`[data-card-id="${cardId}"]`));
  try {
    await socket.request('game:play_card', color ? { cardId, color } : { cardId });
    animatePlaySnapshot(snapshot, els.discardStack);
  } catch (error) {
    sound.error();
    reportError(error);
  }
}

/**
 * A tap has to survive the fan moving under the finger. Cards sit in a rotated
 * fan that re-lays out on every state push, so the browser can deliver a click
 * to the hand container even though the player aimed at a card. Resolve the
 * nearest card in the row instead of dropping the tap.
 */
const HAND_TAP_SLOP = 14;

function nearestHandCard(x, y) {
  const row = els.hand.getBoundingClientRect();
  if (y < row.top - HAND_TAP_SLOP || y > row.bottom + HAND_TAP_SLOP) return null;
  let inside = null;
  let insideZ = -Infinity;
  let near = null;
  let nearGap = Infinity;
  for (const element of els.hand.querySelectorAll('.playing-card[data-card-id]')) {
    const rect = element.getBoundingClientRect();
    const z = Number(element.style.getPropertyValue('--z')) || 0;
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
      if (z > insideZ) {
        inside = element;
        insideZ = z;
      }
      continue;
    }
    const gapX = x < rect.left ? rect.left - x : x - rect.right;
    const gapY = y < rect.top ? rect.top - y : y - rect.bottom;
    const gap = Math.max(gapX, gapY);
    if (gap <= HAND_TAP_SLOP && gap < nearGap) {
      near = element;
      nearGap = gap;
    }
  }
  return (inside ?? near)?.__card ?? null;
}

function onHandClick(event) {
  const hit = event.target.closest?.('.playing-card[data-card-id]');
  if (hit?.__card) {
    onCardClick(hit.__card);
    return;
  }
  const fallback = nearestHandCard(event.clientX, event.clientY);
  if (fallback) onCardClick(fallback);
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

  actions.appendChild(button('Results', 'btn-ghost', () => navigate('/result')));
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
  actions.appendChild(button('Full results', 'btn-ghost', () => navigate('/result')));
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
  // Fewer particles = less continuous paint cost on low-end phones
  const count = window.innerWidth < 720 ? 6 : 12;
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
  navigate('/');
}

function openSettings() {
  els.settingsModal.hidden = false;
}

function closeSettings() {
  els.settingsModal.hidden = true;
}

/* --------------------------------------------------------------------- init */

function bindUi() {
  els.hand.addEventListener('click', onHandClick);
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
  installAudioUnlock();
  socket = createSocket();
  wireConnectionIndicator(socket, els.conn);
  handleSessionExpiry(socket);
  wireSessionReplaced(socket);
  wireOfflineBanner(socket);
  timer = new TurnTimer(els.timer, {
    onTick: (seconds) => {
      if (seconds <= 10 && seconds > 0 && ui.game?.currentPlayerId === ui.myId) {
        sound.tick(seconds);
        if (seconds <= 5) buzz(8);
      }
    },
  });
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

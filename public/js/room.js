/* ==========================================================================
   room.js — lobby: player list, host controls, invites and chat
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
import { ChatUI } from './chat.js';
import { sound, installAudioUnlock } from './audio.js';

const session = getSession();
if (!session?.roomCode) {
  navigate('/', { replace: true });
}

const els = {
  roomCode: $('#roomCode'),
  playerCount: $('#playerCount'),
  roomStatus: $('#roomStatus'),
  playerList: $('#playerList'),
  startBtn: $('#startBtn'),
  addBotBtn: $('#addBotBtn'),
  leaveBtn: $('#leaveBtn'),
  copyBtn: $('#copyBtn'),
  shareBtn: $('#shareBtn'),
  hint: $('#lobbyHint'),
  chatRoot: $('[data-chat]'),
  toast: $('#toast'),
};

const ui = {
  lobby: null,
  chatLoaded: false,
  chatCount: 0,
};

let socket;
let chat;

function badge(text, className) {
  const element = document.createElement('span');
  element.className = `badge ${className}`;
  element.textContent = text;
  return element;
}

function inviteLink(code) {
  return `${window.location.origin}/?room=${code}`;
}

async function copyCode() {
  const code = ui.lobby?.code || session.roomCode;
  try {
    await navigator.clipboard.writeText(code);
    toast('Room code copied', 'success');
  } catch {
    toast(`Room code: ${code}`, 'info', 5000);
  }
}

async function shareRoom() {
  const code = ui.lobby?.code || session.roomCode;
  const link = inviteLink(code);
  if (navigator.share) {
    try {
      await navigator.share({
        title: 'Join my UNO table',
        text: `Room code ${code} — come play!`,
        url: link,
      });
      return;
    } catch {
      /* user cancelled */
    }
  }
  try {
    await navigator.clipboard.writeText(link);
    toast('Invite link copied', 'success');
  } catch {
    toast(`Invite link: ${link}`, 'info', 6000);
  }
}

async function startGame() {
  els.startBtn.disabled = true;
  try {
    await socket.request('room:start', {});
    sound.play();
  } catch (error) {
    reportError(error);
    els.startBtn.disabled = false;
  }
}

async function leaveRoom() {
  els.leaveBtn.disabled = true;
  try {
    await socket.request('room:leave', {});
  } catch {
    /* leaving anyway */
  }
  clearSession();
  socket.close();
  navigate('/');
}

async function addComputer() {
  els.addBotBtn.disabled = true;
  try {
    const result = await socket.request('room:add_bot', {});
    toast(`${result.name} joined as a computer`, 'success');
  } catch (error) {
    reportError(error);
  } finally {
    els.addBotBtn.disabled = false;
  }
}

async function kickPlayer(playerId, name) {
  try {
    await socket.request('room:kick', { playerId });
    toast(`${name} was removed`, 'success');
  } catch (error) {
    reportError(error);
  }
}

function renderPlayerRow(player, state) {
  const row = document.createElement('li');
  row.className = 'seat-row';
  if (player.id === state.you?.id) row.classList.add('is-you');
  if (!player.connected) row.classList.add('is-offline');

  const avatar = document.createElement('div');
  avatar.className = 'avatar';
  avatar.dataset.color = String(colorIndex(player.id));
  avatar.textContent = initials(player.name);
  row.appendChild(avatar);

  const main = document.createElement('div');
  main.className = 'seat-main';

  const name = document.createElement('div');
  name.className = 'seat-name';
  const nameText = document.createElement('span');
  nameText.textContent = player.name;
  name.appendChild(nameText);
  if (player.isHost) name.appendChild(badge('Host', 'badge-host'));
  if (player.isBot) name.appendChild(badge('CPU', 'badge-cpu'));
  if (player.id === state.you?.id) name.appendChild(badge('You', 'badge-you'));
  main.appendChild(name);

  const sub = document.createElement('div');
  sub.className = 'seat-sub';
  const dot = document.createElement('span');
  dot.className = 'status-dot';
  dot.dataset.online = String(Boolean(player.connected));
  sub.appendChild(dot);
  const statusText = document.createElement('span');
  if (player.isBot) statusText.textContent = 'Computer';
  else statusText.textContent = player.connected ? 'Ready' : 'Offline — seat held';
  sub.appendChild(statusText);
  main.appendChild(sub);
  row.appendChild(main);

  if (state.you?.isHost && player.id !== state.you.id) {
    // Two taps: the button arms itself for a few seconds and only then removes.
    // A single stray thumb tap next to the row used to eject the player.
    const kick = document.createElement('button');
    kick.type = 'button';
    kick.className = 'kick-btn';
    kick.title = `Remove ${player.name}`;
    kick.setAttribute('aria-label', `Remove ${player.name} — tap twice to confirm`);
    kick.textContent = '✕';
    let armed = false;
    let disarm = null;
    kick.addEventListener('click', () => {
      if (!armed) {
        armed = true;
        kick.classList.add('is-armed');
        kick.textContent = 'Remove?';
        toast(`Tap again to remove ${player.name}`, 'info', 3000);
        disarm = setTimeout(() => {
          armed = false;
          kick.classList.remove('is-armed');
          kick.textContent = '✕';
        }, 3000);
        return;
      }
      clearTimeout(disarm);
      kickPlayer(player.id, player.name);
    });
    row.appendChild(kick);
  }

  return row;
}

function renderLobby(state) {
  ui.lobby = state;
  els.roomCode.textContent = state.code;
  document.title = `UNO · Room ${state.code}`;
  els.playerCount.textContent = `${state.players.length} / ${state.settings.maxPlayers} players`;
  els.roomStatus.textContent = state.status === 'waiting' ? 'Waiting for players' : 'Game in progress';
  els.roomStatus.dataset.status = state.status;

  const connected = state.players.filter((player) => player.connected).length;
  const isHost = Boolean(state.you?.isHost);
  const botCount = state.players.filter((player) => player.isBot).length;
  const maxBots = state.settings.maxBots ?? 9;
  els.startBtn.hidden = !isHost;
  els.startBtn.disabled = connected < state.settings.minPlayers;

  const canAddBot =
    isHost &&
    state.status === 'waiting' &&
    state.players.length < state.settings.maxPlayers &&
    botCount < maxBots;
  els.addBotBtn.hidden = !canAddBot;
  els.addBotBtn.disabled = !canAddBot;

  if (isHost) {
    if (connected < state.settings.minPlayers) {
      els.hint.textContent = botCount
        ? `Need ${state.settings.minPlayers - connected} more player…`
        : `Waiting for ${state.settings.minPlayers - connected} more player(s), or add a computer to start right away.`;
    } else if (botCount && state.players.length - botCount === 1) {
      els.hint.textContent = 'Solo practice table — start whenever you are ready.';
    } else {
      els.hint.textContent = 'Everyone here? Start the game when you are ready.';
    }
  } else {
    els.hint.textContent = 'The host starts the game when everyone is ready.';
  }

  els.playerList.innerHTML = '';
  for (const player of state.players) {
    els.playerList.appendChild(renderPlayerRow(player, state));
  }

  if (!state.you) return;
  chat.setPlayerId(state.you.id);

  if (!ui.chatLoaded || state.chat.length > ui.chatCount) {
    chat.renderHistory(state.chat);
    ui.chatCount = state.chat.length;
    ui.chatLoaded = true;
  }
}

function bindSocket() {
  socket.on('room:state', (state) => {
    renderLobby(state);
    if (state.status !== 'waiting') {
      navigate('/game');
    }
  });

  socket.on('chat:receive', (message) => chat.onMessage(message));
  socket.on('chat:system', (message) => chat.onMessage(message));

  socket.on('game:started', () => {
    sound.uno();
    navigate('/game');
  });

  socket.on('game:state', (state) => {
    if (state.status === 'playing') navigate('/game');
  });

  socket.on('player:joined', (payload) => {
    if (payload?.player?.id !== session.playerId) {
      toast(`${payload?.player?.name || 'A player'} joined`, 'success');
    }
  });

  socket.on('player:left', (payload) => {
    toast(`${payload?.name || 'A player'} left the room`, 'info');
  });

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

  socket.on('reconnected', () => {
    toast('Reconnected', 'success');
  });
}

function bindUi() {
  els.startBtn.addEventListener('click', startGame);
  els.addBotBtn.addEventListener('click', addComputer);
  els.leaveBtn.addEventListener('click', leaveRoom);
  els.copyBtn.addEventListener('click', copyCode);
  els.shareBtn.addEventListener('click', shareRoom);
}

async function init() {
  installAudioUnlock();
  socket = createSocket();
  wireConnectionIndicator(socket);
  handleSessionExpiry(socket);
  wireSessionReplaced(socket);
  wireOfflineBanner(socket);
  chat = new ChatUI({ socket, root: els.chatRoot });
  bindUi();
  bindSocket();

  try {
    await socket.connect();
  } catch (error) {
    reportError(error);
    setTimeout(() => navigate('/', { replace: true }), 1600);
  }
}

if (session?.roomCode) init();

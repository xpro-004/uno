/* ==========================================================================
   app.js — home screen: name capture, create room, join room
   ========================================================================== */

import {
  createSocket,
  saveSession,
  getSession,
  clearSession,
  storeName,
  getStoredName,
  reportError,
} from './connection.js';
import { $ } from './utils.js';
import { createCardElement } from './cardRenderer.js';
import { sound } from './audio.js';

const NAME_PATTERN = /^[\p{L}\p{N} _.'-]+$/u;

const els = {
  name: $('#nameInput'),
  create: $('#createBtn'),
  cpu: $('#cpuBtn'),
  cpuChips: $('#cpuChips'),
  joinToggle: $('#joinToggle'),
  joinForm: $('#joinForm'),
  code: $('#codeInput'),
  error: $('#homeError'),
  charCount: $('#nameCharCount'),
  floating: $('#floatingCards'),
  resumeBanner: $('#resumeBanner'),
  resumeCode: $('#resumeCode'),
  resumeBtn: $('#resumeBtn'),
  resumeLeaveBtn: $('#resumeLeaveBtn'),
};

let busy = false;

function normalizeName(raw) {
  return String(raw || '').replace(/\s+/g, ' ').trim();
}

function validateName() {
  const name = normalizeName(els.name.value);
  if (name.length < 2) return { error: 'Enter a name with at least 2 characters.' };
  if (name.length > 20) return { error: 'Names can be at most 20 characters.' };
  if (!NAME_PATTERN.test(name)) return { error: 'Use letters, numbers, spaces and . _ - only.' };
  return { name };
}

function showError(message) {
  els.error.textContent = message || '';
}

function setBusy(value) {
  busy = value;
  els.create.disabled = value;
  els.cpu.disabled = value;
  els.cpuChips.querySelectorAll('.cpu-chip').forEach((chip) => {
    chip.disabled = value;
  });
  els.joinToggle.disabled = value;
  els.joinForm.querySelector('button').disabled = value;
  els.create.dataset.loading = String(value);
}

function rememberSession(result, name) {
  saveSession({
    roomCode: result.roomCode,
    playerId: result.playerId,
    token: result.reconnectToken,
    name,
  });
}

async function withSocket(task) {
  const socket = createSocket({ autoReconnect: false });
  try {
    await socket.connect();
    return await task(socket);
  } finally {
    socket.close();
  }
}

/** `bots` > 0 seats CPU opponents immediately ("play vs computer"). */
async function createRoom(bots = 0) {
  if (busy) return;
  showError('');
  const check = validateName();
  if (check.error) {
    showError(check.error);
    els.name.focus();
    return;
  }
  storeName(check.name);
  setBusy(true);
  try {
    await withSocket(async (socket) => {
      const result = await socket.request('room:create', { name: check.name, bots });
      rememberSession(result, check.name);
      sound.play();
      window.location.assign('/lobby');
    });
  } catch (error) {
    if (error.code === 'ALREADY_IN_ROOM') {
      window.location.assign('/lobby');
      return;
    }
    showError(error.message || 'Could not create a room.');
    reportError(error);
    setBusy(false);
  }
}

let cpuOpponents = 2;

function selectCpuCount(count) {
  cpuOpponents = count;
  for (const chip of els.cpuChips.querySelectorAll('.cpu-chip')) {
    const active = Number(chip.dataset.bots) === count;
    chip.classList.toggle('is-active', active);
    chip.setAttribute('aria-pressed', String(active));
  }
}

async function joinRoom(event) {
  event?.preventDefault();
  if (busy) return;
  showError('');
  const check = validateName();
  if (check.error) {
    showError(check.error);
    els.name.focus();
    return;
  }
  const code = els.code.value.replace(/\D/g, '').slice(0, 6);
  if (code.length !== 6) {
    showError('Enter the 6-digit room code.');
    els.code.focus();
    return;
  }
  storeName(check.name);
  setBusy(true);
  try {
    await withSocket(async (socket) => {
      const result = await socket.request('room:join', { name: check.name, roomCode: code });
      rememberSession(result, check.name);
      sound.play();
      window.location.assign('/lobby');
    });
  } catch (error) {
    if (error.code === 'ALREADY_IN_ROOM') {
      window.location.assign('/lobby');
      return;
    }
    showError(error.message || 'Could not join that room.');
    reportError(error);
    setBusy(false);
  }
}

function toggleJoinForm(force) {
  const shouldShow = force ?? els.joinForm.hidden;
  els.joinForm.hidden = !shouldShow;
  els.joinToggle.setAttribute('aria-expanded', String(shouldShow));
  if (shouldShow) {
    els.code.focus();
  }
}

function decorateFloatingCards() {
  if (!els.floating) return;
  const samples = [
    { id: 'float-1', color: 'red', type: 'number', value: 7 },
    { id: 'float-2', color: 'blue', type: 'skip' },
    { id: 'float-3', color: null, type: 'wild' },
    { id: 'float-4', color: 'green', type: 'reverse' },
    { id: 'float-5', color: 'yellow', type: 'draw2' },
  ];
  samples.forEach((card, index) => {
    const element = createCardElement(card);
    element.classList.add(`fc-${index + 1}`);
    els.floating.appendChild(element);
  });
}

function decorateHeroFan() {
  const fan = $('#heroFan');
  if (!fan) return;
  const samples = [
    { id: 'hero-1', color: 'red', type: 'number', value: 7 },
    { id: 'hero-2', color: 'blue', type: 'skip' },
    { id: 'hero-3', color: null, type: 'wild' },
    { id: 'hero-4', color: 'green', type: 'draw2' },
    { id: 'hero-5', color: 'yellow', type: 'number', value: 4 },
  ];
  samples.forEach((card, index) => {
    const element = createCardElement(card);
    element.style.setProperty('--i', String(index));
    element.style.setProperty('--n', String(samples.length));
    fan.appendChild(element);
  });
}

function initResumeBanner() {
  const session = getSession();
  if (!session?.roomCode) return;
  els.resumeBanner.hidden = false;
  els.resumeCode.textContent = session.roomCode;
  els.resumeBtn.addEventListener('click', () => window.location.assign('/lobby'));
  els.resumeLeaveBtn.addEventListener('click', async () => {
    els.resumeLeaveBtn.disabled = true;
    els.resumeLeaveBtn.textContent = 'Leaving…';
    try {
      await withSocket((socket) => socket.request('room:leave', {}));
    } catch {
      /* leaving anyway */
    }
    clearSession();
    els.resumeBanner.hidden = true;
  });
}

function init() {
  decorateFloatingCards();
  decorateHeroFan();
  initResumeBanner();
  els.name.value = getStoredName();

  const params = new URLSearchParams(window.location.search);
  const roomParam = params.get('room');
  if (roomParam && /^\d{6}$/.test(roomParam)) {
    els.code.value = roomParam;
    toggleJoinForm(true);
  }

  const updateCount = () => {
    if (!els.charCount) return;
    const length = normalizeName(els.name.value).length;
    els.charCount.textContent = `${length}/20`;
    els.charCount.dataset.invalid = String(length > 0 && (length < 2 || length > 20));
  };
  els.name.addEventListener('input', updateCount);
  updateCount();

  els.create.addEventListener('click', () => createRoom(0));
  els.cpu.addEventListener('click', () => createRoom(cpuOpponents));
  els.cpuChips.addEventListener('click', (event) => {
    const chip = event.target.closest('.cpu-chip');
    if (!chip) return;
    selectCpuCount(Number(chip.dataset.bots));
  });
  els.joinToggle.addEventListener('click', () => toggleJoinForm());
  els.joinForm.addEventListener('submit', joinRoom);
  els.code.addEventListener('input', () => {
    els.code.value = els.code.value.replace(/\D/g, '').slice(0, 6);
  });

  els.name.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (els.joinForm.hidden) createRoom();
      else els.code.focus();
    }
  });

  els.code.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      joinRoom(event);
    }
  });
}

init();

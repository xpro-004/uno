/* ==========================================================================
   connection.js — session storage + socket bootstrap shared by all pages
   ========================================================================== */

import { GameSocket } from './socket.js';
import { setConnectionIndicator, toast } from './utils.js';

const SESSION_KEY = 'uno:session';
const NAME_KEY = 'uno:name';

export function getSession() {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveSession(session) {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    /* storage might be unavailable */
  }
}

export function clearSession() {
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* ignore */
  }
}

export function getStoredName() {
  try {
    return sessionStorage.getItem(NAME_KEY) || '';
  } catch {
    return '';
  }
}

export function storeName(name) {
  try {
    sessionStorage.setItem(NAME_KEY, name);
  } catch {
    /* ignore */
  }
}

export function wsUrl() {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}`;
}

export function createSocket({ autoReconnect = true } = {}) {
  const session = getSession();
  return new GameSocket({
    url: wsUrl(),
    resume: session ? { token: session.token, roomCode: session.roomCode } : null,
    autoReconnect,
  });
}

export function wireConnectionIndicator(socket, element = document.getElementById('connIndicator')) {
  if (!element) return;
  setConnectionIndicator(element, socket.status === 'connected' ? 'connected' : 'reconnecting');
  socket.on('status', ({ status }) => setConnectionIndicator(element, status));
}

/**
 * Redirects home when the server reports the session is gone. Only acts on
 * server-initiated errors (no requestId) so join failures still surface inline.
 */
export function handleSessionExpiry(socket, { onExpired } = {}) {
  socket.on('connection:error', (payload, meta) => {
    if (meta?.requestId && !meta.isHandshake) return;
    if (!['INVALID_SESSION', 'ROOM_NOT_FOUND', 'PLAYER_NOT_FOUND'].includes(payload.code)) return;
    clearSession();
    if (onExpired) {
      onExpired(payload);
      return;
    }
    toast(payload.message || 'Your session has ended. Returning home…', 'error');
    setTimeout(() => window.location.replace('/'), 1400);
  });
}

export function reportError(error) {
  const message =
    typeof error === 'string'
      ? error
      : error?.message || 'Something went wrong. Please try again.';
  toast(message, 'error');
}

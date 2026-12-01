/* ==========================================================================
   connection.js — session storage + socket bootstrap shared by all pages
   ========================================================================== */

import { navigate } from './nav.js';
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
  socket.on('connection:error', async (payload, meta) => {
    if (meta?.requestId && !meta.isHandshake) return;
    if (!['INVALID_SESSION', 'ROOM_NOT_FOUND', 'PLAYER_NOT_FOUND'].includes(payload.code)) return;
    const previous = getSession();
    clearSession();
    // A seat can expire while a phone sleeps. Re-join the same room with the
    // stored name instead of dumping the player on the home screen.
    if (previous?.roomCode && previous?.name) {
      try {
        const result = await socket.request('room:join', {
          name: previous.name,
          roomCode: previous.roomCode,
        });
        saveSession({ ...result, name: previous.name });
        toast('Rejoined your room', 'success');
        return;
      } catch {
        /* fall through to the normal expiry path */
      }
    }
    if (onExpired) {
      onExpired(payload);
      return;
    }
    toast(payload.message || 'Your session has ended. Returning home…', 'error');
    setTimeout(() => navigate('/', { replace: true }), 1400);
  });
}

/**
 * Persistent banner for a socket that gave up reconnecting (session taken over
 * by another tab, or the server went away). Gives the player a way back in
 * instead of leaving a silently dead table.
 */
export function wireOfflineBanner(socket) {
  let banner = null;

  const ensureBanner = () => {
    if (banner) return banner;
    banner = document.createElement('div');
    banner.className = 'conn-banner';
    banner.hidden = true;
    const text = document.createElement('span');
    text.dataset.connBannerText = '';
    text.textContent = 'Connection paused.';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'conn-banner-action';
    button.textContent = 'Reconnect';
    button.addEventListener('click', () => {
      button.disabled = true;
      socket.takeOver();
      setTimeout(() => {
        button.disabled = false;
      }, 4000);
    });
    banner.append(text, button);
    document.body.append(banner);
    return banner;
  };

  socket.on('status', ({ status }) => {
    const el = ensureBanner();
    if (status === 'offline') {
      el.hidden = false;
      el.dataset.tone = 'offline';
      el.querySelector('[data-conn-banner-text]').textContent =
        'Connection paused — reload or reconnect to rejoin the table.';
    } else {
      el.hidden = true;
    }
  });
}

export function wireSessionReplaced(socket) {
  socket.on('session:replaced', () => {
    toast(
      'This room is open in another tab. Close it, or reload here to take over.',
      'error',
      8000,
    );
  });
}

export function reportError(error) {
  const message =
    typeof error === 'string'
      ? error
      : error?.message || 'Something went wrong. Please try again.';
  toast(message, 'error');
}

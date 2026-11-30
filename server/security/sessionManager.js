import { secureToken } from '../utils/random.js';

/**
 * Issues and validates reconnect tokens. A token is bound to a player id and a
 * room code, so it cannot be replayed against another room or seat.
 */
export class SessionManager {
  constructor({ now = () => Date.now(), graceMs = 120_000 } = {}) {
    this.now = now;
    this.graceMs = graceMs;
    this.sessions = new Map();
  }

  issue({ playerId, roomCode }) {
    const token = secureToken(32);
    this.sessions.set(token, {
      playerId,
      roomCode,
      createdAt: this.now(),
      lastSeen: this.now(),
    });
    return token;
  }

  validate(token, roomCode) {
    if (typeof token !== 'string' || !token) return null;
    const session = this.sessions.get(token);
    if (!session) return null;
    if (roomCode && session.roomCode !== roomCode) return null;
    return session;
  }

  touch(token) {
    const session = this.sessions.get(token);
    if (session) session.lastSeen = this.now();
  }

  revoke(token) {
    this.sessions.delete(token);
  }

  revokePlayer(playerId, roomCode) {
    for (const [token, session] of this.sessions) {
      if (session.playerId === playerId && (!roomCode || session.roomCode === roomCode)) {
        this.sessions.delete(token);
      }
    }
  }

  sweep(maxIdleMs = 24 * 60 * 60 * 1000) {
    const cutoff = this.now() - maxIdleMs;
    for (const [token, session] of this.sessions) {
      if (session.lastSeen < cutoff) this.sessions.delete(token);
    }
  }
}

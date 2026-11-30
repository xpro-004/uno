/**
 * Tracks the single open UNO call window.
 *
 * A window opens when a player drops to one card. It stays open until the
 * player calls UNO or the next player takes their first action (whichever
 * comes first), which is the only period in which a penalty can be applied.
 */
export class UnoManager {
  constructor() {
    this.window = null;
  }

  reset() {
    this.window = null;
  }

  open({ playerId, nextPlayerId }) {
    this.window = {
      playerId,
      nextPlayerId,
      called: false,
      penalized: false,
      openedAt: Date.now(),
    };
  }

  isOpenFor(playerId) {
    return Boolean(this.window && this.window.playerId === playerId && !this.window.penalized);
  }

  markCalled(playerId) {
    if (!this.window || this.window.playerId !== playerId || this.window.penalized) return false;
    this.window.called = true;
    return true;
  }

  canCatch(targetId) {
    return Boolean(
      this.window &&
        this.window.playerId === targetId &&
        !this.window.called &&
        !this.window.penalized,
    );
  }

  markPenalized(targetId) {
    if (!this.canCatch(targetId)) return false;
    this.window.penalized = true;
    return true;
  }

  /** Closes the window once the next player acts. */
  closeIfNextActed(playerId) {
    if (this.window && this.window.nextPlayerId === playerId && this.window.playerId !== playerId) {
      this.window = null;
      return true;
    }
    return false;
  }

  close() {
    this.window = null;
  }

  snapshot() {
    if (!this.window) return null;
    return {
      playerId: this.window.playerId,
      called: this.window.called,
      penalized: this.window.penalized,
    };
  }
}

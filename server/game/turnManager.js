/**
 * Authoritative turn clock. Owns a single armed timer, guarantees only the
 * current turn can fire a timeout, and exposes the absolute server deadline.
 */
export class TurnManager {
  constructor({
    now = () => Date.now(),
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (handle) => clearTimeout(handle),
    seconds = 45,
  } = {}) {
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.seconds = seconds;
    this.deadline = 0;
    this.handle = null;
    this.turnId = 0;
    this.playerId = null;
  }

  /** Starts a new turn clock and cancels any previous one. */
  arm({ playerId, turnId, onTimeout }) {
    this.disarm();
    this.playerId = playerId;
    this.turnId = turnId;
    this.deadline = this.now() + this.seconds * 1000;
    this.handle = this.setTimer(() => {
      this.handle = null;
      // Ignore stale timers that fired after the turn changed.
      if (this.turnId !== turnId) return;
      onTimeout(turnId);
    }, this.seconds * 1000);
    return this.deadline;
  }

  disarm() {
    if (this.handle !== null) {
      this.clearTimer(this.handle);
      this.handle = null;
    }
    this.deadline = 0;
  }

  remainingMs() {
    return Math.max(0, this.deadline - this.now());
  }

  isActive() {
    return this.deadline > 0;
  }
}

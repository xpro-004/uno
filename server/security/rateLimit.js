/**
 * Sliding-window rate limiter keyed by an arbitrary string (socket id, player
 * id, ...). In-memory only, which is appropriate for the single-process server.
 */
export class SlidingWindowLimiter {
  constructor({ limit, windowMs, now = () => Date.now() }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.hits = new Map();
  }

  check(key) {
    const now = this.now();
    const cutoff = now - this.windowMs;
    let timestamps = this.hits.get(key);
    if (!timestamps) {
      timestamps = [];
      this.hits.set(key, timestamps);
    }
    while (timestamps.length && timestamps[0] <= cutoff) timestamps.shift();
    if (timestamps.length >= this.limit) {
      const retryAfterMs = Math.max(0, timestamps[0] + this.windowMs - now);
      return { allowed: false, retryAfterMs };
    }
    timestamps.push(now);
    return { allowed: true, remaining: this.limit - timestamps.length };
  }

  reset(key) {
    this.hits.delete(key);
  }

  prune() {
    const cutoff = this.now() - this.windowMs;
    for (const [key, timestamps] of this.hits) {
      while (timestamps.length && timestamps[0] <= cutoff) timestamps.shift();
      if (!timestamps.length) this.hits.delete(key);
    }
  }
}

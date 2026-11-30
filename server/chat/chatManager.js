import { randomId } from '../utils/random.js';
import { sanitizeChatText } from '../security/validation.js';
import { SlidingWindowLimiter } from '../security/rateLimit.js';

/**
 * Creates and rate-limits room chat messages. Chat is delivered exclusively
 * over the existing WebSocket connection.
 */
export class ChatManager {
  constructor({ limit = 6, windowMs = 5000, now = () => Date.now() } = {}) {
    this.limiter = new SlidingWindowLimiter({ limit, windowMs, now });
    this.now = now;
  }

  checkRate(playerId) {
    return this.limiter.check(playerId);
  }

  buildUserMessage({ playerId, name, text }) {
    const safe = sanitizeChatText(text);
    if (!safe) return null;
    return {
      id: randomId(),
      kind: 'user',
      playerId,
      name,
      text: safe,
      at: this.now(),
    };
  }

  buildSystemMessage(text, tone = 'info') {
    const safe = sanitizeChatText(text);
    if (!safe) return null;
    return {
      id: randomId(),
      kind: 'system',
      tone,
      playerId: null,
      name: 'Game',
      text: safe,
      at: this.now(),
    };
  }
}

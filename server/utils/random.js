import { randomBytes, randomInt, randomUUID } from 'node:crypto';

/** Cryptographically secure integer in [0, maxExclusive). */
export function secureRandomInt(maxExclusive) {
  if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
    throw new RangeError('maxExclusive must be a positive integer');
  }
  return randomInt(maxExclusive);
}

/** Fisher-Yates shuffle backed by crypto.randomInt. Returns a new array. */
export function shuffle(array) {
  const result = [...array];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = secureRandomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/** URL-safe random token. */
export function secureToken(bytes = 32) {
  return randomBytes(bytes).toString('base64url');
}

export function randomId() {
  return randomUUID();
}

/** Six digit numeric room code (leading zeros allowed). */
export function randomRoomCode() {
  return String(secureRandomInt(1_000_000)).padStart(6, '0');
}

export function pickOne(items) {
  if (!items.length) return undefined;
  return items[secureRandomInt(items.length)];
}

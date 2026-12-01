import { z } from 'zod';
import { COLORS } from '../game/deck.js';

export const PROTOCOL_VERSION = 1;

const ZERO_WIDTH = /[\u200B-\u200D\uFEFF]/g;
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/**
 * Sanitises a display name. Returns null when the name is not acceptable.
 * Allowed: letters (any language), numbers, spaces, and . _ - '
 */
export function sanitizeDisplayName(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(ZERO_WIDTH, '')
    .replace(CONTROL_CHARS, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < 2 || cleaned.length > 20) return null;
  // Reject (rather than silently rewrite) names containing markup characters.
  if (!/^[\p{L}\p{N} _.'-]+$/u.test(cleaned)) return null;
  return cleaned;
}

/** Sanitises chat text, preserving single newlines. Max 300 characters. */
export function sanitizeChatText(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(ZERO_WIDTH, '')
    .replace(CONTROL_CHARS, '')
    .replace(/\r\n/g, '\n')
    .replace(/[<>]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 300);
}

const nameSchema = z.string().min(1).max(64);
const roomCodeSchema = z.string().regex(/^\d{6}$/, 'Room code must be 6 digits');
const colorSchema = z.enum(COLORS);
const idSchema = z.string().min(1).max(64);

export const envelopeSchema = z.object({
  type: z.string().min(1).max(64),
  requestId: z.string().min(1).max(64).optional(),
  roomCode: z.string().max(8).optional().nullable(),
  payload: z.record(z.unknown()).optional().default({}),
});

const empty = z.object({}).passthrough();

export const payloadSchemas = {
  'connection:hello': z
    .object({
      name: nameSchema.optional(),
      token: z.string().max(256).optional(),
      roomCode: roomCodeSchema.optional(),
    })
    .partial()
    .optional(),
  'connection:ping': empty,
  'player:set_name': z.object({ name: nameSchema }),
  'player:reconnect': z.object({
    token: z.string().min(10).max(256),
    roomCode: roomCodeSchema.optional(),
  }),
  'room:create': z.object({
    name: nameSchema,
    bots: z.number().int().min(0).max(9).optional(),
  }),
  'room:join': z.object({ name: nameSchema, roomCode: roomCodeSchema }),
  'room:leave': empty,
  'room:start': empty,
  'room:kick': z.object({ playerId: idSchema }),
  'room:add_bot': empty,
  'room:return': empty,
  'room:invite': empty,
  'game:play_card': z.object({ cardId: idSchema, color: colorSchema.optional() }),
  'game:draw_card': empty,
  'game:call_uno': empty,
  'game:catch_uno': z.object({ targetId: idSchema }),
  'game:choose_color': z.object({ color: colorSchema }),
  'game:challenge': empty,
  'game:end_turn': empty,
  'game:rematch': empty,
  'game:timer_update': empty,
  'chat:send': z.object({ text: z.string().min(1).max(600) }),
};

export function validateEnvelope(raw) {
  const parsed = envelopeSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: { code: 'INVALID_ENVELOPE', message: 'Malformed message envelope.' } };
  }
  return { ok: true, value: parsed.data };
}

export function validatePayload(type, payload) {
  const schema = payloadSchemas[type];
  if (!schema) {
    return { ok: false, error: { code: 'UNKNOWN_EVENT', message: `Unknown event type: ${type}` } };
  }
  const parsed = schema.safeParse(payload ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      error: {
        code: 'INVALID_PAYLOAD',
        message: issue ? `${issue.path.join('.') || 'payload'}: ${issue.message}` : 'Invalid payload.',
      },
    };
  }
  return { ok: true, value: parsed.data };
}

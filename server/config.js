import 'dotenv/config';

function int(name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value < min || value > max) return fallback;
  return value;
}

function list(name) {
  return (process.env[name] || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

const nodeEnv = process.env.NODE_ENV || 'development';

export const config = {
  env: nodeEnv,
  isProduction: nodeEnv === 'production',
  port: int('PORT', 3000, { min: 1, max: 65535 }),
  logLevel: process.env.LOG_LEVEL || (nodeEnv === 'production' ? 'info' : 'debug'),

  game: {
    minPlayers: int('MIN_PLAYERS', 2, { min: 2, max: 10 }),
    maxPlayers: int('MAX_PLAYERS', 10, { min: 2, max: 10 }),
    initialHandSize: int('INITIAL_HAND_SIZE', 7, { min: 1, max: 20 }),
    turnSeconds: int('TURN_SECONDS', 45, { min: 5, max: 300 }),
    winningScore: int('WINNING_SCORE', 500, { min: 50, max: 5000 }),
    // CPU opponents ("play vs computer"): think time per move and room cap.
    botThinkMs: int('BOT_THINK_MS', 900, { min: 0, max: 5000 }),
    botThinkJitterMs: int('BOT_THINK_JITTER_MS', 500, { min: 0, max: 2000 }),
    maxBots: int('MAX_BOTS', 9, { min: 0, max: 9 }),
  },

  rooms: {
    idleTimeoutMs: int('ROOM_IDLE_TIMEOUT_MINUTES', 120, { min: 1, max: 1440 }) * 60_000,
    maxRooms: int('MAX_ROOMS', 500, { min: 1, max: 100_000 }),
    reconnectGraceMs: int('RECONNECT_GRACE_SECONDS', 120, { min: 10, max: 3600 }) * 1000,
    // How long a disconnected host keeps the role before it moves to someone
    // who is still connected. Short socket blips never trigger it.
    hostHandoverMs: int('HOST_HANDOVER_SECONDS', 30, { min: 5, max: 600 }) * 1000,
    // Small delay before a closed socket counts as "this player is away", so a
    // page handoff (join socket -> lobby socket) is not reported as a dropout.
    disconnectDebounceMs: int('DISCONNECT_DEBOUNCE_MS', 4000, { min: 0, max: 30_000 }),
  },

  security: {
    allowedOrigins: list('ALLOWED_ORIGINS'),
    maxMessageBytes: int('MAX_MESSAGE_BYTES', 8192, { min: 512, max: 1_048_576 }),
    rateLimitMessagesPerSecond: int('RATE_LIMIT_MESSAGES_PER_SECOND', 40, { min: 5, max: 1000 }),
    chatRateLimitMessages: int('CHAT_RATE_LIMIT_MESSAGES', 6, { min: 1, max: 100 }),
    chatRateLimitWindowMs: int('CHAT_RATE_LIMIT_WINDOW_MS', 5000, { min: 500, max: 60_000 }),
  },
};

export default config;

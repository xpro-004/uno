import { randomId } from '../utils/random.js';
import { GameEngine } from '../game/engine.js';
import { ChatManager } from '../chat/chatManager.js';
import { applyAction as applyBotAction } from '../game/bot.js';

const MAX_CHAT_HISTORY = 200;
const BOT_NAMES = Object.freeze([
  'Ava',
  'Ben',
  'Cleo',
  'Dev',
  'Eli',
  'Fern',
  'Gus',
  'Hana',
  'Ivo',
  'June',
  'Kai',
  'Luna',
]);
// A single bot turn can legitimately take a few steps (draw -> play drawn card).
const MAX_BOT_STEPS_PER_TURN = 6;

/**
 * A private room: membership, lobby metadata, chat history and (once started)
 * the authoritative game engine. The room never talks to sockets directly; the
 * WebSocket layer injects `broadcast` and `sendTo` when a socket is bound.
 */
export class Room {
  constructor({ code, config, now = () => Date.now(), chatManager, logger = null }) {
    this.code = code;
    this.config = config;
    this.now = now;
    this.hostId = null;
    this.players = new Map();
    this.status = 'waiting';
    this.engine = null;
    this.chat = [];
    this.createdAt = now();
    this.updatedAt = now();
    this.seatSeq = 0;
    this.chatManager =
      chatManager ||
      new ChatManager({
        limit: config.security.chatRateLimitMessages,
        windowMs: config.security.chatRateLimitWindowMs,
        now,
      });
    this.broadcast = null;
    this.sendTo = null;
    this.logger = logger;
    this.botTimer = null;
    this.botTurnSeq = -1;
    this.botSteps = 0;
  }

  // -------------------------------------------------------------- membership

  addPlayer({ name, token }) {
    const player = {
      id: randomId(),
      name,
      token,
      connected: true,
      abandoned: false,
      isHost: false,
      seat: this.seatSeq,
      joinedAt: this.now(),
      disconnectedAt: null,
    };
    this.seatSeq += 1;
    this.players.set(player.id, player);
    if (!this.hostId) {
      this.hostId = player.id;
      player.isHost = true;
    }
    this.updatedAt = this.now();
    return player;
  }

  /** Adds a server-driven CPU seat. Bots have no token, so they can never be resumed. */
  addBot() {
    const player = {
      id: randomId(),
      name: this.nextBotName(),
      token: null,
      connected: true,
      abandoned: false,
      isHost: false,
      isBot: true,
      seat: this.seatSeq,
      joinedAt: this.now(),
      disconnectedAt: null,
    };
    this.seatSeq += 1;
    this.players.set(player.id, player);
    this.updatedAt = this.now();
    return player;
  }

  nextBotName() {
    const taken = new Set(this.playerList().map((player) => player.name.toLowerCase()));
    for (const base of BOT_NAMES) {
      if (!taken.has(base.toLowerCase())) return base;
    }
    let index = 2;
    while (taken.has(`cpu ${index}`)) index += 1;
    return `CPU ${index}`;
  }

  botCount() {
    let count = 0;
    for (const player of this.players.values()) if (player.isBot) count += 1;
    return count;
  }

  canAddBot() {
    return (
      this.status === 'waiting' &&
      !this.isFull() &&
      this.botCount() < (this.config.game.maxBots ?? 9)
    );
  }

  humanPlayerList() {
    return this.playerList().filter((player) => !player.isBot);
  }

  getPlayer(playerId) {
    return this.players.get(playerId) || null;
  }

  getPlayerByName(name) {
    const target = name.toLowerCase();
    for (const player of this.players.values()) {
      if (player.name.toLowerCase() === target) return player;
    }
    return null;
  }

  /** Humans still on the socket — a room made only of offline seats is dead. */
  playersOnline() {
    return this.playerList().filter((player) => !player.isBot && player.connected);
  }

  playerList() {
    return [...this.players.values()].sort((a, b) => a.seat - b.seat);
  }

  connectedPlayers() {
    return this.playerList().filter((player) => player.connected);
  }

  connectedCount() {
    return this.connectedPlayers().length;
  }

  isFull() {
    return this.players.size >= this.config.game.maxPlayers;
  }

  hasName(name) {
    return Boolean(this.getPlayerByName(name));
  }

  removePlayer(playerId) {
    this.players.delete(playerId);
    if (this.hostId === playerId) this.transferHost();
    this.updatedAt = this.now();
  }

  transferHost() {
    const candidates = this.humanPlayerList().filter(
      (player) => player.connected && !player.abandoned,
    );
    const next = candidates[0] || this.playerList()[0] || null;
    for (const player of this.players.values()) player.isHost = false;
    this.hostId = next ? next.id : null;
    if (next) next.isHost = true;
    return next;
  }

  // ------------------------------------------------------------------ engine

  startGame(hostId) {
    if (this.status !== 'waiting') {
      return { ok: false, error: { code: 'GAME_ALREADY_STARTED', message: 'The game has already started.' } };
    }
    if (hostId !== this.hostId) {
      return { ok: false, error: { code: 'NOT_HOST', message: 'Only the host can start the game.' } };
    }
    if (this.connectedCount() < this.config.game.minPlayers) {
      return {
        ok: false,
        error: { code: 'NOT_ENOUGH_PLAYERS', message: `At least ${this.config.game.minPlayers} connected players are required.` },
      };
    }

    this.status = 'playing';
    const enginePlayers = this.playerList().map((player) => ({
      id: player.id,
      name: player.name,
      isBot: Boolean(player.isBot),
    }));
    const room = this;
    this.engine = new GameEngine({
      players: enginePlayers,
      options: {
        turnSeconds: this.config.game.turnSeconds,
        winningScore: this.config.game.winningScore,
        initialHandSize: this.config.game.initialHandSize,
      },
      deps: {
        now: this.now,
        // The room flushes engine events after every timeout so the broadcast
        // layer sends the resulting state without polling.
        setTimer: (fn, ms) => {
          const timer = setTimeout(() => {
            try {
              fn();
            } finally {
              room.flushGameEvents();
            }
          }, ms);
          // Never keep the process alive purely for a turn timer.
          timer.unref?.();
          return timer;
        },
        clearTimer: (handle) => clearTimeout(handle),
      },
    });

    for (const player of this.playerList()) {
      this.engine.updatePlayerMeta(player.id, {
        connected: player.connected,
        isHost: player.id === this.hostId,
      });
    }

    const result = this.engine.startRound();
    if (!result.ok) {
      this.status = 'waiting';
      this.engine = null;
      return result;
    }

    this.flushGameEvents();
    return { ok: true };
  }

  startRematch(hostId) {
    if (!this.engine) {
      return { ok: false, error: { code: 'GAME_NOT_ACTIVE', message: 'There is no game to rematch.' } };
    }
    if (hostId !== this.hostId) {
      return { ok: false, error: { code: 'NOT_HOST', message: 'Only the host can start a rematch.' } };
    }
    if (!['round_over', 'match_over'].includes(this.engine.status)) {
      return { ok: false, error: { code: 'ROUND_IN_PROGRESS', message: 'The round is still in progress.' } };
    }
    const resetScores = this.engine.status === 'match_over';
    const result = this.engine.startRound({ resetScores });
    if (result.ok) {
      this.status = 'playing';
      this.flushGameEvents();
    }
    return result;
  }

  returnToLobby(hostId) {
    if (hostId !== this.hostId) {
      return { ok: false, error: { code: 'NOT_HOST', message: 'Only the host can return the room to the lobby.' } };
    }
    this.clearBotTimer();
    if (this.engine) {
      this.engine.turnManager.disarm();
      this.engine = null;
    }
    this.status = 'waiting';
    return { ok: true };
  }

  /** Drains engine events and pushes them to connected sockets. */
  flushGameEvents() {
    this.pushEngineEvents();
    this.scheduleBotMove();
  }

  pushEngineEvents() {
    if (!this.engine) return;
    for (const event of this.engine.drainEvents()) {
      if (event.type === 'state') {
        this.sendGameState();
      } else if (event.type === 'chat:system') {
        this.addSystemMessage(event.payload.text, event.payload.kind || 'system');
      } else if (event.type === 'game:turn_changed') {
        this.broadcast?.('game:turn_changed', event.payload);
        this.broadcast?.('game:timer_update', {
          playerId: event.payload.playerId,
          turnDeadline: event.payload.turnDeadline,
          serverTime: this.now(),
        });
      } else {
        this.broadcast?.(event.type, event.payload);
      }
    }
    if (this.engine) {
      this.status = this.engine.status === 'idle' ? 'playing' : this.engine.status;
    }
  }

  sendGameState() {
    if (!this.engine) return;
    for (const player of this.players.values()) {
      if (!player.connected) continue;
      const state = this.engine.getStateFor(player.id);
      this.sendTo?.(player.id, 'game:state', { ...state, roomCode: this.code });
    }
  }

  // -------------------------------------------------------------- CPU seats

  clearBotTimer() {
    if (this.botTimer) {
      clearTimeout(this.botTimer);
      this.botTimer = null;
    }
  }

  /**
   * Schedules one move for whichever CPU player currently owns the action.
   * Bots act through the same engine calls a human client uses, so every move
   * is validated exactly like a remote player's.
   */
  scheduleBotMove() {
    const engine = this.engine;
    if (!engine || engine.status !== 'playing') {
      this.clearBotTimer();
      return;
    }
    const current = engine.currentPlayer();
    const seat = current ? this.players.get(current.id) : null;
    if (!seat?.isBot) {
      this.clearBotTimer();
      return;
    }
    if (this.botTimer) return;

    const base = this.config.game.botThinkMs ?? 900;
    const jitter = this.config.game.botThinkJitterMs ?? 0;
    const delay = base + (jitter > 0 ? Math.floor(Math.random() * jitter) : 0);
    this.botTimer = setTimeout(() => {
      this.botTimer = null;
      this.runBotMove(seat.id);
    }, delay);
    this.botTimer.unref?.();
  }

  runBotMove(botId) {
    const engine = this.engine;
    if (!engine || engine.status !== 'playing') return;

    const current = engine.currentPlayer();
    const choosingColor = engine.awaitingColor === botId;
    const answeringWild4 = engine.pendingWild4?.challengerId === botId;
    if (!choosingColor && !answeringWild4 && current?.id !== botId) return;

    if (this.botTurnSeq !== engine.turnSeq) {
      this.botTurnSeq = engine.turnSeq;
      this.botSteps = 0;
    }
    this.botSteps += 1;
    if (this.botSteps > MAX_BOT_STEPS_PER_TURN) {
      this.logger?.warn(
        { roomCode: this.code, botId, turnSeq: engine.turnSeq },
        'bot exceeded its step budget for this turn',
      );
      return;
    }

    const result = applyBotAction(engine, botId);
    if (!result.ok) {
      // Nothing to do or the engine refused: leave the turn to the 45s timer
      // instead of retrying forever.
      this.logger?.warn(
        { roomCode: this.code, botId, error: result.error?.code },
        'bot action rejected',
      );
      return;
    }
    this.flushGameEvents();
  }

  /** Stops bot timers and the turn timer; called when the room is dropped. */
  dispose() {
    this.clearBotTimer();
    this.engine?.turnManager.disarm();
  }

  // -------------------------------------------------------------------- chat

  addSystemMessage(text, tone = 'info') {
    const message = this.chatManager.buildSystemMessage(text, tone);
    if (!message) return null;
    this.pushChat(message);
    this.broadcast?.('chat:system', message);
    return message;
  }

  addChatMessage(player, text) {
    const rate = this.chatManager.checkRate(player.id);
    if (!rate.allowed) {
      return { ok: false, error: { code: 'RATE_LIMITED', message: 'You are sending messages too quickly.' }, retryAfterMs: rate.retryAfterMs };
    }
    const message = this.chatManager.buildUserMessage({ playerId: player.id, name: player.name, text });
    if (!message) {
      return { ok: false, error: { code: 'EMPTY_MESSAGE', message: 'Message cannot be empty.' } };
    }
    this.pushChat(message);
    this.broadcast?.('chat:receive', message);
    return { ok: true, message };
  }

  pushChat(message) {
    this.chat.push(message);
    if (this.chat.length > MAX_CHAT_HISTORY) {
      this.chat.splice(0, this.chat.length - MAX_CHAT_HISTORY);
    }
  }

  chatHistory(limit = 60) {
    return this.chat.slice(-limit);
  }

  // ------------------------------------------------------------------- views

  toLobbyState(viewerId) {
    const viewer = this.getPlayer(viewerId);
    return {
      code: this.code,
      status: this.status,
      hostId: this.hostId,
      hostName: this.getPlayer(this.hostId)?.name || null,
      players: this.playerList().map((player) => ({
        id: player.id,
        name: player.name,
        connected: player.connected,
        isHost: player.id === this.hostId,
        abandoned: player.abandoned,
        isBot: Boolean(player.isBot),
      })),
      you: viewer
        ? { id: viewer.id, name: viewer.name, isHost: viewer.id === this.hostId }
        : null,
      settings: {
        minPlayers: this.config.game.minPlayers,
        maxPlayers: this.config.game.maxPlayers,
        turnSeconds: this.config.game.turnSeconds,
        winningScore: this.config.game.winningScore,
        maxBots: this.config.game.maxBots ?? 9,
      },
      chat: this.chatHistory(),
      createdAt: this.createdAt,
      serverTime: this.now(),
    };
  }

  /** A room only counts as occupied while a human is seated; CPU-only rooms are dropped. */
  isEmpty() {
    return this.humanPlayerList().length === 0;
  }

  humanConnectedCount() {
    return this.humanPlayerList().filter((player) => player.connected).length;
  }

  isIdle(timeoutMs) {
    return this.humanConnectedCount() === 0 && this.now() - this.updatedAt > timeoutMs;
  }
}

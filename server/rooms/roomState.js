import { randomId } from '../utils/random.js';
import { GameEngine } from '../game/engine.js';
import { ChatManager } from '../chat/chatManager.js';

const MAX_CHAT_HISTORY = 200;

/**
 * A private room: membership, lobby metadata, chat history and (once started)
 * the authoritative game engine. The room never talks to sockets directly; the
 * WebSocket layer injects `broadcast` and `sendTo` when a socket is bound.
 */
export class Room {
  constructor({ code, config, now = () => Date.now(), chatManager }) {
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
    const candidates = this.playerList().filter((player) => player.connected && !player.abandoned);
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
    const enginePlayers = this.playerList().map((player) => ({ id: player.id, name: player.name }));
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
    if (this.engine) {
      this.engine.turnManager.disarm();
      this.engine = null;
    }
    this.status = 'waiting';
    return { ok: true };
  }

  /** Drains engine events and pushes them to connected sockets. */
  flushGameEvents() {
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
      })),
      you: viewer
        ? { id: viewer.id, name: viewer.name, isHost: viewer.id === this.hostId }
        : null,
      settings: {
        minPlayers: this.config.game.minPlayers,
        maxPlayers: this.config.game.maxPlayers,
        turnSeconds: this.config.game.turnSeconds,
        winningScore: this.config.game.winningScore,
      },
      chat: this.chatHistory(),
      createdAt: this.createdAt,
      serverTime: this.now(),
    };
  }

  isEmpty() {
    return this.players.size === 0;
  }

  isIdle(timeoutMs) {
    return this.connectedCount() === 0 && this.now() - this.updatedAt > timeoutMs;
  }
}

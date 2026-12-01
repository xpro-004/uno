import { Room } from './roomState.js';
import { randomRoomCode } from '../utils/random.js';
import { sanitizeDisplayName } from '../security/validation.js';

const err = (code, message) => ({ ok: false, error: { code, message } });

/**
 * Owns the in-memory room registry. All room creation, joining, leaving and
 * host migration rules live here so the WebSocket layer stays thin.
 */
export class RoomManager {
  constructor({ config, now = () => Date.now(), logger = null }) {
    this.config = config;
    this.now = now;
    this.logger = logger;
    this.rooms = new Map();
  }

  generateCode() {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const code = randomRoomCode();
      if (!this.rooms.has(code)) return code;
    }
    // Fallback: linear scan keeps the guarantee even under heavy collisions.
    for (let n = 0; n < 1_000_000; n += 1) {
      const code = String(n).padStart(6, '0');
      if (!this.rooms.has(code)) return code;
    }
    return null;
  }

  createRoom({ name, sessionManager, bots = 0 }) {
    const cleanName = sanitizeDisplayName(name);
    if (!cleanName) return err('INVALID_NAME', 'Names must be 2-20 safe characters.');

    if (this.rooms.size >= this.config.rooms.maxRooms) {
      return err('SERVER_FULL', 'The server is at capacity. Please try again later.');
    }

    const code = this.generateCode();
    if (!code) return err('SERVER_FULL', 'Unable to allocate a room code.');

    const room = new Room({
      code,
      config: this.config,
      now: this.now,
      logger: this.logger,
    });
    this.rooms.set(code, room);

    const placeholderToken = 'pending';
    const player = room.addPlayer({ name: cleanName, token: placeholderToken });
    const token = sessionManager.issue({ playerId: player.id, roomCode: code });
    player.token = token;

    const addedBots = this.fillWithBots(room, bots);

    this.logger?.info({ roomCode: code, playerId: player.id, bots: addedBots }, 'room created');
    return { ok: true, room, player, token, bots: addedBots };
  }

  /** Seats up to `count` CPU players, never past the room or bot caps. */
  fillWithBots(room, count = 1) {
    const wanted = Math.max(0, Math.min(Number(count) || 0, this.config.game.maxBots ?? 9));
    const added = [];
    for (let i = 0; i < wanted && room.canAddBot(); i += 1) {
      added.push(room.addBot());
    }
    return added.length;
  }

  /** Host-requested CPU seat (lobby only). */
  addBot(room, hostId) {
    if (room.status !== 'waiting') {
      return err('GAME_ALREADY_STARTED', 'Computers can only be added before the game starts.');
    }
    if (room.hostId !== hostId) return err('NOT_HOST', 'Only the host can add computers.');
    if (room.isFull()) return err('ROOM_FULL', 'That room is full.');
    if (!room.canAddBot()) {
      return err('BOT_LIMIT_REACHED', 'This room already has the maximum number of computers.');
    }
    const bot = room.addBot();
    room.updatedAt = this.now();
    return { ok: true, player: bot };
  }

  joinRoom({ code, name, sessionManager }) {
    const room = this.rooms.get(code);
    if (!room) return err('ROOM_NOT_FOUND', 'No room exists with that code.');
    if (room.status !== 'waiting') {
      return err('GAME_ALREADY_STARTED', 'That game has already started.');
    }
    if (room.isFull()) return err('ROOM_FULL', 'That room is full.');

    const cleanName = sanitizeDisplayName(name);
    if (!cleanName) return err('INVALID_NAME', 'Names must be 2-20 safe characters.');
    if (room.hasName(cleanName)) {
      return err('NAME_TAKEN', 'That name is already taken in this room.');
    }

    const player = room.addPlayer({ name: cleanName, token: 'pending' });
    const token = sessionManager.issue({ playerId: player.id, roomCode: code });
    player.token = token;

    this.logger?.info({ roomCode: code, playerId: player.id }, 'room joined');
    return { ok: true, room, player, token };
  }

  getRoom(code) {
    return this.rooms.get(code) || null;
  }

  deleteRoom(code) {
    this.rooms.delete(code);
  }

  /**
   * Removes a player from a waiting room. During a game the seat is preserved
   * (marked abandoned) so the engine and reconnect flow stay consistent.
   */
  leaveRoom(room, playerId, sessionManager) {
    const player = room.getPlayer(playerId);
    if (!player) return err('PLAYER_NOT_FOUND', 'You are not in this room.');

    const wasHost = room.hostId === playerId;
    if (room.status === 'waiting') {
      room.removePlayer(playerId);
    } else {
      player.connected = false;
      player.abandoned = true;
      player.disconnectedAt = this.now();
      if (wasHost) room.transferHost();
      room.engine?.updatePlayerMeta(playerId, { connected: false });
    }
    sessionManager.revokePlayer(playerId, room.code);
    room.updatedAt = this.now();

    return {
      ok: true,
      removed: room.status === 'waiting',
      wasHost,
      hostChanged: wasHost,
      player: { id: player.id, name: player.name },
      roomEmpty: room.isEmpty(),
    };
  }

  kickPlayer(room, hostId, targetId) {
    if (room.status !== 'waiting') {
      return err('GAME_ALREADY_STARTED', 'Players cannot be removed after the game starts.');
    }
    if (room.hostId !== hostId) return err('NOT_HOST', 'Only the host can remove players.');
    if (hostId === targetId) return err('CANNOT_KICK_SELF', 'You cannot remove yourself.');
    const target = room.getPlayer(targetId);
    if (!target) return err('PLAYER_NOT_FOUND', 'That player is not in this room.');

    room.removePlayer(targetId);
    room.updatedAt = this.now();
    return { ok: true, player: { id: target.id, name: target.name } };
  }

  /** Drops empty rooms and rooms with no connected players past the idle timeout. */
  cleanup() {
    const removed = [];
    for (const [code, room] of this.rooms) {
      if (room.isEmpty() || room.isIdle(this.config.rooms.idleTimeoutMs)) {
        room.dispose();
        this.rooms.delete(code);
        removed.push(code);
      }
    }
    return removed;
  }

  stats() {
    let players = 0;
    let bots = 0;
    let playing = 0;
    for (const room of this.rooms.values()) {
      players += room.players.size;
      bots += room.botCount();
      if (room.status !== 'waiting') playing += 1;
    }
    return { rooms: this.rooms.size, players, bots, playing };
  }
}

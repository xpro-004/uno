import { WebSocketServer, WebSocket } from 'ws';
import { randomId } from './utils/random.js';
import {
  PROTOCOL_VERSION,
  sanitizeDisplayName,
  validateEnvelope,
  validatePayload,
} from './security/validation.js';
import { SlidingWindowLimiter } from './security/rateLimit.js';

// Small debounce so a page navigation does not spam "disconnected" events.

/**
 * WebSocket transport for the game. Every message is validated, rate limited
 * and dispatched to a handler. Gameplay is delegated to the room engine which
 * is fully server-authoritative.
 */
export class GameWebSocketServer {
  constructor({ server, roomManager, sessionManager, config, logger, now = () => Date.now() }) {
    this.roomManager = roomManager;
    this.sessionManager = sessionManager;
    this.config = config;
    this.logger = logger;
    this.now = now;

    this.sockets = new Map(); // socketId -> ws
    this.socketIdByPlayer = new Map(); // playerId -> socketId
    this.pendingDisconnects = new Map(); // playerId -> timeout
    this.graceTimers = new Map(); // playerId -> timeout
    this.hostTimers = new Map(); // playerId -> timeout (delayed host handover)
    this.requestCache = new Map(); // socketId -> Map(requestId -> cached response)

    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: config.security.maxMessageBytes,
      perMessageDeflate: false,
    });
    this.wss.on('connection', (ws, req) => this.handleConnection(ws, req));

    this.onUpgrade = this.onUpgrade.bind(this);
    server.on('upgrade', this.onUpgrade);

    this.handlers = this.buildHandlers();

    this.heartbeat = setInterval(() => this.heartbeatTick(), 30_000);
    this.heartbeat.unref?.();
    this.maintenance = setInterval(() => this.runMaintenance(), 60_000);
    this.maintenance.unref?.();
  }

  // ------------------------------------------------------------- transport

  onUpgrade(req, socket, head) {
    if (!this.isOriginAllowed(req)) {
      this.logger.warn({ origin: req.headers.origin }, 'rejected websocket upgrade');
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.wss.emit('connection', ws, req);
    });
  }

  isOriginAllowed(req) {
    const allowed = this.config.security.allowedOrigins;
    const origin = req.headers.origin;
    if (!allowed.length) return true;
    if (!origin) return true; // non-browser clients (tests, CLI) have no Origin
    if (allowed.includes(origin)) return true;
    try {
      const originUrl = new URL(origin);
      if (originUrl.host === req.headers.host) return true;
    } catch {
      return false;
    }
    return false;
  }

  handleConnection(ws, req) {
    const socketId = randomId();
    const proto = req.headers['x-forwarded-proto'] || 'http';
    const host = req.headers.host || 'localhost';
    const ctx = {
      socketId,
      playerId: null,
      roomCode: null,
      token: null,
      origin: req.headers.origin || `${proto}://${host}`,
      limiter: new SlidingWindowLimiter({
        limit: this.config.security.rateLimitMessagesPerSecond,
        windowMs: 1000,
        now: this.now,
      }),
      alive: true,
    };
    ws.ctx = ctx;
    this.sockets.set(socketId, ws);

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        this.sendError(ws, { code: 'UNSUPPORTED_MESSAGE', message: 'Binary messages are not supported.' });
        return;
      }
      this.onMessage(ws, data);
    });
    ws.on('pong', () => {
      ctx.alive = true;
    });
    ws.on('close', (code, reason) => this.onClose(ws, code, reason?.toString() || ''));
    ws.on('error', (error) => this.logger.warn({ socketId, error: error.message }, 'socket error'));

    this.logger.debug({ socketId }, 'socket connected');
  }

  onMessage(ws, data) {
    const ctx = ws.ctx;
    if (!ctx) return;

    let raw = null;
    try {
      raw = JSON.parse(data.toString());
    } catch {
      this.sendError(ws, { code: 'BAD_JSON', message: 'Messages must be valid JSON.' });
      return;
    }

    const rate = ctx.limiter.check('messages');
    if (!rate.allowed) {
      // Echo the request id when possible so clients can resolve the request.
      const requestId = typeof raw?.requestId === 'string' ? raw.requestId : undefined;
      this.sendError(
        ws,
        { code: 'RATE_LIMITED', message: 'Too many messages. Slow down.' },
        requestId,
      );
      return;
    }

    this.dispatch(ctx, raw).catch((error) => {
      this.logger.error({ error: error.message, stack: error.stack }, 'dispatch failure');
      this.sendError(ws, { code: 'INTERNAL_ERROR', message: 'Something went wrong.' });
    });
  }

  async dispatch(ctx, raw) {
    const ws = this.sockets.get(ctx.socketId);
    if (!ws) return;

    const envelope = validateEnvelope(raw);
    if (!envelope.ok) {
      this.sendError(ws, envelope.error);
      return;
    }
    const { type, requestId } = envelope.value;

    if (requestId) {
      const cached = this.requestCache.get(ctx.socketId)?.get(requestId);
      if (cached) {
        this.send(ws, cached.type, cached.payload, requestId);
        return;
      }
    }

    const payload = validatePayload(type, envelope.value.payload);
    if (!payload.ok) {
      this.sendError(ws, payload.error, requestId);
      return;
    }

    const handler = this.handlers[type];
    if (!handler) {
      this.sendError(ws, { code: 'UNKNOWN_EVENT', message: `Unknown event: ${type}` }, requestId);
      return;
    }

    let result;
    try {
      result = await handler(ctx, payload.value, requestId);
    } catch (error) {
      this.logger.error({ error: error.message, stack: error.stack, type }, 'handler error');
      result = { ok: false, error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.' } };
    }
    if (!result) return;

    if (result.ok === false) {
      this.sendError(ws, result.error, requestId);
      return;
    }

    if (requestId) {
      const ackPayload = { ok: true, ...(result.data || {}) };
      this.cacheResponse(ctx.socketId, requestId, { type: 'ack', payload: ackPayload });
      this.send(ws, 'ack', ackPayload, requestId);
    }
  }

  cacheResponse(socketId, requestId, response) {
    let cache = this.requestCache.get(socketId);
    if (!cache) {
      cache = new Map();
      this.requestCache.set(socketId, cache);
    }
    cache.set(requestId, response);
    if (cache.size > 100) {
      const oldest = cache.keys().next().value;
      cache.delete(oldest);
    }
  }

  send(ws, type, payload = {}, requestId) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    const message = { type, payload: payload ?? {}, serverTime: this.now() };
    if (requestId) message.requestId = requestId;
    try {
      ws.send(JSON.stringify(message));
      return true;
    } catch (error) {
      this.logger.warn({ error: error.message }, 'failed to send message');
      return false;
    }
  }

  sendError(ws, error, requestId) {
    this.send(ws, 'connection:error', { code: error.code, message: error.message }, requestId);
  }

  sendToPlayer(playerId, type, payload, requestId) {
    const socketId = this.socketIdByPlayer.get(playerId);
    if (!socketId) return false;
    return this.send(this.sockets.get(socketId), type, payload, requestId);
  }

  broadcastToRoom(room, type, payload, { except } = {}) {
    for (const player of room.players.values()) {
      if (!player.connected) continue;
      if (except && player.id === except) continue;
      this.sendToPlayer(player.id, type, payload);
    }
  }

  sendLobbyState(room, playerId) {
    const player = room.getPlayer(playerId);
    if (!player) return;
    const state = room.toLobbyState(playerId);
    state.you = { ...state.you, reconnectToken: player.token };
    this.sendToPlayer(playerId, 'room:state', state);
  }

  broadcastLobbyState(room) {
    for (const player of room.players.values()) {
      if (!player.connected) continue;
      this.sendLobbyState(room, player.id);
    }
  }

  bindRoom(room) {
    if (!room.broadcast) {
      room.broadcast = (type, payload) => this.broadcastToRoom(room, type, payload);
    }
    if (!room.sendTo) {
      room.sendTo = (playerId, type, payload) => this.sendToPlayer(playerId, type, payload);
    }
  }

  // --------------------------------------------------------------- helpers

  currentRoom(ctx) {
    if (!ctx.roomCode) return null;
    return this.roomManager.getRoom(ctx.roomCode);
  }

  gameContext(ctx) {
    const room = this.currentRoom(ctx);
    if (!room) return { ok: false, error: { code: 'NOT_IN_ROOM', message: 'Join a room first.' } };
    const player = room.getPlayer(ctx.playerId);
    if (!player) return { ok: false, error: { code: 'NOT_IN_ROOM', message: 'Join a room first.' } };
    if (!room.engine) {
      return { ok: false, error: { code: 'GAME_NOT_ACTIVE', message: 'The game has not started.' } };
    }
    if (room.engine.status !== 'playing') {
      return { ok: false, error: { code: 'GAME_NOT_ACTIVE', message: 'The round is not in progress.' } };
    }
    return { ok: true, room, player, engine: room.engine };
  }

  unbindPlayer(ctx) {
    if (ctx.playerId && this.socketIdByPlayer.get(ctx.playerId) === ctx.socketId) {
      this.socketIdByPlayer.delete(ctx.playerId);
    }
    ctx.playerId = null;
    ctx.roomCode = null;
    ctx.token = null;
  }

  announceHost(room) {
    const host = room.getPlayer(room.hostId);
    for (const player of room.players.values()) {
      room.engine?.updatePlayerMeta(player.id, { isHost: player.id === room.hostId });
    }
    this.broadcastToRoom(room, 'room:host_changed', {
      hostId: room.hostId,
      hostName: host ? host.name : null,
    });
    if (host) room.addSystemMessage(`${host.name} is now the host.`, 'host');
  }

  // -------------------------------------------------------------- handlers

  buildHandlers() {
    return {
      'connection:hello': (ctx, payload, requestId) => this.handleHello(ctx, payload, requestId),
      'connection:ping': (ctx, payload) => {
        this.send(this.sockets.get(ctx.socketId), 'connection:pong', {
          t: payload?.t ?? null,
          serverTime: this.now(),
        });
        return { ok: true };
      },
      'player:set_name': (ctx, payload) => this.handleSetName(ctx, payload),
      'player:reconnect': (ctx, payload) => this.handleReconnect(ctx, payload),
      'room:create': (ctx, payload) => this.handleCreate(ctx, payload),
      'room:join': (ctx, payload) => this.handleJoin(ctx, payload),
      'room:leave': (ctx) => this.handleLeave(ctx),
      'room:start': (ctx) => this.handleStart(ctx),
      'room:kick': (ctx, payload) => this.handleKick(ctx, payload),
      'room:add_bot': (ctx) => this.handleAddBot(ctx),
      'room:return': (ctx) => this.handleReturnToLobby(ctx),
      'room:invite': (ctx) => this.handleInvite(ctx),
      'game:play_card': (ctx, payload) => this.handleGameAction(ctx, (room, engine, player) =>
        engine.playCard(player.id, payload.cardId, payload.color),
      ),
      'game:draw_card': (ctx) =>
        this.handleGameAction(ctx, (room, engine, player) => engine.drawCard(player.id)),
      'game:call_uno': (ctx) =>
        this.handleGameAction(ctx, (room, engine, player) => engine.callUno(player.id)),
      'game:catch_uno': (ctx, payload) =>
        this.handleGameAction(ctx, (room, engine, player) =>
          engine.catchUno(player.id, payload.targetId),
        ),
      'game:choose_color': (ctx, payload) =>
        this.handleGameAction(ctx, (room, engine, player) =>
          engine.chooseColor(player.id, payload.color),
        ),
      'game:challenge': (ctx) =>
        this.handleGameAction(ctx, (room, engine, player) => engine.challenge(player.id)),
      'game:end_turn': (ctx) =>
        this.handleGameAction(ctx, (room, engine, player) => engine.endTurn(player.id)),
      'game:rematch': (ctx) => this.handleRematch(ctx),
      'game:timer_update': (ctx) => {
        const room = this.currentRoom(ctx);
        if (!room?.engine) return { ok: true };
        return {
          ok: true,
          data: {
            currentPlayerId: room.engine.currentPlayer()?.id ?? null,
            turnDeadline: room.engine.turnDeadline,
            serverTime: this.now(),
          },
        };
      },
      'chat:send': (ctx, payload) => this.handleChat(ctx, payload),
    };
  }

  handleHello(ctx, payload, requestId) {
    const ws = this.sockets.get(ctx.socketId);
    this.send(
      ws,
      'connection:ready',
      {
        protocolVersion: PROTOCOL_VERSION,
        sessionId: ctx.socketId,
        serverTime: this.now(),
        limits: {
          maxPlayers: this.config.game.maxPlayers,
          minPlayers: this.config.game.minPlayers,
          turnSeconds: this.config.game.turnSeconds,
          winningScore: this.config.game.winningScore,
          reconnectGraceSeconds: Math.round(this.config.rooms.reconnectGraceMs / 1000),
          chatMaxLength: 300,
        },
      },
      requestId,
    );
    if (payload?.token) {
      return this.handleReconnect(ctx, {
        token: payload.token,
        roomCode: payload.roomCode,
      });
    }
    return { ok: true };
  }

  handleSetName(ctx, payload) {
    const name = sanitizeDisplayName(payload.name);
    if (!name) {
      return { ok: false, error: { code: 'INVALID_NAME', message: 'Names must be 2-20 safe characters.' } };
    }
    const room = this.currentRoom(ctx);
    if (!room) return { ok: true, data: { name } };
    if (room.status !== 'waiting') {
      return { ok: false, error: { code: 'GAME_ALREADY_STARTED', message: 'You cannot rename during a game.' } };
    }
    const player = room.getPlayer(ctx.playerId);
    if (!player) return { ok: false, error: { code: 'NOT_IN_ROOM', message: 'Join a room first.' } };
    const existing = room.getPlayerByName(name);
    if (existing && existing.id !== player.id) {
      return { ok: false, error: { code: 'NAME_TAKEN', message: 'That name is already taken.' } };
    }
    const oldName = player.name;
    player.name = name;
    room.addSystemMessage(`${oldName} is now known as ${name}.`, 'info');
    this.broadcastLobbyState(room);
    return { ok: true, data: { name } };
  }

  handleReconnect(ctx, payload) {
    const session = this.sessionManager.validate(payload.token, payload.roomCode);
    if (!session) {
      return {
        ok: false,
        error: { code: 'INVALID_SESSION', message: 'Your session has expired. Please rejoin the room.' },
      };
    }
    const room = this.roomManager.getRoom(session.roomCode);
    if (!room) {
      return { ok: false, error: { code: 'ROOM_NOT_FOUND', message: 'That room no longer exists.' } };
    }
    const player = room.getPlayer(session.playerId);
    if (!player) {
      return { ok: false, error: { code: 'PLAYER_NOT_FOUND', message: 'Your seat is no longer available.' } };
    }
    this.completeReconnect(ctx, room, player, payload.token);
    return {
      ok: true,
      data: { roomCode: room.code, playerId: player.id, reconnectToken: payload.token, resumed: true },
    };
  }

  completeReconnect(ctx, room, player, token) {
    if (ctx.playerId && ctx.playerId !== player.id) this.unbindPlayer(ctx);

    const previousSocketId = this.socketIdByPlayer.get(player.id);
    if (previousSocketId && previousSocketId !== ctx.socketId) {
      const previous = this.sockets.get(previousSocketId);
      if (previous) {
        this.send(previous, 'connection:error', {
          code: 'SESSION_REPLACED',
          message: 'This session was resumed in another tab.',
        });
        try {
          previous.close(4001, 'replaced');
        } catch {
          /* already closing */
        }
      }
    }

    const pending = this.pendingDisconnects.get(player.id);
    if (pending) {
      clearTimeout(pending);
      this.pendingDisconnects.delete(player.id);
    }
    const grace = this.graceTimers.get(player.id);
    if (grace) {
      clearTimeout(grace);
      this.graceTimers.delete(player.id);
    }

    const wasDisconnected = !player.connected;

    ctx.playerId = player.id;
    ctx.roomCode = room.code;
    ctx.token = token;
    this.socketIdByPlayer.set(player.id, ctx.socketId);
    this.bindRoom(room);

    player.connected = true;
    player.disconnectedAt = null;
    player.abandoned = false;
    room.engine?.updatePlayerMeta(player.id, {
      connected: true,
      isHost: player.id === room.hostId,
    });
    room.updatedAt = this.now();
    this.sessionManager.touch(token);

    if (wasDisconnected) {
      this.sendToPlayer(player.id, 'player:reconnected', { playerId: player.id, name: player.name });
      this.broadcastToRoom(
        room,
        'player:reconnected',
        { playerId: player.id, name: player.name },
        { except: player.id },
      );
      room.addSystemMessage(`${player.name} reconnected.`, 'info');
    }

    this.sendLobbyState(room, player.id);
    if (room.engine) {
      const ws = this.sockets.get(ctx.socketId);
      this.send(ws, 'game:state', {
        ...room.engine.getStateFor(player.id),
        roomCode: room.code,
      });
    }
    this.logger.info({ roomCode: room.code, playerId: player.id }, 'player reconnected');
  }

  handleCreate(ctx, payload) {
    if (ctx.playerId) {
      return { ok: false, error: { code: 'ALREADY_IN_ROOM', message: 'Leave your current room first.' } };
    }
    const result = this.roomManager.createRoom({
      name: payload.name,
      sessionManager: this.sessionManager,
      bots: payload.bots ?? 0,
    });
    if (!result.ok) return result;

    const { room, player, token } = result;
    ctx.playerId = player.id;
    ctx.roomCode = room.code;
    ctx.token = token;
    this.socketIdByPlayer.set(player.id, ctx.socketId);
    this.bindRoom(room);

    room.addSystemMessage(`${player.name} created the room.`, 'join');
    if (room.botCount() > 0) {
      room.addSystemMessage(
        `${room.botCount()} computer${room.botCount() === 1 ? '' : 's'} joined the table.`,
        'join',
      );
    }
    this.sendLobbyState(room, player.id);
    this.broadcastToRoom(room, 'player:joined', {
      player: { id: player.id, name: player.name, isHost: true, connected: true },
      hostId: room.hostId,
    });

    return {
      ok: true,
      data: {
        roomCode: room.code,
        playerId: player.id,
        reconnectToken: token,
        bots: room.botCount(),
      },
    };
  }

  handleAddBot(ctx) {
    const room = this.currentRoom(ctx);
    if (!room) {
      return { ok: false, error: { code: 'NOT_IN_ROOM', message: 'You are not in a room.' } };
    }
    const result = this.roomManager.addBot(room, ctx.playerId);
    if (!result.ok) return result;

    room.addSystemMessage(`${result.player.name} (computer) joined the table.`, 'join');
    this.broadcastToRoom(room, 'player:joined', {
      player: { id: result.player.id, name: result.player.name, isBot: true, connected: true },
      hostId: room.hostId,
    });
    this.broadcastLobbyState(room);
    return { ok: true, data: { playerId: result.player.id, name: result.player.name } };
  }

  handleJoin(ctx, payload) {
    if (ctx.playerId) {
      return { ok: false, error: { code: 'ALREADY_IN_ROOM', message: 'Leave your current room first.' } };
    }
    const result = this.roomManager.joinRoom({
      code: payload.roomCode,
      name: payload.name,
      sessionManager: this.sessionManager,
    });
    if (!result.ok) return result;

    const { room, player, token } = result;
    ctx.playerId = player.id;
    ctx.roomCode = room.code;
    ctx.token = token;
    this.socketIdByPlayer.set(player.id, ctx.socketId);
    this.bindRoom(room);

    this.sendLobbyState(room, player.id);
    room.addSystemMessage(`${player.name} joined the room.`, 'join');
    this.broadcastToRoom(room, 'player:joined', {
      player: { id: player.id, name: player.name, isHost: false, connected: true },
      hostId: room.hostId,
    });
    this.broadcastLobbyState(room);

    return {
      ok: true,
      data: { roomCode: room.code, playerId: player.id, reconnectToken: token },
    };
  }

  handleLeave(ctx) {
    const room = this.currentRoom(ctx);
    if (!room) {
      return { ok: false, error: { code: 'NOT_IN_ROOM', message: 'You are not in a room.' } };
    }
    const result = this.roomManager.leaveRoom(room, ctx.playerId, this.sessionManager);
    if (!result.ok) return result;

    this.cancelPlayerTimers(result.player.id);
    this.unbindPlayer(ctx);

    room.addSystemMessage(`${result.player.name} left the room.`, 'leave');
    this.broadcastToRoom(room, 'player:left', {
      playerId: result.player.id,
      name: result.player.name,
      reason: 'left',
    });

    if (result.hostChanged) this.announceHost(room);

    if (result.roomEmpty) {
      this.roomManager.deleteRoom(room.code);
    } else {
      this.broadcastLobbyState(room);
      room.sendGameState();
    }
    return { ok: true, data: { left: true } };
  }

  handleStart(ctx) {
    const room = this.currentRoom(ctx);
    if (!room) {
      return { ok: false, error: { code: 'NOT_IN_ROOM', message: 'You are not in a room.' } };
    }
    const result = room.startGame(ctx.playerId);
    if (!result.ok) return result;

    this.broadcastToRoom(room, 'game:started', {
      roomCode: room.code,
      players: room.playerList().map((player) => ({
        id: player.id,
        name: player.name,
        isHost: player.id === room.hostId,
        isBot: Boolean(player.isBot),
      })),
      settings: {
        turnSeconds: this.config.game.turnSeconds,
        winningScore: this.config.game.winningScore,
      },
      roundNumber: room.engine.roundNumber,
    });
    room.addSystemMessage('The game has started. Good luck!', 'round');
    room.flushGameEvents();
    return { ok: true, data: { started: true } };
  }

  handleKick(ctx, payload) {
    const room = this.currentRoom(ctx);
    if (!room) {
      return { ok: false, error: { code: 'NOT_IN_ROOM', message: 'You are not in a room.' } };
    }
    const result = this.roomManager.kickPlayer(room, ctx.playerId, payload.playerId);
    if (!result.ok) return result;

    const isBot = Boolean(room.getPlayer(result.player.id)?.isBot);
    if (!isBot) this.sessionManager.revokePlayer(result.player.id, room.code);
    this.cancelPlayerTimers(result.player.id);

    const targetSocketId = isBot ? null : this.socketIdByPlayer.get(result.player.id);
    if (targetSocketId) {
      this.sendToPlayer(result.player.id, 'player:kicked', {
        roomCode: room.code,
        reason: 'Removed by the host.',
      });
      const targetCtx = this.sockets.get(targetSocketId)?.ctx;
      if (targetCtx) this.unbindPlayer(targetCtx);
    }

    room.addSystemMessage(`${result.player.name} was removed by the host.`, 'leave');
    this.broadcastToRoom(room, 'player:left', {
      playerId: result.player.id,
      name: result.player.name,
      reason: 'kicked',
    });
    this.broadcastLobbyState(room);
    return { ok: true, data: { kicked: result.player.id } };
  }

  handleReturnToLobby(ctx) {
    const room = this.currentRoom(ctx);
    if (!room) {
      return { ok: false, error: { code: 'NOT_IN_ROOM', message: 'You are not in a room.' } };
    }
    const result = room.returnToLobby(ctx.playerId);
    if (!result.ok) return result;

    room.addSystemMessage('The host returned the room to the lobby.', 'info');
    this.broadcastLobbyState(room);
    this.broadcastToRoom(room, 'room:returned', { roomCode: room.code });
    return { ok: true };
  }

  handleInvite(ctx) {
    const room = this.currentRoom(ctx);
    if (!room) {
      return { ok: false, error: { code: 'NOT_IN_ROOM', message: 'You are not in a room.' } };
    }
    const link = `${ctx.origin}/?room=${room.code}`;
    return { ok: true, data: { roomCode: room.code, link } };
  }

  handleGameAction(ctx, action) {
    const context = this.gameContext(ctx);
    if (!context.ok) return context;
    const { room, engine, player } = context;
    const result = action(room, engine, player);
    if (!result.ok) return result;
    room.flushGameEvents();
    return { ok: true, data: { action: true } };
  }

  handleRematch(ctx) {
    const room = this.currentRoom(ctx);
    if (!room) {
      return { ok: false, error: { code: 'NOT_IN_ROOM', message: 'You are not in a room.' } };
    }
    const result = room.startRematch(ctx.playerId);
    if (!result.ok) return result;

    this.broadcastToRoom(room, 'game:started', {
      roomCode: room.code,
      players: room.playerList().map((player) => ({
        id: player.id,
        name: player.name,
        isHost: player.id === room.hostId,
      })),
      settings: {
        turnSeconds: this.config.game.turnSeconds,
        winningScore: this.config.game.winningScore,
      },
      roundNumber: room.engine.roundNumber,
      rematch: true,
    });
    room.addSystemMessage(`Round ${room.engine.roundNumber} is starting!`, 'round');
    room.flushGameEvents();
    return { ok: true, data: { started: true } };
  }

  handleChat(ctx, payload) {
    const room = this.currentRoom(ctx);
    if (!room) {
      return { ok: false, error: { code: 'NOT_IN_ROOM', message: 'Join a room to chat.' } };
    }
    const player = room.getPlayer(ctx.playerId);
    if (!player) {
      return { ok: false, error: { code: 'NOT_IN_ROOM', message: 'Join a room to chat.' } };
    }
    const result = room.addChatMessage(player, payload.text);
    if (!result.ok) return result;
    return { ok: true, data: { messageId: result.message.id } };
  }

  // ------------------------------------------------------- disconnect flow

  cancelPlayerTimers(playerId) {
    const pending = this.pendingDisconnects.get(playerId);
    if (pending) {
      clearTimeout(pending);
      this.pendingDisconnects.delete(playerId);
    }
    const grace = this.graceTimers.get(playerId);
    if (grace) {
      clearTimeout(grace);
      this.graceTimers.delete(playerId);
    }
    const host = this.hostTimers.get(playerId);
    if (host) {
      clearTimeout(host);
      this.hostTimers.delete(playerId);
    }
  }

  onClose(ws, code = 1006, reason = '') {
    const ctx = ws.ctx;
    if (!ctx) return;
    this.logger.info(
      { socketId: ctx.socketId, playerId: ctx.playerId, roomCode: ctx.roomCode, code, reason },
      'socket closed',
    );
    this.sockets.delete(ctx.socketId);
    this.requestCache.delete(ctx.socketId);
    if (!ctx.playerId) return;
    if (this.socketIdByPlayer.get(ctx.playerId) !== ctx.socketId) return; // replaced socket

    this.socketIdByPlayer.delete(ctx.playerId);
    const room = this.roomManager.getRoom(ctx.roomCode);
    if (!room) return;
    const player = room.getPlayer(ctx.playerId);
    if (!player) return;
    this.scheduleDisconnect(room, player);
  }

  scheduleDisconnect(room, player) {
    const existing = this.pendingDisconnects.get(player.id);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.pendingDisconnects.delete(player.id);
      const currentRoom = this.roomManager.getRoom(room.code);
      if (!currentRoom) return;
      const currentPlayer = currentRoom.getPlayer(player.id);
      if (!currentPlayer) return;
      if (this.socketIdByPlayer.has(player.id)) return; // reconnected in time
      this.markDisconnected(currentRoom, currentPlayer);
    }, this.config.rooms.disconnectDebounceMs);
    timer.unref?.();
    this.pendingDisconnects.set(player.id, timer);
  }

  markDisconnected(room, player) {
    player.connected = false;
    player.disconnectedAt = this.now();
    room.updatedAt = this.now();
    room.engine?.updatePlayerMeta(player.id, { connected: false });

    this.broadcastToRoom(room, 'player:disconnected', {
      playerId: player.id,
      name: player.name,
      graceSeconds: Math.round(this.config.rooms.reconnectGraceMs / 1000),
    });
    room.addSystemMessage(`${player.name} disconnected.`, 'leave');

    // A 4 second socket blip must not cost the host their role: the handover is
    // scheduled, and a reconnect inside the window calls it off.
    if (room.hostId === player.id && !this.hostTimers.has(player.id)) {
      const timer = setTimeout(() => {
        this.hostTimers.delete(player.id);
        const liveRoom = this.roomManager.getRoom(room.code);
        if (!liveRoom || liveRoom.hostId !== player.id) return;
        const returning = liveRoom.getPlayer(player.id);
        if (returning?.connected) return;
        const next = liveRoom.transferHost();
        if (!next) return;
        liveRoom.engine?.updatePlayerMeta(next.id, { isHost: true });
        liveRoom.addSystemMessage(`${next.name} is now the host.`, 'info');
        this.announceHost(liveRoom);
        this.broadcastLobbyState(liveRoom);
      }, this.config.rooms.hostHandoverMs);
      timer.unref?.();
      this.hostTimers.set(player.id, timer);
    }

    room.sendGameState();
    this.broadcastLobbyState(room);

    const timer = setTimeout(() => this.handleAbandonment(room.code, player.id), this.config.rooms.reconnectGraceMs);
    timer.unref?.();
    this.graceTimers.set(player.id, timer);
  }

  handleAbandonment(roomCode, playerId) {
    const room = this.roomManager.getRoom(roomCode);
    if (!room) return;
    const player = room.getPlayer(playerId);
    if (!player) return;
    if (player.connected) return;
    this.graceTimers.delete(playerId);
    player.abandoned = true;

    if (room.status === 'waiting') {
      // Keep the seat. Dropping a player after two offline minutes is what made
      // friends vanish from a lobby while they were swapping numbers in another
      // app. The host can remove them explicitly, and the idle-room sweep still
      // reclaims rooms nobody came back to.
      const connected = room.playersOnline();
      if (!connected.length) {
        this.roomManager.deleteRoom(room.code);
        this.sessionManager.revokePlayer(playerId, room.code);
        return;
      }
      room.addSystemMessage(
        `${player.name} is offline — seat held. The host can remove them.`,
        'leave',
      );
      this.broadcastToRoom(room, 'player:left', {
        playerId,
        name: player.name,
        reason: 'offline',
      });
      if (room.hostId === playerId) {
        const next = room.transferHost();
        if (next) {
          room.engine?.updatePlayerMeta(next.id, { isHost: true });
          room.addSystemMessage(`${next.name} is now the host.`, 'info');
          this.announceHost(room);
        }
      }
      this.broadcastLobbyState(room);
      return;
    }

    room.addSystemMessage(
      `${player.name} did not reconnect in time. Their turns will time out automatically.`,
      'leave',
    );
    if (room.hostId === playerId) {
      const next = room.transferHost();
      if (next) room.engine?.updatePlayerMeta(next.id, { isHost: true });
      this.announceHost(room);
    }
    room.sendGameState();
    this.broadcastLobbyState(room);
  }

  heartbeatTick() {
    for (const ws of this.sockets.values()) {
      const ctx = ws.ctx;
      if (!ctx) continue;
      if (!ctx.alive) {
        try {
          ws.terminate();
        } catch {
          /* ignore */
        }
        continue;
      }
      ctx.alive = false;
      try {
        ws.ping();
      } catch {
        /* ignore */
      }
    }
  }

  runMaintenance() {
    const removed = this.roomManager.cleanup();
    if (removed.length) this.logger.debug({ removed }, 'cleaned up idle rooms');
    this.sessionManager.sweep();
  }

  close() {
    clearInterval(this.heartbeat);
    clearInterval(this.maintenance);
    for (const timer of this.pendingDisconnects.values()) clearTimeout(timer);
    for (const timer of this.graceTimers.values()) clearTimeout(timer);
    this.pendingDisconnects.clear();
    this.graceTimers.clear();
    for (const ws of this.sockets.values()) {
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
    }
    this.sockets.clear();
    this.wss.close();
  }
}

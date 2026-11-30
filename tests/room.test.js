import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomManager } from '../server/rooms/roomManager.js';
import { SessionManager } from '../server/security/sessionManager.js';
import { makeConfig } from './helpers/testConfig.js';

function setup(overrides = {}) {
  const cfg = makeConfig(overrides);
  const sessions = new SessionManager({});
  const manager = new RoomManager({ config: cfg });
  return { manager, sessions, cfg };
}

test('creating a room returns a six digit code, host and token', () => {
  const { manager, sessions } = setup();
  const result = manager.createRoom({ name: 'Alice', sessionManager: sessions });
  assert.equal(result.ok, true);
  assert.match(result.room.code, /^\d{6}$/);
  assert.equal(result.room.hostId, result.player.id);
  assert.ok(result.token.length > 20);
  assert.equal(sessions.validate(result.token, result.room.code).playerId, result.player.id);
});

test('room codes are unique across rooms', () => {
  const { manager, sessions } = setup();
  const codes = new Set();
  for (let i = 0; i < 200; i += 1) {
    const result = manager.createRoom({ name: `Host${i}`, sessionManager: sessions });
    codes.add(result.room.code);
  }
  assert.equal(codes.size, 200);
});

test('joining validates existence, capacity and duplicate names', () => {
  const { manager, sessions } = setup({ game: { maxPlayers: 2 } });
  const created = manager.createRoom({ name: 'Alice', sessionManager: sessions });
  const code = created.room.code;

  assert.equal(manager.joinRoom({ code: '000000', name: 'Bob', sessionManager: sessions }).error.code, 'ROOM_NOT_FOUND');
  assert.equal(manager.joinRoom({ code, name: 'alice', sessionManager: sessions }).error.code, 'NAME_TAKEN');

  const bob = manager.joinRoom({ code, name: 'Bob', sessionManager: sessions });
  assert.equal(bob.ok, true);
  assert.equal(manager.joinRoom({ code, name: 'Cara', sessionManager: sessions }).error.code, 'ROOM_FULL');
});

test('invalid display names are rejected', () => {
  const { manager, sessions } = setup();
  assert.equal(manager.createRoom({ name: 'a', sessionManager: sessions }).error.code, 'INVALID_NAME');
  assert.equal(manager.createRoom({ name: '<script>', sessionManager: sessions }).error.code, 'INVALID_NAME');
  assert.equal(manager.createRoom({ name: 'x'.repeat(21), sessionManager: sessions }).error.code, 'INVALID_NAME');
});

test('only the host can kick and players cannot kick themselves', () => {
  const { manager, sessions } = setup();
  const created = manager.createRoom({ name: 'Alice', sessionManager: sessions });
  const room = created.room;
  const bob = manager.joinRoom({ code: room.code, name: 'Bob', sessionManager: sessions });

  assert.equal(manager.kickPlayer(room, bob.player.id, created.player.id).error.code, 'NOT_HOST');
  assert.equal(manager.kickPlayer(room, created.player.id, created.player.id).error.code, 'CANNOT_KICK_SELF');
  const kicked = manager.kickPlayer(room, created.player.id, bob.player.id);
  assert.equal(kicked.ok, true);
  assert.equal(room.players.size, 1);
});

test('leaving transfers the host role to a connected player', () => {
  const { manager, sessions } = setup();
  const created = manager.createRoom({ name: 'Alice', sessionManager: sessions });
  const room = created.room;
  const bob = manager.joinRoom({ code: room.code, name: 'Bob', sessionManager: sessions });

  const result = manager.leaveRoom(room, created.player.id, sessions);
  assert.equal(result.ok, true);
  assert.equal(result.hostChanged, true);
  assert.equal(room.hostId, bob.player.id);
  assert.equal(room.getPlayer(bob.player.id).isHost, true);
});

test('starting a game requires two connected players', () => {
  const { manager, sessions } = setup();
  const created = manager.createRoom({ name: 'Alice', sessionManager: sessions });
  assert.equal(created.room.startGame(created.player.id).error.code, 'NOT_ENOUGH_PLAYERS');

  manager.joinRoom({ code: created.room.code, name: 'Bob', sessionManager: sessions });
  assert.equal(created.room.startGame(created.player.id).ok, true);
  assert.equal(created.room.status, 'playing');
  assert.equal(created.room.startGame(created.player.id).error.code, 'GAME_ALREADY_STARTED');
});

test('only the host can start the game', () => {
  const { manager, sessions } = setup();
  const created = manager.createRoom({ name: 'Alice', sessionManager: sessions });
  const bob = manager.joinRoom({ code: created.room.code, name: 'Bob', sessionManager: sessions });
  assert.equal(created.room.startGame(bob.player.id).error.code, 'NOT_HOST');
});

test('players cannot join after the game started', () => {
  const { manager, sessions } = setup();
  const created = manager.createRoom({ name: 'Alice', sessionManager: sessions });
  manager.joinRoom({ code: created.room.code, name: 'Bob', sessionManager: sessions });
  created.room.startGame(created.player.id);
  const late = manager.joinRoom({ code: created.room.code, name: 'Cara', sessionManager: sessions });
  assert.equal(late.error.code, 'GAME_ALREADY_STARTED');
});

test('leaving mid-game preserves the seat and marks it abandoned', () => {
  const { manager, sessions } = setup();
  const created = manager.createRoom({ name: 'Alice', sessionManager: sessions });
  const bob = manager.joinRoom({ code: created.room.code, name: 'Bob', sessionManager: sessions });
  created.room.startGame(created.player.id);

  const result = manager.leaveRoom(created.room, bob.player.id, sessions);
  assert.equal(result.removed, false);
  const seat = created.room.getPlayer(bob.player.id);
  assert.ok(seat);
  assert.equal(seat.abandoned, true);
  assert.equal(seat.connected, false);
});

test('cleanup removes empty rooms', () => {
  const { manager, sessions } = setup();
  const created = manager.createRoom({ name: 'Alice', sessionManager: sessions });
  manager.leaveRoom(created.room, created.player.id, sessions);
  const removed = manager.cleanup();
  assert.deepEqual(removed, [created.room.code]);
  assert.equal(manager.rooms.size, 0);
});

test('lobby state never leaks reconnect tokens', () => {
  const { manager, sessions } = setup();
  const created = manager.createRoom({ name: 'Alice', sessionManager: sessions });
  manager.joinRoom({ code: created.room.code, name: 'Bob', sessionManager: sessions });
  const state = created.room.toLobbyState(created.player.id);
  assert.equal(JSON.stringify(state).includes(created.token), false);
  assert.equal(state.players.length, 2);
  assert.equal(state.hostId, created.player.id);
});

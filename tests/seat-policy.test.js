import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import pino from 'pino';
import { createGameServer } from '../server/server.js';
import { makeConfig } from './helpers/testConfig.js';
import { TestClient, wait } from './helpers/wsClient.js';

const silent = pino({ level: 'silent' });
let game;
let url;
let appConfig;

before(async () => {
  appConfig = makeConfig({
    security: { rateLimitMessagesPerSecond: 2000 },
    rooms: { reconnectGraceMs: 150, hostHandoverMs: 300, disconnectDebounceMs: 20 },
  });
  game = createGameServer({ appConfig, log: silent });
  const port = await game.listen(0, '127.0.0.1');
  url = `ws://127.0.0.1:${port}`;
});

after(async () => {
  await game.close();
});

async function newClient(name) {
  const client = new TestClient(url, { name });
  await client.connect();
  await client.hello();
  return client;
}

async function lobby(hostName, guestName) {
  const host = await newClient(hostName);
  const created = await host.request('room:create', { name: hostName });
  const roomCode = created.payload.roomCode;
  const guest = await newClient(guestName);
  const joined = await guest.request('room:join', { name: guestName, roomCode });
  assert.equal(joined.type, 'ack', JSON.stringify(joined.payload));
  return { host, guest, roomCode, tokens: { host: created.payload.reconnectToken, guest: joined.payload.reconnectToken } };
}


// A friend who pockets their phone must not lose their seat: the old policy
// removed waiting players 120s after the socket dropped, which looked like the
// room auto-kicking whoever joined second.
test('a waiting seat survives the reconnect grace period', async () => {
  const { host, guest, roomCode } = await lobby('Holder', 'Sleeper');
  const guestId = guest.latestLobby().players.find((p) => p.name === 'Sleeper').id;
  guest.close();

  const offline = await host.waitFor('room:state', {
    predicate: (m) => m.payload.players.some((p) => p.id === guestId && !p.connected),
    timeout: 3000,
  });
  await wait(250); // well past reconnectGraceMs (150ms)
  const state = offline.payload;
  const seat = state.players.find((p) => p.id === guestId);
  assert.ok(seat, 'the seat must still be listed');
  assert.equal(seat.connected, false, 'but flagged offline');
  assert.equal(state.players.length, 2);

  const room = game.roomManager.getRoom(roomCode);
  assert.ok(room, 'room still exists');
  assert.equal(room.status, 'waiting');
});

test('the seat is only released when the host removes it', async () => {
  const { host, guest, roomCode } = await lobby('Remover', 'Removed');
  const guestId = guest.latestLobby().players.find((p) => p.name === 'Removed').id;
  guest.close();
  await wait(250);

  const kicked = await host.request('room:kick', { playerId: guestId });
  assert.equal(kicked.type, 'ack', JSON.stringify(kicked.payload));
  await wait(50);
  const state = host.latestLobby();
  assert.equal(state.players.length, 1);
  assert.ok(!state.players.some((p) => p.id === guestId));
});

// A four second socket blip used to move the host badge to someone else, and
// the returning host had no way to get it back.
test('a short host disconnect does not hand over the host role', async () => {
  const { host, guest, tokens, roomCode } = await lobby('Blip', 'Stayer');
  host.close();
  await wait(60); // hostHandoverMs is 300ms
  const state = guest.latestLobby();
  assert.equal(state.hostName, 'Blip', 'host keeps the role during a blip');

  const back = await newClient('Blip');
  const resumed = await back.request('player:reconnect', { token: tokens.host, roomCode });
  assert.equal(resumed.type, 'ack', JSON.stringify(resumed.payload));
  await wait(400); // past the handover window
  const after = back.latestLobby();
  assert.equal(after.hostName, 'Blip');
  assert.equal(after.you.isHost, true, 'the returning host still hosts');
});

test('a host who stays away hands the role to a connected player', async () => {
  const { host, guest } = await lobby('Gone', 'Heir');
  host.close();
  await wait(500); // beyond hostHandoverMs
  const state = guest.latestLobby();
  assert.equal(state.hostName, 'Heir', 'host role moved to the connected player');
  assert.equal(state.you.isHost, true);
});

test('the reconnect token still restores the exact same seat', async () => {
  const { host, guest, tokens, roomCode } = await lobby('Stable', 'Returner');
  const before = guest.latestLobby().players.find((p) => p.name === 'Returner');
  guest.close();
  await wait(60);

  const back = await newClient('Returner');
  const resumed = await back.request('player:reconnect', { token: tokens.guest, roomCode });
  assert.equal(resumed.type, 'ack', JSON.stringify(resumed.payload));
  await wait(50);
  const state = back.latestLobby();
  const seat = state.players.find((p) => p.name === 'Returner');
  assert.equal(seat.id, before.id, 'same seat id after reconnect');
  assert.equal(seat.connected, true);
  assert.equal(state.you.isHost, false);
});

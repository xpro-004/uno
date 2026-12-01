import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import pino from 'pino';
import { createGameServer } from '../server/server.js';
import { makeConfig } from './helpers/testConfig.js';
import { TestClient, wait } from './helpers/wsClient.js';

const silent = pino({ level: 'silent' });
let game;
let url;

before(async () => {
  const cfg = makeConfig({
    game: { botThinkMs: 5, botThinkJitterMs: 0 },
    security: { rateLimitMessagesPerSecond: 2000 },
  });
  game = createGameServer({ appConfig: cfg, log: silent });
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

async function cpuRoom(bots = 3, name = 'Host') {
  const client = await newClient(name);
  const created = await client.request('room:create', { name, bots });
  assert.equal(created.type, 'ack', JSON.stringify(created.payload));
  return { client, roomCode: created.payload.roomCode, created: created.payload };
}

test('creating a room with computers seats them behind the host', async () => {
  const { client, created } = await cpuRoom(3);
  assert.equal(created.bots, 3);

  const lobby = client.latestLobby();
  assert.equal(lobby.players.length, 4);
  assert.equal(lobby.players[0].isBot, false);
  assert.equal(lobby.players.filter((player) => player.isBot).length, 3);
  assert.equal(lobby.hostId, created.playerId, 'a computer must never become host');
  assert.ok(lobby.chat.some((message) => /computer/i.test(message.text)));

  client.send('room:leave', {});
  await wait(50);
  client.close();
});

test('one human plus one computer satisfies the minimum table size', async () => {
  const { client, roomCode } = await cpuRoom(0);
  const empty = await client.request('room:start', {});
  assert.equal(empty.type, 'connection:error');
  assert.equal(empty.payload.code, 'NOT_ENOUGH_PLAYERS');

  const added = await client.request('room:add_bot', {});
  assert.equal(added.type, 'ack', JSON.stringify(added.payload));

  const started = await client.request('room:start', {});
  assert.equal(started.type, 'ack', JSON.stringify(started.payload));

  await wait(60);
  const state = client.latestState();
  assert.equal(state.status, 'playing');
  assert.equal(state.players.length, 2);
  assert.equal(state.players.filter((player) => player.isBot).length, 1);

  client.close();
  game.roomManager.deleteRoom(roomCode);
});

test('computers take their turns over the socket without human input', async () => {
  const { client, roomCode } = await cpuRoom(3, 'Solo');
  const started = await client.request('room:start', {});
  assert.equal(started.type, 'ack', JSON.stringify(started.payload));

  let state = await client.waitFor('game:state', { predicate: (m) => m.payload.status === 'playing' });
  const humanId = state.payload.you.id;
  let botTurns = 0;
  let humanTurns = 0;

  for (let step = 0; step < 80 && state.payload.status === 'playing'; step += 1) {
    const current = state.payload.currentPlayerId;
    const me = state.payload.you;
    if (current === humanId) {
      humanTurns += 1;
      if (me.mustRespondWild4) client.send('game:draw_card', {});
      else if (me.mustChooseColor) client.send('game:choose_color', { color: 'red' });
      else if (me.playableCardIds?.length) client.send('game:play_card', { cardId: me.playableCardIds[0] });
      else if (me.canDraw) client.send('game:draw_card', {});
      else if (me.canEndTurn) client.send('game:end_turn', {});
      else client.send('game:draw_card', {});
    } else {
      botTurns += 1;
    }
    state = await client.waitFor('game:state', { timeout: 3000 });
  }

  assert.ok(botTurns >= 3, `computers should have played on their own (saw ${botTurns})`);
  assert.ok(humanTurns >= 1, 'the human should have been asked to move too');
  assert.ok(state.payload.discardCount > 1, 'cards were played');
  // The human may have already emptied their hand and won the round.
  assert.ok(Array.isArray(state.payload.you.hand));

  client.close();
  game.roomManager.deleteRoom(roomCode);
});

test('opponent hands stay hidden in a game with computers', async () => {
  const { client, roomCode } = await cpuRoom(2, 'Privacy');
  await client.request('room:start', {});
  const state = await client.waitFor('game:state', { predicate: (m) => m.payload.status === 'playing' });

  for (const player of state.payload.players) {
    assert.equal(player.hand, undefined, 'no hand data may leak');
    assert.equal(typeof player.cardCount, 'number');
  }
  assert.ok(Array.isArray(state.payload.you.hand) && state.payload.you.hand.length === 7);

  client.close();
  game.roomManager.deleteRoom(roomCode);
});

test('only the host may add computers', async () => {
  const host = await newClient('HostB');
  const guest = await newClient('GuestB');
  const created = await host.request('room:create', { name: 'HostB' });
  const roomCode = created.payload.roomCode;
  await guest.request('room:join', { name: 'GuestB', roomCode });

  const denied = await guest.request('room:add_bot', {});
  assert.equal(denied.type, 'connection:error');
  assert.equal(denied.payload.code, 'NOT_HOST');

  const allowed = await host.request('room:add_bot', {});
  assert.equal(allowed.type, 'ack', JSON.stringify(allowed.payload));

  host.close();
  guest.close();
  game.roomManager.deleteRoom(roomCode);
});

test('the host can remove a computer from the lobby', async () => {
  const { client, roomCode } = await cpuRoom(2, 'Kicker');
  const lobby = client.latestLobby();
  const bot = lobby.players.find((player) => player.isBot);
  assert.ok(bot);

  const kicked = await client.request('room:kick', { playerId: bot.id });
  assert.equal(kicked.type, 'ack', JSON.stringify(kicked.payload));

  const state = await client.waitFor('room:state', {
    predicate: (message) => message.payload.players.length === 2,
  });
  assert.equal(state.payload.players.filter((player) => player.isBot).length, 1);

  client.close();
  game.roomManager.deleteRoom(roomCode);
});

test('a room left by its only human is dropped instead of hosting idle computers', async () => {
  const { client, roomCode } = await cpuRoom(3, 'Leaver');
  client.send('room:leave', {});
  await wait(80);
  assert.equal(game.roomManager.getRoom(roomCode), null);
  client.close();
});

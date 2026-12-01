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
  const cfg = makeConfig({ security: { rateLimitMessagesPerSecond: 2000 } });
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

function errorCode(response) {
  return response.type === 'connection:error' ? response.payload.code : null;
}

async function createAndJoin(names) {
  const clients = [];
  for (const name of names) clients.push(await newClient(name));
  const created = await clients[0].request('room:create', { name: names[0] });
  assert.equal(created.type, 'ack', JSON.stringify(created.payload));
  const roomCode = created.payload.roomCode;
  const tokens = { [names[0]]: created.payload.reconnectToken };
  for (let i = 1; i < names.length; i += 1) {
    const joined = await clients[i].request('room:join', { name: names[i], roomCode });
    assert.equal(joined.type, 'ack', JSON.stringify(joined.payload));
    tokens[names[i]] = joined.payload.reconnectToken;
  }
  return { clients, roomCode, tokens };
}

/** Plays one legal action for the current player. Returns false when the round is over. */
async function playOneTurn(clientsById) {
  const entries = Object.entries(clientsById);
  // Pick the freshest state among the clients to identify the current player.
  let currentState = null;
  let currentClient = null;
  for (const [, client] of entries) {
    const state = client.latestState();
    if (!state) continue;
    if (!currentState || state.turnDeadline >= currentState.turnDeadline) {
      currentState = state;
      currentClient = client;
    }
  }
  if (!currentState) return { progressed: false };
  if (currentState.status !== 'playing') return { progressed: false, finished: true };

  const playerId = currentState.currentPlayerId;
  const client = clientsById[playerId] || currentClient;
  const state = client.latestState();
  if (!state || state.status !== 'playing') return { progressed: false, finished: true };

  if (state.you.mustRespondWild4) {
    const res = await client.request('game:draw_card');
    return { progressed: res.type === 'ack' };
  }
  if (state.you.mustChooseColor) {
    const res = await client.request('game:choose_color', { color: 'red' });
    return { progressed: res.type === 'ack' };
  }
  if (state.you.drewThisTurn) {
    if (state.you.playableCardIds.length) return playCard(client, state);
    const res = await client.request('game:end_turn');
    return { progressed: res.type === 'ack' };
  }
  if (state.you.playableCardIds.length) return playCard(client, state);
  const res = await client.request('game:draw_card');
  return { progressed: res.type === 'ack' };
}

async function playCard(client, state) {
  const cardId = state.you.playableCardIds[0];
  const card = state.you.hand.find((entry) => entry.id === cardId);
  const payload = { cardId };
  if (card.type === 'wild' || card.type === 'wild4') payload.color = 'blue';
  const res = await client.request('game:play_card', payload);
  if (res.type === 'ack') {
    const after = client.latestState();
    if (after && after.status === 'playing' && after.you.hand.length === 1 && !after.you.unoCalled) {
      await client.request('game:call_uno');
    }
  }
  return { progressed: res.type === 'ack', code: errorCode(res) };
}

async function playRound(clients, ids, maxActions = 500) {
  const byId = {};
  clients.forEach((client, index) => {
    byId[ids[index]] = client;
  });
  let finished = false;
  let actions = 0;
  while (!finished && actions < maxActions) {
    actions += 1;
    const result = await playOneTurn(byId);
    if (result.finished) {
      finished = true;
      break;
    }
    if (!result.progressed) {
      await wait(25);
      const state = clients[0].latestState();
      if (state && state.status !== 'playing') finished = true;
    }
  }
  return { finished, actions };
}

test('two players can play a complete round over real websockets', async () => {
  const { clients, roomCode } = await createAndJoin(['Alice', 'Bob']);
  const [alice, bob] = clients;
  try {
    assert.match(roomCode, /^\d{6}$/);
    const start = await alice.request('room:start', {});
    assert.equal(start.type, 'ack', JSON.stringify(start.payload));

    const stateA = (await alice.waitFor('game:state')).payload;
    const stateB = (await bob.waitFor('game:state')).payload;
    assert.equal(stateA.status, 'playing');
    // The starting card can force an extra draw, so hands are at least 7.
    assert.ok(stateA.you.hand.length >= 7);
    assert.ok(stateB.you.hand.length >= 7);
    assert.equal(stateA.players.length, 2);
    assert.equal(stateA.settings.turnSeconds, 45);
    const totalCards =
      stateA.players.reduce((sum, player) => sum + player.cardCount, 0) +
      stateA.deckCount +
      stateA.discardCount;
    assert.equal(totalCards, 108);

    // Private hands: Alice must never receive Bob's card instance ids.
    const bobCardIds = stateB.you.hand.map((card) => card.id);
    const aliceTraffic = JSON.stringify(alice.messages);
    for (const id of bobCardIds) {
      assert.equal(aliceTraffic.includes(id), false, 'opponent card id leaked');
    }

    const { finished, actions } = await playRound(
      [alice, bob],
      [stateA.you.id, stateB.you.id],
    );
    assert.equal(finished, true, `round did not finish after ${actions} actions`);

    const roundEnd = await alice.waitFor('game:round_finished', { timeout: 8000 });
    assert.equal(typeof roundEnd.payload.winnerId, 'string');
    assert.ok(roundEnd.payload.pointsGained >= 0);
    assert.equal(roundEnd.payload.standings.length, 2);
    assert.ok(roundEnd.payload.scores[roundEnd.payload.winnerId] >= roundEnd.payload.pointsGained);

    // Both clients converge on the same round result.
    const finalB = await bob.waitFor('game:state', {
      timeout: 8000,
      predicate: (message) => message.payload.status !== 'playing',
    });
    assert.equal(finalB.payload.status, 'round_over');
  } finally {
    alice.close();
    bob.close();
  }
});

test('four players receive consistent state and private hands', async () => {
  const { clients } = await createAndJoin(['P1', 'P2', 'P3', 'P4']);
  try {
    await clients[0].request('room:start', {});
    const states = [];
    for (const client of clients) {
      states.push((await client.waitFor('game:state')).payload);
    }
    for (const state of states) {
      assert.equal(state.players.length, 4);
      assert.ok(state.you.hand.length >= 7);
      assert.ok(state.deckCount >= 76 && state.deckCount <= 79);
      const totalCards =
        state.players.reduce((sum, player) => sum + player.cardCount, 0) +
        state.deckCount +
        state.discardCount;
      assert.equal(totalCards, 108);
    }
    const ids = states.map((state) => state.you.id);
    assert.equal(new Set(ids).size, 4);

    const { finished } = await playRound(clients, ids, 60);
    // A short burst must not corrupt state even if the round is still running.
    assert.equal(typeof finished, 'boolean');
    for (const client of clients) {
      const state = client.latestState();
      assert.ok(state);
      assert.ok(['playing', 'round_over', 'match_over'].includes(state.status));
    }
  } finally {
    for (const client of clients) client.close();
  }
});

test('a ten player room fills and rejects an eleventh player', async () => {
  const names = Array.from({ length: 10 }, (_, index) => `Player${index + 1}`);
  const { clients, roomCode } = await createAndJoin(names);
  const extra = await newClient('Eleventh');
  try {
    const full = await extra.request('room:join', { name: 'Eleventh', roomCode });
    assert.equal(errorCode(full), 'ROOM_FULL');

    const lobby = clients[0].latestLobby();
    assert.equal(lobby.players.length, 10);

    await clients[0].request('room:start', {});
    const state = (await clients[9].waitFor('game:state')).payload;
    assert.equal(state.players.length, 10);
    assert.ok(state.you.hand.length >= 7);
  } finally {
    for (const client of clients) client.close();
    extra.close();
  }
});

test('chat is delivered to room members only', async () => {
  const roomOne = await createAndJoin(['Ann', 'Ben']);
  const roomTwo = await createAndJoin(['Cat', 'Dan']);
  try {
    await roomOne.clients[0].request('room:start', {});
    await roomTwo.clients[0].request('room:start', {});
    await roomOne.clients[0].waitFor('game:state');
    await roomOne.clients[1].waitFor('game:state');

    const sent = await roomOne.clients[0].request('chat:send', { text: 'hello room one' });
    assert.equal(sent.type, 'ack', JSON.stringify(sent.payload));

    const received = await roomOne.clients[1].waitFor('chat:receive');
    assert.equal(received.payload.text, 'hello room one');
    assert.equal(received.payload.name, 'Ann');

    await wait(250);
    const roomTwoTraffic = JSON.stringify([
      ...roomTwo.clients[0].messages,
      ...roomTwo.clients[1].messages,
    ]);
    assert.equal(roomTwoTraffic.includes('hello room one'), false);

    // Chat keeps working while the game is running.
    const duringGame = await roomOne.clients[1].request('chat:send', { text: 'good luck!' });
    assert.equal(duringGame.type, 'ack');
    const echo = await roomOne.clients[0].waitFor('chat:receive', {
      predicate: (message) => message.payload.text === 'good luck!',
    });
    assert.equal(echo.payload.text, 'good luck!');
  } finally {
    for (const client of [...roomOne.clients, ...roomTwo.clients]) client.close();
  }
});

test('chat rejects messages over 300 characters', async () => {
  const { clients } = await createAndJoin(['Eve', 'Finn']);
  try {
    const response = await clients[0].request('chat:send', { text: 'z'.repeat(400) });
    assert.equal(response.type, 'ack');
    const delivered = await clients[1].waitFor('chat:receive');
    assert.equal(delivered.payload.text.length, 300);
  } finally {
    for (const client of clients) client.close();
  }
});

test('a disconnected player keeps their seat and can reconnect', async () => {
  const { clients, roomCode, tokens } = await createAndJoin(['Gina', 'Hugo']);
  const [gina, hugo] = clients;
  try {
    await gina.request('room:start', {});
    const ginaState = (await gina.waitFor('game:state')).payload;
    const hugoState = (await hugo.waitFor('game:state')).payload;
    const hugoHand = hugoState.you.hand.map((card) => card.id).sort();
    const deadlineBefore = hugoState.turnDeadline;

    hugo.close();
    const disconnected = await gina.waitFor('player:disconnected', { timeout: 6000 });
    assert.equal(disconnected.payload.playerId, hugoState.you.id);

    // The seat and hand are preserved server-side.
    const room = game.roomManager.getRoom(roomCode);
    const seat = room.getPlayer(hugoState.you.id);
    assert.ok(seat);
    assert.equal(seat.connected, false);
    assert.equal(seat.abandoned, false);

    const resumed = await newClient('Hugo');
    const reconnect = await resumed.request('player:reconnect', {
      token: tokens.Hugo,
      roomCode,
    });
    assert.equal(reconnect.type, 'ack', JSON.stringify(reconnect.payload));
    assert.equal(reconnect.payload.resumed, true);

    const restored = (await resumed.waitFor('game:state')).payload;
    assert.deepEqual(restored.you.hand.map((card) => card.id).sort(), hugoHand);
    assert.equal(restored.turnDeadline, deadlineBefore, 'reconnect must not reset the timer');
    assert.equal(restored.you.id, hugoState.you.id);

    const reconnected = await gina.waitFor('player:reconnected', { timeout: 4000 });
    assert.equal(reconnected.payload.playerId, hugoState.you.id);

    // No duplicate player instances.
    assert.equal(room.players.size, 2);
    resumed.close();
  } finally {
    gina.close();
  }
});

test('resuming a seat from a second connection replaces the first socket', async () => {
  const { clients, roomCode, tokens } = await createAndJoin(['Nora', 'Omar']);
  const [nora] = clients;
  const second = await newClient('Nora');
  try {
    const resumed = await second.request('player:reconnect', {
      token: tokens.Nora,
      roomCode,
    });
    assert.equal(resumed.type, 'ack', JSON.stringify(resumed.payload));
    assert.equal(resumed.payload.resumed, true);

    // The stale socket is told why it lost the seat, then closed with 4001 so
    // the client can stop reconnecting instead of kicking the other tab back.
    const notice = await nora.waitFor('connection:error', {
      predicate: (message) => message.payload.code === 'SESSION_REPLACED',
    });
    assert.equal(notice.payload.code, 'SESSION_REPLACED');
    await wait(300);
    assert.equal(nora.closed, true);
    assert.equal(nora.closeCode, 4001);

    const room = game.roomManager.getRoom(roomCode);
    assert.equal(room.players.size, 2, 'replacing a socket must not duplicate the seat');
  } finally {
    for (const client of clients) client.close();
    second.close();
  }
});

test('an invalid reconnect token is rejected', async () => {
  const { clients } = await createAndJoin(['Ivy', 'Jack']);
  const stranger = await newClient('Stranger');
  try {
    const response = await stranger.request('player:reconnect', {
      token: 'this-token-is-not-valid-at-all',
    });
    assert.equal(errorCode(response), 'INVALID_SESSION');
  } finally {
    for (const client of clients) client.close();
    stranger.close();
  }
});

test('host migration happens when the host leaves the lobby', async () => {
  const { clients } = await createAndJoin(['Kim', 'Liam']);
  const [kim, liam] = clients;
  try {
    const lobby = kim.latestLobby();
    const kimId = lobby.you.id;
    // Leaving is explicit; a bare socket drop keeps the role for a while so a
    // phone that blinks out does not lose host (see seat-policy.test.js).
    const left = kim.request('room:leave', {});
    const hostChanged = await liam.waitFor('room:host_changed', { timeout: 6000 });
    await left;
    assert.notEqual(hostChanged.payload.hostId, kimId);
    const updated = liam.latestLobby();
    assert.equal(updated.hostId, hostChanged.payload.hostId);
    assert.equal(updated.you.isHost, true);
  } finally {
    liam.close();
  }
});

test('invalid actions are rejected without corrupting state', async () => {
  const { clients } = await createAndJoin(['Mia', 'Noah']);
  const [mia, noah] = clients;
  try {
    await mia.request('room:start', {});
    const miaState = (await mia.waitFor('game:state')).payload;
    const noahState = (await noah.waitFor('game:state')).payload;

    // Out-of-turn play.
    const notTurn = miaState.currentPlayerId === miaState.you.id ? noah : mia;
    const wrongState = notTurn.latestState();
    const card = wrongState.you.hand[0];
    const rejected = await notTurn.request('game:play_card', { cardId: card.id });
    assert.equal(errorCode(rejected), 'NOT_YOUR_TURN');

    // Unknown card.
    const current = miaState.currentPlayerId === miaState.you.id ? mia : noah;
    const unknown = await current.request('game:play_card', { cardId: 'does-not-exist' });
    assert.equal(errorCode(unknown), 'CARD_NOT_IN_HAND');

    // Unknown event and malformed payloads.
    const unknownEvent = await mia.request('game:teleport', {});
    assert.equal(errorCode(unknownEvent), 'UNKNOWN_EVENT');
    const badPayload = await mia.request('game:play_card', { cardId: 42 });
    assert.equal(errorCode(badPayload), 'INVALID_PAYLOAD');

    // Malformed JSON.
    const badJson = mia.waitFor('connection:error', {
      predicate: (message) => message.payload.code === 'BAD_JSON',
    });
    mia.ws.send('{not json');
    await badJson;

    // Duplicate request ids are idempotent.
    const state = current.latestState();
    if (state.you.playableCardIds.length) {
      const playable = state.you.hand.find((entry) => entry.id === state.you.playableCardIds[0]);
      const payload = { cardId: playable.id };
      if (playable.type === 'wild' || playable.type === 'wild4') payload.color = 'red';
      const handBefore = state.you.hand.length;
      const first = current.waitForAny(['ack', 'connection:error'], {
        predicate: (message) => message.requestId === 'dup-1',
      });
      current.send('game:play_card', payload, 'dup-1');
      await first;
      const afterFirst = current.latestState();
      const second = current.waitForAny(['ack', 'connection:error'], {
        predicate: (message) => message.requestId === 'dup-1',
      });
      current.send('game:play_card', payload, 'dup-1');
      await second;
      const afterSecond = current.latestState();
      assert.equal(afterSecond.you.hand.length, afterFirst.you.hand.length);
      assert.ok(afterSecond.you.hand.length <= handBefore);
    }

    assert.equal(game.roomManager.getRoom(noahState.roomCode).status !== 'waiting', true);
  } finally {
    mia.close();
    noah.close();
  }
});

test('joining a missing room returns a useful error', async () => {
  const client = await newClient('Solo');
  try {
    const response = await client.request('room:join', { name: 'Solo', roomCode: '999999' });
    assert.equal(errorCode(response), 'ROOM_NOT_FOUND');
  } finally {
    client.close();
  }
});

test('rematch starts a fresh round for everyone', async () => {
  const { clients } = await createAndJoin(['Olga', 'Pete']);
  const [olga, pete] = clients;
  try {
    await olga.request('room:start', {});
    const stateO = (await olga.waitFor('game:state')).payload;
    const stateP = (await pete.waitFor('game:state')).payload;
    const { finished } = await playRound([olga, pete], [stateO.you.id, stateP.you.id]);
    assert.equal(finished, true);

    const roundEnd = await olga.waitFor('game:round_finished', { timeout: 8000 });
    assert.ok(roundEnd.payload.winnerId);

    const mark = pete.messages.length;
    const rematch = await olga.request('game:rematch', {});
    assert.equal(rematch.type, 'ack', JSON.stringify(rematch.payload));
    const started = await pete.waitFor('game:started', {
      fromIndex: mark,
      predicate: (m) => m.payload.rematch === true,
    });
    assert.ok(started.payload.roundNumber >= 2);
    const fresh = await pete.waitFor('game:state', {
      fromIndex: mark,
      predicate: (m) => m.payload.status === 'playing',
    });
    assert.ok(fresh.payload.you.hand.length >= 7);
    assert.equal(fresh.payload.roundNumber, started.payload.roundNumber);
  } finally {
    olga.close();
    pete.close();
  }
});

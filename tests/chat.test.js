import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatManager } from '../server/chat/chatManager.js';
import { Room } from '../server/rooms/roomState.js';
import { sanitizeChatText, sanitizeDisplayName } from '../server/security/validation.js';
import { makeConfig } from './helpers/testConfig.js';

function roomWithChat(overrides = {}) {
  const cfg = makeConfig(overrides);
  const room = new Room({ code: '123456', config: cfg });
  const received = [];
  room.broadcast = (type, payload) => received.push({ type, payload });
  return { room, received };
}

test('chat text is sanitised and capped at 300 characters', () => {
  assert.equal(sanitizeChatText('  hello   world  '), 'hello world');
  assert.equal(sanitizeChatText('<b>hi</b>'), 'bhi/b');
  assert.equal(sanitizeChatText('\u0000\u0007'), null);
  const long = 'a'.repeat(400);
  assert.equal(sanitizeChatText(long).length, 300);
});

test('display names are sanitised', () => {
  assert.equal(sanitizeDisplayName('  Alice  '), 'Alice');
  assert.equal(sanitizeDisplayName('Zoë'), 'Zoë');
  assert.equal(sanitizeDisplayName('a'), null);
  assert.equal(sanitizeDisplayName(''), null);
  assert.equal(sanitizeDisplayName('bad<script>'), null);
  assert.equal(sanitizeDisplayName('x'.repeat(21)), null);
});

test('user chat messages are broadcast with author and timestamp', () => {
  const { room, received } = roomWithChat();
  const player = room.addPlayer({ name: 'Alice', token: 't' });
  const result = room.addChatMessage(player, 'Hello table!');
  assert.equal(result.ok, true);
  assert.equal(received.length, 1);
  assert.equal(received[0].type, 'chat:receive');
  assert.equal(received[0].payload.name, 'Alice');
  assert.equal(received[0].payload.text, 'Hello table!');
  assert.ok(received[0].payload.at);
});

test('chat is rate limited per player', () => {
  const { room } = roomWithChat({ security: { chatRateLimitMessages: 3, chatRateLimitWindowMs: 5000 } });
  const player = room.addPlayer({ name: 'Alice', token: 't' });
  assert.equal(room.addChatMessage(player, 'one').ok, true);
  assert.equal(room.addChatMessage(player, 'two').ok, true);
  assert.equal(room.addChatMessage(player, 'three').ok, true);
  const blocked = room.addChatMessage(player, 'four');
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error.code, 'RATE_LIMITED');
});

test('system messages are broadcast and stored', () => {
  const { room, received } = roomWithChat();
  room.addSystemMessage('Alice joined the room.', 'join');
  assert.equal(received[0].type, 'chat:system');
  assert.equal(received[0].payload.kind, 'system');
  assert.equal(received[0].payload.tone, 'join');
  assert.equal(room.chatHistory().length, 1);
  assert.equal(room.chatHistory()[0].kind, 'system');
  assert.equal(room.chatHistory()[0].tone, 'join');
});

test('chat is isolated between rooms', () => {
  const { room: roomA, received: receivedA } = roomWithChat();
  const { room: roomB, received: receivedB } = roomWithChat();
  const alice = roomA.addPlayer({ name: 'Alice', token: 't1' });
  const cara = roomB.addPlayer({ name: 'Cara', token: 't2' });

  roomA.addChatMessage(alice, 'secret for room A');
  roomB.addChatMessage(cara, 'secret for room B');

  assert.equal(receivedA.length, 1);
  assert.equal(receivedA[0].payload.text, 'secret for room A');
  assert.equal(receivedB.length, 1);
  assert.equal(receivedB[0].payload.text, 'secret for room B');
  assert.equal(roomA.chatHistory().some((m) => m.text.includes('room B')), false);
});

test('empty messages are rejected', () => {
  const { room } = roomWithChat();
  const player = room.addPlayer({ name: 'Alice', token: 't' });
  assert.equal(room.addChatMessage(player, '   ').error.code, 'EMPTY_MESSAGE');
});

test('chat manager enforces its own limiter', () => {
  const chat = new ChatManager({ limit: 2, windowMs: 1000, now: () => 1000 });
  assert.equal(chat.checkRate('p1').allowed, true);
  assert.equal(chat.checkRate('p1').allowed, true);
  assert.equal(chat.checkRate('p1').allowed, false);
  assert.equal(chat.checkRate('p2').allowed, true);
});

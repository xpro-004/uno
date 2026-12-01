import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const read = (relative) => readFile(join(root, relative), 'utf8');

// Screens that render a chat panel must subscribe to both chat channels.
// Regression guard: the lobby once rendered history but never listened for
// live messages, so room chat silently did nothing until a reload.
for (const page of ['public/js/room.js', 'public/js/gameplay.js']) {
  test(`${page} subscribes to live chat broadcasts`, async () => {
    const source = await read(page);
    assert.match(source, /ChatUI/, `${page} should use the shared chat UI`);
    assert.match(source, /['"]chat:receive['"]/, `${page} must listen for chat:receive`);
    assert.match(source, /['"]chat:system['"]/, `${page} must listen for chat:system`);
  });
}

test('every page that shows a chat panel loads the chat script', async () => {
  for (const page of ['public/lobby.html', 'public/game.html']) {
    const html = await read(page);
    assert.match(html, /data-chat\b/, `${page} should contain the chat panel`);
  }
});

// Game feel layer: every meaningful table change must be voiced and animated.
// Regression guard: opponents used to play with no motion or sound at all.
test('gameplay reacts to plays, draws and turn changes', async () => {
  const source = await read('public/js/gameplay.js');
  assert.match(source, /function reactToTableChange/, 'state diff pass must exist');
  assert.match(source, /animateOpponentPlay\(/, 'opponent plays must animate from their seat');
  assert.match(source, /slamDiscard\(/, 'the discard pile must land with impact');
  assert.match(source, /popCount\(/, 'card counts must pop when a hand grows');
  assert.match(source, /turnPulse\(/, 'the active seat must pulse');
  assert.match(source, /sound\.turn\(\)/, 'my turn needs its own chime');
  assert.match(source, /dealIn\(/, 'a new round must deal cards in');
  assert.match(source, /installAudioUnlock\(\)/, 'audio must be unlocked on the first gesture');
  assert.match(source, /installTableParallax\(\)/, 'the table tilts with the pointer');
});

test('the home screen dresses itself with random cards', async () => {
  const source = await read('public/js/app.js');
  assert.match(source, /function randomDressCard/, 'home cards must be generated, not hardcoded');
  assert.match(source, /installAudioUnlock\(\)/, 'the home screen must unlock audio too');
});

test('the timer reports each second so it can tick audibly', async () => {
  const source = await read('public/js/timer.js');
  assert.match(source, /onTick/, 'TurnTimer must expose an onTick hook');
});

test('every card face has a dedicated sound', async () => {
  const source = await read('public/js/audio.js');
  for (const name of ['skip', 'reverse', 'draw2', 'draw4', 'wild', 'deal', 'shuffle', 'turn', 'tick', 'matchWin']) {
    assert.match(source, new RegExp(`\\b${name}\\(`), `sound.${name}() must exist`);
  }
});

// ---------------------------------------------------------------------------
// Motion regressions found by auditing the table update path
// ---------------------------------------------------------------------------

test('hand is reconciled by card id, never rebuilt', async () => {
  const src = await read('public/js/gameplay.js');
  // A wholesale rebuild creates fresh nodes, so the CSS transition on the fan
  // can never run and every play/draw snaps.
  assert.ok(!/els\.hand\.innerHTML\s*=\s*''/.test(src), 'hand must not be wiped');
  assert.match(src, /els\.hand\.insertBefore\(element/);
  assert.match(src, /element\.__card = card/);
});

test('seats are reconciled by player id, never rebuilt', async () => {
  const src = await read('public/js/gameplay.js');
  assert.ok(!/els\.opponents\.innerHTML\s*=\s*''/.test(src), 'seats must not be wiped');
  assert.match(src, /function updateSeat\(/);
  assert.match(src, /els\.opponents\.insertBefore\(seat/);
});

test('card flights survive a state that arrives before the ack', async () => {
  const src = await read('public/js/gameplay.js');
  const snap = src.indexOf('snapshotCard(');
  const request = src.indexOf("socket.request('game:play_card'");
  assert.ok(snap > -1 && request > -1 && snap < request, 'snapshot must happen before the request');
  assert.match(await read('public/js/animations.js'), /export function snapshotCard/);
});

test('entry animations release their transform so the fan can tilt', async () => {
  const css = await read('public/css/animations.css');
  for (const name of ['deal-in', 'drawn-in', 'seat-enter']) {
    const line = css.split('\n').find((l) => l.includes(`animation: ${name}`));
    assert.ok(line, `${name} missing`);
    assert.ok(!/\bboth;/.test(line), `${name} must use backwards, not both`);
  }
});

test('every screen change goes through the transition-aware helper', async () => {
  const nav = await read('public/js/nav.js');
  assert.match(nav, /export function navigate/);
  for (const page of ['public/js/app.js', 'public/js/room.js', 'public/js/gameplay.js', 'public/js/connection.js']) {
    const src = await read(page);
    assert.match(src, /from '\.\/nav\.js'/, `${page} must import navigate`);
    assert.ok(!/window\.location\.(assign|replace)\(/.test(src), `${page} bypasses navigate()`);
  }
  const css = await read('public/css/animations.css');
  assert.match(css, /@view-transition/);
  assert.match(css, /::view-transition-new\(root\)/);
});

test('the discard pile keeps the previous card instead of cutting', async () => {
  const src = await read('public/js/gameplay.js');
  assert.match(src, /is-buried/);
  assert.match(await read('public/css/animations.css'), /@keyframes card-bury/);
});

test('the empty-hand placeholder never piles up', async () => {
  const src = await read('public/js/gameplay.js');
  assert.match(src, /querySelectorAll\('\.hand-empty'\)\)\s*empty\.remove\(\)/);
});

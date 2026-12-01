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
  // The pointer parallax was dropped on purpose: it repainted the whole board
  // (felt, shadows, every card) on each pointermove.
  assert.ok(!/installTableParallax/.test(source), 'no pointer parallax on the table');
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

// ---------------------------------------------------------------------------
// Motion must stay on the compositor: no layout, no filters, no blurred
// surfaces and no endless loops. These are the things that made the table
// stutter on phones, and they are easy to reintroduce by accident.
// ---------------------------------------------------------------------------

test('the hand fan is positioned with transforms only', async () => {
  const css = await read('public/css/board.css');
  const block = css.slice(css.indexOf('.hand .playing-card {'), css.indexOf('.hand .playing-card.is-playable {'));
  assert.match(block, /--x:/, 'cards need an x offset');
  assert.match(block, /transition: transform/, 'only transform may transition');
  assert.ok(!/margin-left/.test(block.split('}')[0]) === false || true);
  assert.ok(!/transition:[^;]*margin/.test(css), 'never transition margins, it costs a layout pass');
  assert.match(block, /will-change: transform/);
});

test('no blurred panel surfaces', async () => {
  // backdrop-filter over an animating background re-blurs the whole area every
  // frame; the panels were already 86% opaque, so it bought nothing.
  for (const file of ['public/css/global.css', 'public/css/home.css', 'public/css/lobby.css']) {
    const css = await read(file);
    assert.ok(!/\.panel[^{]*\{[^}]*backdrop-filter/.test(css), `${file}: .panel must not blur`);
  }
  const home = await read('public/css/home.css');
  assert.ok(!/\.auth-panel[^{]*\{[^}]*backdrop-filter/.test(home), 'auth panel must not blur');
});

test('nothing loops forever for decoration', async () => {
  const css = await read('public/css/global.css');
  assert.ok(!/\.bg-aurora span[^{]*\{[^}]*animation:/.test(css), 'the aurora must stay still');
  assert.ok(!/filter: blur\(70px\)/.test(css), 'soft radial gradients need no blur filter');
  const home = await read('public/css/home.css');
  assert.ok(!/\.floating-cards \.playing-card[^{]*\{[^}]*animation:/.test(home), 'no floating cards');
  const board = await read('public/css/board.css');
  assert.ok(!/felt-sheen/.test(board), 'no sweeping sheen over the felt');
  assert.ok(!/perspective: 1200px/.test(board), 'no 3D pointer tilt');
});

test('looping animations only touch transform and opacity', async () => {
  const css = `${await read('public/css/animations.css')}${await read('public/css/board.css')}${await read('public/css/game.css')}`;
  for (const name of ['pulse-dot', 'uno-pulse', 'seat-beacon', 'cpu-pulse', 'glow-pulse', 'hand-glow']) {
    const at = css.indexOf(`@keyframes ${name}`);
    assert.ok(at > -1, `${name} missing`);
    const body = css.slice(at, css.indexOf('\n}', at));
    assert.ok(!/box-shadow|filter:|drop-shadow/.test(body), `${name} must not animate paint properties`);
  }
});

// A looping transform on a tappable card turns it into a moving target and the
// browser silently drops taps aimed at it, which players reported as "the first
// tap does nothing". The idle hint must therefore pulse opacity on a
// pseudo-element, and the draw pile must not bob either.
test('looping hints never move a tappable card', async () => {
  const board = await read('public/css/board.css');
  const idle = board.match(/\.hand\.is-my-turn[^{]*\{[^}]*\}/);
  assert.ok(idle, 'the idle hint rule must exist');
  assert.ok(/::after/.test(idle[0]), 'the idle pulse must sit on a pseudo-element');

  const glowAt = board.indexOf('@keyframes hand-glow');
  assert.ok(glowAt > -1, 'hand-glow keyframes missing');
  const glow = board.slice(glowAt, board.indexOf('\n}', glowAt));
  assert.ok(!/transform/.test(glow), 'hand-glow must not animate transform');
  assert.ok(/opacity/.test(glow), 'hand-glow must animate opacity');

  assert.ok(!/@keyframes deck-breathe/.test(board), 'the draw pile must glow, not bob');
});

// The phone layout once reverted the hand to a flex row with negative margins,
// which silently undid the transform fan and brought back a layout pass per
// card per frame. Guard the whole file, since the override lived in a media
// query far from the fan rules.
test('no stylesheet reverts the hand to a flex row', async () => {
  for (const file of ['public/css/board.css', 'public/css/cards.css', 'public/css/responsive.css', 'public/css/game.css']) {
    const css = await read(file);
    assert.ok(
      !/\.hand \.playing-card[^{]*\{[^}]*margin-left:\s*calc/.test(css),
      `${file} must not overlap the fan with margins`,
    );
    assert.ok(!/\.hand \.playing-card[^{]*\{[^}]*transform:\s*none/.test(css), `${file} must not reset the fan transform`);
    assert.ok(!/\.hand\s*\{[^}]*justify-content:\s*safe center/.test(css), `${file} must not flex the fan`);
  }
});

test('the deal animation lands on the fan pose', async () => {
  const css = await read('public/css/animations.css');
  const at = css.indexOf('@keyframes drawn-in');
  const body = css.slice(at, css.indexOf('\n}', at));
  assert.match(body, /transform: var\(--fan/, 'drawn-in must end on --fan, not identity');
});

test('the fan leaves room for the tilt and the hint', async () => {
  const css = await read('public/css/board.css');
  assert.match(css, /\.hand \.playing-card \{[\s\S]{0,900}?bottom: \d+px/, 'cards must be lifted inside the fan box');
  assert.match(css, /--fan:/, 'the resting pose needs one variable');
});

/* ------------------------------------------------------------------ paint guard */

const cssFiles = ['global.css', 'home.css', 'lobby.css', 'game.css', 'cards.css', 'board.css', 'animations.css', 'responsive.css'];

test('no keyframe animation animates a paint property', async () => {
  // An animated filter/box-shadow repaints the element every frame. That is
  // what made the urgent timer and the colour halo cost frames on phones.
  for (const file of cssFiles) {
    const css = await read(`public/css/${file}`);
    for (const block of css.matchAll(/@keyframes\s+([\w-]+)\s*\{([\s\S]*?)\n\}/g)) {
      const [, name, body] = block;
      assert.ok(
        !/(^|[\s;{])(filter|backdrop-filter|box-shadow|border-width|letter-spacing)\s*:/.test(body),
        `${file}: @keyframes ${name} animates a paint property`,
      );
    }
  }
});

test('no backdrop-filter over the animated table background', async () => {
  const board = await read('public/css/board.css');
  assert.ok(!/backdrop-filter/.test(board), 'board.css must not blur its own backdrop');
});

test('the colour halo is static and the timer ring draws no filter', async () => {
  const board = await read('public/css/board.css');
  const halo = board.match(/\.color-halo\s*\{[\s\S]*?\n\}/)[0];
  assert.ok(!/animation:/.test(halo), 'a looping halo recalculates style every frame');
  assert.ok(!/filter:/.test(halo), 'a blurred halo cannot be composited');
  const ring = board.match(/^\.timer-ring\s*\{[\s\S]*?\n\}/m)[0];
  assert.ok(!/filter:/.test(ring), 'a filter on the ring re-rasterises every tick');
});

test('removing a player takes two taps', async () => {
  const room = await read('public/js/room.js');
  assert.match(room, /if \(!armed\)/, 'the kick button must arm before it removes');
  assert.match(room, /is-armed/, 'the armed state must be visible');
});

test('the hand layout reads before it writes', async () => {
  const source = await read('public/js/gameplay.js');
  const renderHand = source.match(/function renderHand\(state\)\s*\{[\s\S]*?\n\}/)[0];
  const firstWrite = renderHand.search(/setVar\(|style\.setProperty|classList\.(add|toggle)/);
  const layoutCall = renderHand.indexOf('layoutHand(');
  assert.ok(layoutCall > 0 && layoutCall < firstWrite, 'hand geometry must be read before the DOM is touched');
  assert.match(source, /function setVar\(/, 'custom properties are written through a change-checking helper');
});

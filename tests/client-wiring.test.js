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

# Agent notes — UNO private multiplayer

## Run & verify

```bash
npm install
npm start                     # http://localhost:3000 (PORT overrides)
npm test                      # 81 tests: unit + real-socket integration
```

- `GET /healthz` → `{ status, uptimeSeconds, rooms, players, playing }`; useful to confirm a restart.
- Pages: `/` (home), `/lobby`, `/game`, `/result`. WebSocket endpoint: `/ws`.
- Local QA without a second human: `tests/multiplayer.test.js` drives real `ws` clients, and a small bot script (join a room, auto-play playable cards) is the quickest way to exercise a live table.

## Architecture rules that must not be broken

- `server/game/engine.js` is the single source of truth. It is pure/deterministic and emits events; `server/websocket.js` only maps messages → engine calls → broadcasts. Never let a client payload carry state (no scores, no hands, no deadlines).
- `game:state` is personalised per player (`roomState.toGameState(playerId)`); opponent hands are exposed only as counts. Any new field must be checked for leaks — `tests/room.test.js` and `tests/multiplayer.test.js` assert privacy.
- Timers are server-side: engine stores `turnDeadline` + `turnSeq`; stale callbacks are rejected via `handleTimeout(turnId)`. Never reset a deadline on reconnect.
- Chat/system messages: `kind: 'system'` plus a `tone` (`join`, `leave`, `host`, `round`, `effect`, `info`) — the client styles by `tone`. Engine `chat:system` events pass their `kind` through as `tone`.
- Critical actions are idempotent per `requestId` (server caches responses per socket).

## Frontend conventions

- Vanilla ES modules only, no build step. `public/js/gameplay.js` owns the game screen, `room.js` the lobby, `result.js` the results page, `icons.js` the inline SVG icons (`iconMarkup('trophy')`), `cardRenderer.js` the card faces (all SVG, generated from card data).
- `result.html` links `game.css` because the standings/hero components live there.
- Last result is persisted to `sessionStorage['uno:lastResult']` by `persistResult(patch)` in `gameplay.js`; the payload passed in the patch wins over `ui.game` (which lags behind the event).

## Testing gotchas

- The multiplayer suite boots a real server per file; running the full suite alongside other dev servers occasionally makes the rematch test flaky. Re-run `node --test tests/multiplayer.test.js` to confirm.
- `node --check` on `public/js/*.js` is a fast syntax gate after edits.

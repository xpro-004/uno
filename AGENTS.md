# Agent notes — UNO private multiplayer

## Run & verify

```bash
npm install
npm start                     # http://localhost:3000 (PORT overrides)
npm test                      # 83 tests: unit + real-socket integration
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
- `public/css/board.css` is the game-table skin (felt board, seat pods, hand fan, mobile hand scroller). It loads **last** on `game.html` so it can override `responsive.css`; keep that order.
- Hand geometry is computed in `layoutHand(count)` (`gameplay.js`): it writes `--hand-card-w` / `--hand-overlap` and the CSS fans cards with `--i` / `--n`. Anything that changes hand sizing belongs there, not in JS inline styles per card.
- Every screen with a chat panel must subscribe to **both** `chat:receive` and `chat:system` (see `room.js`, `gameplay.js`). `tests/client-wiring.test.js` guards this.
- Last result is persisted to `sessionStorage['uno:lastResult']` by `persistResult(patch)` in `gameplay.js`; the payload passed in the patch wins over `ui.game` (which lags behind the event).

## CPU seats (play vs computer)

- A bot is a normal `Room` player with `isBot: true`, `token: null` and no socket. It can never be resumed, kicked by session, or made host (`Room.transferHost` only looks at `humanPlayerList()`).
- Bots decide from `engine.getStateFor(botId)` (the same projection a browser gets) in `server/game/bot.js` (`planAction` / `applyAction`) and act through normal engine methods. Do not give the brain engine internals — if a bot needs a fact, it belongs in the projection.
- `Room.flushGameEvents()` ends with `scheduleBotMove()`; every action/timeout path funnels through it, so never broadcast state around it. `runBotMove` is guarded by `MAX_BOT_STEPS_PER_TURN` and stops scheduling after a rejected action so a broken bot cannot spin.
- `Room.isEmpty()` means "no humans left" — CPU-only rooms are dropped, and `isIdle()` counts human connections only.
- Bot moves are timer-driven (`BOT_THINK_MS` + jitter); the 45s turn timer stays armed as the safety net.

## Reconnect invariants

- Server: `DISCONNECT_DEBOUNCE_MS` (4 s) hides reload flaps; `player:disconnected` only fires after it, and a reconnect inside the window cancels it.
- Server: resuming a token from a new socket closes the old one with `4001` after a `connection:error` `SESSION_REPLACED`. Do not remove this — it is what stops two tabs from trading the seat.
- Client: `GameSocket` stops auto-reconnecting on `SESSION_REPLACED` (`closedByUser = true`); `takeOver()` is the explicit way back. `wireOfflineBanner()` in `connection.js` surfaces that state to the player.
- Engine: `awaitingColor` may be set with `pendingPlay === null` — that is the *opening* wild, where the card is already face up and only the colour is missing. `chooseColor()` handles both shapes.

## Testing gotchas

- The multiplayer suite boots a real server per file; running the full suite alongside other dev servers occasionally makes the rematch test flaky. Re-run `node --test tests/multiplayer.test.js` to confirm.
- `node --check` on `public/js/*.js` is a fast syntax gate after edits.

## Performance budget

Measured, not guessed: headless Chromium at 390x844 @ DPR 3, frame times
sampled with `requestAnimationFrame` during idle and during six card plays.

| | before | after |
|---|---|---|
| idle frame (p50) | 50 ms (20 fps) | 16.7 ms (60 fps) |
| play frame (p50) | 50 ms | 16.7 ms |
| worst play frame | 133 ms | 50 ms |
| long tasks | 0 | 0 |

Rules that keep it there (each one was worth a measurable regression):

- **Never animate a large blur.** Four 46vmax blobs with `filter: blur(70px)`
  animating on a loop cost 3x the frame budget on their own; the ablation
  reproduced the exact 50 ms frame. Soft radial gradients need no blur filter.
- **Never animate layout.** The hand fan is `translate()` per card driven by
  `--x`; margins, width and flex position re-run layout on every frame.
- **No `backdrop-filter` on large surfaces.** The panels were already 86%
  opaque, so the blur bought nothing and re-sampled the animated background
  every frame. Small chips may keep theirs.
- **No decorative infinite loops.** Whatever still loops must animate only
  `transform`/`opacity` (turn beacon, UNO alarm, CPU thinking, live dot,
  countdown). Animated `box-shadow`/`drop-shadow`/`filter` repaints per frame.
- **Never animate `transform` on something the player taps.** A looping
  transform makes the element a moving target; the browser drops taps aimed at
  it and the player reads that as "the first tap does nothing". The idle hint on
  playable cards is an `opacity` pulse on `::after` for this reason (the draw
  pile too). Measured A/B: with the old `hand-idle` bob, 1 of 12 card taps
  landed; with the glow, 12 of 12, first tap, 230-350 ms to the discard.
- **Tolerate a drifting finger.** The fan re-lays out on every state push, so a
  tap can arrive when the aimed card has shifted a few pixels. `onHandClick()`
  delegates from `#hand` and falls back to `nearestHandCard()` (14 px slop)
  instead of trusting the browser's hit test on a rotated, animated card.
- **One hand pose variable.** `--fan` holds the resting transform so keyframes
  (`drawn-in`) land exactly on it. Ending on `transform: none` is only correct
  while a flex row supplies the position; with absolute cards it drops the card
  off its slot.
- `tests/client-wiring.test.js` guards all of the above. If one of those tests
  fails, the frame rate is about to regress.

## Game feel layer (motion, sound, haptics)

- `public/js/gameplay.js` → `reactToTableChange(previous, state)` diffs two server
  states and drives every animation/sound. Never animate optimistically; the
  server state is the only source of truth.
- `public/js/animations.js` → `animateOpponentPlay`, `slamDiscard`, `turnPulse`,
  `penaltyFlash`, `popCount`, `dealIn`, `buzz` (haptics), `burstConfetti`.
  All of them no-op under `prefers-reduced-motion`.
- `public/js/audio.js` → all SFX are synthesised with WebAudio (no asset files).
  Call `installAudioUnlock()` in every page entry; mobile blocks audio until a
  real gesture.
- `public/js/timer.js` → `onTick(seconds)` fires once per displayed second.
- **Never rebuild a list that animates.** `renderHand()` and
  `renderOpponents()` reconcile by id (`insertBefore` on the existing node).
  Wiping with `innerHTML = ''` creates fresh nodes, and a fresh node cannot
  transition from its old position - that is what made the fan snap.
- Entry animations must use `animation-fill-mode: backwards`, never `both`, or
  the final keyframe pins `transform` and the card never joins the fan tilt.
- Screen changes go through `navigate()` from `public/js/nav.js`; it uses
  cross-document View Transitions where available and a fade elsewhere. Do not
  call `location.assign/replace` directly.
- `tests/client-wiring.test.js` guards the whole feel layer statically; keep it
  in sync when renaming those helpers.

## Rendering budget (hard rules)

- **No keyframe animation may animate a paint or layout property.** That means
  no `filter`, `backdrop-filter`, `box-shadow`, `border-width` or
  `letter-spacing` inside `@keyframes` — animate `transform` and `opacity` only.
  `tests/client-wiring.test.js` fails the build otherwise.
- **No `backdrop-filter` in `board.css`.** The felt background animates, so every
  blurred surface re-samples its backdrop each frame. Use a solid tint instead.
- **`.color-halo` stays static** (a `radial-gradient` is already soft). A looping
  halo costs a style recalculation per frame; measure with
  `Performance.getMetrics().RecalcStyleCount` and keep idle recalc under ~30/s.
- **The timer ring draws no `filter`** — a filter there re-rasterises the whole
  ring surface on every countdown tick.
- Custom properties are written through `setVar()` in `gameplay.js`, which skips
  no-op writes (a write invalidates the element's subtree).

## Seat policy (rooms)

- A player who drops in a **waiting** room keeps their seat: `connected: false`,
  label "Offline — seat held", removed only by the host or by the idle-room
  sweep. Never remove waiting players on the reconnect grace timer; that is what
  made friends vanish from a lobby while they were switching apps.
- Mid-game abandonment still follows `RECONNECT_GRACE_SECONDS` (default 120s).
- The host role survives a short socket blip: it moves only after
  `HOST_HANDOVER_SECONDS` (default 30s), and an explicit `room:leave` transfers
  it immediately.
- `DISCONNECT_DEBOUNCE_MS` (default 4000) delays "this player is away" so the
  join-to-lobby socket handoff is not reported as a dropout.
- Removing a player is a two-tap action in the lobby (`✕` → `Remove?` → removed)
  with a 3s disarm window.

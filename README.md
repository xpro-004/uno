# UNO · Private Multiplayer

A private, real-time UNO table for friends — and an optional table against the computer. No accounts, no matchmaking: you type a display name, create a six-digit room, share the code, and play. Or hit *Play vs computer* and a server-driven CPU sits down next to you.

Every rule is enforced by the server: hands are private, cards cannot be played out of turn, the 45-second clock runs on server time, and the deck is shuffled with a CSPRNG.

- **Frontend** — HTML5, CSS3, vanilla ES modules, SVG card artwork (no framework, no build step)
- **Backend** — Node.js, Express (static files + health), `ws` for the native WebSocket protocol
- **State** — in memory only (a server restart clears active rooms, by design)

---

## Quick start

```bash
npm install
cp .env.example .env      # optional, defaults are production-sane
npm start                 # http://localhost:3000
```

Docker instead? `docker build -t uno-game . && docker run -p 3000:3000 uno-game` — see [Docker](#docker).

Open the site in **two different browsers** (or a normal + private window), then:

1. Enter a name → **Create private room**
2. Copy the room code / share the invite link
3. Second player: **Join with a code** → paste the code
4. Host presses **Start game**

The host must press start; a game needs at least two connected players.

### Requirements

- Node.js **20 or newer** (uses the built-in test runner and `crypto.randomInt`)
- Any modern browser with WebSocket support

### Scripts

| Command | What it does |
| --- | --- |
| `npm start` | Start the HTTP + WebSocket server |
| `npm run dev` | Start with `node --watch` (auto restart on file changes) |
| `npm test` | Run the whole test suite (unit + multi-client integration) |
| `npm run test:integration` | Run only the real-WebSocket multiplayer tests |

---

## Configuration

All settings are environment variables (see `.env.example`). Invalid values fall back to the default.

| Variable | Default | Notes |
| --- | --- | --- |
| `PORT` | `3000` | HTTP + WebSocket port |
| `NODE_ENV` | `development` | `production` enables info-level logs |
| `LOG_LEVEL` | `debug` / `info` | pino log level |
| `MIN_PLAYERS` | `2` | Minimum players to start |
| `MAX_PLAYERS` | `10` | Room capacity (2–10) |
| `INITIAL_HAND_SIZE` | `7` | Cards dealt per player |
| `TURN_SECONDS` | `45` | Server-authoritative turn length (5–300) |
| `WINNING_SCORE` | `500` | Match target (50–5000) |
| `RECONNECT_GRACE_SECONDS` | `120` | How long a dropped **mid-game** seat is held |
| `HOST_HANDOVER_SECONDS` | `30` | How long a disconnected host keeps the role |
| `DISCONNECT_DEBOUNCE_MS` | `4000` | Delay before a closed socket counts as "away" |
| `ROOM_IDLE_TIMEOUT_MINUTES` | `120` | Empty room cleanup |
| `MAX_ROOMS` | `500` | Rejects new rooms beyond this |
| `ALLOWED_ORIGINS` | *(empty)* | Comma-separated Origin allow-list; empty = allow all (dev). **Set this in production.** |
| `MAX_MESSAGE_BYTES` | `8192` | WebSocket frame limit |
| `RATE_LIMIT_MESSAGES_PER_SECOND` | `40` | Per-socket message budget |
| `CHAT_RATE_LIMIT_MESSAGES` | `6` | Chat messages per window |
| `CHAT_RATE_LIMIT_WINDOW_MS` | `5000` | Chat rate-limit window |
| `MAX_BOTS` | `9` | Maximum CPU seats a room may hold |
| `BOT_THINK_MS` | `900` | Delay before a CPU plays (base) |
| `BOT_THINK_JITTER_MS` | `500` | Extra random delay, so CPUs do not feel robotic |

Game rules are **not** configurable at runtime and never changed silently: classic 108-card UNO, stacking off, jump-in off, +4 challenge on, fixed turn timer. CPU seats are opt-in per room — a room created without them is human-only.

---

## How the game works

### Deck and matching

108 cards: 76 numbers (0–9 × 4 colours, with two of each 1–9), 24 coloured actions (Skip / Reverse / Draw Two × 4 colours × 2 copies), 4 Wild, 4 Wild Draw Four. Every card instance gets a server-generated id.

A card is playable when its colour matches the active colour, its number matches, its action matches, or it is a Wild. Wild Draw Four is only legal when the hand holds **no** card of the active colour; other players may challenge it.

- **Skip** — next player loses their turn.
- **Reverse** — flips direction (acts as Skip with two players).
- **Draw Two** — next player draws 2 and is skipped. No stacking.
- **Wild** — any card; the player picks the next colour.
- **Wild Draw Four** — challenge window: a legal play costs the challenger 6 cards, an illegal play costs the offender 4. Turn order is corrected either way.

Drawing: one card per turn. If the drawn card is playable the player may play it immediately, otherwise the turn ends. Empty draw pile → the discard pile (minus the top card) is reshuffled.

### UNO

Playing your second-to-last card without calling UNO opens a penalty window until the next player acts. Any opponent may catch it (2-card penalty); after the next turn starts the catch is no longer possible. Duplicate calls and catches are idempotent on the server.

### Timer

Each turn gets exactly `TURN_SECONDS`. The server stamps a deadline, broadcasts it, and every client renders the remaining time from `serverTime` deltas — never from local guesswork. Reconnecting does not restart the clock. On expiry the server draws exactly one card, ends the turn, and starts the next one; stale timeout callbacks are ignored.

### Scoring

Numbers = face value, Skip/Reverse/Draw Two = 20, Wild/Wild Draw Four = 50. When a player empties their hand, the winner is credited with every opponent's remaining cards. A final +2/+4 penalty is applied before scoring. First to `WINNING_SCORE` wins the match; the host can start the next round or a full rematch from the result overlay.

### Playing against the computer

*Play vs computer* on the home screen creates a normal private room and seats 1, 2, 3 or 5 CPU
opponents in it. The host can also press **+ Add computer** in any lobby (up to `MAX_BOTS`), so a
table can mix friends and CPUs.

A CPU is just another seat on the server:

- It has no socket and no reconnect token, so it can never be resumed, replaced or impersonated.
- Its moves are produced by `server/game/bot.js` from the **same state projection a human client
  receives** (`getStateFor`) and applied through the **same engine calls** (`playCard`,
  `drawCard`, `chooseColor`, `acceptWild4`, `endTurn`). Every move is validated by the engine, so a
  CPU cannot break a rule any more than a browser can.
- Moves are scheduled after every state flush with `BOT_THINK_MS` + jitter of "thinking", and the
  45-second turn timer stays armed as a safety net — a stalled CPU simply times out like anyone else.
- CPUs call UNO reliably (they pre-call at two cards), pick the colour they hold most of, hoard wilds,
  and dump action cards when the next player is close to finishing. They never challenge a Wild Draw
  Four.
- A CPU is never host: host migration only ever considers human seats, and a room whose last human
  leaves is deleted instead of leaving computers playing alone.

---

## Project layout

```
Dockerfile            multi-stage image (deps -> test -> runtime), non-root, healthcheck
.dockerignore
public/
  index.html  lobby.html  game.html  result.html
  css/        global, home, lobby, game, cards, animations, responsive
  js/         app, socket, connection, room, gameplay, chat, timer,
              cardRenderer, animations, audio, icons, utils, result
  assets/     icons, cards, sounds, avatars
server/
  server.js          Express app, static hosting, /healthz, graceful shutdown
  websocket.js       protocol: envelope, routing, acks, reconnects, broadcasts
  config.js          env parsing with sane clamping
  rooms/             roomManager (lifecycle) + roomState (lobby/game projection)
  game/              deck, cardRules, engine, turnManager, scoring, challenges, unoManager
  chat/              chatManager (sanitising, rate limiting, history)
  security/          validation (zod), rateLimit, sessionManager (reconnect tokens)
  utils/             random (CSPRNG helpers), logger (pino)
tests/               deck, rules, gameplay, timer, room, chat, multiplayer (real sockets),
                     bot (CPU brain + full CPU-vs-CPU round), bot-room (CPUs over real sockets)
```

The engine is pure and deterministic given a seed/RNG, so tests drive it directly; `websocket.js` only translates messages into engine calls and never trusts client-supplied state.

---

## WebSocket protocol

Endpoint: `/ws`. Every frame is JSON:

```json
{ "type": "game:play_card", "requestId": "c3f1…", "roomCode": "417657", "payload": { "cardId": "…" } }
```

Server frames always include `type`, `payload` and `serverTime` (epoch ms, used for clock sync). Direct replies to a request reuse the `requestId`:

```json
{ "type": "ack", "requestId": "c3f1…", "payload": { "ok": true }, "serverTime": 1730000000000 }
{ "type": "connection:error", "requestId": "c3f1…", "payload": { "code": "NOT_YOUR_TURN", "message": "…" }, "serverTime": … }
```

Critical actions are idempotent per `requestId`: retrying the same id returns the cached response instead of replaying the move.

### Events

**Connection** — `connection:hello` (server → client), `connection:ready`, `connection:error`, `connection:ping`, `connection:pong`

**Player** — `player:set_name`, `player:joined`, `player:left`, `player:reconnect`, `player:disconnected`, `player:reconnected`, `player:kicked`

**Room** — `room:create` (optional `bots: 0-9`), `room:add_bot`, `room:join`, `room:leave`, `room:state`, `room:start`, `room:kick`, `room:return`, `room:host_changed`, `room:invite`

**Gameplay** — `game:started`, `game:state`, `game:play_card`, `game:draw_card`, `game:end_turn`, `game:call_uno`, `game:catch_uno`, `game:choose_color`, `game:challenge`, `game:turn_changed`, `game:timer_update`, `game:timeout`, `game:round_finished`, `game:match_finished`, `game:rematch`

**Chat** — `chat:send`, `chat:receive`, `chat:system`

`game:state` is personalised: it contains *your* hand, public hand counts, the discard, the active colour, direction, whose turn it is and the deadline. Opponent card identities are never serialised.

### Reconnection

`room:create` / `room:join` return a `reconnectToken`. Store it client-side (`sessionStorage`), and on load send:

```json
{ "type": "player:reconnect", "payload": { "roomCode": "417657", "playerId": "…", "token": "…" } }
```

The server validates the token against the room, restores the seat, replies with your private hand and the *remaining* turn time. Invalid or expired tokens are rejected with `connection:error`. In a **waiting** room the seat is never dropped: the player shows as `Offline — seat held` until the host removes them (two taps) or the idle sweep reclaims the room. Mid-game, the seat is held for `RECONNECT_GRACE_SECONDS`. A host who does not return within `HOST_HANDOVER_SECONDS` hands the role to a connected player; a reconnect inside that window keeps it.

Client behaviour that keeps a table alive:

- The socket sends `connection:ping` every 25 s and the server pings every 30 s, so idle connections survive proxies that drop silent sockets.
- A drop is only announced to the table after `DISCONNECT_DEBOUNCE_MS` (4 s), so a quick reload never shows "player left".
- When the tab wakes up (`visibilitychange`, `focus`, `online`, `pageshow`) and the socket has been silent for more than ~40 s, the client reconnects immediately instead of waiting for the backoff timer.
- If a *different tab* resumes the same seat, the server replies `SESSION_REPLACED` and closes the stale socket with `4001`. The stale tab stops reconnecting (otherwise the two tabs would kick each other forever) and shows a "Connection paused" banner with a **Reconnect** button that deliberately takes the seat back.

---

## Security model

- Server-authoritative: turn ownership, card ownership, colour choice, +4 legality, UNO penalties and scores are all re-checked server-side. Client payloads only ever contain ids.
- Deck shuffled with `crypto.randomInt` (Fisher–Yates); ids from `crypto.randomUUID`.
- Reconnect tokens are 32-byte random secrets, compared in constant time, never broadcast.
- Origin allow-list (`ALLOWED_ORIGINS`), frame size cap, per-socket rate limiting, chat rate limiting, zod schema validation on every message, safe JSON parsing (bad frames close the socket, they do not crash the process).
- Chat text is sanitised and capped at 300 characters; system messages are server-generated.
- Responses carry strict security headers (CSP, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`).

---

## Testing

```bash
npm test
```

The suite (81 tests) covers:

- **Deck** — 108 cards, exact distribution, unique ids, shuffle sanity
- **Rules** — colour/number/action matching, Skip, Reverse (incl. two-player), Draw Two, Wild, +4 legal/illegal, challenges, UNO call + penalty, draw-then-play
- **Engine** — scoring, match completion, final-card penalties, dominant colour, playable filtering
- **Timer** — exact deadline, single timeout draw, no duplicate timeouts, stale callbacks, deadline reset, reconnect keeps remaining time, late actions rejected
- **Rooms** — host migration, start guards, no joining mid-game, token privacy, cleanup
- **Chat** — delivery, rate limiting, isolation between rooms, length cap
- **Multiplayer (real sockets)** — two-player full round, four-player private hands, ten-player capacity, disconnect/reconnect, host migration, invalid actions, rematch

Run two real clients against a running server by hand:

```bash
npm start
# then in two browsers: http://localhost:3000
```

---

## Deployment

The server is a plain Node process; anything that can run Node 20+ works.

```bash
NODE_ENV=production \
ALLOWED_ORIGINS=https://uno.example.com \
PORT=3000 \
npm start
```

Notes:

- Terminate TLS at a reverse proxy (nginx, Caddy, Fly, Render, Railway…) and proxy both HTTP and the WebSocket upgrade:

```nginx
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

- `GET /healthz` returns `{ status, uptimeSeconds, rooms, players, playing }` for load balancers.
- **Sticky sessions are required if you run more than one instance** — room state lives in the process that created it. For a single node, no affinity is needed.
- Set `ALLOWED_ORIGINS` in production; an empty list accepts any origin.
- Run behind a supervisor (systemd, Docker restart policy, PM2) so the process comes back after a crash.

Minimal systemd unit:

```ini
[Service]
WorkingDirectory=/srv/uno
EnvironmentFile=/srv/uno/.env
ExecStart=/usr/bin/node server/server.js
Restart=always
```

---

## Docker

The image is multi-stage: production dependencies only, no dev tools, no root.

```bash
# build (about 260 MB, node:24-alpine base)
docker build -t uno-game .

# run
docker run -d --name uno -p 3000:3000 \
  -e NODE_ENV=production \
  -e ALLOWED_ORIGINS=https://uno.example.com \
  --restart unless-stopped \
  uno-game
```

Open http://localhost:3000. The container:

- runs as the unprivileged `node` user (uid 1000),
- honours `PORT` (default `3000`) and every variable from `.env.example`,
- ships a `HEALTHCHECK` that probes `GET /healthz` (no curl needed),
- stops gracefully on `SIGTERM` (in-flight sockets close, process exits clean).

Useful commands:

```bash
docker logs -f uno            # structured JSON logs
docker exec uno id            # uid=1000(node)
curl localhost:3000/healthz   # {"status":"ok",...}
docker stop uno               # SIGTERM -> clean shutdown
```

Run the test suite inside the image (133 tests, dev dependencies included):

```bash
docker build --target test -t uno-game:test .
docker run --rm uno-game:test npm test
```

Behind a reverse proxy, pass the same `ALLOWED_ORIGINS` you serve from, and make
sure the proxy forwards the `Upgrade` header (see the nginx snippet above). One
container = one process; do not scale it horizontally without sticky sessions.

## Known limitations

- **In-memory only.** Restarting the server drops every room and match. There is no database and no persistence layer (intentional for v1).
- **Single instance.** Horizontal scaling would need a shared room store and a pub/sub layer; the WebSocket layer currently assumes one process owns a room.
- **Reconnect grace is fixed per process** (`RECONNECT_GRACE_SECONDS`). In a waiting room a seat is held indefinitely; mid-game an abandoned seat keeps its cards until the grace period expires.
- Chrome may log a harmless "ViewTransition aborted" notice when two navigations overlap; it never affects gameplay.
- **No spectator mode, no public matchmaking, no accounts** — by design.
- **CPU opponents are deliberately simple.** They follow the rules perfectly and use a small heuristic (keep the colour you hold most of, punish a short next hand, save wilds), but they do not count cards, do not track the discard history, and never challenge a Wild Draw Four.
- **CPUs do not "play" when nobody watches**: they act only while the room has an engine running, and a CPU-only room is cleaned up immediately.
- **Chat is not persisted.** History lives in memory with the room.
- **Rate limits are per socket**, so reconnecting resets a socket's budget (chat limits are per player within the room).
- Timers are process-local (`setTimeout` plus deadline validation); a paused/blocked event loop delays timeouts until it recovers, at which point the deadline check still resolves the turn correctly.

---

## License

Private project for personal use. UNO is a trademark of Mattel; this code ships original card artwork and branding and is not affiliated with Mattel.

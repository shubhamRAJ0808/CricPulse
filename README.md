# CricPulse

**AccioJob India AI Open · Round 2 · Krikbuzz Live**
Built by **Shubham Raj**

[Open the live match](https://cricpulse-production-b0e0cde8.up.railway.app) · [Production verification](docs/PERFORMANCE.md) · [Code walkthrough](docs/WALKTHROUGH.md)

CricPulse simulates an India–Australia T20 at the MCG. Everyone follows the same match, even if they join midway through an innings. Fans can replay a wicket, predict the next over, discuss a delivery and ask questions about the scorecard. The simulation runs without a cricket data feed. Predictions award points only.

**Try it in two browser windows.** Compare the latest delivery, open Scorecard and ask “Who is the top scorer?” Sign up to make a prediction or chat. Disconnect one window for a few balls, then reconnect and inspect the catch-up. The match continues while you explore past deliveries.

## Problem statement map

| Requirement | What to try | Implementation |
|---|---|---|
| M1 · Identity | Create a fan account, sign in, sign out. Only a configured administrator can advance play manually. | [Authentication and routes](game/service.mjs) |
| M2 · Cricket | Follow scores, legal overs, extras, wickets, run rates and the chase. | [Cricket engine](game/cricket.mjs) |
| M3 · Delivery | Watch the shared live feed and reconnect using a sequence cursor. | [WebSocket server](server.mjs) and [client recovery](app/live.js) |
| M4 · Predictions | Choose the next over’s runs bucket and follow settled points on the leaderboard. | [Prediction UI](app/Play.jsx) and [atomic settlement](game/service.mjs) |
| M5 · Fan chat | Send a message. The server moderates submissions and caps each fan at five accepted messages per rolling ten seconds. | [Moderation](game/analyst.mjs) and [chat routes](game/service.mjs) |
| M6 · AI | Compare commentary sources and ask English or Hinglish questions grounded in the current game. | [Commentary](game/commentary.mjs), [Ask Pulse](game/analyst.mjs) and [budgets](game/ai.mjs) |
| M7 · Access | Navigate by keyboard, close Ask Pulse with Escape and use the mobile controls. | [Dialogs](app/page.jsx), [match views](app/Match.jsx) and [styles](app/globals.css) |

## Production result

At application commit `ab79aeb`, **50 simultaneous clients received 600/600 live deliveries** over 12 rounds. Estimated p95 was **271.5 ms**, the estimated maximum was **296.5 ms** and the conservative maximum upper bound was **418 ms**. Across all stages and recovery, 902/902 ball frames arrived in order with no duplicates.

This is a measured window from one client machine. Earlier runs included a 4.3-second SQLite commit and an isolated slow socket. See [methodology, incidents and limits](docs/PERFORMANCE.md) before interpreting the result as a service guarantee.

## Architecture

React 19 and Lucide render the match centre. esbuild bundles the client. A single Node.js 24 process serves static files, HTTP JSON and WebSockets through `ws`. Node’s built-in `node:sqlite` adapter owns the persistent database. Optional integrations use a chat-completions endpoint, `web-push`, a service worker and browser speech recognition.

```mermaid
flowchart LR
  Fan[React browser] -->|HTTP JSON| Node[Node HTTP server]
  Fan <-->|WebSocket| WS[Per-client queues]
  Node --> Service[Match service]
  Timer[Deadline scheduler] --> Service
  Service -->|Atomic writes| DB[(SQLite WAL)]
  DB -->|Committed history| Service
  Service -->|After commit| WS
  Service -->|Deferred commentary and recaps| AI[Budgeted AI service]
  AI --> Model[Groq or local Ollama]
  AI -->|Validated results| DB
  Node -->|Wicket alerts| Push[Web Push]
  Fan <--> Cache[Service worker and local score snapshot]
```

### Database

[Schema](schema.sql) · [AI tables](ai.sql) · [SQLite adapter](sqlite.mjs)

| Tables | Purpose |
|---|---|
| `timeline`, `deliveries` | Simulation origin and seed, global sequence, scheduled time, game, serialized ball and optional late commentary. |
| `fans`, `sessions` | Unique email, password salt and hash, role, session digest and expiry. |
| `picks`, `chat` | One pick per user/game/innings/over and timestamped chat indexed by user and time. |
| `reports` | One stored recap per game and innings, including its source. |
| `ai_attempts`, `ai_backoff`, `ai_templates` | Rolling quota reservations, provider cooldown and reusable validated templates. |
| `settings`, `subscriptions` | Database epoch, VAPID configuration and browser push subscriptions initialized by the server. |

Persistent databases require WAL. `SQLITE_SYNCHRONOUS=FULL` is the default. Explicit `NORMAL` reduces per-commit synchronization, but a host crash or power loss can lose recent acknowledged writes. Both preserve atomic transactions and rollback. OFF and unrecognized values are rejected. The server reads this setting at startup and logs the effective modes.

### Delivery, replay and scoring

```mermaid
sequenceDiagram
  participant C as Reconnecting fan
  participant S as Node server
  participant D as SQLite
  C->>S: Sync saved cursor and epoch
  S->>D: Read snapshot or reset stale cursor
  S-->>C: Balls, chat, reports and current tip
  C->>S: Open WebSocket since last applied sequence
  S->>D: Capture committed upper bound
  Note over S: Queue new live events during replay
  D-->>S: Ordered pages through upper bound
  S-->>C: Replay missing balls in order
  S-->>C: Drain queued events and continue live
```

- A delivery is scheduled every 2.9 seconds. The simulator derives a roll from the stored seed and sequence. The sequence continues across games. The server commits the delivery and any settlement before broadcasting.
- A legal ball advances the over. Wides and no-balls add an extra without advancing the legal count. Six legal balls complete an over. A no-ball grants a free hit, which survives a wide. Run rate is `6 × runs / legal balls`, with zero before the first legal ball.
- Australia bats first. An innings ends at 120 legal balls, ten wickets or a successful chase. The model covers nine outcomes: dot, one, two, three, four, six, wicket, wide and no-ball.
- Fans choose `0-5`, `6-10` or `11+` for the next eligible over. Its first delivery locks it, including an extra. An exact bucket earns **10**, an adjacent bucket **3**, otherwise **0**. The leaderboard aggregates settled picks across demo games, ranking by points, hits, fewer attempts and name.

## AI behavior and limits

Ask Pulse reads stored deliveries for the current game. Try “Abhi score kya hai?” or “How many sixes?” Supported facts are calculated in code. For ambiguous supported questions the model can select an allowed intent. Unsupported questions such as tomorrow’s weather receive a refusal.

Commentary never waits for a model response on the broadcast path. A background warm-up reuses valid outcome-neutral templates or requests a shared set for missing outcomes. The grammar allows only batter, bowler and outcome placeholders in approved phrases. The simulator supplies the facts.

| Source | Meaning |
|---|---|
| `local_fallback` | Deterministic text when suitable AI output is unavailable. |
| `cached_ai_template` | Validated reusable AI wording filled with match facts. A cache hit consumes no new inference. |
| `live_ai` | Validated delivery-specific model output. It can arrive after the ball. |

The default rolling 24-hour budget is 85 attempts, with default ceilings of 30 for questions, 25 for moderation, 12 for summaries and 18 for commentary. Shared limits also apply per minute, by estimated tokens and by concurrent requests. Failed calls consume reservations. Backoff and usage persist across restarts. `fresh` mode still obeys these ceilings. A new inference for every ball is not guaranteed.

Chat applies local English, Hindi and Hinglish checks and can request a model verdict. Rejected messages return HTTP 422. When the provider is unavailable, local rules still run and can miss abusive content. Configured innings recaps select three verified highlights with a local fallback for invalid model output.

## Run locally

Install Git and Node.js **24** with npm. The package declares Node `>=22.14`. Run from the repository root, using a fresh checkout or an existing copy. The core demo needs no model key or separate database server.

### Windows PowerShell

```powershell
git clone https://github.com/shubhamRAJ0808/CricPulse.git
Set-Location CricPulse
git switch feature/round2-improvements
npm.cmd ci
if (!(Test-Path .env)) { Copy-Item env.example .env }
npm.cmd run build
npm.cmd start
```

### Linux

```bash
git clone https://github.com/shubhamRAJ0808/CricPulse.git
cd CricPulse
git switch feature/round2-improvements
npm ci
test -f .env || cp env.example .env
npm run build
npm start
```

Open `http://localhost:3000`. Keep the server running. Rebuild after changing UI code. The branch name above identifies the reviewed Round 2 version before integration into main.

### Environment

Use [env.example](env.example) as the template. Keep credentials in the ignored local `.env` or the deployment secret store. Never put keys in browser code, screenshots or Git.

| Setting | Default or purpose |
|---|---|
| `PORT`, `DB_FILE` | `3000` and `cricpulse.sqlite` for local Node. Use a writable persistent path. |
| `SQLITE_SYNCHRONOUS` | `FULL` or explicitly `NORMAL`. Restart after changing it. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Leave both unset for fan-only use. Reserve an unused email and a strong unique password before administrator login. |
| `TRUSTED_PROXY_IPS` | Comma-separated trusted proxy addresses only. The proxy must overwrite client-supplied forwarding headers. |
| `LLM_API_KEY`, `LLM_URL`, `LLM_MODEL` | Optional hosted chat-completions credentials, endpoint and model. Leave the key blank to avoid hosted calls. |
| `LLM_LOCAL` | For a local model set `1` and explicitly set a local endpoint and model, or use the Ollama Compose setup. |
| `LLM_COMMENTARY_MODE` | `templates` by default or `fresh` for delivery-specific attempts. |
| `LLM_DAILY_LIMIT`, `LLM_REQUESTS_PER_MINUTE`, `LLM_TOKENS_PER_MINUTE` | Defaults of 85, 5 and 8000. |
| `LLM_CONCURRENCY`, `LLM_TIMEOUT_MS` | Defaults of 2 in flight and 8000 ms. Feature ceilings are listed in `env.example`. |
| `PUSH_CONTACT` | Set a valid contact URI for Web Push. |

### Docker and Railway

For a standalone container with persistent match data and model access disabled, run these commands from the repository root.

```bash
docker build -t cricpulse .
docker run --rm -p 3000:3000 -v cricpulse-data:/data cricpulse
```

[Default Compose](compose.yaml) runs the match service and Ollama. `docker compose up --build` downloads the configured model on first use. [Hosted Compose](compose.groq.yaml) is a separate option requiring a runtime key and provider access. The supplied Compose files pass selected variables only. To override SQLite mode in a container, explicitly pass the setting to the match service.

For Railway, connect the intended Git branch to a single Dockerfile service, mount a persistent volume at `/data` and use `DB_FILE=/data/cricpulse.sqlite`. Allow the injected `PORT`. Verify write permissions for the runtime user on the volume. Serve the app at the domain root over HTTPS with WebSocket upgrades on `/ws` and health checks on `/api/health`. Verify startup modes, persistence after restart and the live client before inviting users. Keep one replica until match ownership and shared storage are redesigned.

## HTTP and WebSocket contracts

JSON examples below are illustrative. Use `Content-Type: application/json` for POST and `Authorization: Bearer <session-token>` for protected routes. Match routes in the second table use the prefix `/api/matches/demo`. Times are Unix milliseconds.

| Route | Access and response |
|---|---|
| `GET /api/health` | Public. Returns `{"status":"ok"}`. |
| `GET /api/clock` | Public. Returns `{seq, now}` without advancing play. |
| `POST /api/auth/signup` | Name, email and password. Returns token and fan identity. |
| `POST /api/auth/login` | Email and password. Same response shape as signup. |
| `POST /api/auth/logout` | Revokes the supplied session. Returns `{"ok":true}`. |
| `GET /api/me` | Bearer. Returns `{user}`. |
| `GET /api/matches` | Public. Returns `{matches}` with the demo scoreboard and sequence. |
| `GET /api/push`, `POST /api/push` | Get the public VAPID key or submit a browser subscription with endpoint and keys. |

| Match route | Contract |
|---|---|
| `GET /balls?since=120` | `{balls}` in ascending order, excluding the cursor. |
| `GET /sync?since=120&cursor=124&chat=8&epoch=…` | `{balls,chat,reports,reset,epoch,seq,now,model}`. A reset replaces stale state. |
| `GET /chat?since=8` | `{messages}`, up to 80 recent messages after the chat ID. |
| `POST /chat` | Bearer. `{"text":"Great shot!"}` returns `{message}`. Limit 280 characters. |
| `GET /picks` | Bearer. Returns the caller’s recent `{picks}`. |
| `POST /predictions` | Bearer. Returns `{prediction}` for an eligible over. |
| `GET /leaderboard` | Public. Returns `{leaderboard}` with up to 100 ranked users. |
| `POST /ask` | Public, rate limited. Question up to 240 characters. Returns answer and match context. |
| `POST /simulate` | Administrator bearer only. `{}` advances play and returns `{ball}`. |

**Signup** · `POST /api/auth/signup`

```json
{"name":"Asha","email":"asha@example.test","password":"<your-local-password>"}
```

```json
{"token":"<session-token>","user":{"id":"<user-id>","email":"asha@example.test","name":"Asha","role":"fan"}}
```

**Prediction** · `POST /api/matches/demo/predictions` when game 1, innings 1, over 8 is open

```json
{"game":1,"innings":1,"over":8,"bucket":"6-10"}
```

```json
{"prediction":{"game":1,"innings":1,"over":8,"bucket":"6-10"}}
```

**Unsupported question** · `POST /api/matches/demo/ask`

```json
{"question":"What is tomorrow's weather?"}
```

```json
{"answer":"I can’t verify that from this match. Try asking for the top scorer, wickets, or the last over.","seq":42,"overs":"7.0","innings":1}
```

Common outcomes include 400 for invalid input, 401 for missing authentication, 403 for forbidden access, 404 for unknown routes, 409 for duplicates or locked picks, 413 for oversized requests, 422 for moderation and 429 for rate limits. For example, a rejected message returns `{"error":"Keep it friendly. Please rephrase that message."}`.

Connect to `/ws?matchId=demo&since=120&chat=8` using `ws` locally or `wss` over HTTPS. Omitting `since` starts at the current tip. Ball frames include `type`, `seq`, `at`, `ballNumber` and the nested `ball`. Live frames add `timing` including SQLite phase durations. Historical replay retains the original schedule without live timing. Other events include `chat`, `leaderboard`, `commentary` and `report`. Text `ping` receives a JSON `pong` event.

## Tests

Run from the project root. The commands below use local fixtures or temporary databases.

```bash
npm test
npm run build
npm run load
node tests/browser.mjs
node tests/perf-local.mjs
node tests/verify-stream.mjs
node tests/sqlite-bench.mjs
git diff --check
```

The browser suite uses headless Chrome. Set `CHROME_PATH` to the installed executable if the Windows default does not apply. The disk harness uses eight rounds at 50 and 100 clients with simulated provider latency. The SQLite benchmark compares FULL and NORMAL with and without extra passive checkpoints. The stream verifier defaults to loopback. Only target an external service with permission.

## Accessibility, extras and limits

- Dialogs retain keyboard focus and restore the opener on Escape. Score, chat and Ask Pulse updates use live regions. Tests exercised 320, 375, 390, 425 and 1280 px widths, selected contrast pairs and reduced motion. Real assistive-technology testing remains necessary.
- The PWA can reopen a previously cached scorecard offline. Voice questions require browser speech recognition and microphone permission. Wicket notifications depend on HTTPS, browser permission and push delivery. Voice and push tests use simulated integrations.
- The single-process demo has no Redis coordination. Synchronous disk stalls, slow sockets and fan-out costs can raise tail latency. See the [scaling plan](docs/WALKTHROUGH.md) for the proposed shared persistence and event distribution design.

## Credits

**Author: Shubham Raj.** The stadium is generated artwork. The flags use [flag-icons](public/flags-LICENSE.txt) and the app self-hosts [Inter](public/Inter-LICENSE.txt). Player names appear only in the fictional simulation.

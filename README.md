# CricPulse

**AccioJob India AI Open · Round 2 · Krikbuzz Live**
Built by **Shubham Raj**

**Production URL** · [https://cricpulse-production-b0e0cde8.up.railway.app](https://cricpulse-production-b0e0cde8.up.railway.app)

[Architecture and data model](ARCHITECTURE.md) · [Production verification](docs/PERFORMANCE.md) · [Code walkthrough](docs/WALKTHROUGH.md)

CricPulse simulates an India–Australia T20 at the MCG. Everyone follows the same match, even if they join midway through an innings. Fans can replay a wicket, predict the next over, discuss a delivery and ask questions about the scorecard. The simulation runs without a cricket data feed. Predictions award points only.

**Try it in two browser windows.** Compare the latest delivery, open Scorecard and ask “Who is the top scorer?” Sign up to make a prediction or chat. Disconnect one window for a few balls, then reconnect and inspect the catch-up. The match continues while you explore past deliveries.

## Judge access and test login

No account is needed for the scoreboard, replay, leaderboard or Ask Pulse. There is no shared test password. The deployed site and each local database have separate accounts.

1. Open the production URL above or start the local app below. Choose **Sign in → New to CricPulse? Create account**.
2. Enter a display name (1–40 characters), a unique test email such as `judge-<unique-id>@example.test` with your own suffix, and a new demo-only password (6–200 characters). Choose **Create account**. Signup signs you in as a fan.
3. Open **Your account → Sign out**, then **Sign in** with that email and password on the same site. Try a prediction and check the leaderboard when its over finishes. Chat messages and display names are public. Keep personal details out of chat and questions.
4. For administrator testing, use the isolated local procedure below. Fan signup cannot assign an administrator role.

## Feature status for M1–M7

| Requirement | Status | What to try | Implementation |
|---|---|---|---|
| M1 · Identity | Implemented | Create a fan account, sign in, sign out. Only a configured administrator can advance play manually. | [Authentication and routes](game/service.mjs) |
| M2 · Cricket | Implemented | Follow scores, legal overs, extras, wickets, run rates and the chase. | [Cricket engine](game/cricket.mjs) |
| M3 · Delivery | Implemented | Watch the shared live feed and reconnect using a sequence cursor. | [WebSocket server](server.mjs) and [client recovery](app/live.js) |
| M4 · Predictions | Implemented | Choose the next over’s runs bucket and follow settled points on the leaderboard. | [Prediction UI](app/Play.jsx) and [atomic settlement](game/service.mjs) |
| M5 · Fan chat | Implemented, model optional | Send a message. The server moderates submissions and caps each fan at five accepted messages per rolling ten seconds. | [Moderation](game/analyst.mjs) and [chat routes](game/service.mjs) |
| M6 · AI | Implemented, model optional | Compare commentary sources and ask English or Hinglish questions grounded in the current game. | [Commentary](game/commentary.mjs), [Ask Pulse](game/analyst.mjs) and [budgets](game/ai.mjs) |
| M7 · Access | Implemented | Navigate by keyboard, close Ask Pulse with Escape and use the mobile controls. | [Dialogs](app/page.jsx), [match views](app/Match.jsx) and [styles](app/globals.css) |

## Bonus feature status

| Feature | Status and how to check |
|---|---|
| Delivery replay and catch-up | Implemented. Use Replay, then disconnect for several deliveries and look for the catch-up summary. |
| Offline scorecard | Implemented for a previously cached game. Load once online on localhost or HTTPS before going offline. |
| Voice questions | Browser-dependent. Allow microphone access in Ask Pulse. Speech recognition may send audio to a browser service. |
| Wicket notifications | Implemented with permission and browser support. Web Push also requires a reachable push service. Real-device delivery is unverified. |
| Innings highlights and Hinglish questions | Implemented. Inspect Analysis and try “Abhi score kya hai?” AI selection depends on configuration and quota. |
| Horizontal scaling | Design only. The current service runs on one Node process. |

## Production result

At application commit `ab79aeb`, **50 simultaneous clients received 600/600 live deliveries** over 12 rounds. Estimated p95 was **271.5 ms**, the estimated maximum was **296.5 ms** and the conservative maximum upper bound was **418 ms**. Across all stages and recovery, 902/902 ball frames arrived in order with no duplicates.

This is a measured window from one client machine. Earlier runs included a 4.3-second SQLite commit and an isolated slow socket. See [methodology, incidents and limits](docs/PERFORMANCE.md) before interpreting the result as a service guarantee.

## Architecture

[ARCHITECTURE.md](ARCHITECTURE.md) covers the system and database diagrams, delivery and WebSocket lifecycles, recovery, prediction settlement, security, SQLite durability and the proposed scaling plan. The current implementation uses React, Node.js, WebSockets and SQLite WAL.

## AI usage log

| Tool | Where it was used | Scope |
|---|---|---|
| ChatGPT | Development assistance | Used for development assistance. The repository has no task-level record of its contributions. |
| Codex | Development assistance | Reviewed the implementation and Git history, prepared the submission documentation and checked local setup, tests and API behavior. |
| Groq | Optional server-side runtime integration | [Model client](game/ai.mjs) supports commentary templates, delivery-specific wording, ambiguous question classification, chat moderation and innings highlights. The default hosted model is `openai/gpt-oss-20b`. |

These entries describe the available evidence. The local checks used offline and mocked provider paths. They do not verify current production credentials, live provider traffic or a particular number of Groq calls. Depending on the feature, a configured provider may receive the chat text, question and candidate labels, delivery facts or candidate highlight sentences.

## AI behavior and limits

Ask Pulse reads stored deliveries for the current game. Try “Abhi score kya hai?” or “How many sixes?” Supported facts are calculated in code. For ambiguous supported questions the model can select an allowed intent. Unsupported questions such as tomorrow’s weather receive a refusal.

Commentary never waits for a model response on the broadcast path. A background warm-up reuses valid outcome-neutral templates or requests a shared set for missing outcomes. The grammar allows only batter, bowler and outcome placeholders in approved phrases. The simulator supplies the facts.

| Source | Meaning |
|---|---|
| `local_fallback` | Deterministic text when suitable AI output is unavailable. |
| `cached_ai_template` | Validated reusable AI wording filled with match facts. Rendering a cached line needs no inference. A separate background request can still run. |
| `live_ai` | Validated delivery-specific model output. It can arrive after the ball. |

The default rolling 24-hour budget is 85 attempts, with default ceilings of 30 for questions, 25 for moderation, 12 for summaries and 18 for commentary. Shared limits also apply per minute, by estimated tokens and by concurrent requests. Failed calls consume reservations. Backoff and usage persist across restarts. `fresh` mode still obeys these ceilings. These limits can prevent a fresh inference on any given ball.

Inspect `commentarySource` in `GET /api/matches/demo/balls?since=0` on a fresh local database. Both cached and fresh model lines can have `generated: true`. Even after a key is removed, the SQLite cache can supply prior templates. Coverage across nine outcomes can come from a single shared set, so phrases may repeat. On a new database with no provider, commentary is local. The model flag only indicates configuration.

Chat applies local English, Hindi and Hinglish checks and can request a model verdict. Rejected messages return HTTP 422. When the provider is unavailable, local rules still run and can miss abusive content. Configured innings recaps select three verified highlights with a local fallback for invalid model output.

## Project setup

Install Git and Node.js **24** with npm. The package declares Node `>=22.14`. Run from the repository root, using a fresh checkout or an existing copy. The core demo needs no model key or separate database server. The first install needs network access or a populated npm cache. If already on the latest `main`, start at the install step. Cloning a private repository requires GitHub access.

### Windows PowerShell

```powershell
git clone https://github.com/shubhamRAJ0808/CricPulse.git
Set-Location CricPulse
git switch main
npm.cmd ci
if (!(Test-Path .env)) { Copy-Item .env.example .env }
npm.cmd run build
npm.cmd start
```

### Linux

```bash
git clone https://github.com/shubhamRAJ0808/CricPulse.git
cd CricPulse
git switch main
npm ci
test -f .env || cp .env.example .env
npm run build
npm start
```

Open `http://localhost:3000`. Keep the server running. Rebuild after changing UI code. Stop with Ctrl+C. To check startup, open `http://localhost:3000/api/health` and expect `{"status":"ok"}`. If port 3000 is busy, set `PORT` in `.env` and restart. The default server binds all interfaces. Use a trusted network for a local demo.

### Environment configuration

Use [.env.example](.env.example) as the template. Keep credentials in the ignored local `.env` or the deployment secret store. Never put keys in browser code, screenshots or Git.

| Setting | Default or purpose |
|---|---|
| `PORT`, `DB_FILE` | `3000` and `cricpulse.sqlite` for local Node. Use a writable persistent path. |
| `SQLITE_SYNCHRONOUS` | `FULL` or explicitly `NORMAL`. Restart after changing it. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Leave both unset for fan-only use. Reserve an unused email and a strong unique password before administrator login. |
| `TRUSTED_PROXY_IPS` | Comma-separated trusted proxy addresses only. The proxy must overwrite client-supplied forwarding headers. |
| `LLM_API_KEY`, `LLM_URL`, `LLM_MODEL` | Optional hosted chat-completions credentials, endpoint and model. Leave the key blank to avoid hosted calls. |
| `LLM_LOCAL` | Set `1` for a local model. Replace the hosted URL and model with local values or clear both for Ollama defaults. |
| `LLM_COMMENTARY_MODE` | `templates` by default or `fresh` for delivery-specific attempts. |
| `LLM_DAILY_LIMIT`, `LLM_REQUESTS_PER_MINUTE`, `LLM_TOKENS_PER_MINUTE` | Defaults of 85, 5 and 8000. |
| `LLM_CONCURRENCY`, `LLM_TIMEOUT_MS` | Defaults of 2 in flight and 8000 ms. Feature ceilings are listed in [.env.example](.env.example). |
| `PUSH_CONTACT` | Set a valid contact URI for Web Push. |

### Safe local administrator testing

For an automated check, run `node --test tests/deployment.test.mjs`. It creates temporary accounts and checks denied access, admin login, simulation and session revocation.

For a manual check, stop the normal server. Use a fresh checkout with the example settings and no inherited admin variables. In the ignored local `.env`, set `ADMIN_EMAIL` to an unused address ending in `@example.test` and `ADMIN_PASSWORD` to a long, randomly generated, one-time password. Leave `LLM_API_KEY` and `LLM_LOCAL` blank. Run this single command from the root on Node 24 to bind only to loopback and discard the database at shutdown.

```bash
node --env-file=.env --input-type=module -e "import { start } from './server.mjs'; await start({host:'127.0.0.1',port:3001,file:':memory:',env:{LLM_API_KEY:'',LLM_LOCAL:''}})"
```

Open `http://127.0.0.1:3001` in a private window, choose **Sign in** directly and use the two values you just set. Under **Your account**, choose **Simulate next ball**. Sign out, stop with Ctrl+C, close the private window and clear both admin values before normal startup. Never use deployment credentials, share the file or test admin actions on the public match.

### Docker and Railway

For a standalone container with persistent match data and model access disabled, run these commands from the repository root.

```bash
docker build -t cricpulse .
docker run --rm -p 3000:3000 -v cricpulse-data:/data cricpulse
```

[Default Compose](compose.yaml) runs the match service and Ollama. `docker compose up --build` downloads the configured model on first use. [Hosted Compose](compose.groq.yaml) is a separate option requiring a runtime key and provider access. The supplied Compose files pass selected variables only. To override SQLite mode in a container, explicitly pass the setting to the match service.

For Railway, connect the intended Git branch to a single Dockerfile service, mount a persistent volume at `/data` and use `DB_FILE=/data/cricpulse.sqlite`. Allow the injected `PORT`. Verify write permissions for the runtime user on the volume. Serve the app at the domain root over HTTPS with WebSocket upgrades on `/ws` and health checks on `/api/health`. Verify startup modes, persistence after restart and the live client before inviting users. Keep one replica until match ownership and shared storage are redesigned.

## HTTP and WebSocket contracts

The table describes the implementation on `main`. Use `demo` for `:id`. Send JSON with `Content-Type: application/json` and use `Authorization: Bearer <session-token>` for signed-in routes. GET requests have no body. Times are Unix milliseconds. All successful HTTP calls below return **200**, including signup and prediction creation.

| Method and path | Access and request | Successful JSON | Specific errors |
|---|---|---|---|
| `GET /api/health` | Public | `{"status":"ok"}` | — |
| `POST /api/auth/signup` | Public, `{name,email,password}` | `{token,user}` as fan | 400 invalid fields, 403 reserved admin, 409 duplicate email, 429 throttled |
| `POST /api/auth/login` | Public, `{email,password}` | `{token,user}` | 400 malformed fields, 401 incorrect credentials, 403 reserved admin password mismatch, 429 throttled |
| `GET /api/matches` | Public | `{matches:[{id,name,teams,status,seq,scoreboard,score,wickets,overs,runRate}]}` | — |
| `GET /api/matches/:id/balls?since=<seq>` | Public, exclusive integer cursor | `{balls:[Ball]}` ascending through the captured tip | Invalid or absent cursor becomes 0. A future cursor returns an empty array. |
| `POST /api/matches/:id/predictions` | Bearer, `{innings,over,bucket}`, optional `game` | `{prediction:{game,innings,over,bucket}}` | 400 invalid bucket, 401 unauthenticated, 409 wrong target, duplicate or moved tip |
| `GET /api/matches/:id/leaderboard` | Public | `{leaderboard:[{id,name,points,played,hits}]}` up to 100 settled participants | — |
| `POST /api/matches/:id/chat` | Bearer, `{text}` with 1–280 trimmed characters | `{message:{id,name,uid,text,at}}` | 400 invalid text, 401 unauthenticated, 422 moderation, 429 throttled |
| `POST /api/matches/:id/ask` | Public, `{question}` nonblank, up to 240 characters | `{answer,seq,overs,innings}` including refusals | 400 invalid question, 429 throttled |
| `POST /api/matches/:id/simulate` | Admin bearer, `{}` | `{ball:Ball}` after forced tick | 401 unauthenticated, 403 fan |

`user` contains `id,email,name,role`. Email is trimmed, lowercased and shorter than 255 characters. The API also enforces the display name and password limits described under test login. Prediction innings and over are one-based numbers. Supply the current target game to guard against stale picks. Buckets are the strings `0-5`, `6-10` and `11+`. Exact, adjacent and opposite buckets earn 10, 3 and 0 points respectively.

`scoreboard`, history entries, simulation results and nested WebSocket deliveries share this **Ball** structure. The engine sets `target` to null in the first innings. `generated` is optional.

```text
{seq, game, matchId, innings, over, ball, label, at, legal, legalBalls, overs,
 runs, extra, wicket, score, wickets, runRate, target, bat, bow, pair, freeHit,
 value, ended, endOver, overRuns, commentarySource, commentary, generated?}
```

**Shared errors.** Unknown match IDs return 404. Normal API errors use `{"error":"…"}`. Malformed JSON returns 400. POST text over 4,096 characters returns 413 with JSON. Above 8,192 request bytes the HTTP reader returns an empty 413. Unexpected service failures can return 500.

**Rolling limits.** Per minute the service allows 10 signups per peer, 60 logins per peer with 8 per peer/email, 20 questions per user or anonymous peer, and 40 chat attempts per user. Chat also limits accepted and in-flight messages to five per user in ten seconds.

**Other routes.** `GET /api/clock` returns `{seq,now}`. `GET /api/me` requires a bearer and returns `{user}`. `POST /api/auth/logout` revokes the supplied session and returns `{ok:true}`. `GET /api/push` returns `{publicKey}` and POST accepts a supported subscription with endpoint and keys.

Under `/api/matches/demo`, `GET /sync?since=120&cursor=124&chat=8&epoch=…` returns `{balls,chat,reports,reset,epoch,seq,now,model}`. `GET /chat?since=8` returns up to 80 recent entries in `{messages}`. Authenticated `GET /picks` returns up to 120 personal entries in `{picks}`.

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

A blocked message returns HTTP 422 with `{"error":"Keep it friendly. Please rephrase that message."}`.

**WebSocket** · `WS /ws?matchId=<id>&since=<seq>`

Connect publicly to `/ws?matchId=demo&since=120` using `ws` locally or `wss` over HTTPS. A valid upgrade returns HTTP 101. A wrong path or missing or unknown match ID closes the connection before upgrade. Omit `since` to start at the current tip. Invalid cursors become zero and future cursors clamp to the tip. Optionally append `&chat=8` to resume after a chat ID.

The server replays missing deliveries as JSON text in sequence order before switching to live traffic. Each `type: "ball"` frame copies the delivery fields to the top level, moves the numeric ball index to `ballNumber` and includes the full delivery as `ball`. Live frames add `timing` including SQLite phase durations. Historical replay retains the original schedule without live timing. Other frames carry `{type:"chat",message}`, `{type:"leaderboard",leaderboard}`, `{type:"commentary",seq,text,commentarySource}` or `{type:"report",report}`. Text `ping` receives a JSON `pong` event.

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

## Accessibility and verification limits

- Dialogs retain keyboard focus and restore the opener on Escape. Score, chat and Ask Pulse updates use live regions. Tests exercised 320, 375, 390, 425 and 1280 px widths, selected contrast pairs and reduced motion. Real assistive-technology testing remains necessary.
- The PWA can reopen a previously cached scorecard offline. Voice questions require browser speech recognition and microphone permission. Wicket notifications depend on HTTPS, browser permission and push delivery. Voice and push tests use simulated integrations.
- The single-process demo has no Redis coordination. Synchronous disk stalls, slow sockets and fan-out costs can raise tail latency. See the [scaling plan](ARCHITECTURE.md) for the proposed shared persistence and event distribution design.

## Credits

**Author: Shubham Raj.** The stadium is generated artwork. The flags use [flag-icons](public/flags-LICENSE.txt) and the app self-hosts [Inter](public/Inter-LICENSE.txt). Player names appear only in the fictional simulation.

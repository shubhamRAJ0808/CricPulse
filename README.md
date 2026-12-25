# CricPulse | India AI Open, Round 2
A mobile-first implementation of Krikbuzz Live. The demo simulates Australia batting first and India chasing at the MCG. It is fictional, uses no third-party live scores, and awards points only.

## SQLite durability

Disk databases require WAL. The server defaults to `SQLITE_SYNCHRONOUS=FULL`.
The only other accepted value is `NORMAL`. It reduces WAL syncs while preserving
transaction isolation and rollback. A host crash or power failure can lose recent
commits already acknowledged to clients, including deliveries, chat and picks.
Keep FULL unless this risk is explicitly accepted. Restart to apply a change.

Run `node tests/sqlite-bench.mjs` for isolated FULL and NORMAL disk trials
with default checkpoints and additional passive checkpoints every 100 inserts.
Run `node tests/perf-local.mjs` once per mode to include WebSocket clients.
Both use temporary databases. Local results cannot certify production latency.

## Commentary cache

Startup logs the effective journal mode, synchronization mode and validated outcome count.
A background job fills missing outcome slots from existing validated templates or requests
one reusable set through the normal commentary budget. Only placeholder-based templates
are shared. Simulation supplies every name and outcome. Empty caches, provider failures
and quota exhaustion retain local commentary until validation succeeds. Warm-up retries
once per minute while incomplete, subject to the existing hourly task deduplication,
cooldowns, concurrency and token limits. It never relabels previous fallback deliveries.

## Start the app

Use **Node.js 24** and internet access for the first dependency installation. This edition includes a compiled client in web/. Extract the whole project first. On Windows, double-click START-WINDOWS.bat. Alternatively, in a terminal in this folder run

    npm ci
    npm start

Open http://localhost:3000 in a browser. The terminal must stay open. Press Ctrl+C to stop. Run npm run build after changing the UI or shared cricket code. Do not open web/index.html directly. No separate database installation is needed. If port 3000 is busy, copy env.example to .env and change PORT.

1. Follow live play without an account. Select a ball or Replay to inspect earlier scores.
2. Choose Sign in, then Create account. Use demo-only credentials, not an existing password. Pick a range and lock the prediction. Wait for that over to finish and check Predictions and Leaderboard.
3. Join chat in another browser window. Try a polite message, then test rate limits. Chat is visible to every connected fan. No private messages.
4. In Ask Pulse, try "Who is the top scorer?", "Last over summary" or "Who will win?". The last question must be refused.
5. Disconnect for 15 seconds. Reconnect to see the missed deliveries, runs and wickets. On a supported browser, load once online over localhost or HTTPS before testing a fully offline reload.
6. Bell settings enable browser alerts. Use HTTPS and grant permission. Push delivery depends on the device and push service. Chrome and Firefox are recommended. Voice questions require browser speech recognition and microphone access. The browser may send audio to its speech service.

## Configure AI before judging

The default app runs immediately with deterministic commentary, a rule-based moderation filter and scorecard Q&A. **This fallback alone does not satisfy the hackathon LLM requirement.** Choose one model setup before submitting.

### Hosted provider
Use a server secret manager or copy env.example to .env and set `LLM_API_KEY`, `LLM_URL` and `LLM_MODEL`. The Groq defaults are `https://api.groq.com/openai/v1/chat/completions` and `openai/gpt-oss-20b`. The key belongs only in LLM_API_KEY. The app does not search for credentials or load .env.groq-test automatically. To explicitly opt into a running test with that file, use `node --env-file=.env.groq-test server.mjs`. This starts background AI work and spends quota. Keep test and production secrets outside version control and Docker build contexts.

The hosted provider receives selected chat messages, unmatched questions, commentary inputs and summary facts. Avoid personal information. Common English and Romanized Hinglish questions use scorecard rules first. Try "Head ne kitne runs banaye?" or "Pichle over mein kya hua?". A model can classify other supported phrasings. Only server code calculates answers from the current match in SQLite. Unverified questions are refused. Local abuse checks run before optional moderation. If the provider fails or runs out of quota, only local checks apply.

For completed live innings, the model selects and orders one verified sentence each about batting, bowling and the highest-scoring over. Only exact matches are accepted. The server stores the three lines and their source and sends a report event for the corresponding game and innings. Invalid responses use scorecard highlights.

### Quota and persistence

Keep DB_FILE on persistent storage. All features and providers using this SQLite file share a **hard ceiling of 85 attempts per rolling 24 hours**. By default, Ask Pulse gets 30, moderation 25, innings summaries 12 and commentary 18. The first three ceilings scale down proportionally with LLM_DAILY_LIMIT and can be lowered separately. Commentary is limited to the remainder and its own configured ceiling. Separate databases and calls outside the app are outside this budget.

The defaults in env.example allow five attempts per rolling minute, 8,000 estimated tokens per minute, two concurrent calls and an eight-second timeout. The estimate charges request bytes plus output and framing allowances. The server reserves attempts before sending, including failures and timeouts. Concurrent duplicates share a request. No automatic retry loop runs. Rate-limit exhaustion and Retry-After pause requests across restarts. Inspect usage without viewing prompts or credentials with this SQLite query.

    SELECT feature, count(*) AS attempts FROM ai_attempts
    WHERE at > (unixepoch('now') - 86400) * 1000 GROUP BY feature;

### Commentary modes and judging

Each live ball immediately gets a local line or a previously validated template. Historical bootstrap and multi-ball catch-up skip generation. In default `LLM_COMMENTARY_MODE=templates`, the server asks for up to four variants per outcome when fewer than three are available, at most once per outcome per hour. Only provider responses matching a strict grammar enter ai_templates. The server substitutes the real batter, bowler and result. Templates remain usable after restart.

With `LLM_COMMENTARY_MODE=fresh`, each new live ball is eligible for a separate request. A valid, distinct response can replace the initial line asynchronously. The same quotas, validation and timeouts apply. **A requirement for a fresh LLM completion on every ball remains unmet in continuous play.** At one delivery every 2.9 seconds, a full day would need roughly 30,000 commentary calls. A larger provider plan alone does not remove the application ceiling.

### Local model via Docker Compose
If Docker with Compose is installed, stop any local copy using port 3000 and run

    docker compose up --build

The first launch pulls an Ollama model. Allow memory, disk, network and time for the model. The app uses a separate named data volume. To stop, run docker compose down. A slow or unavailable model falls back to local answers. The Compose configuration is supplied for convenience and needs validation on a Docker-capable machine.

### Verify the connection
Inspect `commentarySource` on balls from `/api/matches/demo/balls?since=0` and late WebSocket commentary events. `local_fallback` is deterministic, `cached_ai_template` uses a reusable provider template, and `live_ai` is a validated delivery-specific completion. The legacy generated flag covers both AI sources. A cache hit does not prove a new request. Run `npm test` for offline provider simulations.

## Administrator and persistence

Set ADMIN_EMAIL and a long unique ADMIN_PASSWORD in server environment variables before the first login. Use an email no fan has registered. Sign in directly, then open Your account to simulate an extra delivery. User-supplied role values cannot create an administrator. There are no default administrator credentials. Sign out to revoke the current session. Tokens expire after seven days. Changing or removing either administrator credential revokes previous administrator sessions when the server restarts.

SQLite stores the match, chat, picks, accounts, VAPID keys and push endpoints. Keep DB_FILE on persistent storage. Set PUSH_CONTACT to a real mailto: address before production use. Never commit the database. For public production use add abuse monitoring, authentication throttling, session hardening and a retention policy. The demo retains all delivery records. Browser preferences, last known score and the session token live on the device.

## Hosted Groq behind a reverse proxy

Use the Dockerfile directly on managed hosts. For a reverse proxy on the same Docker host, compose.groq.yaml is a standalone alternative to the local Ollama stack. It publishes PORT on host loopback, mounts a named volume at /data, and requires LLM_API_KEY in the Compose environment. Supply secrets at runtime. Validate with docker compose -f compose.groq.yaml config --quiet to avoid printing expanded secret values. Keep the volume and Compose project name stable across restarts.

Serve the application at the site root. Terminate HTTPS at the proxy and forward /api/ and /ws including the query string. Enable HTTP/1.1 Upgrade and Connection headers for /ws, allow long-lived connections and disable response buffering for streaming API requests. Use /api/health for the health check.

By default, limits use the direct peer address. If a proxy fronts the app, set TRUSTED_PROXY_IPS to the exact comma-separated proxy IPs seen by Node, including any trusted intermediate proxies. Restrict origin access to those proxies and ensure each overwrites X-Forwarded-For or appends its direct peer. The server reads the chain from the right until the first untrusted address. Leaving the list empty behind a shared proxy groups anonymous users under the same request limits.

## Public deployment checklist

Use **one always-on Node.js 24 process** behind HTTPS that supports HTTP Upgrade at /ws. A static frontend host cannot run this backend. No public deployment is included in this ZIP.

- Push the extracted source to your own repository without secrets. Build with npm ci && npm run build, start with npm start. The server binds 0.0.0.0 and respects PORT.
- Or build the supplied Dockerfile. Mount persistent storage at /data with write permission for the node user. When running without Docker, set DB_FILE to a writable mounted path such as /data/cricpulse.sqlite.
- Set the model and administrator secrets. Do not set LLM_LOCAL when using a remote key. Test a real completion, a blocked chat message, and a refusal.
- Check that the public base URL opens in an incognito window without a platform login. Confirm GET /api/health returns {"status":"ok"} and the demo advances with no browser connected.
- Run the public load test below using your own deployment and synchronized clocks. Check missed-ball replay. Test on a phone. Keep the server awake throughout judging.
- Submit your public URL and repository through the competition portal yourself. A private preview link is unsuitable for automated testing.

## Delivery performance checks

Run `node tests/perf-local.mjs` for 50 and 100 loopback clients on a separate event loop from the server. Each run has four scheduled deliveries and an isolated, seeded SQLite file. The worker replaces provider traffic with a 3.3-second asynchronous mock so three deliveries overlap AI work. It measures every message from the original scheduled time through receipt before JSON parsing, checks identical frames and sequence continuity, and fails on any latency of 1000 ms or more.

Run `node tests/verify-stream.mjs` for a local rehearsal. Only after the instrumented version has been deployed and remote testing authorized, run `node tests/verify-stream.mjs https://YOUR-HOST`. This retains clients through stages of 5, 10, 25 and 50. Each stage observes at least four rounds. It uses read-only /api/health, /api/clock and /ws, without asking for chat history or issuing AI requests. Server simulation proceeds normally. A failed or uncertain stage stops further increases. A nonzero exit means the full test did not pass.

The source of truth for latency is the original ball.at. Live frames add timing.tickStartedAt, generatedAt, batchStartedAt, committedAt and broadcastAt in Unix milliseconds. The last is sampled before serialization and socket enqueue. Replay keeps the original schedule and omits live timing. The probe includes all received delivery latencies, including cursor catch-up during joins. It reports server work per unique delivery and post-broadcast elapsed time per receipt. Post-broadcast delay includes serialization, socket queues, the proxy, transport and client scheduling. It cannot isolate pure network transit or browser paint.

GET /api/clock returns the committed sequence and server wall clock without advancing play. The probe intersects server-minus-client offset intervals from request start and response end, allowing two milliseconds for clock resolution. Its midpoint yields latency estimates. A pass requires a stable clock, complete timing, consistent payloads, continuous sequences and an upper latency bound strictly below 1000 ms. Results assume stable clocks and a single server instance. If the bounds straddle the target, repeat from a better synchronized or lower-RTT client before claiming success. Keep the complete output of every run.

## Tests

    npm test
    npm run load
    npm run load -- https://your-own-deployment.example

npm test uses fresh temporary data. The local load test launches an isolated server on a random port, connects 50 native WebSocket clients, measures four deliveries for each client, then asks a reconnecting client to replay the last four before the next live ball. Measurements use wall-clock time minus the scheduled delivery time. Host and client clock differences affect remote results.

Read WALKTHROUGH.md for the API, invariants and interview demo.

## Assets

The night stadium is generated artwork. The flags come from flag-icons. Inter is self-hosted. Their applicable notices are in public/. Player names appear only in fictional match data.

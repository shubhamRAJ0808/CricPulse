# CricPulse code walkthrough

[README and API](../README.md) · [Production measurements](PERFORMANCE.md)

Start with two local windows on the same match. Open the scorecard in one and the live commentary in the other. Compare the last sequence, ask for the top scorer, then disconnect one window for three balls. The most useful question during this demo is which state survives a disconnect, a process restart or a host failure.

## 1. Follow one ball from clock to browser

1. [server.mjs](../server.mjs) runs `schedule` and `poll` against the next delivery deadline. The short polling ceiling also lets it notice administrator advances and chat writes. No browser needs to be connected.
2. [game/service.mjs](../game/service.mjs) reads the latest persisted ball in `tick`. The timeline seed and sequence determine the roll passed into [simulate](../game/cricket.mjs). The scheduled time is stored as `at`. An administrator can explicitly force an advance. Long suspensions have bounded catch-up work.
3. [game/cricket.mjs](../game/cricket.mjs) calculates legal balls, strike, runs, wickets, free hits, totals, target and over completion. A wide advances `seq` without advancing the legal count. This is why the human-readable over label cannot identify a delivery.
4. [sqlite.mjs](../sqlite.mjs) begins an immediate transaction, runs the delivery and settlement statements and commits. An error rolls back an active transaction. The service records the successful transaction’s BEGIN, individual statement and COMMIT durations.
5. The server sends the committed sequence to connected fans. If more than one ball was written, it walks the missing range. `broadcastAt` is taken before serialization and enqueue. [app/live.js](../app/live.js) checks continuity and merges the resulting ball into the displayed and cached match.

**Show the evidence.** Compare [cricket tests](../tests/cricket.test.mjs), [transaction tests](../tests/sqlite.test.mjs) and [live timing tests](../tests/timing.test.mjs). A green socket indicator alone says nothing about delivery latency.

## 2. Recover a disconnected fan

Suppose the browser last applied sequence 120. Its saved state includes the score snapshot and a database epoch. Chat has an independent message cursor.

- `syncPath` requests a small overlap, here `since=116&cursor=120`, so late AI annotations can refresh existing balls. `merge` appends only sequences above the applied cursor.
- The `sync` route in [game/service.mjs](../game/service.mjs) compares the epoch and cursor with the database. On mismatch or an impossible future cursor, the response requests a reset. The browser invalidates the old socket before clearing stale score and chat state. A fresh snapshot begins at the current game.
- After HTTP synchronization the client opens a socket using its updated cursor. In [server.mjs](../server.mjs), `connect` captures the committed tip and marks the connection busy. If the cursor is 123 and the captured tip is 125, `pages` yields 124 and 125 in ascending order, using SQL pages of up to 128 rows.
- If 126 commits during replay, it waits in the socket queue. Historical chat follows replayed balls. `drain` then sends queued events. `deliver` skips a ball or chat ID already delivered and advances its cursor after the write callback.
- A live sequence gap causes another HTTP sync. A database replacement also changes the client revision, invalidating stale replay views. Chat recovery is limited to the latest 80 matching messages.

The socket write callback confirms local write progress. It does not confirm that the browser rendered the ball. See [large replay](../tests/replay.test.mjs), [reset recovery](../tests/reset.test.mjs) and [browser regressions](../tests/browser.mjs).

## 3. Authenticate a fan and authorize an administrator

In [game/service.mjs](../game/service.mjs), `auth` normalizes email, validates the request and assigns roles on the server. Passwords use a random salt and PBKDF2 with SHA-256 and 100,000 iterations. The server issues a random bearer token and persists its SHA-256 digest with a seven-day expiry. The browser sends the token in the Authorization header.

A request joins the unexpired session to its fan record. `POST /api/matches/demo/simulate` requires the stored administrator role. Fan-provided role fields cannot grant that permission. An administrator signs in using the reserved environment configuration. `reconcileAdmin` revokes obsolete admin sessions when configuration changes. Logout deletes the supplied session digest.

[game/limits.mjs](../game/limits.mjs) supplies process-local request limits. [server.mjs](../server.mjs) trusts forwarded addresses only from configured proxy peers. The browser stores session state locally, so deployed origins need HTTPS and protection against injected scripts.

**Test it locally.** Use [API tests](../tests/api.test.mjs) and [deployment tests](../tests/deployment.test.mjs) to compare anonymous, fan and administrator access without exposing credentials.

## 4. Prevent prediction races

[game/cricket.mjs](../game/cricket.mjs) defines `nextPick`, `group` and `points`. The server computes which over is open, including transitions to another innings or game. A wide or no-ball can start the over before the legal count changes.

Two independent races matter.

| Race | Defense |
|---|---|
| Two submissions for the same fan and over | The [picks primary key](../schema.sql) covers `uid, game, innings, over`. `INSERT OR IGNORE` lets one row win. |
| The first ball arrives between validation and insertion | The insert checks `MAX(seq)` against the snapshot used to compute the pick. A changed tip prevents insertion. |

A zero-row result returns HTTP 409. At an over or innings end, `tick` settles only rows whose points are still null. The delivery and settlement share a transaction. Exact picks earn 10, adjacent picks 3 and opposite outer buckets 0. An early innings finish can remove unreachable future picks.

`ranks` aggregates settled rows. [server.mjs](../server.mjs) broadcasts leaderboard updates and [app/Play.jsx](../app/Play.jsx) fetches standings on match-state transitions. [Contract tests](../tests/contracts.test.mjs) race submissions and check settlement following wides and no-balls.

## 5. Keep AI answers grounded

**Ask Pulse.** The question route loads current-game history ordered by sequence. [game/analyst.mjs](../game/analyst.mjs) resolves supported English and Hinglish intents and derives statistics from those balls. When classification is needed, the model may choose an allowed candidate. Application code renders the fact. A disallowed choice or unsupported question yields a refusal. The returned sequence, innings and overs identify the snapshot. A later delivery can legitimately change the answer.

**Commentary.** [game/commentary.mjs](../game/commentary.mjs) accepts a closed grammar with batter, bowler and outcome placeholders. Names and outcomes come from the simulator. `templateCoverage` filters invalid cache entries. `warmTemplates` shares reusable valid lines across missing outcome slots or requests a set through the budgeted model service. The server schedules warm-up after listening and retries incomplete coverage at one-minute intervals when a model is configured.

A cached template can be rendered immediately. Fresh model work runs after the commit path. `applyTemplates` groups template persistence and the optional delivery annotation in a savepoint. A later commentary event can update the browser. Local fallback remains labeled as local. Cold starts, quotas or invalid output can prevent AI coverage.

**Recaps and chat.** The model selects complete highlight sentences from three groups of match facts. Invalid selections fall back to local highlights. Moderation uses local rules and an optional BLOCK verdict. In-flight slots and a conditional insert enforce chat limits even while moderation is pending. Blocked messages return 422 before persistence.

Try “Abhi score kya hai?” and a weather question. Compare the former with Scorecard and check the latter is refused. See [analyst tests](../tests/analyst.test.mjs), [provider fixtures](../tests/phase2.test.mjs) and [moderation tests](../tests/moderation.test.mjs). Grounding reduces fabricated statistics, but an ambiguous query can still be misunderstood.

## 6. Reserve model budget before provider work

[game/ai.mjs](../game/ai.mjs) and [ai.sql](../ai.sql) implement the shared budget. `reserve` briefly holds an immediate transaction while it removes expired attempts, checks the rolling day and minute windows, feature ceilings, token estimate, active leases, task reuse and cooldown, then reserves an attempt. The network request occurs outside this transaction.

The default daily ceiling is 85 attempts. Ask Pulse, moderation and summaries reserve up to 30, 25 and 12 respectively, leaving 18 for commentary under the defaults. Identical pending work is shared within the process. Persisted task IDs suppress rapid repeat work for an hour. A one-minute warm-up retry therefore need not send another model request.

A timeout releases the busy lease without refunding the attempt. Provider limits and failures can persist a shared cooldown. [Budget tests](../tests/ai.test.mjs) cover restart, malformed responses, concurrency and reuse across all nine delivery outcomes.

## 7. Explain the SQLite latency tradeoff

The [adapter](../sqlite.mjs) enables WAL and sets a five-second busy timeout. WAL lets readers share a snapshot with a writer, but SQLite still serializes writers. `DatabaseSync` occupies the Node event loop while waiting for locks, executing SQL or synchronizing storage. A lock wait alone can exceed the one-second objective.

- **FULL** is the default. A WAL commit normally includes a synchronization step for stronger durability.
- **NORMAL** is explicit. It moves much of that synchronization work to checkpoints and WAL reuse. Transaction atomicity remains, but a host crash or power failure can lose recent commits that users have already seen.
- The application leaves automatic checkpointing enabled. [The disk benchmark](../tests/sqlite-bench.mjs) compares the default with additional passive checkpoints on temporary databases. It does not change production policy.

For a slow ball, compare scheduled-to-tick delay, BEGIN, individual statements, COMMIT, commit-to-broadcast and per-client receipt times. Sequence 15496 spent 4298.93 ms in COMMIT. That locates the stall without proving which storage operation caused it. See [performance evidence](PERFORMANCE.md).

## 8. Handle backpressure and scale beyond one process

[server.mjs](../server.mjs) encodes a shared UTF-8 payload and sends it through a separate queue for each socket. Queue admission closes a slow connection with code 1013 at 1024 pending entries or above 2 MiB of queued data. An outstanding send has a 30-second termination timer. Reconnecting with a cursor recovers committed deliveries.

**What breaks first at 100,000 fans?** This is a capacity hypothesis. The verified peak was 50 production clients. The first pressures are likely socket and TLS resources, linear fan-out work, outbound bandwidth and memory consumed by slow readers. At one delivery every 2.9 seconds, 100,000 fans imply about 34,500 ball sends per second on average, concentrated in bursts. Chat, reconnects and leaderboard refreshes add work. A synchronous storage stall can also pause the entire process.

### Proposed scaling design

The current repository has no Redis integration or distributed match ownership. A future design could use the following boundaries.

1. Assign one fenced simulation writer per match. Keep sequence ownership and prediction settlement in a shared transactional database such as PostgreSQL.
2. Record an outbox event in the same transaction as the delivery. Publish committed events to partitioned Redis Streams or another durable broker. Make retries idempotent by match and sequence.
3. Place WebSocket gateways behind a load balancer. Distribute each match event to every gateway with interested fans. One shared competing-consumer group alone would omit recipients on other gateways.
4. Recover gaps from durable history. Keep bounded per-socket queues and cursor checks. Redis Pub/Sub alone cannot recover missed events.
5. Coordinate rate limits, AI reservations and provider cooldowns across workers. Move model and push jobs off the delivery loop. Measure queue depth, reconnect lag, event-loop delay and the slowest receipt per delivery before increasing capacity.

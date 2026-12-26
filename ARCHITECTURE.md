# CricPulse architecture

[Setup and API contracts](README.md) · [Code walkthrough](docs/WALKTHROUGH.md) · [Performance evidence](docs/PERFORMANCE.md)

CricPulse has one public match ID, `demo`. Each completed T20 increments a game counter. All fans see the same simulation, including fans who arrive between deliveries. A delivery's global `seq` identifies its position in the database even when two balls share an over label.

## System architecture

```mermaid
flowchart TB
  Fan["React client"] <-->|"score and epoch"| Store["Browser storage"]
  Fan <-->|"static assets"| SW["Service worker"]
  Fan <-->|"HTTP and JSON"| HTTP["Node HTTP server"]
  Fan <-->|"WebSocket"| WS["Replay and per-client queues"]
  HTTP --> Service["Match service"]
  Clock["Deadline scheduler"] --> Service
  Service --> Engine["Cricket rules"]
  Service <-->|"transactions and reads"| DB[("SQLite WAL")]
  DB -->|"committed deliveries and chat"| WS
  Service -->|"moderation and intent selection"| AI["Budgeted AI requests"]
  Service -->|"deferred commentary and recaps"| AI
  AI <-->|"templates, attempts and results"| DB
  AI <-->|"optional"| Model["Groq or local Ollama"]
  Clock -->|"committed wickets"| Push["Web Push"]
  Push --> SW
```

[server.mjs](server.mjs) owns the HTTP listener, clock, socket queues and push integration. [game/service.mjs](game/service.mjs) coordinates the engine, storage and API. Deploy one long-lived process with a writable persistent volume and a proxy supporting HTTPS and WebSocket upgrades.

## Database and data model

The ER diagram shows the physical tables after startup. Lines describe application relationships. SQLite declares no foreign keys here. A repeated `PK` marks members of one composite key.

```mermaid
erDiagram
  fans ||--o{ sessions : owns
  fans ||--o{ picks : submits
  fans ||--o{ chat : writes
  timeline ||--o{ deliveries : schedules
  fans {
    text id PK
    text email UK
    text name
    text salt
    text hash
    text role
  }
  sessions {
    text digest PK
    text uid
    integer expires
  }
  chat {
    integer id PK
    text uid
    text message
    integer at
  }
  picks {
    text uid PK
    integer game PK
    integer innings PK
    integer over PK
    text bucket
    integer runs
    integer points
  }
  timeline {
    integer id PK
    integer origin
    integer extra
  }
  deliveries {
    integer seq PK
    integer game
    integer at
    text data
    text ai
  }
  reports {
    integer game PK
    integer innings PK
    text summary
    text source
  }
  ai_templates {
    text outcome PK
    text template PK
  }
  ai_attempts {
    integer id PK
    text feature
    integer at
    integer tokens
    integer busy_until
    text task
    integer status
  }
  ai_backoff {
    integer id PK
    integer until_ms
  }
  settings {
    text key PK
    text data
  }
  subscriptions {
    text endpoint PK
    text data
  }
```

- [schema.sql](schema.sql) defines the match and account tables. `timeline` row 1 stores the clock origin and the random seed in `extra`. `deliveries.data` is a JSON snapshot after each ball. The optional `ai` column holds late wording. The `(game, seq)` index supports ordered game history.
- `picks` groups deliveries by game, innings and over. Null points mean pending. `reports` stores a JSON array of highlights per game and innings. Both use fields from the delivery snapshot. There is no separate games table. Chat spans games and has a `(uid, at)` index.
- [sqlite.mjs](sqlite.mjs) adds `reports.source` if missing and loads [ai.sql](ai.sql). AI tables hold reusable templates, rolling request reservations and a shared cooldown. Startup also creates `settings` for the database epoch and VAPID keys, and `subscriptions` for browser push data. Protect the database, sidecars and backups as secrets.

## Request lifecycle and access control

1. Node serves files from `web/`, handles push registration separately and passes match and identity requests to `api`. The HTTP reader rejects bodies above 8,192 bytes. The API parses POST JSON with a 4,096-character limit. Normal API replies bypass HTTP caches.
2. Signup normalizes email and creates a fan regardless of submitted role. Passwords use a random salt and PBKDF2-SHA256 with 100,000 iterations. Login returns a random 32-byte bearer token. SQLite stores its SHA-256 digest and a seven-day expiry. Logout deletes that session.
3. For protected calls the service joins a valid session to its fan. Chat, predictions and personal picks require authentication. Simulation also requires the admin role. The configured admin signs in directly with a reserved unused email. Startup invalidates old admin sessions when credentials change or are removed. An existing fan cannot be promoted by changing the environment.
4. Health and clock reads bypass simulation. Most match requests call `tick` to bring play up to date. The handler then reads a snapshot, streams history or validates and writes the requested change. The poller observes committed changes and broadcasts them.
5. [Request limits](game/limits.mjs) use rolling, process-local windows. Only explicitly trusted proxy addresses can supply forwarded client IPs. Browser tokens live in local storage, so injected scripts could read them. Use HTTPS, restrict scripts and sign out on shared devices.

## Match simulation and prediction settlement

The scheduler checks the next deadline at intervals of at most 80 ms. [The engine](game/cricket.mjs) schedules a delivery every 2,900 ms without needing an open browser. The first tick seeds about 180 intervals of history. The service derives each roll from the stored seed and next sequence. It resumes from the last snapshot after restart. If more than 250 periods behind, it resets the next due time to 180 periods before now, bounding catch-up and skipping part of the elapsed wall time. An admin can force the next delivery early.

Australia bats first. India needs one more than Australia's score. Wides and no-balls add one run without consuming a legal ball. A no-ball grants a free hit that survives a wide. Odd legal runs and completed overs swap the strike. An innings ends after 120 legal balls, ten wickets or a successful chase. The tick after the second innings starts the next game.

1. `nextPick` opens the following over, or over 1 of the next innings or game during over 20 or after an innings ends. The first delivery locks the over, including an extra.
2. A conditional insert checks that the latest sequence still matches the validated snapshot. The composite primary key permits one pick per fan and over. A duplicate or moved tip returns 409.
3. The delivery batch and settlement share a transaction. At over or innings end, pending picks receive the actual over runs including extras. For ranges `0-5`, `6-10`, `11+`, an exact choice earns 10, an adjacent choice 3 and the opposite extreme 0.
4. When either innings ends, including on the sixth legal ball, the same transaction cancels pending picks for later overs in that game and innings. Cancellation removes the pick from history, so it adds **zero points and zero attempts**. A played over worth zero points still counts as an attempt. Picks for the next innings or game remain valid.
5. Settlement only touches pending rows. Repeating it leaves completed scores unchanged. On database open, SQLite checks games with pending picks against recorded innings finishes and removes any stranded picks from older versions. See the [settlement regression tests](tests/settlement.test.mjs).

Rankings exclude pending picks and aggregate across games, sorting by points and hits descending, then fewer attempts and name ascending.

## WebSocket lifecycle, replay and reconnect

```mermaid
sequenceDiagram
  participant C as Browser
  participant S as Node
  participant D as SQLite
  C->>S: GET sync with cursor, overlap, chat ID and epoch
  S->>D: Check epoch and committed tip
  D-->>S: Snapshot or reset to current game
  S-->>C: Balls, chat, reports, epoch and tip
  C->>S: Upgrade /ws with matchId, since and chat
  S->>D: Capture upper bound
  Note over S: Queue new broadcasts during replay
  loop Through captured bound
    D-->>S: Up to 128 ordered deliveries
    S-->>C: Ball frames after cursor
  end
  S-->>C: Recent chat, then queued live frames
  C->>S: ping
  S-->>C: pong
```

[The client](app/live.js) restores the latest game's cached score and epoch. HTTP sync normally overlaps four deliveries for late commentary. A different epoch or future cursor triggers a reset, invalidating the old socket and clearing stale state. A fresh sync returns the current game. The separate balls endpoint can replay across games.

For example, with cursor 123 and tip 125, the socket replays 124 and 125 before a queued 126. One writer per connection waits for each send callback and drops duplicate ball sequences and chat IDs. Chat recovery is limited to the latest 80 messages. Ball replay reads persisted annotations. Other event types have no general replay log.

On a sequence gap, a closed connection or a stale feed, the client requests HTTP sync again. It retries socket connections with an increasing delay capped at 60 seconds. A silent open socket closes after the heartbeat check observes over nine seconds without traffic. The replay slider in [Match.jsx](app/Match.jsx) inspects an earlier score while the live cursor continues advancing.

## AI commentary, moderation and answers

[The model client](game/ai.mjs) checks the shared daily and minute budgets, estimated tokens, feature ceilings, busy leases and cooldown in a short transaction. It sends the request after commit. Identical in-flight work shares a promise. A task key also suppresses repeat attempts for an hour. Failed attempts still count. See the [AI usage log and configuration](README.md) for defaults.

- **Commentary.** [Template selection](game/commentary.mjs) starts with local prose and tries a validated SQLite template before committing the ball. Warm-up can copy a valid neutral phrase to missing outcomes or ask for a shared set. With a configured model, a single live delivery with fewer than three variants, or one in `fresh` mode, can trigger deferred generation. Only approved phrases with batter, bowler and outcome placeholders pass. The engine supplies all three facts. A savepoint protects template insertion and optional annotation together. The server polls the most recent ten sequences for changes and emits `commentary`. Older updates may be visible only on a history read.
- **Moderation.** [The analyst](game/analyst.mjs) normalizes text and checks English, Hindi and Hinglish rules before requesting an optional verdict. A local rejection or recognized `BLOCK` returns 422 before storage. Unavailable or malformed verdicts leave only the local checks. The server counts in-flight messages against the five-per-ten-second limit and rechecks accepted messages at insertion.
- **Ask Pulse and highlights.** Direct intents use persisted game facts. Ambiguous questions may send the question and candidate labels for classification. The server renders supported answers and refuses unknown requests. For a live innings finish with a configured model, a recap can select one verified sentence from each of three groups. Failed validation uses local highlights. The UI can compute highlights when there is no saved report.

## SQLite WAL and failure handling

Persistent files require `PRAGMA journal_mode=WAL`. Startup checks the effective mode and sets `busy_timeout=5000` ms. The adapter accepts `SQLITE_SYNCHRONOUS=FULL` (default) or `NORMAL`. FULL synchronizes the WAL at commit. NORMAL can reduce write latency but risks losing recent acknowledged commits on host failure. Automatic checkpointing remains enabled. In-memory test databases use the memory journal.

| Failure | Behavior and remaining risk |
|---|---|
| Database lock or write error | Failed batches roll back. API failures can return 500. The poller retries after 80 ms. Synchronous SQL and lock waits block the event loop. Health only checks handler availability. |
| Process restart or database replacement | The persistent tip and epoch support recovery. A new epoch forces fresh client state. In-memory request limits and socket queues disappear. |
| Slow reader | Admission closes the socket with 1013 at 1,024 pending frames or above 2 MiB queued. A stalled send times out after 30 seconds. Resume from the last applied sequence. |
| Offline browser | A previously installed service worker and saved score may permit read-only review. New chat and predictions require a connection. |
| AI timeout, throttling or invalid text | The score advances independently. The service uses cached or local wording, local rules or refusal. Quota reservations and cooldown survive restart. |
| Push failure | Wicket alerts are best effort. The server removes subscriptions on 404 or 410 from the push service. |

## Engineering trade-offs and current limitations

A single process and SQLite keep setup small and allow atomic delivery settlement. They also share one failure domain. Even with WAL, writers serialize. Encoding each broadcast once saves CPU but every fan still needs a socket and outbound bandwidth. Paging limits server memory per query while long histories still cost bandwidth and client memory. There is no automatic delivery retention policy.

Only one fictional match runs. The engine simplifies dismissals to bowled and omits byes, leg-byes, runs off no-balls, reviews, rain adjustments and super overs. Commentary can repeat, moderation can misclassify and speech or push support varies by device. The [recorded 50-client run](docs/PERFORMANCE.md) covers a short window with earlier latency outliers.

## Scaling to 100,000 concurrent fans

This is a proposed design. Capacity at this scale has not been tested. At a 2.9-second cadence, one shared match alone requires about 34,500 ball sends per second on average and a burst of 100,000 per delivery. Chat, TLS, reconnects and other events add traffic.

1. Serve static assets through a CDN. Balance persistent connections across regional WebSocket gateways. Partition fans of a hot match across multiple gateways and measure each gateway's safe socket and bandwidth limits.
2. Elect one writer per match with fencing to prevent conflicting leaders. Move state to a shared transactional database. Commit the sequence, settlements and an outbox event together. Retain unique pick keys and the conditional tip check.
3. Relay committed events to a durable ordered stream partitioned by match. Gateways subscribe once per match, deduplicate by sequence and recover gaps from snapshots and paged history. Keep bounded queues and add jitter to reconnect attempts.
4. Cache public score snapshots and leaderboard reads. Move push and AI work to bounded workers with shared quotas. Apply shared account and IP limits before expensive work.
5. Load-test steady traffic, bursts, slow readers, reconnect storms and writer failover. Track sequence gaps, duplicates, p95/p99 receipt delay, queue bytes, event-loop lag, database commit time and egress before claiming capacity.

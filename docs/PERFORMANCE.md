# Production verification · CricPulse

[Project overview](../README.md) · [Implementation walkthrough](WALKTHROUGH.md)

**Result: PASS for the measured window.** The production application at [CricPulse on Railway](https://cricpulse-production-b0e0cde8.up.railway.app) served JavaScript and CSS byte-identical to the local build of `ab79aeb98efb4c16db4f935a99c4df7a18ba0b48`. The health probe passed. The operator reported WAL with NORMAL enabled. The public endpoints did not independently expose these settings.

The release regression suite passed **150/150 automated tests**. That count is separate from the socket measurements below. This document records the prior run and its saved samples. No production traffic was generated to prepare it.

## Live delivery results

The acceptance criterion was **every live receipt strictly below 1000 ms**. An upper bound at or above 1000 ms would prevent a pass even if the midpoint estimate were lower.

| Simultaneous clients | Sequences | Full rounds | Live receipts | p95 ms | Max estimate ms | Bounds on maximum ms |
|---:|---|---:|---:|---:|---:|---:|
| 5 | 16287–16292 | 6 | 30/30 | 137.5 | 141.5 | 20–263 |
| 10 | 16293–16298 | 6 | 60/60 | 149.5 | 154.5 | 33–276 |
| 25 | 16299–16306 | 8 | 200/200 | 149.5 | 211.5 | 90–333 |
| **50** | **16307–16318** | **12** | **600/600** | **271.5** | **296.5** | **175–418** |

The 50-client maximum upper bound had 582 ms of headroom. No initial replay occurred during the four stages. All 50 connections opened, plus one replacement connection during recovery.

| Receipt accounting | Expected | Received |
|---|---:|---:|
| Four live stages | 890 | 890 |
| Reference client during disconnect and rejoin | 6 | 6 |
| Rejoined client, live | 3 | 3 |
| Rejoined client, historical | 3 | 3 |
| **Total ball frames** | **902** | **902** |

The total comprises **899 live receipts and 3 historical frames**. A receipt is one ball on one socket. The count excludes pings, chat and non-ball messages. Missing, duplicate, reordered, score-mismatched and payload-mismatched deliveries each totaled **zero**. No unexpected closes were recorded.

## Controlled recovery

A reference connection remained open after sequence 16318. The replacement socket joined with `since=16318` after the reference had received three more balls. The reference supplied the comparison payloads for all six sequences.

| Sequence | Replacement socket | Estimated age or latency |
|---|---|---:|
| 16319 | Replay | 6718.5 ms |
| 16320 | Replay | 3819.5 ms |
| 16321 | Replay | 919.5 ms |
| 16322–16324 | Live | 123.5 ms maximum |

The replay arrived in order before live traffic. Historical age includes the deliberate disconnection. No replay-send timestamp exists, so this is not a measurement of transmission time. All replay samples were retained, including the two older than one second.

## Measurement method

1. A local Windows machine running Node.js 24.13.0 opened production `wss` connections to `/ws?matchId=demo&chat=2147483647&since=<cursor>`. Clients were retained as concurrency increased. The high chat cursor suppressed historical chat.
2. An independent harness used [stream-check.mjs](../tests/stream-check.mjs) for per-client continuity and strict comparison. It checked nested and top-level cricket data, compared payloads with timing removed from both sides, and validated live instrumentation separately. A joining replay omits live timing.
3. The receiver sampled `Date.now()` before parsing each message. The baseline was the original scheduled `ball.at`. The server stamped `broadcastAt` before serialization and enqueue. Post-broadcast time includes queueing, transport, proxy processing and client scheduling. Browser paint was outside the measurement.
4. For a clock probe sent at local time `a` and received at `b` with server time `now`, the allowed server-minus-local offset was `[now − b − 2, now − a + 2]` ms. The extra 2 ms allows for timestamp resolution. The harness intersected probe intervals and checked wall-clock stability against a monotonic clock.
5. The final offset interval was **[−108, +135] ms**, with midpoint **+13.5 ms**. For each receipt, add the midpoint to `receivedAt − at` for the estimate, or add each endpoint for the bounds. The 50-client raw maximum was 283 ms, giving 296.5 ms estimated and 418 ms upper bound. Percentiles use the nearest-rank method over client receipts.
6. The harness retained slow samples and captured socket queues, ping round trips and local loop gaps. The comparison assumes stable clocks and a common server clock. All clients shared one machine and network path.

### The slowest live receipt

Sequence **16314**, client **5**, had a scheduled timestamp of `1798189751502` and local receipt timestamp of `1798189751785`. The server broadcast at `1798189751648`.

| Phase | Measurement |
|---|---:|
| Scheduled to tick / generation | 0 ms |
| Generation to batch | 1 ms |
| SQLite BEGIN | 0.0071 ms |
| Statement execution | 0.0353 ms |
| SQLite COMMIT | 145.3672 ms |
| Commit to broadcast | 0 ms |
| Scheduled to broadcast | 146 ms |
| Estimated broadcast to receipt | 150.5 ms |
| Estimated total | 296.5 ms |

SQLite phase durations use a monotonic timer. Wall timestamps have millisecond resolution. The 50-client median for this sequence was 274.5 ms. Across the run, ping RTT was 249 ms median, 275 ms p95 and 455 ms maximum. Sampled receive and send queues were empty at receipt. The longest client monitoring interval was 309.2 ms and did not coincide with the peak. These observations cannot exclude transient network stalls or server-side socket buffering.

## Earlier observations and remaining risk

| Sequence | Observed behavior | Interpretation |
|---|---|---|
| 15067 | Estimated 1253 ms, lower bound 1115 ms, SQLite batch 1117 ms | Confirmed breach. Phase-level telemetry was unavailable. |
| 15361 | Initial replay estimated at 977 ms with bounds 856–1098 ms | Earlier verifier stopped because the combined threshold could not be cleared. Nine live copies peaked at 462 ms. |
| 15496 | Live COMMIT 4298.93 ms, server 4299 ms, total estimated 4418 ms with bounds 4291–4545 ms | Confirmed live failure dominated by COMMIT. The storage-level cause was not isolated. |
| 16225 | Independent cloud run saw 24 receipts within 145 ms and one at 1927.5 ms | Per-client outlier. The local run did not reproduce it and cannot explain it retrospectively. |

The recorded run passed the specified live criterion. Twelve rounds at peak concurrency do not establish a sustained or multi-region guarantee. Further testing should preserve per-client tails across longer runs, slow readers, over boundaries and checkpoints. NORMAL can still experience synchronization stalls and can lose recent acknowledged commits after host power loss.

## Reproduction and evidence

From the repository root, `npm test` runs the regression suite. `npm run load` checks local fan-out and replay. `node tests/perf-local.mjs` exercises temporary disk-backed SQLite with simulated provider latency. `node tests/verify-stream.mjs` starts a local staged rehearsal.

The [repository verifier](../tests/verify-stream.mjs) requires at least four full live rounds per stage and also checks the age of cursor replay against its threshold. The independent run above used longer stages and a separate recovery experiment. The stock script alone does not reproduce the exact run or its diagnostic capture. Remote runs require authorization.

The original `samples.json` is archived outside Git under `CricPulse-Evidence/ab79aeb/production-sqRa0e/` in the operator’s user directory. It contains stage rows, client samples, timing, clock probes, socket observations and recovery data. The archived copy was checked against the original.

- Size: 494,513 bytes
- SHA-256: `cc7780c9897490dd8fef3b7dade0941c6c781822c727bebb8d191d866cf6276b`

import { isDeepStrictEqual as equal } from 'node:util'

export function latencyStatus(ms, low, high) {
  return ms + low >= 1000 ? 'fail' : ms + high < 1000 ? 'pass' : 'uncertain'
}

export function record(stage, client, message, receivedAt) {
  const { timing, ...payload } = message
  const { seq, at, ball } = payload
  if (!Number.isSafeInteger(seq) || !Number.isSafeInteger(at) ||
      seq !== ball?.seq || at !== ball.at) return 'malformed'
  const latency = receivedAt - at
  stage.samples.push({seq, receivedAt, latency, client:client.id, timing})
  stage.end = Math.max(stage.end, seq)
  if (!stage.rows.has(seq)) stage.rows.set(seq, {ball, at, payload, ids:new Set()})
  const row = stage.rows.get(seq)
  if (row.ids.has(client.id)) return 'duplicate'
  row.ids.add(client.id)
  if (seq !== client.last+1) return seq <= client.last ? 'reordered' : 'gap'
  client.last = seq
  const scores = ['score','wickets','overs','innings','game','target']
  if (scores.some(k => row.ball[k] !== ball[k] || payload[k] !== ball[k]) ||
      !Number.isSafeInteger(ball.score) || !Number.isSafeInteger(ball.wickets)) return 'score'
  if (!equal(row.payload, payload)) return 'payload'
  // The server drains the replay cursor before sending live events on this socket.
  if (timing === undefined && client.live) return 'instrumentation'
  if (timing !== undefined) {
    const phase = timing?.sqlite
    const duration = n => Number.isFinite(n) && n >= 0
    if (phase !== undefined && (!duration(phase?.beginMs) || !duration(phase?.commitMs) ||
        !Array.isArray(phase?.statementMs) || !phase.statementMs.length ||
        !phase.statementMs.every(duration))) return 'instrumentation'
    const times = ['tickStartedAt','generatedAt','batchStartedAt','committedAt','broadcastAt']
      .map(k => timing?.[k])
    if (times.some((t,i) => !Number.isSafeInteger(t) || (i && t < times[i-1])) ||
        (row.timing && !equal(row.timing,timing))) return 'instrumentation'
    client.live = true
    row.live = (row.live ?? 0) + 1
    row.timing = timing
  }
}

// Only a later sequence proves a hole. A stopped run can have frames in flight.
export function counts(stage) {
  let missing = 0, unique = 0
  const last = new Map()
  for (const [seq,row] of [...stage.rows].sort(([a],[b])=>a-b)) {
    unique += row.ids.size
    for (const id of row.ids) {
      missing += Math.max(0, seq - (last.get(id) ?? stage.start) - 1)
      last.set(id,seq)
    }
  }
  const expected = stage.n * (stage.end-stage.start)
  return {expected, missing, outstanding:expected-unique-missing}
}

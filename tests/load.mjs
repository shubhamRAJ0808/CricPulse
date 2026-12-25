import WebSocket from 'ws'
import { start } from '../server.mjs'
import assert from 'node:assert/strict'
const app = process.argv[2] ? null : await start({ file: ':memory:', env: { LLM_LOCAL: '', LLM_API_KEY: '' }, port: 0, host: '127.0.0.1' })
const base = app?.url || process.argv[2].replace(/\/$/, '')
const url = base.replace(/^http/, 'ws') + '/ws?matchId=demo&since='
const clients = [],
  samples = []
try {
  const response = await fetch(base + '/api/matches')
  const seq = (await response.json()).matches[0].seq
  const measure = (since, n, live) =>
    new Promise((ok, fail) => {
      const client = new WebSocket(url + since)
      clients.push(client)
      let cursor = since
      const timeout = setTimeout(() => {
        client.terminate()
        fail(Error('Timed out at ' + cursor))
      }, 20000)
      client.on('error', fail)
      client.on('message', (raw) => {
        const m = JSON.parse(raw)
        if (m.type !== 'ball' || cursor >= since + n) return
        if (m.seq !== cursor + 1) return fail(Error('Gap or duplicate ' + cursor + ' -> ' + m.seq))
        if (live) samples.push(Date.now() - m.at)
        if (++cursor === since + n) {
          clearTimeout(timeout)
          client.close()
          ok(cursor)
        }
      })
    })
  await Promise.all(Array.from({ length: 50 }, () => measure(seq, 4, true)))
  const replay = await measure(seq, 5, false)
  assert.equal(replay, seq + 5)
  const health = await fetch(base + '/api/health')
  assert.equal(health.status, 200)
  assert.deepEqual(await health.json(), { status: 'ok' })
  samples.sort((a, b) => a - b)
  console.log(
    JSON.stringify({
      clients: 50,
      received: samples.length,
      health: health.status,
      sequenceCheck: "passed",
      p95ms: samples[189],
      maxMs: samples.at(-1),
      replay: '4 missed + 1 live in sequence',
    }),
  )
  assert.equal(samples.length, 200)
  assert.ok(samples.at(-1) < 1000, 'Exceeded one second')
} finally {
  clients.forEach((x) => x.terminate())
  await app?.close()
}

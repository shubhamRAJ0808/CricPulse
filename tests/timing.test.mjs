import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import WebSocket from 'ws'
import { start } from '../server.mjs'
import { database } from '../sqlite.mjs'
import { api } from '../game/service.mjs'
import { period, simulate } from '../game/cricket.mjs'

test('the public clock reads the cursor without triggering overdue simulation or AI', async t => {
  const DB = database(':memory:')
  t.after(() => DB.raw.close())
  const first = simulate(null, Date.now()-period*2, () => .9)
  DB.raw.prepare('INSERT INTO deliveries(seq,game,at,data) VALUES(1,1,?,?)')
    .run(first.at, JSON.stringify(first))
  const before = Date.now()
  const r = await api(new Request('http://localhost/api/clock'), {DB}, () => assert.fail('deferred work'))
  assert.equal(r.headers.get('cache-control'), 'no-store')
  const sample = await r.json()
  assert.deepEqual(Object.keys(sample).sort(), ['now','seq'])
  assert.ok(sample.now>=before && sample.now<=Date.now())
  assert.equal(sample.seq,1)
  assert.equal(DB.raw.prepare('SELECT count(*) AS n FROM deliveries').get().n,1)
  assert.equal(DB.raw.prepare('SELECT count(*) AS n FROM ai_attempts').get().n,0)
})

test('live timing follows the original schedule, survives text fan-out and is absent on replay', {timeout:10000}, async t => {
  const app = await start({file:':memory:', host:'127.0.0.1', port:0, env:{LLM_API_KEY:'',LLM_LOCAL:''}})
  const sockets = []
  t.after(async () => {
    for (const ws of sockets) ws.terminate()
    await app.close()
  })
  const {seq,at} = app.DB.raw.prepare('SELECT seq,at FROM deliveries ORDER BY seq DESC LIMIT 1').get()
  async function receive(since) {
    const ws = new WebSocket(app.url.replace('http:', 'ws:') + '/ws?matchId=demo&since=' + since)
    sockets.push(ws)
    const [data,binary] = await once(ws,'message')
    assert.equal(binary,false)
    return JSON.parse(data)
  }
  const [a,b] = await Promise.all([receive(seq),receive(seq)])
  assert.deepEqual(a,b)
  assert.equal(a.seq,seq+1)
  assert.equal(a.at,at+period)
  assert.equal(a.ball.at,a.at)
  assert.equal(a.at,app.DB.raw.prepare('SELECT at FROM deliveries WHERE seq=?').get(a.seq).at)
  const timing = a.timing
  assert.ok(timing.tickStartedAt<=timing.generatedAt)
  assert.ok(a.at<=timing.generatedAt)
  assert.ok(timing.generatedAt<=timing.batchStartedAt)
  assert.ok(timing.batchStartedAt<=timing.committedAt)
  assert.ok(timing.committedAt<=timing.broadcastAt && timing.broadcastAt<=Date.now())
  const replay = await receive(seq)
  assert.deepEqual(replay.ball,a.ball)
  assert.equal(replay.timing,undefined)
})

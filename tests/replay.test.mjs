import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { start } from '../server.mjs'
import { simulate } from '../game/cricket.mjs'
import { database } from '../sqlite.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('30,000 saved balls, concurrent live play, slow reader, reconnect and no cursor', { timeout: 30000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cp-replay-'))

  const file = join(dir, 'replay.db')
  const { raw } = database(file)
  const at = Date.now() + 60000 // hold the match clock while advancing manually
  raw.exec('BEGIN')
  raw.prepare('INSERT INTO timeline VALUES(1,?,42)').run(at)
  const insert = raw.prepare('INSERT INTO deliveries(seq,game,at,data) VALUES(?,?,?,?)')
  let b
  for (let i = 1; i <= 30000; i++) {
    b = simulate(b, at, () => 0.5)
    insert.run(i, b.game, at, JSON.stringify(b))
  }
  raw.exec('COMMIT')
  raw.close()
  const app = await start({ file, host: '127.0.0.1', port: 0, env: { LLM_LOCAL: '', LLM_API_KEY: '' } })
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }) })
  function advance() {
    b = simulate(b, at, () => 0.5)
    app.DB.raw.prepare('INSERT INTO deliveries(seq,game,at,data) VALUES(?,?,?,?)')
      .run(b.seq, b.game, at, JSON.stringify(b))
  }
  const url = app.url.replace('http:', 'ws:') + '/ws?matchId=demo'
  function receive(suffix, cursor, end, onFirst) {
    const ws = new WebSocket(url + suffix)
    const done = new Promise((resolve, reject) => {
      ws.on('error', reject)
      ws.on('close', code => reject(Error('closed ' + code + ' at ' + cursor)))
      ws.on('message', raw => {
        const m = JSON.parse(raw)
        if (m.type !== 'ball') return
        if (m.seq !== ++cursor || m.ball.seq !== cursor) return reject(Error('expected ' + cursor + ', got ' + m.seq))
        if (cursor === 1 && onFirst) onFirst(ws).catch(reject)
        if (cursor === end) {
          ws.close()
          resolve(cursor)
        }
      })
    })
    return { ws, done }
  }
  const live = receive('', 30000, 30002)
  await once(live.ws, 'open')
  const replay = receive('&since=0', 0, 30002, async ws => {
    ws.pause()
    advance()
    advance()
    setTimeout(() => ws.resume(), 300)
  })
  assert.deepEqual(await Promise.all([live.done, replay.done]), [30002, 30002])
  const again = receive('&since=29998', 29998, 30003)
  await once(again.ws, 'open')
  advance()
  assert.equal(await again.done, 30003)
  const response = await fetch(app.url + '/api/matches/demo/balls?since=29700')
  const { balls } = await response.json()
  assert.equal(balls.length, 303)
  assert.ok(balls.every((ball, i) => ball.seq === i + 29701))
  const sync = await fetch(app.url + '/api/matches/demo/sync?since=29700').then(r => r.json())
  assert.deepEqual(sync.balls, balls)
  assert.equal(sync.seq, 30003)
  assert.equal(app.DB.raw.prepare('SELECT count(*) AS n FROM deliveries').get().n, 30003)
})

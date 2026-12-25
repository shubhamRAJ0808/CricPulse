import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from '../server.mjs'
import { cacheState, syncPath } from '../app/live.js'

test('offline cache survives until sync, including legacy arrays', () => {
  const balls = [{ seq: 202 }]
  assert.deepEqual(cacheState(balls), { balls, epoch: 'legacy' })
  assert.deepEqual(cacheState({ balls, epoch: 'saved' }), { balls, epoch: 'saved' })
  assert.deepEqual(cacheState(null).balls, [])
})

test('sync resets ahead, overlapping and legacy cursors, including chat and four-ball overlap', async t => {
  const opts = { host: '127.0.0.1', port: 0, file: ':memory:', env: { LLM_LOCAL: '', LLM_API_KEY: '' } }
  const old = await start(opts)
  const previous = await fetch(old.url + syncPath(0, 0, '')).then(r => r.json())
  await old.close()
  const app = await start(opts)
  t.after(() => app.close())
  app.DB.raw.exec("INSERT INTO fans VALUES('x','Test','x@example.test','','','fan'); INSERT INTO chat(uid,message,at) VALUES('x','fresh',1)")
  const sync = path => fetch(app.url + path).then(r => r.json())
  const fresh = await sync(syncPath(0, 0, ''))
  assert.notEqual(fresh.epoch, previous.epoch)
  for (const path of [
    syncPath(fresh.seq + 1, 99, fresh.epoch),
    syncPath(fresh.seq - 5, 99, previous.epoch),
    syncPath(fresh.seq, 99, 'legacy'),
    '/api/matches/demo/sync?since=999999&chat=99',
  ]) {
    const data = await sync(path)
    assert.equal(data.reset, true)
    assert.equal(data.balls[0].seq, fresh.balls[0].seq)
    assert.equal(data.balls.at(-1).seq, data.seq)
    assert.equal(data.chat[0].text, 'fresh')
  }
  const ok = await sync(syncPath(fresh.seq, 1, fresh.epoch))
  assert.equal(ok.reset, false)
  assert.equal(ok.chat.length, 0)
  assert.equal(ok.balls[0].seq, fresh.seq - 3)
})

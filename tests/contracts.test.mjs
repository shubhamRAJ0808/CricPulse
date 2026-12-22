import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from '../server.mjs'
import { tick } from '../game/service.mjs'
import { buckets, nextPick, points, simulate } from '../game/cricket.mjs'

async function fixture(t) {
  const options = {
    file: ':memory:', port: 0, host: '127.0.0.1',
    env: { ADMIN_EMAIL: 'admin@example.test', ADMIN_PASSWORD: crypto.randomUUID(),
      LLM_API_KEY: '', LLM_LOCAL: '' },
  }
  const app = await start(options)
  t.after(() => app.close())
  const call = async (path, body, token) => {
    const res = await fetch(app.url + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: token ? { Authorization: 'Bearer ' + token } : {},
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: res.status, data: await res.json() }
  }
  return { app, call, options }
}

const prefix = 'matches/demo/'
test('API status codes, admin reservation, invalid requests, logout and expiry', async t => {
  const { app, call, options } = await fixture(t)
  const admin = { email: options.env.ADMIN_EMAIL, password: options.env.ADMIN_PASSWORD }
  const cases = [
    ['health', null, 200], ['push', null, 200], ['push', {}, 400],
    ['matches', null, 200], ['matches/missing', null, 404],
    ['me', null, 401], ['auth/signup', admin, 403],
    ['auth/login', { ...admin, password: 'incorrect' }, 403],
    ['auth/signup', {}, 400], ['auth/login', {}, 400],
    [prefix + 'picks', null, 401], [prefix + 'predictions', {}, 401],
    [prefix + 'simulate', {}, 401], [prefix + 'chat', {}, 401],
    [prefix + 'ask', { question: '' }, 400],
    [prefix + 'ask', { question: 'x'.repeat(4200) }, 413],
    [prefix + 'ask', { question: 'Who will win?' }, 200],
    [prefix + 'unknown', null, 404],
    ...['sync', 'balls?since=0', 'chat', 'leaderboard'].map(route => [prefix + route, null, 200]),
  ]
  for (const [path, body, expected] of cases)
    assert.equal((await call(path, body)).status, expected, path)
  const { data: { token } } = await call('auth/login', admin)
  assert.equal((await call('me', null, token)).data.user.role, 'admin')
  assert.equal((await call(prefix + 'simulate', {}, token)).status, 200)
  assert.equal((await call(prefix + 'predictions', { bucket: 'wrong' }, token)).status, 400)
  assert.equal((await call(prefix + 'chat', { text: ' ' }, token)).status, 400)
  const second = (await call('auth/login', admin)).data.token
  assert.equal((await call('auth/logout', {}, token)).status, 200)
  assert.equal((await call('me', null, token)).status, 401)
  assert.equal((await call('me', null, second)).status, 200)
  app.DB.raw.exec('UPDATE sessions SET expires=0')
  assert.equal((await call('me', null, second)).status, 401)
})

for (const [extra, roll] of [['Wd', 0.01], ['Nb', 0.03]]) {
  test(extra + ' locks an over, simultaneous picks settle exactly once and ranks agree', async t => {
    const { app, call } = await fixture(t)
    const fans = []
    for (let i = 0; i < 4; i++) {
      const res = await call('auth/signup', {
        name: 'Fan ' + i, email: 'fan' + i + '@example.test', password: crypto.randomUUID(),
      })
      assert.equal(res.status, 200)
      fans.push(res.data)
    }
    const db = app.DB.raw
    const { seq, game } = db.prepare('SELECT seq,game FROM deliveries ORDER BY seq DESC LIMIT 1').get()
    const put = db.prepare('INSERT INTO deliveries(seq,game,at,data) VALUES(?,?,?,?)')
    const at = Date.now() + 60000
    let b
    function append(value) {
      b = simulate(b, at, () => value)
      if (b.seq === 1) Object.assign(b, { seq: seq + 1, game: game + 1 })
      put.run(b.seq, b.game, at, JSON.stringify(b))
    }
    for (let i = 0; i < 6; i++) append(0.2)
    const pick = nextPick(b)
    const predict = i => call(prefix + 'predictions', { ...pick, bucket: buckets[i % 3] }, fans[i].token)
    const race = await Promise.all(Array.from({ length: 6 }, () => predict(0)))
    assert.deepEqual(race.map(r => r.status).sort(), [200, 409, 409, 409, 409, 409])
    for (const i of [1, 2]) assert.equal((await predict(i)).status, 200)
    append(roll)
    assert.equal(b.extra, extra)
    assert.equal(b.legalBalls, 6)
    assert.equal((await predict(3)).status, 409)
    assert.deepEqual((await call(prefix + 'leaderboard')).data.leaderboard, [])
    for (let i = 0; !b.endOver && i < 40; i++)
      b = await tick({ DB: app.DB }, () => {}, true)
    assert.ok(b.endOver)
    const ranks = (await call(prefix + 'leaderboard')).data.leaderboard
    assert.equal(ranks.length, 3)
    assert.equal(ranks[0].points, 10)
    for (const [i, fan] of fans.entries()) {
      const { data: { picks } } = await call(prefix + 'picks', null, fan.token)
      assert.equal(picks.length, i === 3 ? 0 : 1)
      if (!picks.length) continue
      const rank = ranks.find(entry => entry.id === fan.user.id)
      assert.equal(picks[0].runs, b.overRuns)
      assert.equal(picks[0].points, points(buckets[i], b.overRuns))
      assert.equal(rank.points, picks[0].points)
      assert.equal(rank.played, 1)
      assert.equal(rank.hits, Number(rank.points === 10))
    }
  })
}

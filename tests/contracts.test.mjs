import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from '../server.mjs'
import webpush from 'web-push'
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
test('mock provider BLOCK returns 422 without persisting chat', async t => {
  const request = global.fetch
  const mock = t.mock.method(global, 'fetch', async () =>
    Response.json({choices:[{message:{content:'BLOCK'}}]}))
  const app = await start({host:'127.0.0.1', port:0, file:':memory:',
    env:{LLM_API_KEY:'', LLM_LOCAL:'1', LLM_URL:'http://127.0.0.1:1/mock'}})
  t.after(() => app.close())
  const account = await request(app.url+'/api/auth/signup', {method:'POST',
    body:JSON.stringify({name:'Fan',email:'sample@example.test',password:crypto.randomUUID()})})
  const {token} = await account.json()
  const response = await request(app.url+'/api/'+prefix+'chat',{method:'POST',
    headers:{Authorization:'Bearer '+token},body:JSON.stringify({text:'A test message'})})
  assert.equal(response.status,422)
  assert.ok(mock.mock.callCount()>0)
  assert.equal(app.DB.raw.prepare('SELECT count(*) AS n FROM chat').get().n,0)
})

test('push subscription and wicket notification use the committed sequence', async t => {
  const send = t.mock.method(webpush,'sendNotification',async () => {})
  const {app,call} = await fixture(t)
  const sub = {endpoint:'https://fcm.googleapis.com/test',keys:{auth:'mock',p256dh:'mock'}}
  const result = await call('push',sub)
  assert.equal(result.status,200)
  assert.ok(result.data.publicKey)
  const raw = app.DB.raw
  const last = JSON.parse(raw.prepare('SELECT data FROM deliveries ORDER BY seq DESC LIMIT 1').get().data)
  const b = simulate(null,Date.now(),()=>0.05)
  b.seq = last.seq+1
  assert.ok(b.wicket)
  raw.prepare('INSERT INTO deliveries(seq,game,at,data) VALUES(?,?,?,?)').run(b.seq,b.game,b.at,JSON.stringify(b))
  for(let i=0;i<100 && !send.mock.callCount();i++) await new Promise(r=>setTimeout(r,20))
  const [target,payload] = send.mock.calls[0].arguments
  assert.deepEqual(target,sub)
  assert.equal(JSON.parse(payload).seq,b.seq)
})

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

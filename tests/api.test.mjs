import test from 'node:test'
import assert from 'node:assert/strict'
import { start } from '../server.mjs'
import { nextPick, points } from '../game/cricket.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
test('API, auth, role enforcement, lock, rates, score and durable replay', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cp-'))
  const opts = {
    host: '127.0.0.1',
    port: 0,
    file: join(dir, 'test.db'),
    env: {
      ADMIN_EMAIL: 'test-admin@example.test',
      ADMIN_PASSWORD: crypto.randomUUID(),
      LLM_LOCAL: '',
      LLM_API_KEY: '',
    },
  }
  let app = await start(opts)
  const call = async (path, body, token, status = 200) => {
    const res = await fetch(app.url + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    const obj = await res.json()
    assert.equal(res.status, status, JSON.stringify(obj).slice(0, 150))
    return obj
  }
  const prefix = 'matches/demo/'
  try {
    const html = await fetch(app.url)
    assert.equal(html.status, 200)
    assert.deepEqual(await call('health'), { status: 'ok' })
    const form = {
      email: 'tester@example.test',
      password: crypto.randomUUID(),
      name: 'Player',
      role: 'admin',
    }
    const u = await call('auth/signup', form)
    assert.equal(u.user.role, 'fan')
    await call('auth/signup', form, null, 409)
    const { token } = await call('auth/login', form)
    await call(prefix + 'simulate', {}, token, 403)
    await call(prefix + 'chat', { text: 'Hey' }, null, 401)
    const admin = await call('auth/login', {
      email: opts.env.ADMIN_EMAIL,
      password: opts.env.ADMIN_PASSWORD,
    })
    assert.equal(admin.user.role, 'admin')
    const sim = async () => (await call(prefix + 'simulate', {}, admin.token)).ball
    let b = (await call('matches')).matches[0].scoreboard
    assert.equal((await call(prefix + 'balls?since=' + (b.seq - 7))).balls.length, 7)
    while (b.over >= 17 || b.ended || b.wickets > 6 || (b.target && b.target - b.score < 70))
      b = await sim()
    const next = { ...nextPick(b), bucket: '6-10' }
    await call(prefix + 'predictions', next, token)
    await call(prefix + 'predictions', next, token, 409)
    while (b.over !== next.over) b = await sim()
    await call(prefix + 'predictions', next, token, 409)
    while (!b.endOver && !b.ended) b = await sim()
    assert.equal(
      (await call(prefix + 'leaderboard')).leaderboard[0].points,
      points(next.bucket, b.overRuns),
    )
    await call(prefix + 'chat', { text: 'you idiot' }, token, 422)
    for (const text of ['चूतिया', 'behenchod', 'f.u.c.k you'])
      await call(prefix + 'chat', { text }, token, 422)
    for (let i = 0; i < 5; i++) await call(prefix + 'chat', { text: 'hello ' + i }, token)
    await call(prefix + 'chat', { text: 'too fast' }, token, 429)
    assert.match((await call(prefix + 'ask', { question: 'Who is the top scorer?' })).answer, /off/)
    const epoch = (await call(prefix + 'sync')).epoch
    await app.close()
    app = await start(opts)
    assert.equal((await call(prefix + 'sync')).epoch, epoch)
    assert.ok((await call('matches')).matches[0].seq >= b.seq)
    assert.equal((await call(prefix + 'chat')).messages.length, 5)
    assert.equal((await call('me', null, token)).user.id, u.user.id)
    await call('auth/logout', {}, token)
    await call('me', null, token, 401)
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

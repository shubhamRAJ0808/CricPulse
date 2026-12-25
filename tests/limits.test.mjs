import test from 'node:test'
import assert from 'node:assert/strict'
import { limiter } from '../game/limits.mjs'
import { start } from '../server.mjs'

test('request windows expire, retain recent entries and cap the number of identities', () => {
  const allow = limiter(2)
  assert.ok(allow('a', 2, 0))
  assert.ok(allow('a', 2, 1))
  assert.ok(!allow('a', 2, 2))
  assert.ok(allow('b', 1, 3))
  assert.ok(!allow('c', 1, 4))
  assert.ok(allow('a', 2, 60000))
  assert.ok(allow('c', 1, 60003))
})

test('auth and Ask limits ignore forwarded IPs and separate users and routes', async t => {
  const request = global.fetch
  let moderated = 0
  t.mock.method(global, 'fetch', async (url, opts) => {
    if (url !== 'https://model.invalid/') return request(url, opts)
    if (opts.body.includes('Moderate a cricket')) {
      moderated++
      await new Promise(resolve => setTimeout(resolve, 80))
    }
    return Response.json({ choices: [{ message: { content: 'ALLOW' } }] })
  })
  const app = await start({ file: ':memory:', host: '127.0.0.1', port: 0,
    env: { LLM_LOCAL: '1', LLM_URL: 'https://model.invalid/', LLM_API_KEY: '' } })
  t.after(() => app.close())
  let i = 0
  const post = (path, body, token) => fetch(app.url + '/api/' + path, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'X-Forwarded-For': '10.0.0.' + (++i), Authorization: token ? 'Bearer ' + token : '' },
  })
  const form = { email: 'limit@example.test', name: 'Test', password: crypto.randomUUID() }
  for (let n = 0; n < 8; n++) assert.equal((await post('auth/login', form)).status, 401)
  assert.equal((await post('auth/login', form)).status, 429)
  const other = { ...form, email: 'other@example.test' }
  const { token } = await (await post('auth/signup', other)).json()
  assert.ok(token)
  assert.equal((await post('auth/login', other)).status, 200)
  for (let n = 1; n < 10; n++) assert.equal((await post('auth/signup', {})).status, 400)
  assert.equal((await post('auth/signup', form)).status, 429)
  const ask = 'matches/demo/ask'
  for (let n = 0; n < 20; n++)
    assert.equal((await post(ask, { question: 'Score?' })).status, 200)
  assert.equal((await post(ask, { question: 'Score?' })).status, 429)
  assert.equal((await post(ask, { question: 'Score?' }, token)).status, 200)
  const chat = () => post('matches/demo/chat', { text: 'Good shot!' }, token)
  const statuses = (await Promise.all(Array.from({ length: 8 }, chat))).map(r => r.status).sort()
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429, 429, 429])
  assert.equal((await chat()).status, 429)
  assert.equal(moderated, 1) // identical concurrent messages share one check
  app.DB.raw.exec('UPDATE chat SET at=at-10001')
  assert.equal((await chat()).status, 200)
})

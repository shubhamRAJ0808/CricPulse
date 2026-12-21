import test from 'node:test'
import assert from 'node:assert/strict'
import { WebSocket } from 'ws'
import { start } from '../server.mjs'
import { ballComment, abuse, answer, report } from '../game/analyst.mjs'
import { simulate } from '../game/cricket.mjs'
test('provider integration selects facts, filters abuse and verifies commentary', async () => {
  const original = global.fetch
  const env = { LLM_LOCAL: '1' }
  const b = simulate(null, 0, () => 0.9)
  let response = 'Four! A boundary for Travis Head.'
  try {
    global.fetch = async () => Response.json({ choices: [{ message: { content: response } }] })
    assert.equal(await ballComment(env, b), response)
    response = 'BLOCK'
    assert.ok(await abuse(env, 'untested message'))
    response = 'top'
    assert.match(await answer(env, 'Who leads with the bat?', [b]), /Travis Head.*4 off 1/)
    response = '2'
    assert.equal((await report(env, [b])).length, 3)
    global.fetch = async () => {
      throw Error('provider down')
    }
    assert.equal(await ballComment(env, b), b.commentary)
  } finally {
    global.fetch = original
  }
})
test('WebSocket delivers chat and sequenced replay', async () => {
  const app = await start({
    host: '127.0.0.1',
    port: 0,
    file: ':memory:',
    env: { LLM_LOCAL: '', LLM_API_KEY: '' },
  })
  const call = async (path, body, token) =>
    fetch(app.url + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }).then((r) => r.json())
  const since = (await call('matches')).matches[0].seq - 4
  const ws = new WebSocket(app.url.replace('http', 'ws') + '/ws?matchId=demo&since=' + since)
  try {
    const stream = new Promise((resolve, reject) => {
      let cursor = since
      const timer = setTimeout(() => reject(Error('No chat or replay')), 3500)
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw)
        if (msg.type === 'ball' && msg.seq !== ++cursor) return reject(Error('Out-of-order replay'))
        if (msg.type === 'chat') {
          clearTimeout(timer)
          resolve({ body: msg.message.text, received: cursor - since })
        }
      })
    })
    const { token } = await call('auth/signup', {
      email: 'fan@example.test',
      name: 'Test',
      password: crypto.randomUUID(),
    })
    await call('matches/demo/chat', { text: 'Great match' }, token)
    const result = await stream
    assert.equal(result.body, 'Great match')
    assert.ok(result.received >= 4)
  } finally {
    ws.terminate()
    await app.close()
  }
})

import { generateComment } from '../game/commentary.mjs'
import { database } from '../sqlite.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { WebSocket } from 'ws'
import { start } from '../server.mjs'
import { abuse, answer, report } from '../game/analyst.mjs'
import { simulate } from '../game/cricket.mjs'
test('provider integration selects facts, filters abuse and verifies commentary', async () => {
  const original = global.fetch
  const env = { LLM_LOCAL: '1', DB: database(':memory:') }
  const b = simulate(null, 0, () => 0.9)
  env.DB.raw.prepare('INSERT INTO deliveries(seq,game,at,data) VALUES(1,1,0,?)').run(JSON.stringify(b))
  let response = JSON.stringify(['{bowler} to {batter}: {outcome}!'])
  try {
    global.fetch = async () => Response.json({ choices: [{ message: { content: response } }] })
    await generateComment(env, b)
    assert.equal(env.DB.raw.prepare('SELECT ai FROM deliveries').get().ai, 'Jasprit Bumrah to Travis Head: Four!')
    response = 'BLOCK'
    assert.ok(await abuse(env, 'untested message'))
    response = 'top'
    assert.match(await answer(env, 'Who leads with the bat?', [b]), /Travis Head.*4 off 1/)
    response = JSON.stringify(['No wickets fell.', 'Travis Head scored 4 from 1 ball.',
      'The biggest over was over 1 with 4 runs.'])
    const recap = await report(env, [b])
    assert.equal(recap.source, 'live_ai')
    assert.equal(recap.summary.length, 3)
    assert.deepEqual(recap.summary, JSON.parse(response))
    global.fetch = async () => {
      throw Error('provider down')
    }
    await generateComment(env, simulate(b, 1, () => 0.2))
    assert.equal(env.DB.raw.prepare('SELECT count(*) n FROM ai_templates').get().n, 1)
  } finally {
    env.DB.raw.close()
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

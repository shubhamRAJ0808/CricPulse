import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { database } from '../sqlite.mjs'
import { model } from '../game/ai.mjs'
import { templateCoverage, warmTemplates, cachedComment, generateComment, validTemplate } from '../game/commentary.mjs'
import { readBall, tick } from '../game/service.mjs'
import { simulate } from '../game/cricket.mjs'

const reply = (content, headers) => Response.json({choices: [{message: {content}}]}, {headers})
const ask = (env, n) => model(env, 'ask', 'Classify', {n})
function fixture(t, overrides = {}) {
  const DB = database(':memory:')
  t.after(() => DB.raw.close())
  return { DB, LLM_API_KEY: 'placeholder', ...overrides }
}

test('shared rolling budget, feature reservations, hard ceiling and restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pulse-budget-'))
  const file = join(dir, 'quota.sqlite')
  const env = { DB: database(file), LLM_LOCAL: '1', LLM_DAILY_LIMIT: 999,
    LLM_REQUESTS_PER_MINUTE: 85, LLM_TOKENS_PER_MINUTE: 200000 }
  t.after(() => { env.DB.raw.close(); rmSync(dir, {recursive: true, force: true}) })
  const mock = t.mock.method(global, 'fetch', async () => reply('ok'))
  for (const [feature, n] of Object.entries({commentary:18, ask:30, moderation:25, summary:12})) {
    for (let i = 0; i < n; i++) assert.equal(await model(env, feature, 'test', {i}), 'ok')
    assert.equal(await model(env, feature, 'test', {i:n}), '')
  }
  env.DB.raw.close()
  env.DB = database(file)
  const restarted = {...env}
  assert.equal(await ask(restarted, 0), '')
  assert.equal(mock.mock.callCount(), 85)
  env.DB.raw.exec("UPDATE ai_attempts SET at=at-86400000 WHERE feature='ask' AND id=19")
  assert.equal(await ask(restarted, 1), 'ok')
  assert.equal(mock.mock.callCount(), 86)
})

test('one pending request per input, concurrent admission and provider options', async t => {
  const env = fixture(t, {LLM_CONCURRENCY: 1})
  const gate = Promise.withResolvers()
  const mock = t.mock.method(global, 'fetch', () => gate.promise)
  const first = ask(env, 1)
  const duplicate = ask(env, 1)
  assert.equal(await ask(env, 2), '')
  assert.equal(mock.mock.callCount(), 1)
  const [url, opts] = mock.mock.calls[0].arguments
  assert.equal(url, 'https://api.groq.com/openai/v1/chat/completions')
  const body = JSON.parse(opts.body)
  assert.equal(body.model, 'openai/gpt-oss-20b')
  assert.equal(body.reasoning_effort, 'low')
  assert.equal(body.max_completion_tokens, 400)
  assert.equal(opts.redirect, 'error')
  gate.resolve(reply('top'))
  assert.deepEqual(await Promise.all([first, duplicate]), ['top','top'])
  const local = {...env, LLM_LOCAL: '1'}
  await ask(local, 3)
  const [endpoint, options] = mock.mock.calls[1].arguments
  assert.match(endpoint, /127\.0\.0\.1:11434/)
  assert.ok(!options.headers.Authorization)
  assert.equal(JSON.parse(options.body).max_tokens, 400)
  assert.ok(!JSON.parse(options.body).reasoning_effort)
})

test('provider cooldown applies to every feature including after errors', async t => {
  const env = fixture(t)
  const mock = t.mock.method(global, 'fetch', async () => new Response(null, {
    status: 429, headers: {'retry-after': '25', 'x-ratelimit-remaining-requests':'0',
      'x-ratelimit-reset-requests':'14m24s'},
  }))
  const now = Date.now()
  assert.equal(await ask(env, 1), '')
  const db = env.DB.raw
  assert.ok(db.prepare('SELECT until_ms FROM ai_backoff').get().until_ms >= now + 864000)
  assert.equal(await model({...env}, 'summary', 'choose', []), '')
  assert.equal(mock.mock.callCount(), 1)
  db.exec('DELETE FROM ai_backoff')
  mock.mock.mockImplementation(async () => reply('top', {'x-ratelimit-remaining-tokens':'2',
    'x-ratelimit-reset-tokens':'2.295s', 'retry-after':'10'}))
  assert.equal(await ask(env, 2), 'top')
  assert.ok(db.prepare('SELECT until_ms FROM ai_backoff').get().until_ms >= now + 10000)
  db.exec('DELETE FROM ai_backoff')
  mock.mock.mockImplementation(async () => { throw Error('offline') })
  assert.equal(await ask(env, 3), '')
  assert.equal(await ask(env, 4), '')
  assert.deepEqual(db.prepare('SELECT status FROM ai_attempts ORDER BY id').all().map(x => x.status), [429,200,0])
  assert.equal(mock.mock.callCount(), 3)
})

test('minute windows, token budget and malformed responses fail closed', async t => {
  const env = fixture(t, {LLM_REQUESTS_PER_MINUTE: 1})
  const mock = t.mock.method(global, 'fetch', async () => Response.json({choices: []}))
  assert.equal(await ask({...env, LLM_TOKENS_PER_MINUTE: 10}, 0), '')
  assert.equal(mock.mock.callCount(), 0)
  assert.equal(await ask(env, 1), '')
  assert.equal(await ask(env, 2), '')
  assert.equal(mock.mock.callCount(), 1)
  env.DB.raw.exec('UPDATE ai_attempts SET at=at-60000')
  assert.equal(await ask(env, 3), '')
  assert.equal(mock.mock.callCount(), 2)
})

const variants = ['{bowler} to {batter}: {outcome}!', '{outcome}! {batter} faces {bowler}.',
  '{batter} against {bowler} - {outcome}.']

test('bootstrap is local and a slow template request never holds up a delivery', async t => {
  const env = fixture(t)
  const pending = []
  const defer = p => pending.push(p)
  const gate = Promise.withResolvers()
  const mock = t.mock.method(global, 'fetch', () => gate.promise)
  const initial = await tick(env, defer)
  assert.equal(initial.commentarySource, 'local_fallback')
  assert.equal(pending.length, 0)
  const b = await tick(env, defer, true)
  assert.ok(b.commentary)
  assert.equal(b.commentarySource, 'local_fallback')
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(mock.mock.callCount() >= 1)
  gate.resolve(reply(JSON.stringify(variants)))
  await Promise.all(pending)
  const db = env.DB.raw
  const updated = readBall(db.prepare('SELECT * FROM deliveries WHERE seq=?').get(b.seq))
  assert.equal(updated.commentarySource, 'cached_ai_template')
  assert.ok(updated.commentary.includes(b.bat) && updated.commentary.includes(b.bow))
  assert.equal(cachedComment(db, b, updated), 3)
  assert.notEqual(b.commentary, updated.commentary)
  const calls = mock.mock.callCount()
  await generateComment(env, b)
  assert.equal(mock.mock.callCount(), calls)
})

test('fresh mode validates all nine outcomes and reuses only accepted templates', async t => {
  const env = fixture(t, {LLM_COMMENTARY_MODE: 'fresh', LLM_REQUESTS_PER_MINUTE: 12,
    LLM_TOKENS_PER_MINUTE: 30000})
  const db = env.DB.raw
  const mock = t.mock.method(global, 'fetch', async () => reply(JSON.stringify(variants)))
  let seq = 0
  for (const [roll, outcome] of [[.2,'Dot ball'],[.5,'One run'],[.75,'Two runs'],[.82,'Three runs'],
    [.9,'Four'],[.97,'Six'],[.04,'Wicket'],[.01,'Wide'],[.03,'No-ball']]) {
    const b = {...simulate(null, 1, () => roll), seq: ++seq}
    db.prepare('INSERT INTO deliveries(seq,game,at,data) VALUES(?,1,1,?)').run(seq, JSON.stringify(b))
    await generateComment(env, b)
    const result = readBall(db.prepare('SELECT * FROM deliveries WHERE seq=?').get(seq))
    assert.equal(result.commentarySource, 'live_ai')
    assert.ok(result.commentary.includes(outcome))
    assert.equal(cachedComment(db, b), 3)
    assert.equal(b.commentarySource, 'cached_ai_template')
    assert.ok(b.commentary.includes(outcome))
  }
  for (const invalid of ['Smith to {batter}: {outcome}', '{bowler} to {batter}: caught!',
    '{bowler} to {batter}: {outcome} through cover', '{bowler} to {batter}: {outcome}! 100',
    '{bowler} to {bowler}: {outcome}', '{batter} faces {bowler}: {outcome}! Six!'])
    assert.equal(validTemplate(invalid), false)
  mock.mock.mockImplementation(async () => reply('["{bowler} to {batter}: {outcome}! Smith"]'))
  await generateComment(env, {...simulate(null, 0), seq: 10})
  assert.equal(db.prepare('SELECT count(*) n FROM ai_templates').get().n, 27)
})

test('timeout aborts once and releases the lease without refunding the attempt', async t => {
  const env = fixture(t, {LLM_TIMEOUT_MS: 100})
  const mock = t.mock.method(global, 'fetch', (_, {signal}) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(reply('unexpected')), 1500)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(signal.reason)
    }, {once: true})
  }))
  assert.equal(await ask(env, 1), '')
  const row = env.DB.raw.prepare('SELECT * FROM ai_attempts').get()
  assert.equal(row.busy_until, 0)
  assert.equal(row.status, 0)
  assert.equal(await ask(env, 2), '')
  assert.equal(mock.mock.callCount(), 1)
})

test('one budgeted warm-up covers nine outcomes, repeats and restart without network', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pulse-warm-'))
  const file = join(dir, 'test.db')
  const env = {DB:database(file), LLM_LOCAL:'1', LLM_COMMENTARY_LIMIT:1}
  t.after(() => {
    env.DB.raw.close()
    rmSync(dir,{recursive:true,force:true,maxRetries:4})
  })
  const mock = t.mock.method(global, 'fetch', async () =>
    reply(JSON.stringify({templates:[variants[0], 'Invented name and score']})))
  assert.equal(await warmTemplates(env), true)
  assert.equal(mock.mock.callCount(),1)
  assert.equal(env.DB.raw.prepare("SELECT count(*) AS n FROM ai_attempts WHERE feature='commentary'").get().n,1)
  env.DB.raw.close()
  env.DB = database(file)
  env.DB.raw.exec("DELETE FROM ai_templates WHERE outcome='Nb'")
  assert.equal(await warmTemplates(env), true)
  const cache = templateCoverage(env.DB.raw)
  assert.equal(cache.size,9)
  for(const [value,lines] of cache){
    assert.deepEqual(lines,[variants[0]])
    const ball = {seq:1,value,bat:'Head',bow:'Bumrah'}
    cachedComment(env.DB.raw,ball)
    const next = {seq:2,value,bat:'Head',bow:'Bumrah'}
    cachedComment(env.DB.raw,next,ball)
    assert.equal(next.commentarySource,'cached_ai_template')
    assert.match(next.commentary,/Bumrah to Head/)
  }
  await tick(env,()=>{})
  assert.equal(env.DB.raw.prepare("SELECT count(*) n FROM deliveries WHERE json_extract(data,'$.commentarySource')='cached_ai_template'").get().n,181)
  assert.equal(mock.mock.callCount(),1)
})

test('invalid cache, malformed warm-up and exhausted quota keep honest local commentary', async t => {
  const env=fixture(t,{LLM_COMMENTARY_LIMIT:1})
  env.DB.raw.exec("INSERT INTO ai_templates VALUES('4','invented')")
  const mock=t.mock.method(global,'fetch',async()=>reply('["invalid"]'))
  assert.equal(await warmTemplates(env),false)
  assert.equal(await warmTemplates(env),false)
  assert.equal(mock.mock.callCount(),1)
  assert.equal((await tick(env,()=>{})).commentarySource,'local_fallback')
  assert.equal([...templateCoverage(env.DB.raw).values()].flat().length,0)
})

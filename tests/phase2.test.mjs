import test from 'node:test'
import assert from 'node:assert/strict'
import { database } from '../sqlite.mjs'
import { answer, report, abuse } from '../game/analyst.mjs'
import { cachedComment, generateComment, validTemplate } from '../game/commentary.mjs'
import { simulate, highlightOptions, highlights, rate } from '../game/cricket.mjs'
import { readBall, summarize } from '../game/service.mjs'

function fixture(t, content) {
  const DB = database(':memory:')
  const db = DB.raw
  t.after(() => db.close())
  const mock = t.mock.method(global, 'fetch', async () =>
    Response.json({choices:[{finish_reason:'stop', message:{content}}]}))
  const insert = db.prepare('INSERT INTO deliveries(seq,game,at,data) VALUES(?,?,?,?)')
  let ball
  while (!ball?.ended) {
    const i = ball?.seq || 0
    ball = simulate(ball, i, () => i < 2 ? .9 : i % 19 === 0 ? .04 : i % 11 === 0 ? .97 : i % 5 === 0 ? .9 : i % 3 === 0 ? .5 : .2)
    insert.run(ball.seq, ball.game, ball.at, JSON.stringify(ball))
  }
  const balls = db.prepare('SELECT * FROM deliveries ORDER BY seq').all().map(readBall)
  return { env: {DB, LLM_API_KEY:'placeholder'}, db, balls, mock }
}

test('offline replay of Groq completion with missing array closer validates each task independently', async t => {
  // Exact non-sensitive response to the combined classification and commentary probe.
  const { env, db, balls, mock } = fixture(t, '{"intent":"rate","templates":["{bowler} to {batter}: {outcome}!","{batter} against {bowler}: {outcome}!","{bowler} delivers to {batter}: {outcome}!"}')
  const last = balls.at(-1)
  const result = await answer(env, 'How fast are they scoring?', balls)
  assert.ok(result.includes(rate(last.score, last.legalBalls)))
  await generateComment({...env, LLM_COMMENTARY_MODE:'fresh'}, balls[0])
  const fresh = readBall(db.prepare('SELECT * FROM deliveries WHERE seq=1').get())
  assert.equal(fresh.commentarySource, 'live_ai')
  assert.equal(fresh.commentary, 'Travis Head against Jasprit Bumrah: Four!')
  const rows = db.prepare('SELECT template FROM ai_templates WHERE outcome=?').all('4')
  assert.equal(rows.length, 3)
  assert.ok(rows.every(r => validTemplate(r.template)))
  const calls = mock.mock.callCount()
  assert.equal(cachedComment(db, balls[1], fresh), 3)
  assert.equal(balls[1].commentarySource, 'cached_ai_template')
  assert.equal(balls[1].commentary, 'Jasprit Bumrah to Travis Head: Four!')
  assert.equal(mock.mock.callCount(), calls)
})

test('a malformed envelope cannot authorize invented names, numbers or unsupported intents', async t => {
  const { env, db, balls } = fixture(t, '{"intent":"score","templates":["Smith to {batter}: 100!"}')
  assert.match(await answer(env, 'How fast are they scoring?', balls), /verify/)
  await generateComment(env, balls[0])
  assert.equal(db.prepare('SELECT count(*) n FROM ai_templates').get().n, 0)
})

test('summary stores and emits only the three verified highlights for the correct game', async t => {
  const lines = ['Josh Inglis scored 54 from 43 balls.', 'Rinku Singh took 2 for 30.',
    'The biggest over was over 6 with 14 runs.']
  const { env, db, balls } = fixture(t, JSON.stringify(lines))
  const last = balls.at(-1)
  let pushed
  env.onReport = value => { pushed = value }
  await summarize(env, last)
  const row = db.prepare('SELECT * FROM reports').get()
  assert.deepEqual({...row}, pushed)
  assert.deepEqual(JSON.parse(row.summary), lines)
  assert.equal(row.source, 'live_ai')
  assert.equal(row.game, last.game)
  assert.equal(row.innings, last.innings)
  assert.ok(highlightOptions(balls).every(group => group.some(line => lines.includes(line))))
})

test('invented or duplicated summary facts fall back to the scorecard', async t => {
  const { env, balls } = fixture(t, '["No wickets fell.","No wickets fell.","Smith scored 100."]')
  assert.deepEqual(await report(env, balls), {summary:highlights(balls), source:'local_fallback'})
})

test('model moderation can block harassment missed by the local rules', async t => {
  const { env, mock } = fixture(t, 'BLOCK')
  const text = 'You are worthless trash and everyone here should bully you until you quit.'
  assert.equal(await abuse({}, text), false)
  assert.equal(await abuse(env, text), true)
  assert.equal(mock.mock.callCount(), 1)
})

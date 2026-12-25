import { generateComment } from '../game/commentary.mjs'
import { database } from '../sqlite.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { stats, simulate, points, overs, nextPick } from '../game/cricket.mjs'
import { answer, abuse } from '../game/analyst.mjs'
test('only legal balls count, extras, strike and free hit survive a wide', () => {
  let b = simulate(null, 0, () => 0.035)
  assert.equal(b.wickets, 1)
  b = simulate(b, 0, () => 0.03)
  assert.equal(b.extra, 'Nb')
  b = simulate(b, 0, () => 0.01)
  assert.equal(b.extra, 'Wd')
  b = simulate(b, 0, () => 0.05)
  assert.equal(b.wickets, 1)
  assert.equal(b.overs, '0.2')
  assert.equal(b.score, 2)
  b = simulate(b, 0, () => 0.55)
  assert.deepEqual(b.pair, [1, 2])
  for (let i = 0; i < 3; i++) b = simulate(b, 0, () => 0.2)
  assert.equal(b.overs, '1.0')
  assert.deepEqual(b.pair, [2, 1])
})
test('boundaries and points', () => {
  assert.deepEqual(
    [5, 6, 10, 11].map((x) => points('0-5', x)),
    [10, 3, 3, 0],
  )
  assert.deepEqual(
    [5, 6, 10, 11].map((x) => points('6-10', x)),
    [3, 10, 10, 3],
  )
  assert.deepEqual(
    [5, 6, 10, 11].map((x) => points('11+', x)),
    [0, 3, 3, 10],
  )
})
test('two innings roll over to a new game without resetting the cursor', () => {
  let b
  for (let i = 1; i <= 120; i++) b = simulate(b, 0, () => 0.2)
  assert.equal(b.ended, true)
  assert.deepEqual(nextPick(b), { game: 1, innings: 2, over: 1 })
  b = simulate(b, 0, () => 0.6)
  assert.equal(b.target, 1)
  assert.equal(b.ended, true)
  b = simulate(b, 0, () => 0.97)
  assert.equal(b.seq, 122)
  assert.equal(b.game, 2)
  assert.equal(b.score, 6)
})
test('10,000 deliveries always balance the scorecard', () => {
  let last,
    balls = []
  for (let i = 1; i <= 10000; i++) {
    const b = simulate(last, i)
    assert.ok(b.bat && b.bow)
    if (last?.ended) balls = []
    balls.push(b)
    assert.equal(i, b.seq)
    if (b.endOver || b.ended) {
      const s = stats(balls)
      assert.equal(s.batters.reduce((v, x) => x.r + v, 0) + s.extras, b.score)
      assert.equal(
        s.bowlers.reduce((v, x) => x.r + v, 0),
        b.score,
      )
      assert.equal(
        s.bowlers.reduce((v, x) => x.n + v, 0),
        b.legalBalls,
      )
      assert.equal(s.outs.length, b.wickets)
      assert.equal(b.overs, overs(b.legalBalls))
    }
    last = b
  }
})
test('match-only answers, moderation, guard against invented numbers', async () => {
  const b = simulate(null, 0, () => 0.95)
  assert.match(await answer({}, 'Who is the top scorer?', [b]), /Travis Head.*6 off 1/)
  assert.match(await answer({}, 'Who will win?', [b]), /can’t verify/)
  assert.match(await answer({}, 'Weather?', [b]), /can’t verify/)
  assert.ok(await abuse({}, 'you idiot'))
  assert.ok(!(await abuse({}, 'Good shot!')))
  const old = global.fetch
  try {
    global.fetch = async () =>
      Response.json({ choices: [{ message: { content: 'Six! A 917 run partnership.' } }] })
    const DB = database(':memory:')
    await generateComment({ LLM_LOCAL: true, DB }, b)
    assert.equal(DB.raw.prepare('SELECT count(*) n FROM ai_templates').get().n, 0)
    DB.raw.close()
  } finally {
    global.fetch = old
  }
})

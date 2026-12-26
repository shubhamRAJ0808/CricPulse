import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { database } from '../sqlite.mjs'
import { nextPick, simulate } from '../game/cricket.mjs'
import { ranks, tick } from '../game/service.mjs'

const dot = 0.2
const wicket = 0.05

// Build the prefix with the real engine. The seed fixes the next tick's roll.
function prepare(DB, seed, rolls) {
  const db = DB.raw
  const at = Date.now() + 60_000
  db.prepare('INSERT INTO timeline VALUES(1,?,?)').run(at, seed)
  const put = db.prepare('INSERT INTO deliveries(seq,game,at,data) VALUES(?,?,?,?)')
  let ball
  for (const roll of rolls) {
    ball = simulate(ball, at, () => roll)
    put.run(ball.seq, ball.game, ball.at, JSON.stringify(ball))
  }
  return ball
}

function pick(DB, uid, { game, innings, over }, bucket = '0-5') {
  DB.raw.prepare('INSERT OR IGNORE INTO fans(id,name,email,salt,hash,role) VALUES(?,?,?,?,?,?)')
    .run(uid, uid, uid + '@example.test', '', '', 'fan')
  DB.raw.prepare('INSERT INTO picks(uid,game,innings,over,bucket) VALUES(?,?,?,?,?)')
    .run(uid, game, innings, over, bucket)
}

const nineDown = Array(9).fill(wicket)
const chase = [...nineDown, dot, dot, wicket, ...Array(11).fill(dot)]
for (const [name, rolls, seed, innings, endOver] of [
  ['first innings all out on ball six', [...nineDown, dot, dot], 19, 1, true],
  ['chase won on ball six', chase, 1, 2, true],
  ['first innings all out mid-over', [...nineDown, dot], 34, 1, false],
]) {
  test(name + ' voids only unplayed picks and scores the final over once', async t => {
    const DB = database(':memory:')
    t.after(() => DB.raw.close())
    const before = prepare(DB, seed, rolls)
    assert.equal(before.ended, false)
    const future = nextPick(before)
    assert.deepEqual(future, { game: 1, innings, over: 3 })
    pick(DB, 'exact', before)
    pick(DB, 'adjacent', before, '6-10')
    pick(DB, 'miss', before, '11+')
    pick(DB, 'exact', future)
    pick(DB, 'void-only', future)
    pick(DB, 'other-game', { ...future, game: 2 })
    pick(DB, 'other-innings', { ...future, innings: 3 - innings })

    // Both writers see the same tip. Reapplying settlement must be harmless.
    const advance = () => tick({ DB }, () => {}, true)
    const [last, duplicate] = await Promise.all([advance(), advance()])
    assert.equal(last.seq, before.seq + 1)
    assert.equal(duplicate.seq, last.seq)
    assert.equal(last.ended, true)
    assert.equal(last.endOver, endOver)
    assert.equal(last.ball, endOver ? 6 : 5)
    if (innings === 1) assert.equal(last.wickets, 10)
    else assert.equal(last.score, last.target)

    const pending = DB.raw.prepare('SELECT uid FROM picks WHERE points IS NULL ORDER BY uid').all()
    assert.deepEqual(pending.map(p => p.uid), ['other-game', 'other-innings'])
    const scored = DB.raw.prepare('SELECT runs,points FROM picks WHERE points IS NOT NULL ORDER BY points DESC').all()
    assert.deepEqual(scored.map(p => [p.runs, p.points]), [10, 3, 0].map(n => [last.overRuns, n]))
    const standings = await ranks(DB)
    assert.deepEqual(standings.map(r => [r.id, r.points, r.played, r.hits]), [
      ['exact', 10, 1, 1], ['adjacent', 3, 1, 0], ['miss', 0, 1, 0],
    ])
  })
}

test('an ordinary sixth ball leaves the next over open for settlement', async t => {
  const DB = database(':memory:')
  t.after(() => DB.raw.close())
  const before = prepare(DB, 0, Array(11).fill(dot))
  pick(DB, 'fan', nextPick(before))
  const last = await tick({ DB }, () => {}, true)
  assert.equal(last.endOver, true)
  assert.equal(last.ended, false)
  assert.equal(DB.raw.prepare('SELECT points FROM picks').get().points, null)
  assert.deepEqual(await ranks(DB), [])
})

test('reopening a legacy database voids stranded picks and preserves valid picks on every restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pulse-picks-'))
  const file = join(dir, 'match.sqlite')
  let DB = database(file)
  t.after(() => {
    if (DB.raw.isOpen) DB.raw.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
  })
  const last = prepare(DB, 0, [...chase, 0.5])
  assert.equal(last.ended && last.endOver, true)
  pick(DB, 'fan', last)
  DB.raw.exec('UPDATE picks SET points=10, runs=1')
  for (const innings of [1, 2]) pick(DB, 'fan', { game: 1, innings, over: 3 })
  pick(DB, 'fan', nextPick(last))
  for (let i = 0; i < 2; i++) {
    DB.raw.close()
    DB = database(file)
    const rows = DB.raw.prepare('SELECT game,innings,over,points FROM picks ORDER BY game,innings,over').all()
    assert.deepEqual(rows.map(p => [p.game, p.innings, p.over, p.points]), [
      [1, 2, 2, 10], [2, 1, 1, null],
    ])
    assert.equal((await ranks(DB))[0].played, 1)
  }
})

for (const innings of [1, 2]) {
  test('over 20 of innings ' + innings + ' preserves the next innings or game pick', async t => {
    const DB = database(':memory:')
    t.after(() => DB.raw.close())
    const before = prepare(DB, 0, Array(innings * 120 - 1).fill(dot))
    const future = nextPick(before)
    pick(DB, 'fan', future)
    const last = await tick({ DB }, () => {}, true)
    assert.equal(last.ended && last.endOver, true)
    assert.deepEqual(nextPick(last), future)
    const saved = DB.raw.prepare('SELECT game,innings,over,points FROM picks').get()
    assert.deepEqual({ ...saved }, { ...future, points: null })
  })
}

test('a failed cancellation rolls back the delivery and final-over points together', async t => {
  const DB = database(':memory:')
  t.after(() => DB.raw.close())
  const before = prepare(DB, 1, chase)
  pick(DB, 'fan', before)
  pick(DB, 'fan', nextPick(before))
  DB.raw.exec(`CREATE TRIGGER fail_void BEFORE DELETE ON picks
    BEGIN SELECT RAISE(ABORT, 'void failed'); END`)
  const advance = () => tick({ DB }, () => {}, true)
  await assert.rejects(advance, /void failed/)
  assert.equal(DB.raw.prepare('SELECT max(seq) AS seq FROM deliveries').get().seq, before.seq)
  assert.equal(DB.raw.prepare('SELECT count(*) AS n FROM picks WHERE points IS NULL').get().n, 2)
  DB.raw.exec('DROP TRIGGER fail_void')
  await advance()
  assert.equal(DB.raw.prepare('SELECT count(*) AS n FROM picks').get().n, 1)
  assert.equal((await ranks(DB))[0].points, 10)
})

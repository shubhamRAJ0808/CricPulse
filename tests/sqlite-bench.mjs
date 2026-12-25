// Local disk only. Same simulated rows, order and transaction boundaries in every trial.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { database } from '../sqlite.mjs'
import { simulate, period } from '../game/cricket.mjs'

let previous = null
const rows = Array.from({length:1200}, (_,i) => {
  previous = simulate(previous, 1700000000000 + i*period, () => ((i*73+11)%997)/997)
  return [previous.seq, previous.game, previous.at, JSON.stringify(previous)]
})
function stats(values) {
  const sorted = values.toSorted((a,b)=>a-b)
  const round = x => +x.toFixed(3)
  return {n:values.length, p95:round(sorted[Math.ceil(sorted.length*.95)-1]), max:round(sorted.at(-1))}
}
for (const interval of [0,100]) for (const mode of ['FULL','NORMAL']) {
  const dir = mkdtempSync(join(tmpdir(),'pulse-checkpoint-'))
  const db = database(join(dir,'match.db'),mode)
  try {
    const cmd = db.prepare('INSERT INTO deliveries(seq,game,at,data) VALUES(?,?,?,?)')
    const checkpoint = db.raw.prepare('PRAGMA wal_checkpoint(PASSIVE)')
    const commits = [], checkpoints = []
    let frames = 0
    const start = performance.now()
    for (const row of rows) {
      commits.push(db.batch([cmd.bind(...row)]).sqlite.commitMs)
      if (interval && commits.length % interval === 0) {
        const before = performance.now()
        frames += checkpoint.get().checkpointed
        checkpoints.push(performance.now()-before)
      }
    }
    const elapsedMs = Math.round(performance.now()-start)
    const before = performance.now()
    const tail = checkpoint.get()
    const tailMs = performance.now()-before
    assert.equal(db.raw.prepare('SELECT count(*) AS n FROM deliveries').get().n, rows.length)
    assert.equal(db.raw.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    console.log({mode, interval, elapsedMs, commitMs:stats(commits),
      passiveMs:interval ? stats(checkpoints) : null, frames, tail, tailMs})
  } finally {
    db.raw.close()
    rmSync(dir,{recursive:true,force:true,maxRetries:4})
  }
}

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { database } from '../sqlite.mjs'

test('synchronous mode rejects OFF, numeric aliases and arbitrary SQL', () => {
  for (const mode of ['OFF', '0', 0, '', null, 'NORMAL; PRAGMA synchronous=OFF'])
    assert.throws(() => database(':memory:', mode), /FULL or NORMAL/)
})

for (const mode of [undefined, 'FULL', 'NORMAL']) {
  test('disk WAL, rollback and reopen with ' + (mode ?? 'default'), t => {
    const dir = mkdtempSync(join(tmpdir(), 'pulse-mode-'))
    const file = join(dir, 'match.db')
    let db = database(file, mode)
    t.after(() => {
      db.raw.close()
      rmSync(dir, {recursive:true, force:true, maxRetries:4})
    })
    assert.equal(db.raw.prepare('PRAGMA synchronous').get().synchronous, mode === 'NORMAL' ? 1 : 2)
    assert.equal(db.raw.prepare('PRAGMA journal_mode').get().journal_mode, 'wal')
    const insert = n => db.prepare('INSERT INTO deliveries(seq,game,at,data) VALUES(?,1,1,?)').bind(n,'{}')
    db.batch([insert(1)])
    assert.throws(() => db.batch([insert(2),insert(1)]), /UNIQUE/)
    assert.equal(db.raw.isTransaction, false)
    db.raw.close()
    db = database(file, mode)
    assert.deepEqual(db.raw.prepare('SELECT seq FROM deliveries').all().map(r=>r.seq), [1])
    assert.equal(db.raw.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  })
}

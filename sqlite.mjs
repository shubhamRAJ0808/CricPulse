import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
// A small adapter keeps the match service identical on D1 and Node SQLite.
export function database(filename, synchronous = 'FULL') {
  if (synchronous !== 'FULL' && synchronous !== 'NORMAL')
    throw new Error('SQLITE_SYNCHRONOUS must be FULL or NORMAL')
  const raw = new DatabaseSync(filename)
  raw.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=' + synchronous)
  if (filename !== ':memory:' && raw.prepare('PRAGMA journal_mode').get().journal_mode !== 'wal') {
    raw.close()
    throw new Error('Persistent SQLite requires WAL')
  }
  if (!raw.prepare("SELECT name FROM sqlite_master WHERE name='deliveries'").get()) {
    raw.exec('BEGIN;' + readFileSync(new URL('./schema.sql', import.meta.url), 'utf8') + ';COMMIT;')
  }
  if (!raw.prepare('PRAGMA table_info(reports)').all().some(col => col.name === 'source'))
    raw.exec("ALTER TABLE reports ADD COLUMN source TEXT")
  // Idempotent on both new installations and databases from Phase 1.
  raw.exec(readFileSync(new URL('./ai.sql', import.meta.url), 'utf8'))
  // Older versions left next-over picks pending when an innings ended on ball six.
  // Check only games with pending picks and read each finish once, across all fans.
  raw.exec(`
    WITH finishes AS MATERIALIZED (
      SELECT game, json_extract(data, '$.innings') AS innings, json_extract(data, '$.over') AS last_over
      FROM deliveries
      WHERE game IN (SELECT DISTINCT game FROM picks WHERE points IS NULL)
        AND json_extract(data, '$.ended') = 1
    )
    DELETE FROM picks
    WHERE points IS NULL AND EXISTS (
      SELECT 1 FROM finishes f
      WHERE f.game = picks.game AND f.innings = picks.innings AND f.last_over < picks.over
    )
  `)
  return {
    raw,
    prepare(query) {
      const stmt = raw.prepare(query)
      let args = []
      return {
        bind(...values) {
          args = values
          return this
        },
        first() {
          return stmt.get(...args) || null
        },
        all() {
          return { results: stmt.all(...args) }
        },
        run() {
          const m = stmt.run(...args)
          return { meta: { changes: m.changes, last_row_id: m.lastInsertRowid } }
        },
      }
    },
    batch(commands) {
      const start = performance.now()
      raw.exec('BEGIN IMMEDIATE')
      const begun = performance.now()
      try {
        const statementMs = []
        const result = commands.map(cmd => {
          const before = performance.now()
          const value = cmd.run()
          statementMs.push(performance.now() - before)
          return value
        })
        const committing = performance.now()
        raw.exec('COMMIT')
        result.sqlite = { beginMs: begun - start, statementMs, commitMs: performance.now() - committing }
        return result
      } catch (e) {
        if (raw.isTransaction) raw.exec('ROLLBACK')
        throw e
      }
    },
  }
}

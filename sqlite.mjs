import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
// A small adapter keeps the match service identical on D1 and Node SQLite.
export function database(filename) {
  const raw = new DatabaseSync(filename)
  raw.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000')
  if (!raw.prepare("SELECT name FROM sqlite_master WHERE name='deliveries'").get()) {
    raw.exec('BEGIN;' + readFileSync(new URL('./schema.sql', import.meta.url), 'utf8') + ';COMMIT;')
  }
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
      raw.exec('BEGIN IMMEDIATE')
      try {
        const result = commands.map((cmd) => cmd.run())
        raw.exec('COMMIT')
        return result
      } catch (e) {
        raw.exec('ROLLBACK')
        throw e
      }
    },
  }
}

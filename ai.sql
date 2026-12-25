CREATE TABLE IF NOT EXISTS ai_attempts (
  id INTEGER PRIMARY KEY,
  feature TEXT NOT NULL,
  at INTEGER NOT NULL,
  tokens INTEGER NOT NULL,
  busy_until INTEGER NOT NULL,
  task TEXT,
  status INTEGER
);
CREATE INDEX IF NOT EXISTS ai_time ON ai_attempts(at);
CREATE TABLE IF NOT EXISTS ai_backoff (
  id INTEGER PRIMARY KEY CHECK(id=1),
  until_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_templates (
  outcome TEXT NOT NULL,
  template TEXT NOT NULL,
  PRIMARY KEY(outcome, template)
);

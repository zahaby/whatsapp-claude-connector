-- School Desk usage log (Cloudflare D1). Apply once:
--   npx wrangler d1 execute school-desk-logs --remote --file=schema.sql
-- No IP addresses or names are stored; "sid" is the anonymous 12-hour visitor session.

CREATE TABLE IF NOT EXISTS events (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  ts     TEXT NOT NULL,          -- UTC ISO time
  kind   TEXT NOT NULL,          -- page | verify_ok | verify_fail | limit_visitor | limit_daily
  sid    TEXT,                   -- anonymous visitor session (null before the human check)
  detail TEXT
);
CREATE INDEX IF NOT EXISTS events_ts ON events (ts);
CREATE INDEX IF NOT EXISTS events_kind_ts ON events (kind, ts);

CREATE TABLE IF NOT EXISTS qa (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  ts            TEXT NOT NULL,   -- UTC ISO time
  sid           TEXT,
  question      TEXT NOT NULL,   -- the parent's latest message
  answer        TEXT,            -- null when there was an error
  error         TEXT,            -- error code shown to the parent, if any
  ms            INTEGER,         -- time to answer
  model         TEXT,
  input_tokens  INTEGER,
  output_tokens INTEGER,
  cache_read    INTEGER,
  from_label    TEXT             -- newest school update the answer was based on
);
CREATE INDEX IF NOT EXISTS qa_ts ON qa (ts);

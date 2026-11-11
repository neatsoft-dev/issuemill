/**
 * The old engine's DDL for the mirrored tables, as `sqlite3 .schema` printed it from the live file
 * on 2026-11-12, so tests build a SQLite database of the same shape.
 *
 * @module
 */

/** Every mirrored table, created on an empty SQLite database. */
export const OLD_ENGINE_DDL = `
CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mode INTEGER NOT NULL,
  model TEXT NOT NULL,
  effort TEXT NOT NULL,
  cwd TEXT NOT NULL,
  parent TEXT,
  issue TEXT,
  deadline_sec INTEGER NOT NULL,
  budget_usd REAL NOT NULL,
  max_turns INTEGER NOT NULL,
  allow TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  status TEXT NOT NULL,
  activity TEXT,
  cost_micros INTEGER,
  turns INTEGER,
  result TEXT,
  events_offset INTEGER NOT NULL DEFAULT 0
, project TEXT) STRICT;
CREATE TABLE events (
  run_id TEXT NOT NULL REFERENCES runs(id),
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL
) STRICT;
CREATE INDEX events_by_run ON events(run_id, at);
CREATE TABLE queue (
  issue TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  source TEXT NOT NULL,
  rank INTEGER NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT,
  run_id TEXT,
  planned_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, handoff TEXT, waits_on TEXT, exclusive INTEGER NOT NULL DEFAULT 0, merges TEXT) STRICT;
CREATE TABLE projects (
  name TEXT PRIMARY KEY,
  repo TEXT NOT NULL,
  added_at TEXT NOT NULL,
  position INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS "project_limits" (
  project TEXT PRIMARY KEY,
  max_leads INTEGER NOT NULL CHECK (max_leads >= 0),
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE limit_changes (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  old INTEGER NOT NULL,
  new INTEGER NOT NULL,
  at TEXT NOT NULL
) STRICT;
CREATE TABLE budget_changes (
  id TEXT PRIMARY KEY,
  old INTEGER NOT NULL,
  new INTEGER NOT NULL,
  at TEXT NOT NULL
) STRICT;
CREATE TABLE load_holds (
  at TEXT NOT NULL,
  load REAL NOT NULL,
  cpus INTEGER NOT NULL
) STRICT;
CREATE TABLE waiting (
  project TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  reason TEXT NOT NULL,
  author TEXT NOT NULL,
  since TEXT NOT NULL,
  PRIMARY KEY (project, url)
) STRICT;
CREATE TABLE waiting_checks (
  repo TEXT PRIMARY KEY,
  checked_at TEXT NOT NULL,
  error TEXT
) STRICT;
CREATE TABLE asks (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  issue TEXT,
  run_id TEXT,
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  question TEXT NOT NULL,
  options TEXT NOT NULL DEFAULT '[]',
  context TEXT NOT NULL DEFAULT '',
  url TEXT,
  created_at TEXT NOT NULL,
  answer TEXT,
  answered_at TEXT,
  closed_at TEXT,
  commented_at TEXT,
  UNIQUE (source, kind, question)
) STRICT;
CREATE INDEX asks_open ON asks(closed_at, created_at);
CREATE TABLE issue_links (
  from_issue TEXT NOT NULL,
  to_issue TEXT NOT NULL,
  kind TEXT NOT NULL,
  open INTEGER,
  seen_at TEXT NOT NULL,
  PRIMARY KEY (from_issue, to_issue, kind)
) STRICT;
CREATE TABLE lessons (
  id TEXT PRIMARY KEY,
  run_id TEXT,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  minutes REAL,
  tokens INTEGER,
  detail TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  closed_reason TEXT
) STRICT;
CREATE TABLE pushes (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  run_id TEXT
) STRICT;
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
`

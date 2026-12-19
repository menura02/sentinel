-- Sentinel 0001: core tables for v0.1 (uptime, alerts, dashboard).
-- Security tables (script_baseline, dns_baseline, cert_baseline, findings, scores,
-- heartbeats) arrive in later migrations with their roadmap items.
-- All timestamps are Unix epoch milliseconds (INTEGER, UTC).

-- Monitored websites.
CREATE TABLE sites (
  id             INTEGER PRIMARY KEY,
  name           TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  url            TEXT    NOT NULL CHECK (url LIKE 'http://_%' OR url LIKE 'https://_%'),
  interval_min   INTEGER NOT NULL DEFAULT 5 CHECK (interval_min IN (1, 5, 15, 30, 60)),
  keyword        TEXT,                -- word that must appear on the page (optional)
  error_keyword  TEXT,                -- word that must NOT appear on the page (optional)
  maintenance    INTEGER NOT NULL DEFAULT 0 CHECK (maintenance IN (0, 1)),
  active         INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),   -- 0 = paused
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

-- One row per check. Kept for 30 days (settings.checks_retention_days).
CREATE TABLE checks (
  id           INTEGER PRIMARY KEY,
  site_id      INTEGER NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  ts           INTEGER NOT NULL,
  ok           INTEGER NOT NULL CHECK (ok IN (0, 1)),
  status_code  INTEGER,
  response_ms  INTEGER,
  retried      INTEGER NOT NULL DEFAULT 0 CHECK (retried IN (0, 1)),
  error        TEXT
);
CREATE INDEX checks_site_ts ON checks (site_id, ts);
CREATE INDEX checks_ts ON checks (ts);

-- Latest state per site, updated on every check.
CREATE TABLE site_state (
  site_id                INTEGER PRIMARY KEY REFERENCES sites (id) ON DELETE CASCADE,
  status                 TEXT    NOT NULL DEFAULT 'UNKNOWN'
                         CHECK (status IN ('UP', 'DOWN', 'MAINTENANCE', 'PAUSED', 'UNKNOWN')),
  consecutive_failures   INTEGER NOT NULL DEFAULT 0,
  consecutive_successes  INTEGER NOT NULL DEFAULT 0,
  consecutive_slow       INTEGER NOT NULL DEFAULT 0,
  last_check_at          INTEGER,
  next_check_at          INTEGER,
  last_status_code       INTEGER,
  last_response_ms       INTEGER,
  last_error             TEXT,
  keyword_ok             INTEGER CHECK (keyword_ok IN (0, 1)),
  headers                TEXT,          -- JSON array of security header names seen in the last check
  updated_at             INTEGER NOT NULL
);
CREATE INDEX site_state_next_check ON site_state (next_check_at);

-- Opened and closed incidents, used for alerts, reminders, timelines and reports.
CREATE TABLE incidents (
  id                INTEGER PRIMARY KEY,
  site_id           INTEGER NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  kind              TEXT    NOT NULL CHECK (kind IN ('down', 'slow', 'keyword', 'header_lost')),
  cause             TEXT,
  opened_at         INTEGER NOT NULL,
  closed_at         INTEGER,
  last_reminder_at  INTEGER,
  reminder_count    INTEGER NOT NULL DEFAULT 0,
  CHECK (closed_at IS NULL OR closed_at >= opened_at)
);
-- At most one open incident of each kind per site.
CREATE UNIQUE INDEX incidents_one_open ON incidents (site_id, kind) WHERE closed_at IS NULL;
CREATE INDEX incidents_site_opened ON incidents (site_id, opened_at);

-- Alert destinations. The chat id or email address itself lives in a Wrangler secret;
-- this table stores only the secret's name, so no API response can leak it.
CREATE TABLE channels (
  id           INTEGER PRIMARY KEY,
  type         TEXT    NOT NULL CHECK (type IN ('telegram', 'email')),
  name         TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  secret_name  TEXT    NOT NULL UNIQUE CHECK (secret_name GLOB '[A-Z]*' AND secret_name NOT GLOB '*[^A-Z0-9_]*'),
  enabled      INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at   INTEGER NOT NULL
);

-- Alert history and deduplication: an alert with an existing dedup_key is never sent again.
CREATE TABLE events (
  id           INTEGER PRIMARY KEY,
  ts           INTEGER NOT NULL,
  site_id      INTEGER REFERENCES sites (id) ON DELETE SET NULL,
  incident_id  INTEGER REFERENCES incidents (id) ON DELETE SET NULL,
  channel_id   INTEGER REFERENCES channels (id) ON DELETE SET NULL,
  type         TEXT    NOT NULL,      -- e.g. down, recovered, still_down, slow, keyword, header_lost, test
  dedup_key    TEXT    NOT NULL UNIQUE,
  status       TEXT    NOT NULL CHECK (status IN ('sent', 'failed', 'suppressed')),
  detail       TEXT                   -- JSON; never contains secrets
);
CREATE INDEX events_site_ts ON events (site_id, ts);

-- Key/value settings with defaults.
CREATE TABLE settings (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);
INSERT INTO settings (key, value) VALUES
  ('language',               'tr'),
  ('theme',                  'system'),
  ('fail_confirm_count',     '2'),
  ('recover_confirm_count',  '2'),
  ('slow_threshold_ms',      '1500'),
  ('slow_confirm_count',     '3'),
  ('reminder_first_min',     '30'),
  ('reminder_repeat_min',    '120'),
  ('checks_retention_days',  '30');

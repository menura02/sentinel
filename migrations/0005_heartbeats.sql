-- Sentinel 0005: heartbeat monitoring.
-- Tokens are 32 random bytes; only their SHA-256 hash (hex) is stored.

CREATE TABLE heartbeats (
  id               INTEGER PRIMARY KEY,
  name             TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  token_hash       TEXT    NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  interval_min     INTEGER NOT NULL CHECK (interval_min BETWEEN 1 AND 43200),
  grace_min        INTEGER NOT NULL DEFAULT 5 CHECK (grace_min BETWEEN 0 AND 1440),
  active           INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at       INTEGER NOT NULL,
  last_ping_at     INTEGER,
  last_status      TEXT    CHECK (last_status IN ('ok', 'fail')),
  late_since       INTEGER,          -- set when the late alert was queued, cleared on the next ping
  fail_alerted_at  INTEGER           -- last_ping_at of the failure ping that was alerted
);

-- Sentinel 0003: script change detection.

-- Script and iframe domains seen on each site. The first scan's domains are
-- approved; domains that appear later stay 'pending' until approved in the dashboard.
CREATE TABLE script_baseline (
  site_id      INTEGER NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  domain       TEXT    NOT NULL CHECK (length(domain) BETWEEN 1 AND 253),
  status       TEXT    NOT NULL CHECK (status IN ('approved', 'pending')),
  first_seen   INTEGER NOT NULL,
  last_seen    INTEGER NOT NULL,
  approved_at  INTEGER,
  PRIMARY KEY (site_id, domain)
);

-- When the site's first script scan ran; NULL means the next scan creates the approved list.
ALTER TABLE site_state ADD COLUMN scripts_scanned_at INTEGER;

-- The outbox type list grows with every alert rule, so the CHECK constraint is
-- dropped and the type is validated in code. SQLite cannot drop a constraint,
-- so the table is rebuilt.
CREATE TABLE outbox_new (
  id               INTEGER PRIMARY KEY,
  created_at       INTEGER NOT NULL,
  dedup_key        TEXT    NOT NULL UNIQUE,
  type             TEXT    NOT NULL,
  site_id          INTEGER REFERENCES sites (id) ON DELETE CASCADE,
  incident_id      INTEGER REFERENCES incidents (id) ON DELETE SET NULL,
  payload          TEXT    NOT NULL,
  attempts         INTEGER NOT NULL DEFAULT 0,
  next_attempt_at  INTEGER NOT NULL
);
INSERT INTO outbox_new SELECT id, created_at, dedup_key, type, site_id, incident_id, payload, attempts, next_attempt_at FROM outbox;
DROP TABLE outbox;
ALTER TABLE outbox_new RENAME TO outbox;
CREATE INDEX outbox_next_attempt ON outbox (next_attempt_at);

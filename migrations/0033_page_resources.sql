-- Sentinel 0033: change tracking. One row per thing a site's homepage loads or
-- sends data to, under a key without the values that change on every load.
--   learning  inline script seen for too short a time; changes do not alert
--   approved  known; an approved item never alerts again
--   pending   new or changed, waits for review
--   ignored   inline script that changes too often, or excluded in the dashboard
-- Inline scripts are kept as a SHA-256 hash, never as text.

CREATE TABLE page_resources (
  site_id        INTEGER NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  kind           TEXT    NOT NULL CHECK (kind IN ('script', 'inline_script', 'iframe', 'style', 'form', 'embed')),
  key            TEXT    NOT NULL CHECK (length(key) BETWEEN 1 AND 600),
  host           TEXT,
  sample         TEXT    CHECK (length(sample) <= 500),
  position       INTEGER,
  status         TEXT    NOT NULL CHECK (status IN ('learning', 'approved', 'pending', 'ignored')),
  approved_hash  TEXT,
  current_hash   TEXT,
  same_scans     INTEGER NOT NULL DEFAULT 1,
  changes        INTEGER NOT NULL DEFAULT 0,
  first_seen     INTEGER NOT NULL,
  last_seen      INTEGER NOT NULL,
  approved_at    INTEGER,
  PRIMARY KEY (site_id, kind, key)
);

-- checked: last attempt; scanned: last time the page could be read, empty before the first scan.
ALTER TABLE site_state ADD COLUMN resources_checked_at INTEGER;
ALTER TABLE site_state ADD COLUMN resources_scanned_at INTEGER;

-- Sentinel 0030: script content change detection. One row per script URL seen
-- on a site's homepage. Only a SHA-256 hash of the file is kept, never its
-- content.
--   learning  not unchanged for long enough yet; changes do not alert
--   watched   a change alerts
--   changed   differs from approved_hash, waits for review
--   ignored   changes too often, or excluded in the dashboard

CREATE TABLE script_files (
  site_id        INTEGER NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  url            TEXT    NOT NULL CHECK (length(url) BETWEEN 1 AND 2048),
  status         TEXT    NOT NULL CHECK (status IN ('learning', 'watched', 'changed', 'ignored')),
  approved_hash  TEXT    NOT NULL CHECK (length(approved_hash) = 64),
  current_hash   TEXT    NOT NULL CHECK (length(current_hash) = 64),
  same_scans     INTEGER NOT NULL DEFAULT 1,
  changes        INTEGER NOT NULL DEFAULT 0,
  first_seen     INTEGER NOT NULL,
  last_seen      INTEGER NOT NULL,
  changed_at     INTEGER,
  PRIMARY KEY (site_id, url)
);

ALTER TABLE site_state ADD COLUMN script_files_checked_at INTEGER;

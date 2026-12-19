-- Sentinel 0012: security findings. One row per site, kind and subject (for
-- exposed files the subject is the path). A finding is open while
-- resolved_at is NULL; when it returns after being resolved, the same row is
-- reopened. Only the path and the fact that it matched the file's signature
-- are kept, never the content.

CREATE TABLE findings (
  id           INTEGER PRIMARY KEY,
  site_id      INTEGER NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  kind         TEXT    NOT NULL CHECK (length(kind) BETWEEN 1 AND 40),
  subject      TEXT    NOT NULL CHECK (length(subject) BETWEEN 1 AND 300),
  severity     TEXT    NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  first_seen   INTEGER NOT NULL,
  last_seen    INTEGER NOT NULL,
  resolved_at  INTEGER,
  UNIQUE (site_id, kind, subject)
);

CREATE INDEX findings_open ON findings (site_id) WHERE resolved_at IS NULL;

ALTER TABLE site_state ADD COLUMN exposed_checked_at INTEGER;

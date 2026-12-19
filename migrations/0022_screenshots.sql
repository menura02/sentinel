-- Sentinel 0022: screenshot on failure. One screenshot (or the reason it
-- could not be taken) per "down" incident, kept for 30 days.

CREATE TABLE screenshots (
  incident_id   INTEGER PRIMARY KEY REFERENCES incidents (id) ON DELETE CASCADE,
  site_id       INTEGER NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  taken_at      INTEGER NOT NULL,
  content_type  TEXT,
  image         BLOB,
  error         TEXT
);
CREATE INDEX screenshots_taken ON screenshots (taken_at);

-- Sentinel 0009: monthly client reports. One row per site and month once the
-- report is queued, so a report is never sent twice.

CREATE TABLE reports (
  site_id    INTEGER NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  month      TEXT    NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  queued_at  INTEGER NOT NULL,
  PRIMARY KEY (site_id, month)
) WITHOUT ROWID;

-- Sentinel 0027: scheduled maintenance windows. While a window is open the site
-- is still checked, but its alerts are held back, exactly as in manual
-- maintenance mode. A window can repeat every day or every week; the repeat is
-- a fixed period in UTC, so in time zones with daylight saving time its local
-- start shifts by an hour twice a year.

CREATE TABLE maintenance_windows (
  id          INTEGER PRIMARY KEY,
  site_id     INTEGER REFERENCES sites (id) ON DELETE CASCADE,  -- NULL = every site
  starts_at   INTEGER NOT NULL,
  ends_at     INTEGER NOT NULL,
  repeat_ms   INTEGER NOT NULL DEFAULT 0 CHECK (repeat_ms IN (0, 86400000, 604800000)),  -- 0 = once, else daily or weekly
  note        TEXT    CHECK (note IS NULL OR length(note) <= 200),
  created_at  INTEGER NOT NULL,
  CHECK (ends_at > starts_at),
  CHECK (repeat_ms = 0 OR ends_at - starts_at < repeat_ms)
);
CREATE INDEX maintenance_windows_site ON maintenance_windows (site_id);

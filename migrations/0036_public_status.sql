-- Sentinel 0036: long-term uptime and the public status page.

-- One row per site and UTC day. `checks` keeps single results for 30 days only;
-- these counts are what longer charts are drawn from.
CREATE TABLE uptime_daily (
  site_id  INTEGER NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  day      TEXT    NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  checks   INTEGER NOT NULL CHECK (checks > 0),
  failed   INTEGER NOT NULL CHECK (failed BETWEEN 0 AND checks),
  PRIMARY KEY (site_id, day)
) WITHOUT ROWID;

-- The days still in `checks`.
INSERT INTO uptime_daily (site_id, day, checks, failed)
  SELECT site_id, strftime('%Y-%m-%d', ts / 1000, 'unixepoch'), COUNT(*), SUM(1 - ok) FROM checks GROUP BY 1, 2;

ALTER TABLE site_state ADD COLUMN uptime_rolled_at INTEGER;  -- when uptime_daily was last brought up to date

-- Sites shown on the public page. Empty by default: a site appears only when it is switched on.
CREATE TABLE public_sites (
  site_id   INTEGER PRIMARY KEY REFERENCES sites (id) ON DELETE CASCADE,
  label     TEXT CHECK (length(label) BETWEEN 1 AND 100),  -- name shown instead of the site's own
  position  INTEGER NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 999)
);

-- The one thing the public page reads: a summary prepared by the worker.
CREATE TABLE public_snapshot (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  data        TEXT    NOT NULL,   -- JSON, see packages/core/public-status.js
  updated_at  INTEGER NOT NULL
);

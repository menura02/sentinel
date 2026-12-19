-- Sentinel 0014: daily A-F security grade per site and the security.txt check.

CREATE TABLE scores (
  site_id  INTEGER NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  day      TEXT    NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  grade    TEXT    NOT NULL CHECK (grade IN ('A', 'B', 'C', 'D', 'F')),
  points   INTEGER NOT NULL CHECK (points BETWEEN 0 AND 100),
  issues   TEXT    NOT NULL,   -- JSON [{ weight, code, detail? }]
  PRIMARY KEY (site_id, day)
) WITHOUT ROWID;

ALTER TABLE site_state ADD COLUMN security_txt TEXT CHECK (security_txt IN ('ok', 'missing', 'expired'));
ALTER TABLE site_state ADD COLUMN score_checked_at INTEGER;

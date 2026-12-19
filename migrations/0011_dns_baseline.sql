-- Sentinel 0011: DNS change monitoring. Approved A, AAAA, NS and MX records per
-- site; records seen for the first time after the first scan wait as pending
-- until they are approved in the dashboard.

CREATE TABLE dns_baseline (
  site_id      INTEGER NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  type         TEXT    NOT NULL CHECK (type IN ('A', 'AAAA', 'NS', 'MX')),
  value        TEXT    NOT NULL CHECK (length(value) BETWEEN 1 AND 300),
  status       TEXT    NOT NULL CHECK (status IN ('approved', 'pending')),
  first_seen   INTEGER NOT NULL,
  last_seen    INTEGER NOT NULL,
  approved_at  INTEGER,
  PRIMARY KEY (site_id, type, value)
) WITHOUT ROWID;

ALTER TABLE site_state ADD COLUMN dns_checked_at INTEGER;
ALTER TABLE site_state ADD COLUMN dns_error TEXT;

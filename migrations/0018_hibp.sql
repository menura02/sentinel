-- Sentinel 0018: Have I Been Pwned integration. SQLite cannot change a CHECK
-- constraint in place, so the integrations table is rebuilt with 'hibp'
-- added to the allowed types. No other table refers to it.

CREATE TABLE integrations_new (
  id           INTEGER PRIMARY KEY,
  type         TEXT    NOT NULL CHECK (type IN ('email_dns', 'domain_expiry', 'brevo', 'gsc', 'hibp')),
  site_id      INTEGER REFERENCES sites (id) ON DELETE CASCADE,
  config       TEXT    NOT NULL DEFAULT '{}',
  enabled      INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  last_run_at  INTEGER,
  status       TEXT    CHECK (status IN ('ok', 'warn', 'error')),
  metrics      TEXT,               -- JSON from the last run
  alert_keys   TEXT,               -- JSON array of alerts already sent and still open
  created_at   INTEGER NOT NULL
);
INSERT INTO integrations_new (id, type, site_id, config, enabled, last_run_at, status, metrics, alert_keys, created_at)
  SELECT id, type, site_id, config, enabled, last_run_at, status, metrics, alert_keys, created_at FROM integrations;
DROP TABLE integrations;
ALTER TABLE integrations_new RENAME TO integrations;
CREATE INDEX integrations_due ON integrations (enabled, last_run_at);

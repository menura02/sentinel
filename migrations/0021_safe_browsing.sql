-- Sentinel 0021: Google Safe Browsing / Web Risk integration. The
-- integrations table is rebuilt again to allow the new type.

CREATE TABLE integrations_new (
  id           INTEGER PRIMARY KEY,
  type         TEXT    NOT NULL CHECK (type IN ('email_dns', 'domain_expiry', 'brevo', 'gsc', 'hibp', 'safe_browsing')),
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

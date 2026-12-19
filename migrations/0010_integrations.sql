-- Sentinel 0010: integrations. Each row is one configured integration; its
-- config holds only non-secret settings (domain, selectors, the NAME of a
-- secret), never a credential.

CREATE TABLE integrations (
  id           INTEGER PRIMARY KEY,
  type         TEXT    NOT NULL CHECK (type IN ('email_dns', 'domain_expiry', 'brevo', 'gsc')),
  site_id      INTEGER REFERENCES sites (id) ON DELETE CASCADE,
  config       TEXT    NOT NULL DEFAULT '{}',
  enabled      INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  last_run_at  INTEGER,
  status       TEXT    CHECK (status IN ('ok', 'warn', 'error')),
  metrics      TEXT,               -- JSON from the last run
  alert_keys   TEXT,               -- JSON array of alerts already sent and still open
  created_at   INTEGER NOT NULL
);
CREATE INDEX integrations_due ON integrations (enabled, last_run_at);

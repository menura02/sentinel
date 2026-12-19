-- Sentinel 0013: certificate and subdomain watch. Per site, the certificate
-- issuers (by organization) and the subdomains seen in Certificate
-- Transparency logs for the site's registered domain. Issuers seen after the
-- first scan wait as pending until approved; subdomains are always 'known'
-- and feed the subdomain takeover check.

CREATE TABLE cert_baseline (
  site_id      INTEGER NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  kind         TEXT    NOT NULL CHECK (kind IN ('issuer', 'subdomain')),
  value        TEXT    NOT NULL CHECK (length(value) BETWEEN 1 AND 253),
  status       TEXT    NOT NULL CHECK (status IN ('approved', 'pending', 'known')),
  first_seen   INTEGER NOT NULL,
  last_seen    INTEGER NOT NULL,
  approved_at  INTEGER,
  PRIMARY KEY (site_id, kind, value)
) WITHOUT ROWID;

ALTER TABLE site_state ADD COLUMN certs_checked_at INTEGER;
ALTER TABLE site_state ADD COLUMN certs_error TEXT;

-- Sentinel 0032: a lasting history of security problems. `findings` and the
-- baselines hold the current state; here every opening is its own row, so a
-- problem that comes back does not erase when it first happened.
-- clear_since: when the problem was last seen gone but not yet long enough to
-- close it (problems read on every check can come and go).

CREATE TABLE security_incidents (
  id           INTEGER PRIMARY KEY,
  site_id      INTEGER NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  kind         TEXT    NOT NULL CHECK (length(kind) BETWEEN 1 AND 40),
  subject      TEXT    NOT NULL CHECK (length(subject) <= 2048),
  severity     TEXT    NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  opened_at    INTEGER NOT NULL,
  closed_at    INTEGER,
  clear_since  INTEGER,
  CHECK (closed_at IS NULL OR closed_at >= opened_at)
);
-- At most one open incident for the same problem.
CREATE UNIQUE INDEX security_incidents_one_open ON security_incidents (site_id, kind, subject) WHERE closed_at IS NULL;
CREATE INDEX security_incidents_site_opened ON security_incidents (site_id, opened_at);

-- Problems already known, so that their end is reported too. No alert is sent for these rows.
INSERT INTO security_incidents (site_id, kind, subject, severity, opened_at, closed_at)
  SELECT site_id, kind, subject, severity, first_seen, CASE WHEN resolved_at < first_seen THEN first_seen ELSE resolved_at END FROM findings;
INSERT INTO security_incidents (site_id, kind, subject, severity, opened_at)
  SELECT site_id, 'script_domain', domain, 'critical', first_seen FROM script_baseline WHERE status = 'pending'
  UNION ALL
  SELECT site_id, 'script_changed', url, 'high', COALESCE(changed_at, last_seen) FROM script_files WHERE status = 'changed'
  UNION ALL
  SELECT site_id, 'dns_record', type || ' ' || value, 'high', first_seen FROM dns_baseline WHERE status = 'pending'
  UNION ALL
  SELECT site_id, 'cert_issuer', value, 'high', first_seen FROM cert_baseline WHERE status = 'pending' AND kind = 'issuer'
  UNION ALL
  SELECT site_id, 'no_https_redirect', '', 'high', https_checked_at FROM site_state WHERE https_redirect_ok = 0 AND https_checked_at IS NOT NULL;

ALTER TABLE incidents ADD COLUMN severity TEXT NOT NULL DEFAULT 'critical' CHECK (severity IN ('critical', 'high', 'medium', 'low'));
UPDATE incidents SET severity = 'high' WHERE kind <> 'down';

-- 1 while the site's name resolves to a private address; no request is sent to it then.
ALTER TABLE sites ADD COLUMN private_dns INTEGER NOT NULL DEFAULT 0 CHECK (private_dns IN (0, 1));

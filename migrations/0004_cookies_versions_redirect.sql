-- Sentinel 0004: cookie flags, version leak headers and HTTPS redirect check.
-- Only cookie names and flags are stored, never cookie values.

ALTER TABLE site_state ADD COLUMN cookies TEXT;            -- JSON [{ name, secure, httponly, samesite }]
ALTER TABLE site_state ADD COLUMN version_leaks TEXT;      -- JSON [{ header, value }], e.g. Server: Apache/2.4.41
ALTER TABLE site_state ADD COLUMN https_redirect_ok INTEGER CHECK (https_redirect_ok IN (0, 1));
ALTER TABLE site_state ADD COLUMN https_checked_at INTEGER;
CREATE INDEX site_state_https_checked ON site_state (https_checked_at);

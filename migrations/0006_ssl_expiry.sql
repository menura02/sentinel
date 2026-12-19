-- Sentinel 0006: SSL expiry from Certificate Transparency logs.

ALTER TABLE site_state ADD COLUMN ssl_not_after INTEGER;   -- expiry of the newest logged certificate (epoch ms)
ALTER TABLE site_state ADD COLUMN ssl_issuer TEXT;         -- its issuer, e.g. "C=US, O=Let's Encrypt, CN=R11"
ALTER TABLE site_state ADD COLUMN ssl_checked_at INTEGER;
ALTER TABLE site_state ADD COLUMN ssl_error TEXT;          -- short code when the last lookup failed
CREATE INDEX site_state_ssl_checked ON site_state (ssl_checked_at);

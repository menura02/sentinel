-- Sentinel 0028: DNS blocklist monitoring. Listings are stored as findings
-- (kind 'dnsbl', subject "<ip or domain> <list id>"); site_state records when
-- the site was last looked up.

ALTER TABLE site_state ADD COLUMN dnsbl_checked_at INTEGER;

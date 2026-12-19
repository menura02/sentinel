-- Sentinel 0016: subdomain takeover check. Each subdomain in cert_baseline
-- is checked about once a day; checked_at records the last check.

ALTER TABLE cert_baseline ADD COLUMN checked_at INTEGER;
CREATE INDEX cert_baseline_subdomain_check ON cert_baseline (checked_at) WHERE kind = 'subdomain';

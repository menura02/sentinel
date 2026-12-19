-- Sentinel 0020: "never checked" is stored as checked_at = 0 instead of NULL
-- for lookalike variants and subdomains, so the per-tick "what is due" query
-- is a plain range over its index and stops after the rows it needs.

UPDATE lookalikes SET checked_at = 0 WHERE checked_at IS NULL;
UPDATE cert_baseline SET checked_at = 0 WHERE kind = 'subdomain' AND checked_at IS NULL;

-- Sentinel 0034: the security grade shows the result of every item, also the
-- ones that passed or could not be measured.

-- checks: JSON [{ id, result, weight, lost, code?, details?, reason? }], empty for grades given before this migration.
-- rules_version: which rules gave the grade, so that new rules do not look like a drop.
ALTER TABLE scores ADD COLUMN checks TEXT;
ALTER TABLE scores ADD COLUMN rules_version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE site_state ADD COLUMN header_values TEXT;  -- JSON { "Strict-Transport-Security": "max-age=…", … }
ALTER TABLE site_state ADD COLUMN email_auth TEXT;     -- JSON { domain, spf, dmarc, checked_at }
ALTER TABLE site_state ADD COLUMN measured TEXT;       -- JSON { <daily check>: epoch ms of its last conclusive run }

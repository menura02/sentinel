-- Sentinel 0007: broken-link scanning.

ALTER TABLE site_state ADD COLUMN links_checked_at INTEGER;
ALTER TABLE site_state ADD COLUMN links_checked INTEGER;   -- links tested in the last scan
ALTER TABLE site_state ADD COLUMN broken_links TEXT;       -- JSON [{ "url": "...", "status": 404 } | { "url": "...", "error": "timeout" }]
CREATE INDEX site_state_links_checked ON site_state (links_checked_at);

-- Sentinel 0031: search visibility. search_blocked is a JSON list of the
-- reasons search engines may not index the homepage (noindex_meta,
-- noindex_header, robots_txt); NULL means not checked yet.

ALTER TABLE site_state ADD COLUMN search_checked_at INTEGER;
ALTER TABLE site_state ADD COLUMN search_blocked TEXT;

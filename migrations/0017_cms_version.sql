-- Sentinel 0017: CMS version check. The version a page announces in its
-- generator meta tag, and the latest release it was compared with.

ALTER TABLE site_state ADD COLUMN cms_checked_at INTEGER;
ALTER TABLE site_state ADD COLUMN cms_name TEXT;
ALTER TABLE site_state ADD COLUMN cms_version TEXT;
ALTER TABLE site_state ADD COLUMN cms_latest TEXT;

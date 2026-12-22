-- Sentinel 0037: two checks that go beyond reading the homepage as a visitor
-- can be switched off per site: asking for well-known file paths, and asking
-- for the homepage as a search engine crawler.
ALTER TABLE sites ADD COLUMN check_exposed INTEGER NOT NULL DEFAULT 1 CHECK (check_exposed IN (0, 1));
ALTER TABLE sites ADD COLUMN check_spam INTEGER NOT NULL DEFAULT 1 CHECK (check_spam IN (0, 1));

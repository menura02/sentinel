-- Sentinel 0035: JavaScript libraries a site loads and the known vulnerabilities in them.

-- file_key: the file's address without versions and cache busters.
-- certainty: certain = exact version in a CDN address, likely = the file's own comment, uncertain = a guess or not exact.
-- exact: 1 when the version can be looked up. version is empty when unknown.
CREATE TABLE site_libraries (
  site_id     INTEGER NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  file_key    TEXT    NOT NULL,
  package     TEXT    NOT NULL CHECK (length(package) BETWEEN 1 AND 100),
  version     TEXT    NOT NULL CHECK (length(version) <= 60),
  exact       INTEGER NOT NULL CHECK (exact IN (0, 1)),
  certainty   TEXT    NOT NULL CHECK (certainty IN ('certain', 'likely', 'uncertain')),
  source      TEXT    NOT NULL CHECK (source IN ('url', 'banner', 'name')),
  url         TEXT    NOT NULL CHECK (length(url) <= 500),
  first_seen  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  PRIMARY KEY (site_id, file_key, package, version)
);
CREATE INDEX site_libraries_package ON site_libraries (package, version);

-- One row per version in use on any site: which advisories the database lists for it.
CREATE TABLE library_checks (
  package        TEXT    NOT NULL,
  version        TEXT    NOT NULL,
  advisories     TEXT    NOT NULL DEFAULT '[]',  -- JSON list of ids
  checked_at     INTEGER,                        -- last complete answer, empty before the first
  added_at       INTEGER,                        -- when an advisory was last added to a version checked before
  next_check_at  INTEGER NOT NULL,
  PRIMARY KEY (package, version)
);

CREATE TABLE advisories (
  id          TEXT    PRIMARY KEY,
  modified    TEXT    NOT NULL,   -- as given by the source; a new value means the details are read again
  severity    TEXT    CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  summary     TEXT    NOT NULL,
  cve         TEXT,
  affected    TEXT    NOT NULL,   -- JSON [{ package, ranges: [[introduced, fixed or null]] }]
  withdrawn   INTEGER NOT NULL DEFAULT 0 CHECK (withdrawn IN (0, 1)),
  fetched_at  INTEGER NOT NULL
);

ALTER TABLE site_state ADD COLUMN libraries_scanned_at INTEGER;
ALTER TABLE site_state ADD COLUMN libraries_evaluated_at INTEGER;

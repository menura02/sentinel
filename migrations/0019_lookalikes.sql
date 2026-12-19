-- Sentinel 0019: lookalike domain watch. Typo and lookalike variants of each
-- site's registered domain. Every variant is looked up about once a week;
-- status 'registered' means it was already registered at the first lookup,
-- 'new' that it was registered later (and alerted).

CREATE TABLE lookalikes (
  site_id        INTEGER NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  base           TEXT    NOT NULL,
  domain         TEXT    NOT NULL CHECK (length(domain) BETWEEN 3 AND 253),
  status         TEXT    NOT NULL DEFAULT 'unknown' CHECK (status IN ('unknown', 'free', 'registered', 'new')),
  checked_at     INTEGER,
  registered_at  INTEGER,
  PRIMARY KEY (site_id, domain)
) WITHOUT ROWID;
CREATE INDEX lookalikes_due ON lookalikes (checked_at);

-- Sentinel 0023: customer status page. A customer logs in through a separate
-- Cloudflare Access application and sees only the sites assigned to them.
-- Their email address is stored only as a SHA-256 hash plus a masked hint
-- (a***@example.com) for the dashboard.

CREATE TABLE customers (
  id          INTEGER PRIMARY KEY,
  label       TEXT    NOT NULL,
  email_hash  TEXT    NOT NULL UNIQUE CHECK (length(email_hash) = 64),
  email_hint  TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);

CREATE TABLE site_customers (
  customer_id INTEGER NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
  site_id     INTEGER NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  PRIMARY KEY (customer_id, site_id)
) WITHOUT ROWID;
CREATE INDEX site_customers_site ON site_customers (site_id);

-- What customers may see for a site. No row means the defaults below.
-- The site's name and status are always shown.
CREATE TABLE site_share (
  site_id    INTEGER PRIMARY KEY REFERENCES sites (id) ON DELETE CASCADE,
  uptime     INTEGER NOT NULL DEFAULT 1 CHECK (uptime IN (0, 1)),
  response   INTEGER NOT NULL DEFAULT 1 CHECK (response IN (0, 1)),
  incidents  INTEGER NOT NULL DEFAULT 1 CHECK (incidents IN (0, 1)),
  ssl        INTEGER NOT NULL DEFAULT 1 CHECK (ssl IN (0, 1)),
  domain     INTEGER NOT NULL DEFAULT 1 CHECK (domain IN (0, 1)),
  grade      INTEGER NOT NULL DEFAULT 0 CHECK (grade IN (0, 1)),
  findings   INTEGER NOT NULL DEFAULT 0 CHECK (findings IN (0, 1)),
  report     INTEGER NOT NULL DEFAULT 0 CHECK (report IN (0, 1))
);

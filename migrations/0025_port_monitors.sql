-- Sentinel 0025: TCP port monitors, for services that do not speak HTTP
-- (mail, databases, SSH, game servers). A monitor opens a TCP connection,
-- optionally with TLS, at its own interval.

CREATE TABLE port_monitors (
  id             INTEGER PRIMARY KEY,
  name           TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  host           TEXT    NOT NULL CHECK (length(host) BETWEEN 1 AND 253),
  port           INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535 AND port <> 25),
  tls            INTEGER NOT NULL DEFAULT 0 CHECK (tls IN (0, 1)),
  interval_min   INTEGER NOT NULL DEFAULT 5 CHECK (interval_min IN (1, 5, 15, 30, 60)),
  active         INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at     INTEGER NOT NULL,
  next_check_at  INTEGER NOT NULL DEFAULT 0,
  last_check_at  INTEGER,
  last_ok        INTEGER CHECK (last_ok IN (0, 1)),
  last_ms        INTEGER,
  last_error     TEXT,
  failures       INTEGER NOT NULL DEFAULT 0,   -- consecutive failed checks
  successes      INTEGER NOT NULL DEFAULT 0,   -- consecutive successful checks
  down_since     INTEGER                       -- set when an outage is confirmed, cleared on recovery
);
CREATE INDEX port_monitors_due ON port_monitors (active, next_check_at);

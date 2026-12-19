-- Sentinel 0002: notification outbox.
-- Alerts are queued here first and sent by the tick as the subrequest budget allows.
-- An item stays until every enabled channel has a row for it in `events` (sent or
-- finally failed), so an alert that does not fit into one tick is sent on the next.

CREATE TABLE outbox (
  id               INTEGER PRIMARY KEY,
  created_at       INTEGER NOT NULL,
  dedup_key        TEXT    NOT NULL UNIQUE,   -- e.g. down:<incident id>; events use <dedup_key>:<channel id>
  type             TEXT    NOT NULL CHECK (type IN ('down', 'recovered', 'still_down', 'keyword', 'header_lost')),
  site_id          INTEGER REFERENCES sites (id) ON DELETE CASCADE,
  incident_id      INTEGER REFERENCES incidents (id) ON DELETE SET NULL,
  payload          TEXT    NOT NULL,          -- JSON message parameters; never contains secrets
  attempts         INTEGER NOT NULL DEFAULT 0,
  next_attempt_at  INTEGER NOT NULL
);
CREATE INDEX outbox_next_attempt ON outbox (next_attempt_at);

-- Sentinel 0029: ntfy and Pushover channels for phone push notifications.
-- SQLite cannot change a CHECK constraint, so the channels table is rebuilt to allow the new
-- types. Dropping the old table runs its foreign key actions (site_channels
-- rows are deleted, events.channel_id is set to NULL), so both are saved first
-- and restored afterwards.

CREATE TABLE channels_new (
  id           INTEGER PRIMARY KEY,
  type         TEXT    NOT NULL CHECK (type IN ('telegram', 'email', 'slack', 'discord', 'webhook', 'ntfy', 'pushover')),
  name         TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  secret_name  TEXT    NOT NULL UNIQUE CHECK (secret_name GLOB '[A-Z]*' AND secret_name NOT GLOB '*[^A-Z0-9_]*'),
  enabled      INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at   INTEGER NOT NULL,
  is_default   INTEGER NOT NULL DEFAULT 1 CHECK (is_default IN (0, 1))
);
INSERT INTO channels_new (id, type, name, secret_name, enabled, created_at, is_default)
  SELECT id, type, name, secret_name, enabled, created_at, is_default FROM channels;

CREATE TABLE saved_site_channels AS SELECT site_id, channel_id FROM site_channels;
CREATE TABLE saved_event_channels AS SELECT id, channel_id FROM events WHERE channel_id IS NOT NULL;

DROP TABLE channels;
ALTER TABLE channels_new RENAME TO channels;

INSERT OR IGNORE INTO site_channels (site_id, channel_id) SELECT site_id, channel_id FROM saved_site_channels;
UPDATE events SET channel_id = (SELECT s.channel_id FROM saved_event_channels s WHERE s.id = events.id)
 WHERE id IN (SELECT id FROM saved_event_channels);

DROP TABLE saved_site_channels;
DROP TABLE saved_event_channels;

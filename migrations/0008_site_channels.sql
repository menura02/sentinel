-- Sentinel 0008: per-site notification channels.
--
-- A site with rows here sends its alerts only to those channels, e.g. a
-- client's own Telegram group. A site without rows, and alerts that belong to
-- no site (heartbeats), go to the default channels.

ALTER TABLE channels ADD COLUMN is_default INTEGER NOT NULL DEFAULT 1 CHECK (is_default IN (0, 1));

CREATE TABLE site_channels (
  site_id     INTEGER NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  channel_id  INTEGER NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
  PRIMARY KEY (site_id, channel_id)
) WITHOUT ROWID;
CREATE INDEX site_channels_channel ON site_channels (channel_id);

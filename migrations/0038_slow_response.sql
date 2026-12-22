-- Sentinel 0038: slow response alerts. `consecutive_slow` exists since 0001;
-- an incident closes after as many answers in a row that are fast again.
ALTER TABLE site_state ADD COLUMN consecutive_fast INTEGER NOT NULL DEFAULT 0;

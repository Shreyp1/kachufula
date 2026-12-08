-- The app keeps each party, player and game as a JSON document (the same shape the original app used).
-- Columns beside it are copies the server needs for access checks and syncing.
ALTER TABLE parties ADD COLUMN data TEXT NOT NULL DEFAULT '{}';
ALTER TABLE parties ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN data TEXT NOT NULL DEFAULT '{}';
ALTER TABLE players ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;

-- Deleted documents, so phones that synced earlier can drop them.
CREATE TABLE IF NOT EXISTS tombstones (
  coll        TEXT NOT NULL CHECK (coll IN ('parties', 'players', 'games')),
  id          TEXT NOT NULL,
  party_id    TEXT,
  deleted_at  INTEGER NOT NULL,
  PRIMARY KEY (coll, id)
);
CREATE INDEX IF NOT EXISTS tombstones_by_time ON tombstones(deleted_at);
CREATE INDEX IF NOT EXISTS games_by_update ON games(party_id, updated_at);
CREATE INDEX IF NOT EXISTS players_by_creator ON players(created_by);

-- Kachufula scorebook. Times are milliseconds since 1970 (UTC).

-- Everyone who has signed in with Google.
CREATE TABLE IF NOT EXISTS users (
  id          TEXT PRIMARY KEY,            -- Firebase user id
  name        TEXT NOT NULL DEFAULT '',
  email       TEXT NOT NULL DEFAULT '',
  photo       TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL
);

-- A party is a group that plays together; only its members can see it.
CREATE TABLE IF NOT EXISTS parties (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  leader_player  TEXT,                      -- the player who leads (corrects finished games)
  created_by     TEXT REFERENCES users(id),
  created_at     INTEGER NOT NULL
);

-- Who belongs to which party.
CREATE TABLE IF NOT EXISTS members (
  party_id   TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id),
  role       TEXT NOT NULL CHECK (role IN ('leader', 'member')),
  joined_at  INTEGER NOT NULL,
  PRIMARY KEY (party_id, user_id)
);
CREATE INDEX IF NOT EXISTS members_by_user ON members(user_id);

-- Join links. Turning one off sets active = 0.
CREATE TABLE IF NOT EXISTS invites (
  code        TEXT PRIMARY KEY,
  party_id    TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  created_by  TEXT NOT NULL REFERENCES users(id),
  created_at  INTEGER NOT NULL,
  active      INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS invites_by_party ON invites(party_id);

-- Players are names at the table. A player may be linked to one signed-in user ("This is me")
-- and may play in several parties.
CREATE TABLE IF NOT EXISTS players (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  color       INTEGER NOT NULL DEFAULT 0,
  photo       TEXT NOT NULL DEFAULT '',     -- small JPEG data URL, as in the original app
  user_id     TEXT REFERENCES users(id),
  created_by  TEXT REFERENCES users(id),
  created_at  INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS players_by_user ON players(user_id) WHERE user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS party_players (
  party_id   TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  player_id  TEXT NOT NULL REFERENCES players(id),
  PRIMARY KEY (party_id, player_id)
);
CREATE INDEX IF NOT EXISTS party_players_by_player ON party_players(player_id);

-- Games keep the original app's record as JSON in `data`
-- (playerIds in seat order, rounds of {cards, bids, won, made}, scores, decks, trump settings, reveal).
CREATE TABLE IF NOT EXISTS games (
  id          TEXT PRIMARY KEY,
  party_id    TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('tracked', 'manual', 'online')),
  status      TEXT NOT NULL CHECK (status IN ('live', 'done', 'deleted')),
  data        TEXT NOT NULL,
  started_at  INTEGER,
  ended_at    INTEGER,
  deleted_at  INTEGER,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS games_by_party ON games(party_id, status);

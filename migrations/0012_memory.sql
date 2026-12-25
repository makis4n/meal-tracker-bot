-- What the owner has told the bot about themselves. Attached to requests, since the model
-- remembers nothing between calls.
CREATE TABLE memory (
  chat_id INTEGER PRIMARY KEY,
  food TEXT,        -- how they eat and cook: plate sizes, cooking fat, usual portions, defaults
  place TEXT,       -- where they are and the chains they go to, for restaurant lookups
  recipes TEXT,     -- foods to avoid, equipment, time, what is in the cupboard, batch habits
  body TEXT,        -- as the owner wrote it
  body_json TEXT    -- the same, read into numbers, for working out targets
);

CREATE TABLE weights (
  chat_id INTEGER NOT NULL,
  local_date TEXT NOT NULL,   -- YYYY-MM-DD in the configured timezone
  kg REAL NOT NULL,
  PRIMARY KEY (chat_id, local_date)
);

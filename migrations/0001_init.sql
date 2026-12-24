CREATE TABLE meals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  local_date TEXT NOT NULL,          -- YYYY-MM-DD in the configured timezone
  logged_at INTEGER NOT NULL,        -- unix seconds, from the Telegram message date
  source TEXT NOT NULL CHECK (source IN ('photo', 'text')),
  description TEXT NOT NULL,
  calories REAL NOT NULL,
  protein_g REAL NOT NULL,
  confidence TEXT NOT NULL CHECK (confidence IN ('low', 'medium', 'high')),
  note TEXT NOT NULL DEFAULT '',
  items_json TEXT NOT NULL,          -- JSON array of {name, grams, calories, protein_g}
  user_text TEXT                     -- caption or description the owner typed
);
CREATE INDEX meals_chat_date ON meals (chat_id, local_date);

-- Every Telegram message tied to a meal (the owner's message and each bot reply),
-- so a reply to any of them can be resolved to the meal it corrects.
CREATE TABLE meal_messages (
  chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  meal_id INTEGER NOT NULL REFERENCES meals (id) ON DELETE CASCADE,
  PRIMARY KEY (chat_id, message_id)
);

CREATE TABLE targets (
  chat_id INTEGER PRIMARY KEY,
  calories INTEGER,
  protein_g INTEGER
);

-- Telegram retries a webhook delivery it thinks failed; this makes handling idempotent.
CREATE TABLE processed_updates (
  update_id INTEGER PRIMARY KEY,
  received_at INTEGER NOT NULL
);

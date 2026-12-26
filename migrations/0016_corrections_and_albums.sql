-- What a meal was before each correction, so that a wrong correction can be undone.
ALTER TABLE meals ADD COLUMN versions_json TEXT;     -- JSON array, oldest first; NULL = never corrected
ALTER TABLE meals ADD COLUMN corrected_at INTEGER;   -- unix seconds of the last correction, or NULL

-- Photos sent together arrive as one message each. They are gathered here and logged as one meal.
CREATE TABLE albums (
  chat_id INTEGER NOT NULL,
  group_id TEXT NOT NULL,                  -- Telegram's media_group_id
  created_at INTEGER NOT NULL,             -- unix seconds
  meal_id INTEGER,                         -- the meal it was logged as, once it is
  photos_used INTEGER NOT NULL DEFAULT 0,  -- how many of its photos that meal was estimated from
  PRIMARY KEY (chat_id, group_id)
);
CREATE TABLE album_photos (
  chat_id INTEGER NOT NULL,
  group_id TEXT NOT NULL,
  message_id INTEGER NOT NULL,
  file_id TEXT NOT NULL,
  caption TEXT,
  created_at INTEGER NOT NULL,             -- unix seconds
  PRIMARY KEY (chat_id, group_id, message_id)
);

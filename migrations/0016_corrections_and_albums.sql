-- What a meal was before each correction, so that a wrong correction can be undone.
ALTER TABLE meals ADD COLUMN versions_json TEXT;     -- JSON array, oldest first; NULL = never corrected
ALTER TABLE meals ADD COLUMN corrected_at INTEGER;   -- unix seconds of the last correction, or NULL

-- Photos sent together arrive as one message each. Kept so that each can be added to the meal of
-- the ones before it, which is found through meal_messages.
CREATE TABLE album_photos (
  chat_id INTEGER NOT NULL,
  group_id TEXT NOT NULL,        -- Telegram's media_group_id
  message_id INTEGER NOT NULL,
  file_id TEXT NOT NULL,
  bytes INTEGER NOT NULL,        -- size of the file
  caption TEXT,
  created_at INTEGER NOT NULL,   -- unix seconds
  PRIMARY KEY (chat_id, group_id, message_id)
);

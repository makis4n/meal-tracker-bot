-- Keys with which a phone shortcut can log someone's saved meals without Telegram.
CREATE TABLE log_keys (
  user_id INTEGER PRIMARY KEY,   -- Telegram user id, which is also the id of their private chat
  key_hash TEXT NOT NULL,        -- SHA-256 of the key in hex; the key itself is not kept
  created_at INTEGER NOT NULL    -- unix seconds
);

-- People besides the owner who may use the bot. They got in by sending the access password.
CREATE TABLE members (
  user_id INTEGER PRIMARY KEY,   -- Telegram user id, which is also the id of their private chat
  name TEXT NOT NULL,            -- as Telegram gave it when they joined
  joined_at INTEGER NOT NULL     -- unix seconds
);

-- Password tries of people who are not in, so that guessing can be limited.
CREATE TABLE join_attempts (
  user_id INTEGER PRIMARY KEY,
  tries INTEGER NOT NULL,            -- since window_start
  window_start INTEGER NOT NULL      -- unix seconds
);

-- What /check and /suggest last showed, kept so that it can be logged exactly as shown.
CREATE TABLE asides (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  request_message_id INTEGER NOT NULL,   -- the owner's /check or /suggest message
  reply_message_id INTEGER NOT NULL,     -- the bot's answer
  created_at INTEGER NOT NULL,           -- unix seconds, from the Telegram message date
  kind TEXT NOT NULL CHECK (kind IN ('check', 'suggest')),
  payload_json TEXT NOT NULL,            -- check: the estimate; suggest: the restaurant and the options shown
  meal_id INTEGER                        -- check only: the meal it was logged as, so it is logged once
);
CREATE INDEX asides_chat_created ON asides (chat_id, created_at);

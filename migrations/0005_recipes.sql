-- Recipes the bot has produced, kept so that one portion can be saved as a saved meal.
CREATE TABLE recipes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  request_message_id INTEGER NOT NULL,   -- the owner's /recipe message
  reply_message_id INTEGER NOT NULL,     -- the bot's recipe message
  created_at INTEGER NOT NULL,           -- unix seconds, from the Telegram message date
  title TEXT NOT NULL,
  portions INTEGER NOT NULL,
  calories REAL NOT NULL,                -- one portion
  protein_g REAL NOT NULL,               -- one portion
  items_json TEXT NOT NULL               -- one portion: JSON array of {name, grams, calories, protein_g}
);
CREATE INDEX recipes_chat_created ON recipes (chat_id, created_at);

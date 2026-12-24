-- Meals the owner saved for reuse. A snapshot: later changes to the meal it came from do not affect it.
CREATE TABLE saved_meals (
  chat_id INTEGER NOT NULL,
  name TEXT NOT NULL,                -- normalised: trimmed, lower case, single spaces
  description TEXT NOT NULL,
  calories REAL NOT NULL,
  protein_g REAL NOT NULL,
  confidence TEXT NOT NULL CHECK (confidence IN ('low', 'medium', 'high')),
  note TEXT NOT NULL DEFAULT '',
  items_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,       -- unix seconds
  PRIMARY KEY (chat_id, name)
);

-- What a saved meal was before each /edit, so that a wrong edit can be undone.
ALTER TABLE saved_meals ADD COLUMN versions_json TEXT;   -- JSON array, oldest first; NULL = never edited
ALTER TABLE saved_meals ADD COLUMN edited_at INTEGER;    -- unix seconds of the last edit, or NULL

-- The saved meal a meal was logged from, so that correcting it can offer to change that one too.
-- NULL for any other meal and for meals from before this.
ALTER TABLE meals ADD COLUMN saved_name TEXT;

-- The corrected meal whose saved meal the bot has just offered to change, or NULL.
ALTER TABLE chat_settings ADD COLUMN offered_meal_id INTEGER;

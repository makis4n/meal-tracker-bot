-- When the owner last used /check or /suggest. A plain message sent right after one of those
-- is about it, so it must not be offered as a correction of the meal logged before it.
ALTER TABLE chat_settings ADD COLUMN last_aside_at INTEGER;   -- unix seconds, or NULL

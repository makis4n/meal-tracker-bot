-- How the owner's day is built, used to size recipe portions.
ALTER TABLE chat_settings ADD COLUMN main_meals INTEGER;                  -- NULL = the default of 3
ALTER TABLE saved_meals ADD COLUMN daily INTEGER NOT NULL DEFAULT 0;      -- 1 = had every day

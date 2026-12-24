-- A permanent number per saved meal, so it can be logged by sending the number.
ALTER TABLE saved_meals ADD COLUMN number INTEGER;

-- Existing meals are numbered in name order within each chat.
UPDATE saved_meals SET number = (
  SELECT COUNT(*) FROM saved_meals AS other
  WHERE other.chat_id = saved_meals.chat_id AND other.name <= saved_meals.name
);

CREATE UNIQUE INDEX saved_meals_chat_number ON saved_meals (chat_id, number);

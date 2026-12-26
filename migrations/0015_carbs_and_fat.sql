-- Carbohydrates (without fibre) and fat. NULL means unknown: the row is from before these were
-- tracked, which is not the same as having none.
ALTER TABLE meals ADD COLUMN carbs_g REAL;
ALTER TABLE meals ADD COLUMN fat_g REAL;
ALTER TABLE saved_meals ADD COLUMN carbs_g REAL;
ALTER TABLE saved_meals ADD COLUMN fat_g REAL;
ALTER TABLE recipes ADD COLUMN carbs_g REAL;   -- one portion
ALTER TABLE recipes ADD COLUMN fat_g REAL;     -- one portion

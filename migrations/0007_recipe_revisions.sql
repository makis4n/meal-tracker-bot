-- The request and the full recipe as shown, so a recipe can be changed by replying to it.
ALTER TABLE recipes ADD COLUMN request TEXT;        -- NULL for recipes made before this
ALTER TABLE recipes ADD COLUMN recipe_json TEXT;    -- the final Recipe (whole batch), NULL for older ones

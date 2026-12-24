-- The web page a meal's published nutrition figures came from, or NULL for an estimate.
ALTER TABLE meals ADD COLUMN source_url TEXT;

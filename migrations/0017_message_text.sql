-- What a message about a meal said, so that an edit can be told from no change.
-- NULL for the bot's own messages and for messages from before this.
ALTER TABLE meal_messages ADD COLUMN text TEXT;

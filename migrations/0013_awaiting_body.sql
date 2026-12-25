-- Set when the bot has asked for body details: the owner's next plain message is the answer.
ALTER TABLE chat_settings ADD COLUMN awaiting_body_at INTEGER;   -- unix seconds, or NULL

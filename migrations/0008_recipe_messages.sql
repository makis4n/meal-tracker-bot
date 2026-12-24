-- Extra messages tied to a recipe: a change that failed and the bot's answer to it, so that
-- replying to either of them retries the change on the same recipe.
CREATE TABLE recipe_messages (
  chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  recipe_id INTEGER NOT NULL REFERENCES recipes (id) ON DELETE CASCADE,
  PRIMARY KEY (chat_id, message_id)
);

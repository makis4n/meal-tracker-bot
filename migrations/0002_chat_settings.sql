-- Per-chat preferences. A missing row means all defaults.
CREATE TABLE chat_settings (
  chat_id INTEGER PRIMARY KEY,
  summary_minutes INTEGER,                      -- minutes after local midnight; NULL = the default hour
  summary_enabled INTEGER NOT NULL DEFAULT 1,
  last_summary_date TEXT                        -- local date whose summary time has been handled
);

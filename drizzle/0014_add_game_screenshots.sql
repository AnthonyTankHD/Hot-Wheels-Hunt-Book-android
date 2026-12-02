CREATE TABLE game_screenshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game TEXT NOT NULL DEFAULT '',
  blob_key TEXT NOT NULL,
  content_type TEXT NOT NULL,
  thumb_blob_key TEXT,
  thumb_content_type TEXT,
  created_at INTEGER NOT NULL
);

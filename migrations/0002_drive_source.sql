-- Movies can now come from two sources:
--   source_type = 'r2'    -> file uploaded to R2 (r2_key set)
--   source_type = 'drive' -> Google Drive share link (drive_file_id set,
--                            played via Drive preview embed; the Drive file
--                            must be shared "Anyone with the link")
-- Table rebuild because r2_key was NOT NULL in 0001.

CREATE TABLE movies_new (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  year INTEGER,
  genre TEXT NOT NULL DEFAULT '',
  poster_key TEXT,
  poster_url TEXT,
  source_type TEXT NOT NULL DEFAULT 'r2' CHECK (source_type IN ('r2', 'drive')),
  drive_file_id TEXT,
  r2_key TEXT,
  file_name TEXT NOT NULL DEFAULT '',
  content_type TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL DEFAULT 0,
  views INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO movies_new (id, title, description, year, genre, poster_key, poster_url,
  source_type, drive_file_id, r2_key, file_name, content_type, size, views, created_at)
SELECT id, title, description, year, genre, poster_key, poster_url,
  'r2', NULL, r2_key, file_name, content_type, size, views, created_at
FROM movies;

DROP TABLE movies;
ALTER TABLE movies_new RENAME TO movies;

CREATE INDEX IF NOT EXISTS idx_movies_created_at ON movies(created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_movies_r2_key ON movies(r2_key) WHERE r2_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_movies_drive_file_id ON movies(drive_file_id) WHERE drive_file_id IS NOT NULL;

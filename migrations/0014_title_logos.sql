-- Title lettering and portraits; a row says that a title was looked up, with or without a logo.
CREATE TABLE title_logos (
    title_id TEXT PRIMARY KEY NOT NULL,
    logo_path TEXT,
    checked_at INTEGER NOT NULL DEFAULT (unixepoch())
);
ALTER TABLE people ADD COLUMN photo_path TEXT;

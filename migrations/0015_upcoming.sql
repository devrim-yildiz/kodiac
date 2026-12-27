-- The next episode of a running series, asked from TMDB every few days.
CREATE TABLE show_airing (
    show_id TEXT PRIMARY KEY NOT NULL,
    air_date TEXT,
    season INTEGER,
    episode INTEGER,
    name TEXT,
    checked_at INTEGER NOT NULL DEFAULT (unixepoch())
);

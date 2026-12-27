-- Films and series somebody wants in this library, picked from TMDB. Whether one has arrived
-- is never stored: it is there as soon as the library holds a title with the same TMDB id.
CREATE TABLE wishes (
    kind TEXT NOT NULL CHECK(kind IN('movie','show')),
    tmdb_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    year INTEGER,
    poster TEXT,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY(kind,tmdb_id)
);

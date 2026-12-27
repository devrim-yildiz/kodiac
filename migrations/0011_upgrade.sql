-- Change counters let the server cache expensive projections and drop them exactly when needed.
CREATE TABLE change_versions(name TEXT PRIMARY KEY NOT NULL, version INTEGER NOT NULL DEFAULT 1);
INSERT INTO change_versions(name) VALUES('catalog'),('history');

CREATE TRIGGER version_media_insert AFTER INSERT ON media_items BEGIN
    UPDATE change_versions SET version=version+1 WHERE name='catalog';
END;
CREATE TRIGGER version_media_delete AFTER DELETE ON media_items BEGIN
    UPDATE change_versions SET version=version+1 WHERE name='catalog';
END;
CREATE TRIGGER version_media_update AFTER UPDATE ON media_items
WHEN OLD.available IS NOT NEW.available OR OLD.kind IS NOT NEW.kind OR OLD.title IS NOT NEW.title
  OR OLD.plot IS NOT NEW.plot OR OLD.year IS NOT NEW.year OR OLD.rating IS NOT NEW.rating
  OR OLD.runtime_seconds IS NOT NEW.runtime_seconds OR OLD.series_name IS NOT NEW.series_name
  OR OLD.season IS NOT NEW.season OR OLD.episode IS NOT NEW.episode
  OR OLD.episode_end IS NOT NEW.episode_end OR OLD.episode_label IS NOT NEW.episode_label
  OR OLD.poster_path IS NOT NEW.poster_path OR OLD.backdrop_path IS NOT NEW.backdrop_path
  OR OLD.is_anime IS NOT NEW.is_anime OR OLD.streams_json IS NOT NEW.streams_json
  OR OLD.added_at IS NOT NEW.added_at OR OLD.trailer_key IS NOT NEW.trailer_key BEGIN
    UPDATE change_versions SET version=version+1 WHERE name='catalog';
END;
CREATE TRIGGER version_shows AFTER UPDATE ON shows
WHEN OLD.title IS NOT NEW.title OR OLD.overview IS NOT NEW.overview OR OLD.year IS NOT NEW.year
  OR OLD.poster_path IS NOT NEW.poster_path OR OLD.backdrop_path IS NOT NEW.backdrop_path
  OR OLD.genres_json IS NOT NEW.genres_json BEGIN
    UPDATE change_versions SET version=version+1 WHERE name='catalog';
END;
CREATE TRIGGER version_movies AFTER UPDATE ON movies
WHEN OLD.title IS NOT NEW.title OR OLD.overview IS NOT NEW.overview OR OLD.year IS NOT NEW.year
  OR OLD.poster_path IS NOT NEW.poster_path OR OLD.backdrop_path IS NOT NEW.backdrop_path
  OR OLD.genres_json IS NOT NEW.genres_json BEGIN
    UPDATE change_versions SET version=version+1 WHERE name='catalog';
END;
CREATE TRIGGER version_collections AFTER INSERT ON collections BEGIN
    UPDATE change_versions SET version=version+1 WHERE name='catalog';
END;
CREATE TRIGGER version_collections_update AFTER UPDATE ON collections
WHEN OLD.title IS NOT NEW.title OR OLD.tmdb_id IS NOT NEW.tmdb_id BEGIN
    UPDATE change_versions SET version=version+1 WHERE name='catalog';
END;
CREATE TRIGGER version_members AFTER INSERT ON collection_movies BEGIN
    UPDATE change_versions SET version=version+1 WHERE name='catalog';
END;
CREATE TRIGGER version_members_delete AFTER DELETE ON collection_movies BEGIN
    UPDATE change_versions SET version=version+1 WHERE name='catalog';
END;
CREATE TRIGGER version_people AFTER INSERT ON item_people BEGIN
    UPDATE change_versions SET version=version+1 WHERE name='catalog';
END;
CREATE TRIGGER version_palettes AFTER INSERT ON artwork_palettes BEGIN
    UPDATE change_versions SET version=version+1 WHERE name='catalog';
END;
CREATE TRIGGER version_palettes_update AFTER UPDATE ON artwork_palettes
WHEN OLD.thumbhash IS NOT NEW.thumbhash OR OLD.palette_json IS NOT NEW.palette_json OR OLD.status IS NOT NEW.status BEGIN
    UPDATE change_versions SET version=version+1 WHERE name='catalog';
END;
CREATE TRIGGER version_history_insert AFTER INSERT ON playback_history BEGIN
    UPDATE change_versions SET version=version+1 WHERE name='history';
END;
CREATE TRIGGER version_history_update AFTER UPDATE ON playback_history BEGIN
    UPDATE change_versions SET version=version+1 WHERE name='history';
END;
CREATE TRIGGER version_history_delete AFTER DELETE ON playback_history BEGIN
    UPDATE change_versions SET version=version+1 WHERE name='history';
END;

-- A scan touches every row. Mirror into the relational catalog only when a mirrored value changed.
DROP TRIGGER catalog_update;
CREATE TRIGGER catalog_update AFTER UPDATE ON media_items
WHEN OLD.kind IS NOT NEW.kind OR OLD.title IS NOT NEW.title OR OLD.plot IS NOT NEW.plot
  OR OLD.year IS NOT NEW.year OR OLD.poster_path IS NOT NEW.poster_path
  OR OLD.backdrop_path IS NOT NEW.backdrop_path OR OLD.library_id IS NOT NEW.library_id
  OR OLD.series_name IS NOT NEW.series_name OR OLD.season IS NOT NEW.season
  OR OLD.episode IS NOT NEW.episode BEGIN
INSERT INTO shows(id,library_id,identity_name,title,year,poster_path,backdrop_path)
    SELECT lower(hex(randomblob(16))),NEW.library_id,
           lower(trim(COALESCE(NULLIF(trim(NEW.series_name),''),'Unknown series'))),
           COALESCE(NULLIF(trim(NEW.series_name),''),'Unknown series'),NEW.year,NEW.poster_path,NEW.backdrop_path
    WHERE NEW.kind='episode'
    ON CONFLICT(library_id,identity_name) DO NOTHING;
    INSERT INTO seasons(id,show_id,season_number,title)
    SELECT lower(hex(randomblob(16))),s.id,COALESCE(NEW.season,-1),
           CASE WHEN NEW.season IS NULL THEN 'Unknown season' WHEN NEW.season=0 THEN 'Specials' ELSE 'Season '||NEW.season END
    FROM shows s WHERE NEW.kind='episode' AND s.library_id=NEW.library_id
        AND s.identity_name=lower(trim(COALESCE(NULLIF(trim(NEW.series_name),''),'Unknown series')))
    ON CONFLICT(show_id,season_number) DO NOTHING;
    DELETE FROM movies WHERE id=NEW.id AND NEW.kind<>'movie';
    DELETE FROM episodes WHERE id=NEW.id AND NEW.kind<>'episode';
    INSERT INTO movies(id,title,overview,year,poster_path,backdrop_path)
    SELECT NEW.id,NEW.title,NEW.plot,NEW.year,NEW.poster_path,NEW.backdrop_path WHERE NEW.kind='movie'
    ON CONFLICT(id) DO UPDATE SET title=excluded.title,overview=excluded.overview,
        year=excluded.year,poster_path=excluded.poster_path,backdrop_path=excluded.backdrop_path;
    INSERT INTO episodes(id,season_id,episode_number,title,overview,year)
    SELECT NEW.id,se.id,NEW.episode,NEW.title,NEW.plot,NEW.year
    FROM seasons se JOIN shows s ON s.id=se.show_id WHERE NEW.kind='episode'
        AND s.library_id=NEW.library_id AND se.season_number=COALESCE(NEW.season,-1)
        AND s.identity_name=lower(trim(COALESCE(NULLIF(trim(NEW.series_name),''),'Unknown series')))
    ON CONFLICT(id) DO UPDATE SET season_id=excluded.season_id,episode_number=excluded.episode_number,
        title=excluded.title,overview=excluded.overview,year=excluded.year;
END;

CREATE INDEX media_rating ON media_items(rating DESC,id) WHERE available=1 AND rating IS NOT NULL;
CREATE INDEX seasons_show ON seasons(show_id,season_number);

-- Per-profile list and taste signals. title_id is a movie or show id.
CREATE TABLE profile_titles(
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    title_id TEXT NOT NULL,
    listed_at INTEGER,
    reaction INTEGER NOT NULL DEFAULT 0 CHECK(reaction BETWEEN -1 AND 2),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY(profile_id,title_id)
);
CREATE INDEX profile_titles_listed ON profile_titles(profile_id,listed_at DESC) WHERE listed_at IS NOT NULL;
CREATE TRIGGER version_list_insert AFTER INSERT ON profile_titles BEGIN
    UPDATE change_versions SET version=version+1 WHERE name='history';
END;
CREATE TRIGGER version_list_update AFTER UPDATE ON profile_titles BEGIN
    UPDATE change_versions SET version=version+1 WHERE name='history';
END;

-- Seconds actually watched, per local day, for statistics.
CREATE TABLE watch_time(
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    media_item_id TEXT NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    hour INTEGER NOT NULL CHECK(hour BETWEEN 0 AND 23),
    seconds INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(profile_id,day,hour,media_item_id)
);

-- Intro and credits ranges, from chapters or from audio shared by episodes of a season.
CREATE TABLE media_segments(
    media_item_id TEXT NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN('intro','credits','recap')),
    start_seconds REAL NOT NULL CHECK(start_seconds>=0),
    end_seconds REAL NOT NULL,
    source TEXT NOT NULL CHECK(source IN('chapter','audio')),
    PRIMARY KEY(media_item_id,kind),
    CHECK(end_seconds>start_seconds)
);
CREATE TABLE audio_fingerprints(
    media_item_id TEXT PRIMARY KEY NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
    modified_ns TEXT NOT NULL,
    data BLOB NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE segment_seasons(
    season_id TEXT PRIMARY KEY NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
    signature TEXT NOT NULL,
    analyzed_at INTEGER NOT NULL DEFAULT (unixepoch())
);

-- AETHER (Autopilot): additive tables only. Identities, history and 0001-0009 stay untouched.
-- 0008 user_preferences remains the account-level store; these rules are per profile and scope.

-- One row per subtitle stream. The role only steers the default choice; no track is hidden.
CREATE TABLE subtitle_track_roles (
    media_item_id TEXT NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
    stream_index INTEGER NOT NULL CHECK(stream_index >= 0),
    role TEXT NOT NULL CHECK(role IN ('full','signs_songs','forced','sdh','commentary')),
    cue_count INTEGER NOT NULL DEFAULT 0 CHECK(cue_count >= 0),
    lines_per_minute REAL NOT NULL DEFAULT 0,
    positioned_ratio REAL NOT NULL DEFAULT 0,
    sdh_ratio REAL NOT NULL DEFAULT 0,
    decided_by TEXT NOT NULL CHECK(decided_by IN ('metadata','content','default')),
    PRIMARY KEY(media_item_id, stream_index)
);

-- Marks an item as analysed, including items without subtitle streams.
CREATE TABLE subtitle_analysis (
    media_item_id TEXT PRIMARY KEY NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
    modified_ns TEXT NOT NULL,
    streams_length INTEGER NOT NULL,
    classifier_version INTEGER NOT NULL,
    analyzed_at INTEGER NOT NULL DEFAULT (unixepoch())
);

-- NULL columns inherit from the next scope: series > genre > global > account preference.
-- scope_key is a show id for 'series', 'anime' or a TMDB genre id for 'genre', '' for 'global'.
CREATE TABLE playback_rules (
    profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    scope TEXT NOT NULL CHECK(scope IN ('global','genre','series')),
    scope_key TEXT NOT NULL DEFAULT '' CHECK(length(scope_key) <= 128),
    audio_language TEXT CHECK(audio_language IS NULL OR length(audio_language) BETWEEN 2 AND 8),
    subtitle_mode TEXT CHECK(subtitle_mode IN ('auto_smart','always_full','signs_only','off')),
    subtitle_language TEXT CHECK(subtitle_language IS NULL OR length(subtitle_language) BETWEEN 2 AND 8),
    night_mode INTEGER CHECK(night_mode IN (0,1)),
    origin TEXT NOT NULL DEFAULT 'explicit' CHECK(origin IN ('explicit','learned')),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY(profile_id, scope, scope_key),
    CHECK((scope = 'global') = (scope_key = ''))
);

-- Keyed by artwork file so shared posters are analysed once.
CREATE TABLE artwork_palettes (
    path TEXT PRIMARY KEY NOT NULL,
    source_stamp TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('ready','failed')),
    thumbhash TEXT,
    palette_json TEXT CHECK(palette_json IS NULL OR json_valid(palette_json)),
    checked_at INTEGER NOT NULL DEFAULT (unixepoch()),
    CHECK(status = 'failed' OR (thumbhash IS NOT NULL AND palette_json IS NOT NULL))
);
CREATE INDEX artwork_palettes_checked ON artwork_palettes(checked_at);

-- Read-only container diagnosis for administrators. Kodiac never rewrites media files.
CREATE TABLE media_container_status (
    media_item_id TEXT PRIMARY KEY NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK(status IN ('ok','moov_at_end','mkv_no_cues','unknown')),
    detail TEXT NOT NULL DEFAULT '',
    modified_ns TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    checked_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX media_container_attention ON media_container_status(status) WHERE status IN ('moov_at_end','mkv_no_cues');

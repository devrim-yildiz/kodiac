-- Titles are now also recognized by their names in other languages: ask again for the unknown ones.
UPDATE media_items SET title=trim(replace(title,'.',' '))
WHERE kind='movie' AND local_metadata=0 AND title NOT LIKE '% %' AND title LIKE '%.%.%';
UPDATE tmdb_jobs SET next_attempt_at=0,completed_at=NULL
WHERE media_item_id IN (SELECT id FROM movies WHERE tmdb_id IS NULL)
   OR media_item_id IN (SELECT e.id FROM episodes e JOIN seasons se ON se.id=e.season_id
                        JOIN shows s ON s.id=se.show_id WHERE s.tmdb_id IS NULL);
-- One series whose seasons carry different names in their files: the other names and where they belong.
CREATE TABLE series_aliases (
    library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    identity_name TEXT NOT NULL,
    series_name TEXT NOT NULL,
    PRIMARY KEY(library_id,identity_name)
);
-- One episode of every known series that appears twice; the worker brings the parts together.
UPDATE tmdb_jobs SET next_attempt_at=0,completed_at=NULL WHERE media_item_id IN (
    SELECT min(e.id) FROM shows s JOIN seasons se ON se.show_id=s.id JOIN episodes e ON e.season_id=se.id
    WHERE s.tmdb_id IS NOT NULL GROUP BY s.library_id,s.tmdb_id HAVING count(DISTINCT s.id)>1);
-- What an administrator said a film is; it outranks the file name and the notes beside the file.
CREATE TABLE chosen_titles (
    item_id TEXT PRIMARY KEY NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    year INTEGER
);
-- Episodes of known series numbered straight through can now be told apart more often.
UPDATE tmdb_jobs SET next_attempt_at=0,completed_at=NULL WHERE media_item_id IN (
    SELECT id FROM media_items WHERE kind='episode' AND season IS NULL AND matched_episode IS NULL);

//! Optional cached TMDB metadata and artwork retrieval through the shared request budget.

//! Optional TMDB fallback. Credentials never enter cache keys, stored JSON or logs.
use crate::{
    AppState,
    scanner::{nfo::Nfo, scene::Scene},
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

#[derive(Debug, thiserror::Error)]
#[error("TMDB resource not found")]
struct NotFound;

pub(crate) async fn bounded(
    response: reqwest::Response,
    maximum: usize,
) -> anyhow::Result<Vec<u8>> {
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Err(NotFound.into());
    }
    let mut response = response
        .error_for_status()
        .map_err(|_| anyhow::anyhow!("TMDB HTTP request failed"))?;
    let mut data = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| anyhow::anyhow!("TMDB response interrupted"))?
    {
        anyhow::ensure!(
            data.len() + chunk.len() <= maximum,
            "TMDB response too large"
        );
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}
/// Read cached TMDB JSON or fetch it through the shared rate limiter.
pub async fn get(state: &AppState, route: &str, query: &[(&str, String)]) -> anyhow::Result<Value> {
    get_within(state, route, query, 2_592_000).await
}
/// Like [`get`] for facts that change: an answer older than `age` seconds is asked again.
pub async fn get_within(
    state: &AppState,
    route: &str,
    query: &[(&str, String)],
    age: i64,
) -> anyhow::Result<Value> {
    let key = serde_json::to_string(&(route, query, &state.config.tmdb_language))?;
    if let Some(json) = sqlx::query_scalar::<_, String>(
        "SELECT response_json FROM metadata_cache WHERE cache_key=? AND fetched_at>unixepoch()-?",
    )
    .bind(&key)
    .bind(age)
    .fetch_optional(&state.pool)
    .await?
    {
        return Ok(serde_json::from_str(&json)?);
    }
    let token = state.config.tmdb_token.as_deref().unwrap_or("");
    let mut request = state
        .tmdb
        .client
        .get(format!("{}{route}", state.tmdb.api_base))
        .query(query)
        .query(&[("language", &state.config.tmdb_language)]);
    request = if token.contains('.') {
        request.bearer_auth(token)
    } else {
        request.query(&[("api_key", token)])
    };
    let response = state.tmdb.send(request).await?;
    let value: Value = serde_json::from_slice(&bounded(response, 2 * 1024 * 1024).await?)?;
    sqlx::query("INSERT INTO metadata_cache(cache_key,response_json) VALUES (?,?) ON CONFLICT(cache_key) DO UPDATE SET response_json=excluded.response_json,fetched_at=unixepoch()")
        .bind(key).bind(value.to_string()).execute(&state.pool).await?;
    Ok(value)
}
/// High-resolution sibling of a cached backdrop: `<sha>.jpg` becomes `<sha>-large.jpg`.
pub(crate) fn large_variant(path: &Path) -> PathBuf {
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    path.with_file_name(format!("{stem}-large.jpg"))
}
/// Serve the high-resolution copy of a cached backdrop when it exists; local artwork has none.
pub(crate) async fn large_or_original(state: &AppState, original: String) -> String {
    let Ok(path) = tokio::fs::canonicalize(&original).await else {
        return original;
    };
    let Ok(cache) = tokio::fs::canonicalize(&state.config.metadata_path).await else {
        return original;
    };
    if !path.starts_with(&cache) {
        return original;
    }
    let large = large_variant(&path);
    if tokio::fs::try_exists(&large).await.unwrap_or(false) {
        large.to_string_lossy().into_owned()
    } else {
        original
    }
}
async fn image(state: &AppState, value: &Value) -> anyhow::Result<Option<String>> {
    let Some(name) = value.as_str() else {
        return Ok(None);
    };
    anyhow::ensure!(
        name.starts_with('/')
            && !name[1..].contains('/')
            && name.ends_with(".jpg")
            && !name.contains(".."),
        "invalid TMDB image path"
    );
    tokio::fs::create_dir_all(&state.config.metadata_path).await?;
    let file = cache_file(state, name);
    download(state, &state.tmdb.image_base, name, &file).await?;
    Ok(Some(
        tokio::fs::canonicalize(file)
            .await?
            .to_string_lossy()
            .into_owned(),
    ))
}
/// Backdrops also keep a high-resolution copy; its failure never fails the job.
async fn backdrop_image(state: &AppState, value: &Value) -> anyhow::Result<Option<String>> {
    let cached = image(state, value).await?;
    if let (Some(_), Some(name)) = (&cached, value.as_str()) {
        let large = large_variant(&cache_file(state, name));
        if let Err(error) = download(state, &state.tmdb.image_base_large, name, &large).await {
            tracing::warn!("TMDB high-resolution backdrop skipped: {error}");
        }
    }
    Ok(cached)
}
fn cache_file(state: &AppState, name: &str) -> PathBuf {
    state
        .config
        .metadata_path
        .join(format!("{:x}.jpg", Sha256::digest(name.as_bytes())))
}
/// Download one JPEG into the cache through a temp file; existing files are never fetched again.
async fn download(state: &AppState, base: &str, name: &str, file: &Path) -> anyhow::Result<()> {
    if file.exists() {
        return Ok(());
    }
    let response = state
        .tmdb
        .send(state.tmdb.client.get(format!("{base}{name}")))
        .await?;
    let data = bounded(response, 12 * 1024 * 1024).await?;
    anyhow::ensure!(
        data.starts_with(&[0xff, 0xd8, 0xff]),
        "invalid JPEG artwork"
    );
    let temp = file.with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
    let stored = match tokio::fs::write(&temp, data).await {
        Ok(()) => tokio::fs::rename(&temp, file).await,
        Err(error) => Err(error),
    };
    if stored.is_err() {
        let _ = tokio::fs::remove_file(&temp).await;
    }
    stored?;
    Ok(())
}
/// Remote metadata and cached artwork ready for a catalog update.
pub struct Enrichment {
    /// Only the series was recognized: nothing here describes the episode itself.
    pub show_only: bool,
    /// Credits as name, role and optional TMDB person identifier.
    pub people: Vec<(String, String, Option<i64>)>,
    /// Optional rating on a ten-point scale.
    pub rating: Option<f64>,
    /// Optional remote trailer video identifier.
    pub trailer_key: Option<String>,
    /// Normalized metadata fields reused by the enrichment pipeline.
    pub nfo: Nfo,
    /// Cached poster filename, if retrieval succeeded.
    pub poster: Option<String>,
    /// Cached backdrop filename, if retrieval succeeded.
    pub backdrop: Option<String>,
    /// Cached episode still filename, if available.
    pub still: Option<String>,
    /// TMDB movie or show identifier.
    pub tmdb_id: i64,
    /// TMDB episode identifier, if resolved.
    pub episode_tmdb_id: Option<i64>,
    /// Remote season description.
    pub season_overview: String,
    /// Remote show display title.
    pub show_title: String,
    /// Remote show description.
    pub show_overview: String,
    /// Serialized remote genre records.
    pub genres_json: String,
    /// Cached season poster filename.
    pub season_poster: Option<String>,
    /// Remote movie collection data, if available.
    pub collection: Option<Value>,
    /// Verified remote numbering; the source's absolute numbering remains unchanged.
    pub matched_episode: Option<(i64, i64)>,
    /// Animation produced in Japan; explicit local classification also remains valid.
    pub is_anime: bool,
}

/// A title reduced to what two spellings of it share: "Die Heiligtümer" is "Die.Heiligtuemer".
fn normalized(title: &str) -> String {
    let mut plain = String::with_capacity(title.len());
    for c in title.chars().flat_map(char::to_lowercase) {
        match c {
            'é' | 'è' | 'ê' | 'ë' | 'ē' => plain.push('e'),
            'á' | 'à' | 'â' | 'ã' | 'å' | 'ā' => plain.push('a'),
            'ó' | 'ò' | 'ô' | 'õ' | 'ō' => plain.push('o'),
            'í' | 'ì' | 'î' | 'ï' | 'ī' => plain.push('i'),
            'ú' | 'ù' | 'û' | 'ū' => plain.push('u'),
            'ä' => plain.push_str("ae"),
            'ö' => plain.push_str("oe"),
            'ü' => plain.push_str("ue"),
            'ß' => plain.push_str("ss"),
            '\'' | '’' => {}
            c if c.is_alphanumeric() => plain.push(c),
            _ => plain.push(' '),
        }
    }
    plain
        .split(' ')
        .filter(|word| !matches!(*word, "and" | "und"))
        .collect::<String>()
        // A file may also spell the umlaut with its bare vowel.
        .replace("ae", "a")
        .replace("oe", "o")
        .replace("ue", "u")
}
/// The TMDB id behind a title, only when one of its names is the same: an unrelated first
/// search result is never assigned.
async fn identify(state: &AppState, scene: &Scene, kind: &str) -> anyhow::Result<Option<u64>> {
    let wanted = normalized(&scene.title);
    if wanted.is_empty() {
        return Ok(None);
    }
    let spaced = if scene.title.contains(' ') {
        scene.title.clone()
    } else {
        scene.title.replace('.', " ")
    };
    let umlauts = ["ae", "oe", "ue", "Ae", "Oe", "Ue"]
        .iter()
        .zip(["ä", "ö", "ü", "Ä", "Ö", "Ü"])
        .fold(spaced.clone(), |s, (from, to)| s.replace(from, to));
    let mut queries = vec![spaced];
    if umlauts != queries[0] {
        queries.push(umlauts);
    }
    for text in queries {
        let mut query = vec![("query", text), ("include_adult", "false".into())];
        if let Some(year) = scene.year {
            query.push((
                if kind == "tv" {
                    "first_air_date_year"
                } else {
                    "year"
                },
                year.to_string(),
            ));
        }
        let search = get(state, &format!("search/{kind}"), &query).await?;
        let Some(rows) = search["results"].as_array().filter(|r| !r.is_empty()) else {
            continue;
        };
        let same = |v: &Value| v.as_str().is_some_and(|s| normalized(s) == wanted);
        if let Some(found) = rows.iter().find(|r| {
            ["title", "name", "original_title", "original_name"]
                .iter()
                .any(|k| same(&r[k]))
        }) {
            return found["id"]
                .as_u64()
                .map(Some)
                .ok_or_else(|| anyhow::anyhow!("TMDB missing id"));
        }
        // The file may carry the name from another country.
        for id in rows.iter().take(3).filter_map(|r| r["id"].as_u64()) {
            let names = get(
                state,
                &format!("{kind}/{id}"),
                &[(
                    "append_to_response",
                    "alternative_titles,translations".into(),
                )],
            )
            .await?;
            let titles = &names["alternative_titles"];
            let translated = names["translations"]["translations"].as_array();
            if [&titles["titles"], &titles["results"]]
                .iter()
                .filter_map(|v| v.as_array())
                .flatten()
                .any(|t| same(&t["title"]))
                || translated
                    .into_iter()
                    .flatten()
                    .any(|t| same(&t["data"]["title"]) || same(&t["data"]["name"]))
            {
                return Ok(Some(id));
            }
        }
    }
    Ok(None)
}
/// Resolve a filename hint to TMDB metadata and download bounded cached artwork.
pub async fn fetch(
    state: &AppState,
    scene: &Scene,
    is_tv: bool,
    known_id: Option<i64>,
) -> anyhow::Result<Option<Enrichment>> {
    if state.config.tmdb_token.as_deref().is_none_or(str::is_empty) {
        return Ok(None);
    }
    let kind = if is_tv { "tv" } else { "movie" };
    let id = if let Some(id) = known_id.filter(|id| *id > 0) {
        u64::try_from(id)?
    } else {
        match identify(state, scene, kind).await? {
            Some(id) => id,
            None => return Ok(None),
        }
    };
    let details = get(
        state,
        &format!("{kind}/{id}"),
        &[("append_to_response", "credits,videos".into())],
    )
    .await?;
    let mut show_only = false;
    let mut target = scene
        .season
        .zip(scene.episode)
        .filter(|(s, e)| *s >= 0 && *e >= 0);
    if is_tv
        && scene.season.is_none()
        && scene.episode_end.is_none()
        && scene
            .episode_label
            .as_ref()
            .is_none_or(|label| !label.contains('.'))
        && let Some(absolute) = scene.episode.filter(|n| *n > 0)
    {
        let seasons = regular_seasons(&details);
        if let [(season, count)] = seasons[..]
            && absolute <= count
        {
            target = Some((season, absolute));
        } else {
            let groups = get(state, &format!("tv/{id}/episode_groups"), &[]).await?;
            let files: i64 = sqlx::query_scalar("SELECT count(*) FROM episodes e JOIN seasons se ON se.id=e.season_id JOIN shows s ON s.id=se.show_id JOIN media_items i ON i.id=e.id WHERE s.tmdb_id=? AND i.available=1")
                .bind(i64::try_from(id)?)
                .fetch_one(&state.pool)
                .await?;
            let total = seasons.iter().map(|(_, count)| count).sum();
            if let Some(group) = absolute_order(&groups, files, total) {
                let group = get(state, &format!("tv/episode_group/{group}"), &[]).await?;
                target = absolute_target(&group, absolute);
            }
        }
    }
    let episode = if let Some((season, episode)) = target {
        match get(
            state,
            &format!("tv/{id}/season/{season}/episode/{episode}"),
            &[],
        )
        .await
        {
            Ok(episode) => Some(episode),
            // The series is certain, only this numbering is unknown there.
            Err(error) if error.is::<NotFound>() => {
                show_only = true;
                target = None;
                None
            }
            Err(error) => return Err(error),
        }
    } else {
        None
    };
    let primary = episode.as_ref().unwrap_or(&details);
    let title_key = if kind == "movie" { "title" } else { "name" };
    let nfo = Nfo {
        title: primary[title_key].as_str().unwrap_or(&scene.title).into(),
        // The story of the series is not the story of an episode.
        plot: if is_tv && episode.is_none() {
            String::new()
        } else {
            primary["overview"].as_str().unwrap_or("").into()
        },
        year: details[if kind == "movie" {
            "release_date"
        } else {
            "first_air_date"
        }]
        .as_str()
        .and_then(|s| s.get(..4))
        .and_then(|s| s.parse().ok())
        .or(scene.year),
        runtime: None,
        showtitle: (kind == "tv")
            .then(|| details["name"].as_str().unwrap_or(&scene.title).to_string()),
        season: scene.season,
        episode: scene.episode,
        ..Nfo::default()
    };
    // Failed image downloads keep the job pending; successful JSON/images remain cached.
    let poster = image(state, &details["poster_path"]).await?;
    let backdrop = backdrop_image(state, &details["backdrop_path"]).await?;
    let still = if let Some(ep) = &episode {
        image(state, &ep["still_path"]).await?
    } else {
        None
    };
    let mut season_overview = String::new();
    let season_poster = if kind == "tv" {
        if let Some(number) = target.map(|(s, _)| s) {
            let season = get(state, &format!("tv/{id}/season/{number}"), &[]).await?;
            season_overview = season["overview"].as_str().unwrap_or("").into();
            image(state, &season["poster_path"]).await?
        } else {
            None
        }
    } else {
        None
    };
    let mut people = Vec::new();
    if let Some(cast) = details["credits"]["cast"].as_array() {
        for actor in cast.iter().take(30) {
            if let Some(name) = actor["name"].as_str() {
                people.push((name.to_owned(), "Actor".into(), actor["id"].as_i64()));
            }
        }
    }
    if let Some(crew) = details["credits"]["crew"].as_array() {
        for person in crew {
            if person["job"] == "Director"
                && let Some(name) = person["name"].as_str()
            {
                people.push((name.to_owned(), "Director".into(), person["id"].as_i64()));
            }
        }
    }
    let trailer_key = details["videos"]["results"]
        .as_array()
        .and_then(|rows| {
            rows.iter()
                .find(|v| v["site"] == "YouTube" && v["type"] == "Trailer")
        })
        .and_then(|v| v["key"].as_str())
        .filter(|k| {
            k.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        })
        .map(str::to_owned);
    Ok(Some(Enrichment {
        show_only,
        matched_episode: target,
        is_anime: details["genres"]
            .as_array()
            .is_some_and(|g| g.iter().any(|g| g["id"] == 16))
            && (details["origin_country"]
                .as_array()
                .is_some_and(|c| c.iter().any(|c| c == "JP"))
                || details["production_countries"]
                    .as_array()
                    .is_some_and(|c| c.iter().any(|c| c["iso_3166_1"] == "JP"))),
        people,
        rating: details["vote_average"].as_f64().filter(|n| *n > 0.0),
        trailer_key,
        nfo,
        poster,
        backdrop,
        still,
        tmdb_id: i64::try_from(id)?,
        episode_tmdb_id: episode.as_ref().and_then(|e| e["id"].as_i64()),
        season_overview,
        show_title: details["name"].as_str().unwrap_or(&scene.title).into(),
        show_overview: details["overview"].as_str().unwrap_or("").into(),
        genres_json: details["genres"].as_array().map_or_else(
            || "[]".into(),
            |genres| serde_json::to_string(genres).unwrap(),
        ),
        season_poster,
        collection: details
            .get("belongs_to_collection")
            .filter(|v| v.is_object())
            .cloned(),
    }))
}

/// Numbers and lengths of the seasons, without specials.
fn regular_seasons(details: &Value) -> Vec<(i64, i64)> {
    details["seasons"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| Some((s["season_number"].as_i64()?, s["episode_count"].as_i64()?)))
        .filter(|(season, count)| *season > 0 && *count > 0)
        .collect()
}
/// The absolute order to count by: the one exactly as long as the files at hand, else the only
/// complete one. Shortened cuts and a choice between equals are never guessed.
fn absolute_order(groups: &Value, files: i64, total: i64) -> Option<&str> {
    let orders: Vec<_> = groups["results"]
        .as_array()?
        .iter()
        .filter(|g| g["type"] == 2)
        .collect();
    let fitting: Vec<_> = orders
        .iter()
        .filter(|g| g["episode_count"].as_i64() == Some(files))
        .collect();
    let order = match (&fitting[..], &orders[..]) {
        ([one], _) => one,
        (_, [one]) if one["episode_count"].as_i64().is_none_or(|n| n >= total) => one,
        _ => return None,
    };
    order["id"].as_str().filter(|s| {
        !s.is_empty()
            && s.len() <= 128
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    })
}
/// Map a positive absolute index through one explicit TMDB absolute episode order.
fn absolute_target(group: &Value, absolute: i64) -> Option<(i64, i64)> {
    if group["type"] != 2 || absolute <= 0 {
        return None;
    }
    let mut groups: Vec<_> = group["groups"].as_array()?.iter().collect();
    groups.sort_by_key(|g| g["order"].as_i64());
    let mut episodes = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut group_orders = std::collections::HashSet::new();
    for g in groups {
        if !group_orders.insert(g["order"].as_i64()?) {
            return None;
        }
        let mut rows: Vec<_> = g["episodes"].as_array()?.iter().collect();
        rows.sort_by_key(|e| e["order"].as_i64());
        let mut episode_orders = std::collections::HashSet::new();
        for e in rows {
            if !episode_orders.insert(e["order"].as_i64()?) {
                return None;
            }
            let key = (e["season_number"].as_i64()?, e["episode_number"].as_i64()?);
            if key.0 < 0 || key.1 <= 0 || !seen.insert(key) {
                return None;
            }
            episodes.push(key);
        }
    }
    if group["episode_count"]
        .as_u64()
        .is_some_and(|count| count != episodes.len() as u64)
    {
        return None;
    }
    episodes.get(usize::try_from(absolute - 1).ok()?).copied()
}
#[cfg(test)]
mod large_tests {
    use super::*;
    #[test]
    fn large_variant_inserts_suffix_before_extension() {
        assert_eq!(
            large_variant(Path::new("cache/abc123.jpg")),
            Path::new("cache/abc123-large.jpg")
        );
    }
}
#[cfg(test)]
mod absolute_tests {
    use super::*;
    #[test]
    fn the_absolute_order_matches_the_files() {
        let order =
            |id: &str, count: i64| serde_json::json!({"type":2,"id":id,"episode_count":count});
        let both = serde_json::json!({"results":[order("japan", 159), order("world", 167)]});
        assert_eq!(absolute_order(&both, 167, 158), Some("world"));
        assert_eq!(absolute_order(&both, 100, 158), None);
        let recut = serde_json::json!({"results":[order("recut", 82)]});
        assert_eq!(absolute_order(&recut, 153, 153), None);
        let only = serde_json::json!({"results":[order("all", 500)]});
        assert_eq!(absolute_order(&only, 40, 500), Some("all"));
        let details = serde_json::json!({"seasons":[{"season_number":0,"episode_count":2},{"season_number":1,"episode_count":153}]});
        assert_eq!(regular_seasons(&details), [(1, 153)]);
    }
    #[test]
    fn explicit_absolute_order_preserves_canonical_numbers() {
        let group = serde_json::json!({"type":2,"groups":[{"order":0,"episodes":[{"order":1,"season_number":2,"episode_number":1},{"order":0,"season_number":1,"episode_number":24}]}]});
        assert_eq!(absolute_target(&group, 1), Some((1, 24)));
        assert_eq!(absolute_target(&group, 2), Some((2, 1)));
        assert_eq!(absolute_target(&group, 3), None);
        assert_eq!(absolute_target(&group, 0), None);
        let mut ambiguous = group.clone();
        ambiguous["groups"][0]["episodes"][0]["order"] = serde_json::json!(0);
        assert_eq!(absolute_target(&ambiguous, 1), None);
        assert_eq!(
            absolute_target(&serde_json::json!({"type":1,"groups":[]}), 1),
            None
        );
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn spellings_of_one_title_are_the_same() {
        for (file, name) in [
            (
                "Harry.Potter.und.die.Heiligtuemer.des.Todes.Teil.1",
                "Harry Potter und die Heiligtümer des Todes – Teil 1",
            ),
            (
                "Dungeons and Dragons Ehre unter Dieben",
                "Dungeons & Dragons: Ehre unter Dieben",
            ),
            ("Naruto Shippuden", "Naruto Shippūden"),
            (
                "Your Name Gestern, heute und für immer",
                "Your Name. Gestern, heute und für immer",
            ),
        ] {
            assert_eq!(super::normalized(file), super::normalized(name));
        }
        assert_ne!(super::normalized("Alien"), super::normalized("Aliens"));
        assert_ne!(super::normalized("Teil 1"), super::normalized("Teil 2"));
    }
}

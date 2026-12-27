//! Profile home: shelves, personal list, reactions and watch statistics.
use super::{
    curation::{title_ids, titles_in_order},
    hierarchy::{ProfileQuery, resolve_profile},
    recommend,
};
use crate::{
    AppState,
    auth::User,
    cache::{self, Versions},
    error::{AppError, Result},
};
use axum::{
    Extension, Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, put},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

/// Build the home, list, reaction, random and statistics routes.
pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/hub/home", get(home))
        .route("/api/v1/list", get(list))
        .route("/api/v1/titles/{id}/state", get(title_state).put(set_state))
        .route("/api/v1/titles/{id}/watched", put(set_watched))
        .route("/api/v1/shows/{id}/progress", get(progress))
        .route("/api/v1/random", get(random))
        .route("/api/v1/shows/{id}/random", get(random_episode))
        .route("/api/v1/watched", get(watched))
        .route("/api/v1/statistics", get(statistics))
        .route("/api/v1/upcoming", get(upcoming))
}

/// Ids of every film and series this profile has finished, for filters and marks.
async fn watched(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Query(q): Query<ProfileQuery>,
) -> Result<Json<Value>> {
    let profile = resolve_profile(&s.pool, &u, q.profile_id.as_deref()).await?;
    let items: Vec<String> = sqlx::query_scalar("SELECT h.media_item_id FROM playback_history h JOIN movies m ON m.id=h.media_item_id WHERE h.profile_id=?1 AND h.completed=1 UNION ALL SELECT se.show_id FROM seasons se JOIN episodes e ON e.season_id=se.id JOIN media_items i ON i.id=e.id AND i.available=1 LEFT JOIN playback_history h ON h.media_item_id=e.id AND h.profile_id=?1 AND h.completed=1 WHERE se.show_id IN(SELECT x.show_id FROM playback_history p JOIN episodes y ON y.id=p.media_item_id JOIN seasons x ON x.id=y.season_id WHERE p.profile_id=?1 AND p.completed=1) GROUP BY se.show_id HAVING count(*)=count(h.media_item_id)")
        .bind(profile)
        .fetch_all(&s.pool)
        .await?;
    Ok(Json(json!({"items":items})))
}
/// Any episode of a series, for evenings without a plan.
async fn random_episode(State(s): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>> {
    let episode: Option<String> = sqlx::query_scalar("SELECT e.id FROM episodes e JOIN seasons se ON se.id=e.season_id JOIN media_items i ON i.id=e.id AND i.available=1 WHERE se.show_id=? ORDER BY random() LIMIT 1")
        .bind(id)
        .fetch_optional(&s.pool)
        .await?;
    titles_in_order(&s, &[episode.ok_or(AppError::NotFound)?])
        .await?
        .pop()
        .map(Json)
        .ok_or(AppError::NotFound)
}

/// Serve cached bytes with a validator, so an unchanged home costs a 304.
fn cached(headers: &HeaderMap, versions: Versions, body: bytes::Bytes) -> Response {
    let etag = format!("\"{:x}-{:x}\"", versions.catalog, versions.history);
    let known = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.trim_start_matches("W/") == etag);
    let head = [
        (header::ETAG, etag),
        (header::CACHE_CONTROL, "private, no-cache".into()),
        (header::CONTENT_TYPE, "application/json".into()),
    ];
    if known {
        (StatusCode::NOT_MODIFIED, head).into_response()
    } else {
        (head, body).into_response()
    }
}

async fn home(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Query(q): Query<ProfileQuery>,
    headers: HeaderMap,
) -> Result<Response> {
    let profile = resolve_profile(&s.pool, &u, q.profile_id.as_deref()).await?;
    let versions = cache::versions(&s.pool).await?;
    let key = format!("home:{profile}");
    let body = match s.cache.response(&key, versions) {
        Some(body) => body,
        None => {
            let body = bytes::Bytes::from(build(&s, &profile).await?.to_string());
            s.cache.store(key, versions, body.clone());
            body
        }
    };
    Ok(cached(&headers, versions, body))
}

/// Next unwatched episode of every show whose latest watched episode is finished, newest first.
pub async fn next_up(s: &AppState, profile: &str, limit: i64) -> Result<Vec<(String, i64)>> {
    Ok(sqlx::query_as(
        "WITH touched AS (SELECT DISTINCT se.show_id FROM playback_history h JOIN episodes e ON e.id=h.media_item_id JOIN seasons se ON se.id=e.season_id WHERE h.profile_id=?1),
         eps AS (SELECT e.id,se.show_id,se.season_number sn,CAST(COALESCE(i.episode_label,e.episode_number) AS REAL) en,i.episode_end last_en,COALESCE(h.completed,0) completed,COALESCE(h.position_ticks,0) pos,h.updated_at FROM touched JOIN seasons se ON se.show_id=touched.show_id JOIN episodes e ON e.season_id=se.id JOIN media_items i ON i.id=e.id AND i.available=1 LEFT JOIN playback_history h ON h.media_item_id=e.id AND h.profile_id=?1),
         latest AS (SELECT *,row_number() OVER(PARTITION BY show_id ORDER BY updated_at DESC,sn DESC,en DESC) r FROM eps WHERE updated_at IS NOT NULL AND (completed=1 OR pos>0)),
         following AS (SELECT eps.id,latest.updated_at,row_number() OVER(PARTITION BY eps.show_id ORDER BY eps.sn,eps.en,eps.id) r FROM latest JOIN eps ON eps.show_id=latest.show_id AND eps.completed=0 AND (eps.sn>latest.sn OR (eps.sn=latest.sn AND eps.en>COALESCE(latest.last_en,latest.en))) WHERE latest.r=1 AND latest.completed=1)
         SELECT id,updated_at FROM following WHERE r=1 ORDER BY updated_at DESC,id LIMIT ?2",
    )
    .bind(profile)
    .bind(limit)
    .fetch_all(&s.pool)
    .await?)
}

/// Started titles and next episodes in one row, most recent activity first.
async fn continue_row(s: &AppState, profile: &str) -> Result<Vec<Value>> {
    let started: Vec<(String, i64, i64)> = sqlx::query_as(
        "SELECT i.id,h.position_ticks,h.updated_at FROM playback_history h JOIN media_items i ON i.id=h.media_item_id AND i.available=1 WHERE h.profile_id=? AND h.completed=0 AND h.position_ticks>0 AND (i.runtime_seconds IS NULL OR h.position_ticks<i.runtime_seconds*9500000) ORDER BY h.updated_at DESC,i.id LIMIT 20",
    )
    .bind(profile)
    .fetch_all(&s.pool)
    .await?;
    let mut rows: Vec<(String, i64, i64, bool)> = started
        .into_iter()
        .map(|(id, ticks, at)| (id, ticks, at, false))
        .collect();
    rows.extend(
        next_up(s, profile, 20)
            .await?
            .into_iter()
            .map(|(id, at)| (id, 0, at, true)),
    );
    rows.sort_by_key(|r| std::cmp::Reverse(r.2));
    let ids: Vec<String> = rows.iter().map(|r| r.0.clone()).collect();
    let by_id: HashMap<&str, _> = rows.iter().map(|r| (r.0.as_str(), r)).collect();
    let mut items = titles_in_order(s, &ids).await?;
    // One entry per show: the most recent one.
    let mut shows = HashSet::new();
    items.retain(|t| {
        t["show_id"]
            .as_str()
            .is_none_or(|id| shows.insert(id.to_owned()))
    });
    items.truncate(20);
    for item in &mut items {
        let row = by_id[item["id"].as_str().unwrap_or("")];
        item["position_ticks"] = json!(row.1);
        item["next_up"] = json!(row.3);
    }
    Ok(items)
}

async fn build(s: &AppState, profile: &str) -> Result<Value> {
    let recent = title_ids(
        s,
        "?='' AND kind<>'episode' ORDER BY created_at DESC,id LIMIT 24",
        "",
    )
    .await?;
    let top = title_ids(
        s,
        "?='' AND kind<>'episode' AND rating IS NOT NULL ORDER BY rating DESC,id LIMIT 24",
        "",
    )
    .await?;
    let trending = title_ids(s,"kind='show' AND EXISTS(SELECT 1 FROM episodes e JOIN seasons se ON se.id=e.season_id JOIN media_items i ON i.id=e.id WHERE se.show_id=t.id AND i.available=1 AND NOT EXISTS(SELECT 1 FROM playback_history h WHERE h.media_item_id=e.id AND h.profile_id=? AND h.completed=1)) ORDER BY created_at DESC,id LIMIT 24",profile).await?;
    let listed: Vec<String> = sqlx::query_scalar("SELECT title_id FROM profile_titles WHERE profile_id=? AND listed_at IS NOT NULL ORDER BY listed_at DESC,title_id LIMIT 200")
        .bind(profile).fetch_all(&s.pool).await?;
    // What this household actually watched lately decides the top ten; ratings fill the rest.
    let mut popular: Vec<String> = sqlx::query_scalar("SELECT COALESCE(se.show_id,w.media_item_id) tid FROM watch_time w JOIN media_items i ON i.id=w.media_item_id AND i.available=1 LEFT JOIN episodes e ON e.id=w.media_item_id LEFT JOIN seasons se ON se.id=e.season_id WHERE w.day>=date('now','-28 days') GROUP BY tid HAVING sum(w.seconds)>=300 ORDER BY sum(w.seconds) DESC,tid LIMIT 10")
        .fetch_all(&s.pool).await?;
    for id in &top {
        if popular.len() >= 10 {
            break;
        }
        if !popular.contains(id) {
            popular.push(id.clone());
        }
    }
    let library = s.cache.library(&s.pool).await?;
    let plays = recommend::plays(s, profile).await?;
    let reactions: Vec<(String, i64)> = sqlx::query_as(
        "SELECT title_id,reaction FROM profile_titles WHERE profile_id=? AND reaction<>0",
    )
    .bind(profile)
    .fetch_all(&s.pool)
    .await?;
    let mut weights = recommend::play_weights(&plays, recommend::now());
    weights.extend(
        reactions
            .iter()
            .filter(|r| r.1 > 0)
            .map(|(id, n)| (id.clone(), *n as f32 * 1.5)),
    );
    let mut seen = recommend::seen(&plays);
    seen.extend(reactions.iter().filter(|r| r.1 < 0).map(|r| r.0.clone()));
    seen.extend(recommend::earlier_parts(&library, &seen));
    let none = HashSet::new();
    // The row names one title, so it follows that title. Without enough of a match it follows
    // the profile's taste and names nothing.
    let mut because = recommend::latest(&plays).map(str::to_owned);
    let mut recommended = because
        .as_deref()
        .and_then(|id| library.get(id))
        .map(|f| recommend::rank(&library, &recommend::Seed::of(f), &seen, &none, 24))
        .unwrap_or_default();
    if recommended.len() < 6 {
        because = None;
        let taste = recommend::taste(&library, &weights);
        recommended = recommend::rank(&library, &taste, &seen, &none, 24);
    }
    let because: Option<String> = match because {
        Some(id) => {
            sqlx::query_scalar("SELECT title FROM cinematic_titles WHERE id=?")
                .bind(id)
                .fetch_optional(&s.pool)
                .await?
        }
        None => None,
    };
    let members: Vec<(String, String, String)> = sqlx::query_as("SELECT c.id,c.title,i.id FROM collections c JOIN collection_members cm ON cm.collection_id=c.id JOIN media_items i ON i.id=cm.movie_id AND i.available=1 AND i.kind='movie' WHERE c.id IN(SELECT id FROM collection_aliases WHERE id=collection_id) ORDER BY c.title,c.id,i.year,i.title,i.id")
        .fetch_all(&s.pool).await?;
    let mut groups: Vec<(String, String, Vec<String>, usize)> = Vec::new();
    for (id, title, movie) in members {
        if groups.last().is_none_or(|g| g.0 != id) {
            groups.push((id, title, vec![], 0));
        }
        let group = groups.last_mut().expect("pushed above");
        group.3 += 1;
        if group.2.len() < 12 {
            group.2.push(movie);
        }
    }
    // Every shelf in one projection: a title on several shelves is read once.
    let mut all: Vec<String> = [&recent, &top, &trending, &listed, &popular, &recommended]
        .into_iter()
        .flatten()
        .chain(groups.iter().flat_map(|g| &g.2))
        .cloned()
        .collect();
    all.sort_unstable();
    all.dedup();
    let projected: HashMap<String, Value> = titles_in_order(s, &all)
        .await?
        .into_iter()
        .map(|t| (t["id"].as_str().unwrap_or("").to_owned(), t))
        .collect();
    let shelf = |ids: &[String]| -> Vec<Value> {
        ids.iter()
            .filter_map(|id| projected.get(id).cloned())
            .collect()
    };
    let collections: Vec<Value> = groups
        .iter()
        .map(|(id, title, items, total)| {
            json!({"id":id,"title":title,"items":shelf(items),"total":total})
        })
        .collect();
    Ok(json!({
        "continue_watching":continue_row(s,profile).await?,
        "recently_added":shelf(&recent),"top_rated":shelf(&top),"top_ten":shelf(&popular),
        "my_list":shelf(&listed),"collections":collections,
        "because_you_watched":shelf(&recommended),"because_title":because,
        "trending_shows":shelf(&trending)
    }))
}

/// Resolve a movie or show id; an episode stands for its show.
async fn title(s: &AppState, id: &str) -> Result<String> {
    sqlx::query_scalar("SELECT id FROM shows WHERE id=?1 UNION ALL SELECT COALESCE(se.show_id,i.id) FROM media_items i LEFT JOIN episodes e ON e.id=i.id LEFT JOIN seasons se ON se.id=e.season_id WHERE i.id=?1 AND i.available=1 LIMIT 1")
        .bind(id)
        .fetch_optional(&s.pool)
        .await?
        .ok_or(AppError::NotFound)
}
/// List membership and reaction of one title.
pub async fn flags(s: &AppState, profile: &str, title: &str) -> Result<(bool, i64)> {
    Ok(sqlx::query_as("SELECT listed_at IS NOT NULL,reaction FROM profile_titles WHERE profile_id=? AND title_id=?")
        .bind(profile).bind(title).fetch_optional(&s.pool).await?.unwrap_or_default())
}
async fn title_state(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Path(id): Path<String>,
    Query(q): Query<ProfileQuery>,
) -> Result<Json<Value>> {
    let profile = resolve_profile(&s.pool, &u, q.profile_id.as_deref()).await?;
    let id = title(&s, &id).await?;
    let (listed, reaction) = flags(&s, &profile, &id).await?;
    let (total, done, position): (i64, i64, i64) = sqlx::query_as("SELECT count(*),COALESCE(sum(COALESCE(h.completed,0)),0),COALESCE(max(CASE WHEN i.id=?1 AND h.completed=0 THEN h.position_ticks END),0) FROM media_items i LEFT JOIN episodes e ON e.id=i.id LEFT JOIN seasons se ON se.id=e.season_id LEFT JOIN playback_history h ON h.media_item_id=i.id AND h.profile_id=?2 WHERE i.available=1 AND (i.id=?1 OR se.show_id=?1)")
        .bind(&id).bind(&profile).fetch_one(&s.pool).await?;
    Ok(Json(
        json!({"id":id,"listed":listed,"reaction":reaction,"watched":total>0&&done==total,"watched_count":done,"total_count":total,"position_ticks":position}),
    ))
}
/// Changes to one title for one profile; omitted fields stay as they are.
#[derive(Default, Deserialize)]
pub struct Change {
    /// Put the title on the personal list or take it off.
    pub listed: Option<bool>,
    /// -1 not for me, 0 none, 1 like, 2 love.
    pub reaction: Option<i64>,
}
/// Persist list membership or a reaction.
pub async fn change(s: &AppState, profile: &str, id: &str, change: Change) -> Result<()> {
    if change.reaction.is_some_and(|n| !(-1..=2).contains(&n)) {
        return Err(AppError::BadRequest("invalid reaction".into()));
    }
    let id = title(s, id).await?;
    sqlx::query("INSERT INTO profile_titles(profile_id,title_id,listed_at,reaction) VALUES(?1,?2,CASE WHEN ?3=1 THEN unixepoch() END,COALESCE(?4,0)) ON CONFLICT(profile_id,title_id) DO UPDATE SET listed_at=CASE WHEN ?3 IS NULL THEN listed_at WHEN ?3=1 THEN COALESCE(listed_at,unixepoch()) END,reaction=COALESCE(?4,reaction),updated_at=unixepoch()")
        .bind(profile).bind(id).bind(change.listed).bind(change.reaction).execute(&s.pool).await?;
    Ok(())
}
async fn set_state(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Path(id): Path<String>,
    Query(q): Query<ProfileQuery>,
    Json(input): Json<Change>,
) -> Result<Json<Value>> {
    let profile = resolve_profile(&s.pool, &u, q.profile_id.as_deref()).await?;
    change(&s, &profile, &id, input).await?;
    title_state(State(s), Extension(u), Path(id), Query(q)).await
}
#[derive(Deserialize)]
struct Watched {
    watched: bool,
}
/// Mark a movie, episode, season or whole show watched or unwatched.
pub async fn mark(s: &AppState, profile: &str, id: &str, watched: bool) -> Result<u64> {
    let ids: Vec<String> = sqlx::query_scalar("SELECT i.id FROM media_items i LEFT JOIN episodes e ON e.id=i.id LEFT JOIN seasons se ON se.id=e.season_id WHERE i.available=1 AND (i.id=?1 OR se.id=?1 OR se.show_id=?1)")
        .bind(id).fetch_all(&s.pool).await?;
    if ids.is_empty() {
        return Err(AppError::NotFound);
    }
    let ids = json!(ids).to_string();
    let result = if watched {
        sqlx::query("INSERT INTO playback_history(profile_id,media_item_id,position_ticks,stopped,completed) SELECT ?1,value,0,1,1 FROM json_each(?2) WHERE 1 ON CONFLICT(profile_id,media_item_id) DO UPDATE SET position_ticks=0,stopped=1,completed=1,updated_at=unixepoch()")
    } else {
        sqlx::query("DELETE FROM playback_history WHERE profile_id=?1 AND media_item_id IN(SELECT value FROM json_each(?2))")
    }
    .bind(profile)
    .bind(&ids)
    .execute(&s.pool)
    .await?;
    Ok(result.rows_affected())
}
async fn set_watched(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Path(id): Path<String>,
    Query(q): Query<ProfileQuery>,
    Json(input): Json<Watched>,
) -> Result<Json<Value>> {
    let profile = resolve_profile(&s.pool, &u, q.profile_id.as_deref()).await?;
    let changed = mark(&s, &profile, &id, input.watched).await?;
    Ok(Json(json!({"changed":changed})))
}
/// Watched marks of a show and the episode to continue with.
async fn progress(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Path(id): Path<String>,
    Query(q): Query<ProfileQuery>,
) -> Result<Json<Value>> {
    let profile = resolve_profile(&s.pool, &u, q.profile_id.as_deref()).await?;
    type Row = (String, i64, bool, Option<i64>, Option<String>);
    let rows: Vec<Row> = sqlx::query_as("SELECT e.id,COALESCE(h.position_ticks,0),COALESCE(h.completed,0),h.updated_at,se.id FROM seasons se JOIN episodes e ON e.season_id=se.id JOIN media_items i ON i.id=e.id AND i.available=1 LEFT JOIN playback_history h ON h.media_item_id=e.id AND h.profile_id=?2 WHERE se.show_id=?1 ORDER BY COALESCE(se.season_number,0)<=0,se.season_number,CAST(COALESCE(i.episode_label,e.episode_number) AS REAL),e.id")
        .bind(&id).bind(&profile).fetch_all(&s.pool).await?;
    // Continue where the last activity was; a finished episode leads to the next open one.
    let latest = rows
        .iter()
        .enumerate()
        .filter(|(_, r)| r.3.is_some())
        .max_by_key(|(n, r)| (r.3, *n))
        .map(|(n, _)| n);
    let next = match latest {
        Some(n) => rows[n..].iter().find(|r| !r.2).or(rows.first()),
        None => rows.first(),
    };
    let mut item = match next {
        Some(row) => titles_in_order(&s, std::slice::from_ref(&row.0))
            .await?
            .into_iter()
            .next(),
        None => None,
    };
    if let (Some(item), Some(row)) = (item.as_mut(), next) {
        item["position_ticks"] = json!(if row.2 { 0 } else { row.1 });
        item["season_id"] = json!(row.4);
    }
    let episodes: serde_json::Map<String, Value> = rows
        .iter()
        .filter(|r| r.2 || r.1 > 0)
        .map(|r| (r.0.clone(), json!({"position_ticks":r.1,"completed":r.2})))
        .collect();
    Ok(Json(
        json!({"started":latest.is_some(),"next":item,"episodes":episodes}),
    ))
}
async fn list(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Query(q): Query<ProfileQuery>,
) -> Result<Json<Value>> {
    let profile = resolve_profile(&s.pool, &u, q.profile_id.as_deref()).await?;
    let ids: Vec<String> = sqlx::query_scalar("SELECT title_id FROM profile_titles WHERE profile_id=? AND listed_at IS NOT NULL ORDER BY listed_at DESC,title_id LIMIT 1000")
        .bind(profile).fetch_all(&s.pool).await?;
    Ok(Json(json!({"items":titles_in_order(&s,&ids).await?})))
}
#[derive(Deserialize)]
struct Random {
    profile_id: Option<String>,
    kind: Option<String>,
}
/// One unwatched title, preferring what fits the profile's taste.
async fn random(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Query(q): Query<Random>,
) -> Result<Json<Value>> {
    let profile = resolve_profile(&s.pool, &u, q.profile_id.as_deref()).await?;
    let filter = match q.kind.as_deref() {
        Some("movie") => "kind='movie'",
        Some("show") => "kind='show'",
        Some("anime") => {
            "(id IN(SELECT id FROM media_items WHERE is_anime=1 AND kind='movie') OR id IN(SELECT se.show_id FROM seasons se JOIN episodes e ON e.season_id=se.id JOIN media_items i ON i.id=e.id WHERE i.is_anime=1))"
        }
        None | Some("") => "kind<>'episode'",
        Some(_) => return Err(AppError::BadRequest("invalid kind".into())),
    };
    let ids = title_ids(&s, &format!("{filter} AND kind<>'episode' AND id NOT IN(SELECT media_item_id FROM playback_history WHERE profile_id=?1) AND id NOT IN(SELECT title_id FROM profile_titles WHERE profile_id=?1 AND reaction<0) ORDER BY random()*(1+COALESCE(rating,5)) LIMIT 1"), &profile).await?;
    titles_in_order(&s, &ids)
        .await?
        .into_iter()
        .next()
        .map(Json)
        .ok_or(AppError::NotFound)
}

/// Add really elapsed playback to the statistics. Seeks and pauses do not count.
pub async fn record_watch_time(
    tx: &mut sqlx::SqliteConnection,
    profile: &str,
    item: &str,
    position_ticks: i64,
) -> Result<()> {
    let previous: Option<(i64, i64)> = sqlx::query_as("SELECT position_ticks,unixepoch()-updated_at FROM playback_history WHERE profile_id=? AND media_item_id=?")
        .bind(profile).bind(item).fetch_optional(&mut *tx).await?;
    let Some((before, elapsed)) = previous else {
        return Ok(());
    };
    let watched = (position_ticks - before) / 10_000_000;
    // Double speed is still watching; anything faster, or a gap of minutes, is a jump.
    if watched <= 0 || elapsed > 120 || watched > elapsed * 2 + 5 {
        return Ok(());
    }
    sqlx::query("INSERT INTO watch_time(profile_id,media_item_id,day,hour,seconds) VALUES(?,?,date('now','localtime'),CAST(strftime('%H','now','localtime') AS INTEGER),?) ON CONFLICT(profile_id,day,hour,media_item_id) DO UPDATE SET seconds=seconds+excluded.seconds")
        .bind(profile).bind(item).bind(watched.min(elapsed.max(1) + 5)).execute(&mut *tx).await?;
    Ok(())
}

/// Longest run of consecutive days; `days` are julian day numbers in ascending order.
fn streak(days: &[i64]) -> usize {
    let (mut best, mut run) = (0, 0);
    let mut previous = None;
    for &day in days {
        run = if previous == Some(day - 1) {
            run + 1
        } else {
            1
        };
        best = best.max(run);
        previous = Some(day);
    }
    best
}
/// Series of this library that go on soon, the nearest date first.
async fn upcoming(State(s): State<AppState>) -> Result<Json<Value>> {
    type Airing = (String, String, Option<i64>, Option<i64>, Option<String>);
    let rows: Vec<Airing> = sqlx::query_as("SELECT show_id,air_date,season,episode,name FROM show_airing WHERE air_date>=date('now','localtime') ORDER BY air_date,show_id LIMIT 30")
        .fetch_all(&s.pool)
        .await?;
    let ids: Vec<String> = rows.iter().map(|r| r.0.clone()).collect();
    let mut items = titles_in_order(&s, &ids).await?;
    for item in &mut items {
        if let Some(row) = rows.iter().find(|r| item["id"] == r.0.as_str()) {
            item["airing"] = json!({"date":row.1,"season":row.2,"episode":row.3,"name":row.4});
        }
    }
    Ok(Json(json!({"items":items})))
}
async fn statistics(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Query(q): Query<ProfileQuery>,
) -> Result<Json<Value>> {
    let profile = resolve_profile(&s.pool, &u, q.profile_id.as_deref()).await?;
    let p = &profile;
    let total: i64 =
        sqlx::query_scalar("SELECT COALESCE(sum(seconds),0) FROM watch_time WHERE profile_id=?")
            .bind(p)
            .fetch_one(&s.pool)
            .await?;
    let days: Vec<(String, i64, i64)> = sqlx::query_as("SELECT day,CAST(julianday(day)+0.5 AS INTEGER),sum(seconds) FROM watch_time WHERE profile_id=? AND day>=date('now','localtime','-370 days') GROUP BY day ORDER BY day")
        .bind(p).fetch_all(&s.pool).await?;
    let hours: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT hour,sum(seconds) FROM watch_time WHERE profile_id=? GROUP BY hour ORDER BY hour",
    )
    .bind(p)
    .fetch_all(&s.pool)
    .await?;
    let top: Vec<(String, i64)> = sqlx::query_as("SELECT COALESCE(se.show_id,w.media_item_id) tid,sum(w.seconds) n FROM watch_time w LEFT JOIN episodes e ON e.id=w.media_item_id LEFT JOIN seasons se ON se.id=e.season_id WHERE w.profile_id=? GROUP BY tid ORDER BY n DESC,tid LIMIT 10")
        .bind(p).fetch_all(&s.pool).await?;
    let genres: Vec<(String, i64)> = sqlx::query_as("SELECT json_extract(g.value,'$.name') name,sum(w.seconds) n FROM watch_time w LEFT JOIN movies m ON m.id=w.media_item_id LEFT JOIN episodes e ON e.id=w.media_item_id LEFT JOIN seasons se ON se.id=e.season_id LEFT JOIN shows s ON s.id=se.show_id,json_each(COALESCE(m.genres_json,s.genres_json,'[]')) g WHERE w.profile_id=? AND name IS NOT NULL GROUP BY name ORDER BY n DESC,name LIMIT 8")
        .bind(p).fetch_all(&s.pool).await?;
    // A mark says "I know this one"; only what ran here for at least half its length counts.
    let (movies, episodes): (i64, i64) = sqlx::query_as("SELECT COALESCE(sum(i.kind='movie'),0),COALESCE(sum(i.kind='episode'),0) FROM playback_history h JOIN media_items i ON i.id=h.media_item_id WHERE h.profile_id=?1 AND h.completed=1 AND (SELECT sum(w.seconds) FROM watch_time w WHERE w.profile_id=?1 AND w.media_item_id=h.media_item_id)>=COALESCE(i.runtime_seconds,0)/2")
        .bind(p).fetch_one(&s.pool).await?;
    let ids: Vec<String> = top.iter().map(|t| t.0.clone()).collect();
    let mut titles = titles_in_order(&s, &ids).await?;
    for title in &mut titles {
        title["watched_seconds"] = json!(
            top.iter()
                .find(|t| title["id"] == t.0.as_str())
                .map_or(0, |t| t.1)
        );
    }
    let numbers: Vec<i64> = days.iter().map(|d| d.1).collect();
    Ok(Json(json!({
        "total_seconds":total,"movies_finished":movies,"episodes_finished":episodes,
        "active_days":days.len(),"longest_streak":streak(&numbers),
        "days":days.iter().map(|d|json!({"day":d.0,"seconds":d.2})).collect::<Vec<_>>(),
        "hours":hours.iter().map(|h|json!({"hour":h.0,"seconds":h.1})).collect::<Vec<_>>(),
        "genres":genres.iter().map(|g|json!({"name":g.0,"seconds":g.1})).collect::<Vec<_>>(),
        "top_titles":titles
    })))
}

#[cfg(test)]
mod tests {
    use super::streak;

    #[test]
    fn streak_counts_the_longest_run_of_days() {
        assert_eq!(streak(&[]), 0);
        assert_eq!(streak(&[5]), 1);
        assert_eq!(streak(&[1, 2, 5, 6, 7, 9]), 3);
    }
}

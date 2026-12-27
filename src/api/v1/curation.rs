//! Profile-scoped shelves, recommendations and a grouped fuzzy library index.
use super::hierarchy::{ProfileQuery, resolve_profile};
use super::recommend;
use crate::{
    AppState,
    auth::User,
    error::{AppError, Result},
};
use axum::{
    Extension, Json, Router,
    extract::{Path, Query, State},
    routing::get,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;
/// Build home shelves, search and person-detail routes.
pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/items/{id}/similar", get(similar))
        .route("/api/v1/search", get(search))
        .route("/api/v1/people/{name}", get(person))
        .route("/api/v1/people/{name}/photo", get(photo))
        .route("/api/v1/logos", get(logos))
        .route("/api/v1/logos/{id}", get(logo))
        .route("/api/v1/collections/{id}", get(collection))
        .route("/api/v1/collections/{id}/missing", get(missing))
        .route(
            "/api/v1/movies/{id}/collection",
            axum::routing::post(assign_collection),
        )
}
/// Titles whose lettering is available; clients ask once and keep the set.
async fn logos(State(s): State<AppState>) -> Result<Json<Value>> {
    let ids: Vec<String> =
        sqlx::query_scalar("SELECT title_id FROM title_logos WHERE logo_path IS NOT NULL")
            .fetch_all(&s.pool)
            .await?;
    Ok(Json(json!({"items":ids})))
}
async fn logo(
    State(s): State<AppState>,
    Path(id): Path<String>,
    headers: axum::http::HeaderMap,
    method: axum::http::Method,
) -> Result<axum::response::Response> {
    let sql = "SELECT logo_path FROM title_logos WHERE title_id=?";
    stored_picture(&s, sql, id, &headers, &method).await
}
async fn photo(
    State(s): State<AppState>,
    Path(name): Path<String>,
    headers: axum::http::HeaderMap,
    method: axum::http::Method,
) -> Result<axum::response::Response> {
    let sql = "SELECT photo_path FROM people WHERE name=? COLLATE NOCASE";
    stored_picture(&s, sql, name, &headers, &method).await
}
async fn stored_picture(
    s: &AppState,
    sql: &'static str,
    key: String,
    headers: &axum::http::HeaderMap,
    method: &axum::http::Method,
) -> Result<axum::response::Response> {
    let path = sqlx::query_scalar::<_, Option<String>>(sql)
        .bind(key)
        .fetch_optional(&s.pool)
        .await?
        .flatten()
        .ok_or(AppError::NotFound)?;
    crate::streaming::artwork_file(s, &path, headers, method).await
}
/// Columns a title filter may use: `id`, `kind`, `title`, `year`, `rating`, `runtime_seconds`,
/// `created_at` and `show_id`. Free of JSON, so thousands of rows filter in a few milliseconds.
const KEYS: &str = "SELECT i.id,i.kind,i.title,i.year,i.rating,i.runtime_seconds,i.added_at AS created_at,NULL AS show_id FROM media_items i WHERE i.available=1 UNION ALL SELECT s.id,'show',s.title,s.year,round(avg(i.rating),1),NULL,max(i.added_at),s.id FROM shows s JOIN seasons se ON se.show_id=s.id JOIN episodes e ON e.season_id=se.id JOIN media_items i ON i.id=e.id AND i.available=1 GROUP BY s.id";
const MEDIA: &str = "SELECT i.id,i.streams_json,json_object('is_anime',json(CASE WHEN i.is_anime=1 THEN 'true' ELSE 'false' END),'episode_end',i.episode_end,'episode_label',i.episode_label,'id',i.id,'kind',i.kind,'title',i.title,'overview',i.plot,'year',i.year,'rating',i.rating,'runtime_seconds',i.runtime_seconds,'trailer_key',i.trailer_key,'poster_url','/api/v1/items/'||i.id||'/poster','backdrop_url','/api/v1/items/'||i.id||'/backdrop','genres',json(COALESCE(m.genres_json,s.genres_json,'[]')),'show_id',s.id,'show_title',s.title,'season_id',se.id,'season_number',i.season,'episode_number',i.episode,'season_count',0,'episode_count',0) FROM json_each(?) j JOIN media_items i ON i.id=j.value AND i.available=1 LEFT JOIN movies m ON m.id=i.id LEFT JOIN episodes e ON e.id=i.id LEFT JOIN seasons se ON se.id=e.season_id LEFT JOIN shows s ON s.id=se.show_id";
const SHOWS: &str = "SELECT s.id,min(i.streams_json),json_object('is_anime',json(CASE WHEN max(i.is_anime)=1 THEN 'true' ELSE 'false' END),'episode_end',NULL,'episode_label',NULL,'id',s.id,'kind','show','title',s.title,'overview',s.overview,'year',s.year,'rating',round(avg(i.rating),1),'runtime_seconds',NULL,'trailer_key',max(i.trailer_key),'poster_url','/api/v1/shows/'||s.id||'/images/poster','backdrop_url','/api/v1/shows/'||s.id||'/images/backdrop','genres',json(s.genres_json),'show_id',s.id,'show_title',s.title,'season_id',NULL,'season_number',NULL,'episode_number',NULL,'season_count',count(DISTINCT se.id),'episode_count',count(e.id)) FROM json_each(?) j JOIN shows s ON s.id=j.value JOIN seasons se ON se.show_id=s.id JOIN episodes e ON e.season_id=se.id JOIN media_items i ON i.id=e.id AND i.available=1 GROUP BY s.id";

/// What is special about the picture and sound, from the stored stream details.
pub fn quality(streams: &Value) -> Vec<&'static str> {
    let mut quality = Vec::new();
    for stream in streams.as_array().into_iter().flatten() {
        if stream["codec_type"] == "video" {
            if stream["width"].as_i64().unwrap_or(0) >= 3840 {
                quality.push("4K UHD");
            }
            if stream["color_transfer"] == "smpte2084" {
                quality.push("HDR10");
            }
            if stream["side_data_list"]
                .as_array()
                .is_some_and(|d| d.iter().any(|d| d["dv_profile"].is_number()))
            {
                quality.push("DOLBY VISION");
            }
        }
        if stream["codec_type"] == "audio"
            && stream["profile"]
                .as_str()
                .is_some_and(|p| p.contains("Atmos"))
        {
            quality.push("DOLBY ATMOS");
        }
    }
    quality.dedup();
    quality
}

/// Select title ids using an internal SQL predicate and one bound argument.
///
/// The filter is trusted SQL supplied by server code; never pass user input as the predicate.
pub async fn title_ids(s: &AppState, filter: &str, arg: &str) -> Result<Vec<String>> {
    Ok(sqlx::query_scalar(&format!(
        "WITH t AS ({KEYS}) SELECT id FROM t WHERE {filter}"
    ))
    .bind(arg)
    .fetch_all(&s.pool)
    .await?)
}
/// Project catalog titles selected by [`title_ids`], in the same order.
pub async fn titles(s: &AppState, filter: &str, arg: &str) -> Result<Vec<Value>> {
    let ids = title_ids(s, filter, arg).await?;
    titles_in_order(s, &ids).await
}
/// Project the given title ids in order; unavailable ids simply drop out.
pub async fn titles_in_order(s: &AppState, ids: &[String]) -> Result<Vec<Value>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let wanted = json!(ids).to_string();
    let mut found: std::collections::HashMap<String, Value> = Default::default();
    for sql in [MEDIA, SHOWS] {
        if found.len() == ids.len() {
            break;
        }
        let rows: Vec<(String, String, String)> =
            sqlx::query_as(sql).bind(&wanted).fetch_all(&s.pool).await?;
        for (id, streams, title) in rows {
            let mut title: Value =
                serde_json::from_str(&title).map_err(|e| AppError::Internal(e.into()))?;
            title["quality"] = json!(quality(&serde_json::from_str(&streams).unwrap_or_default()));
            found.insert(id, title);
        }
    }
    let mut titles: Vec<Value> = ids.iter().filter_map(|id| found.get(id).cloned()).collect();
    crate::aether::artwork::attach(s, &mut titles).await?;
    Ok(titles)
}
async fn similar(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Path(id): Path<String>,
    Query(q): Query<ProfileQuery>,
) -> Result<Json<Value>> {
    let p = resolve_profile(&s.pool, &u, q.profile_id.as_deref()).await?;
    // An episode stands for its show.
    let source: Option<Option<String>> = sqlx::query_scalar(
        "SELECT CASE WHEN kind='episode' THEN show_id ELSE id END FROM cinematic_titles WHERE id=?",
    )
    .bind(&id)
    .fetch_optional(&s.pool)
    .await?;
    let source = source.flatten().ok_or(AppError::NotFound)?;
    let lib = s.cache.library(&s.pool).await?;
    let seed = recommend::Seed::of(lib.get(&source).ok_or(AppError::NotFound)?);
    let completed = recommend::completed(&recommend::plays(&s, &p).await?);
    let ids = recommend::rank(&lib, &seed, &HashSet::from([source]), &completed, 12);
    Ok(Json(json!({"items":titles_in_order(&s, &ids).await?})))
}
async fn collection(
    State(s): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<super::CatalogQuery>,
) -> Result<Json<Value>> {
    let (id, title): (String, String) = sqlx::query_as("SELECT c.id,c.title FROM collections c JOIN collection_aliases a ON a.collection_id=c.id WHERE a.id=?")
        .bind(&id)
        .fetch_optional(&s.pool)
        .await?
        .ok_or(AppError::NotFound)?;
    let total:i64=sqlx::query_scalar("SELECT count(*) FROM collection_members cm JOIN cinematic_titles t ON t.id=cm.movie_id WHERE cm.collection_id=? AND t.kind='movie'").bind(&id).fetch_one(&s.pool).await?;
    let filter = format!(
        "kind='movie' AND id IN(SELECT movie_id FROM collection_members WHERE collection_id=?) ORDER BY year,title,id LIMIT {} OFFSET {}",
        q.limit.unwrap_or(100).clamp(1, 200),
        q.offset.unwrap_or(0).max(0)
    );
    Ok(Json(
        json!({"title":title,"items":titles(&s,&filter,&id).await?,"total":total}),
    ))
}
/// Films of a series that this library does not have, in the order of their release.
fn absent(parts: &Value, owned: &[(Option<i64>, Option<i64>)]) -> Vec<Value> {
    let mut films: Vec<(&str, &str)> = parts["parts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| {
            let date = p["release_date"].as_str().filter(|d| d.len() == 10)?;
            let year = date[..4].parse::<i64>().ok()?;
            // An unidentified file counts by its year; two parts of a series rarely share one.
            let here = owned.iter().any(|(id, y)| match id {
                Some(id) => p["id"].as_i64() == Some(*id),
                None => *y == Some(year),
            });
            (!here).then_some((date, p["title"].as_str()?))
        })
        .collect();
    films.sort_unstable();
    films
        .iter()
        .map(|(date, title)| json!({"title":title,"date":date}))
        .collect()
}
async fn missing(State(s): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>> {
    let tmdb: Option<i64> = sqlx::query_scalar("SELECT c.tmdb_id FROM collections c JOIN collection_aliases a ON a.collection_id=c.id WHERE a.id=?")
        .bind(&id)
        .fetch_optional(&s.pool)
        .await?
        .ok_or(AppError::NotFound)?;
    let s = super::settings::effective(&s).await?;
    let configured = s
        .config
        .tmdb_token
        .as_deref()
        .is_some_and(|t| !t.is_empty());
    let Some(tmdb) = tmdb.filter(|_| configured) else {
        return Ok(Json(json!({"items":[]})));
    };
    let owned: Vec<(Option<i64>, Option<i64>)> = sqlx::query_as("SELECT m.tmdb_id,m.year FROM collection_members cm JOIN collection_aliases a ON a.collection_id=cm.collection_id JOIN movies m ON m.id=cm.movie_id JOIN media_items i ON i.id=m.id AND i.available=1 WHERE a.id=?")
        .bind(&id)
        .fetch_all(&s.pool)
        .await?;
    // Nice to have: without an answer from TMDB the page simply says nothing about it.
    let parts =
        crate::scanner::metadata::get_within(&s, &format!("collection/{tmdb}"), &[], 604_800)
            .await
            .unwrap_or_default();
    Ok(Json(json!({"items":absent(&parts, &owned)})))
}
#[derive(Deserialize)]
struct CollectionInput {
    name: String,
}
async fn assign_collection(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Path(id): Path<String>,
    Json(input): Json<CollectionInput>,
) -> Result<Json<Value>> {
    super::settings::admin(&s, &u).await?;
    let name = input.name.trim();
    if name.is_empty() || name.chars().count() > 120 {
        return Err(AppError::BadRequest(
            "Collection name must contain 1–120 characters".into(),
        ));
    }
    let mut tx = s.pool.begin_with("BEGIN IMMEDIATE").await?;
    if !sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM movies WHERE id=?)")
        .bind(&id)
        .fetch_one(&mut *tx)
        .await?
    {
        return Err(AppError::NotFound);
    }
    let existing: Option<String> = sqlx::query_scalar(
        "SELECT id FROM collections WHERE title=? COLLATE NOCASE ORDER BY id LIMIT 1",
    )
    .bind(name)
    .fetch_optional(&mut *tx)
    .await?;
    let cid = existing.unwrap_or_else(|| format!("manual:{}", uuid::Uuid::new_v4().simple()));
    sqlx::query("INSERT OR IGNORE INTO collections(id,title) VALUES(?,?)")
        .bind(&cid)
        .bind(name)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT OR IGNORE INTO collection_movies(collection_id,movie_id) VALUES(?,?)")
        .bind(&cid)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":cid,"title":name})))
}
#[derive(Deserialize)]
struct Search {
    q: String,
}
/// Immutable search snapshot swapped under a short write lock.
#[derive(Default)]
pub struct SearchIndex {
    version: Option<i64>,
    titles: Vec<(String, String)>,
    episodes: Vec<(String, String)>,
    people: Vec<(String, String)>,
    franchises: Vec<(String, Value)>,
}
async fn build_index(s: &AppState, version: i64) -> Result<SearchIndex> {
    let folded = |rows: Vec<(String, String)>| {
        rows.into_iter()
            .map(|(id, title)| (title.to_lowercase(), id))
            .collect()
    };
    let titles: Vec<(String, String)> = sqlx::query_as(&format!(
        "WITH t AS ({KEYS}) SELECT id,title FROM t WHERE kind<>'episode' ORDER BY title,id"
    ))
    .fetch_all(&s.pool)
    .await?;
    let episodes: Vec<(String, String)> = sqlx::query_as("SELECT id,title FROM media_items WHERE available=1 AND kind='episode' ORDER BY series_name,season,episode,id")
        .fetch_all(&s.pool)
        .await?;
    let people: Vec<String> = sqlx::query_scalar("SELECT name FROM people ORDER BY name")
        .fetch_all(&s.pool)
        .await?;
    let franchises: Vec<(String, String)> =
        sqlx::query_as("SELECT id,title FROM collections WHERE id IN(SELECT id FROM collection_aliases WHERE id=collection_id) ORDER BY title")
            .fetch_all(&s.pool)
            .await?;
    Ok(SearchIndex {
        version: Some(version),
        titles: folded(titles),
        episodes: folded(episodes),
        people: people.into_iter().map(|n| (n.to_lowercase(), n)).collect(),
        franchises: franchises
            .into_iter()
            .map(|(id, title)| (title.to_lowercase(), json!({"id":id,"title":title})))
            .collect(),
    })
}
/// Rebuild the search snapshot only if the catalog changed since it was built.
async fn refresh_index(s: &AppState) -> Result<std::sync::Arc<SearchIndex>> {
    let version = crate::cache::versions(&s.pool).await?.catalog;
    let current = s.search_index.read().await.clone();
    if current.version == Some(version) {
        return Ok(current);
    }
    let index = std::sync::Arc::new(build_index(s, version).await?);
    *s.search_index.write().await = index.clone();
    Ok(index)
}
fn score(text: &str, q: &str, query_chars: &[char]) -> Option<usize> {
    if let Some(n) = text.find(q) {
        return Some(n);
    }
    let mut chars = text.chars();
    for c in query_chars {
        chars.find(|x| x == c)?;
    }
    Some(100 + text.len().saturating_sub(q.len()))
}
async fn search(State(s): State<AppState>, Query(q): Query<Search>) -> Result<Json<Value>> {
    let start = std::time::Instant::now();
    let q = q.q.trim();
    if q.is_empty() {
        return Ok(Json(
            json!({"titles":[],"episodes":[],"franchises":[],"people":[],"elapsed_ms":0}),
        ));
    }
    if q.len() > 100 {
        return Err(AppError::BadRequest(
            "Search is limited to 100 characters".into(),
        ));
    }
    let mut index = s.search_index.read().await.clone();
    if index.version.is_none() {
        index = refresh_index(&s).await?;
    }
    let q = q.to_lowercase();
    let chars: Vec<char> = q.chars().collect();
    let mut matches: Vec<_> = index
        .titles
        .iter()
        .filter_map(|(text, t)| score(text, &q, &chars).map(|n| (n, t)))
        .collect();
    matches.sort_by_key(|x| x.0);
    // Scattered letters only count while nothing holds the words themselves.
    if matches.first().is_some_and(|x| x.0 < 100) {
        matches.retain(|x| x.0 < 100);
    }
    let ids: Vec<String> = matches.into_iter().take(24).map(|x| x.1.clone()).collect();
    let titles = titles_in_order(&s, &ids).await?;
    // Episode names only match literally: fuzzy hits over thousands of names are noise.
    let ids: Vec<String> = if chars.len() < 3 {
        vec![]
    } else {
        index
            .episodes
            .iter()
            .filter(|(text, _)| text.contains(&q))
            .take(12)
            .map(|(_, id)| id.clone())
            .collect()
    };
    let episodes = titles_in_order(&s, &ids).await?;
    let people: Vec<_> = index
        .people
        .iter()
        .filter(|(text, _)| score(text, &q, &chars).is_some())
        .take(8)
        .map(|(_, name)| json!({"name":name}))
        .collect();
    let franchises: Vec<_> = index
        .franchises
        .iter()
        .filter(|(text, _)| score(text, &q, &chars).is_some())
        .take(8)
        .map(|(_, v)| v.clone())
        .collect();
    Ok(Json(
        json!({"titles":titles,"episodes":episodes,"people":people,"franchises":franchises,"elapsed_ms":start.elapsed().as_secs_f64()*1000.0}),
    ))
}
async fn person(State(s): State<AppState>, Path(name): Path<String>) -> Result<Json<Value>> {
    let bio: Option<String> =
        sqlx::query_scalar("SELECT bio FROM people WHERE name=? COLLATE NOCASE")
            .bind(&name)
            .fetch_optional(&s.pool)
            .await?;
    let mut bio = bio.ok_or(AppError::NotFound)?;
    if bio.is_empty() {
        let id: Option<i64> =
            sqlx::query_scalar("SELECT tmdb_id FROM people WHERE name=? COLLATE NOCASE")
                .bind(&name)
                .fetch_one(&s.pool)
                .await?;
        let effective = super::settings::effective(&s).await?;
        if let Some(id) = id.filter(|_| {
            effective
                .config
                .tmdb_token
                .as_deref()
                .is_some_and(|x| !x.is_empty())
        }) && let Ok(data) =
            crate::scanner::metadata::get(&effective, &format!("person/{id}"), &[]).await
        {
            bio = data["biography"].as_str().unwrap_or("").to_owned();
            sqlx::query("UPDATE people SET bio=? WHERE name=? COLLATE NOCASE")
                .bind(&bio)
                .bind(&name)
                .execute(&s.pool)
                .await?;
        }
    }

    let items=titles(&s,"kind<>'episode' AND (id IN(SELECT item_id FROM item_people WHERE name=? COLLATE NOCASE) OR id IN(SELECT se.show_id FROM item_people ip JOIN episodes e ON e.id=ip.item_id JOIN seasons se ON se.id=e.season_id WHERE ip.name=?1 COLLATE NOCASE)) ORDER BY year DESC",&name).await?;
    let photo: bool =
        sqlx::query_scalar("SELECT photo_path IS NOT NULL FROM people WHERE name=? COLLATE NOCASE")
            .bind(&name)
            .fetch_one(&s.pool)
            .await?;
    Ok(Json(
        json!({"name":name,"bio":bio,"photo":photo,"items":items}),
    ))
}

/// Keep the snapshot current. An idle library costs one small counter query per tick.
pub async fn run_index(s: AppState) {
    // Probing GPU encoders takes seconds; do it before somebody presses play.
    let probe = s.clone();
    tokio::spawn(async move { crate::streaming::hardware::capabilities(&probe).await });
    loop {
        if let Err(error) = tokio::select! {_=s.shutdown.cancelled()=>break,r=refresh_index(&s)=>r}
        {
            tracing::warn!(%error, "search index not refreshed");
        }
        tokio::select! {_=s.shutdown.cancelled()=>break,_=tokio::time::sleep(std::time::Duration::from_secs(20))=>{}}
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    #[test]
    fn a_film_series_knows_which_parts_are_absent() {
        let parts = json!({"parts":[
            {"id":3,"title":"Three","release_date":"2003-05-01"},
            {"id":1,"title":"One","release_date":"2001-05-01"},
            {"id":2,"title":"Two","release_date":"2002-05-01"},
            {"id":9,"title":"Announced","release_date":""},
            {"id":4,"title":"Four","release_date":"2099-05-01"}]});
        let absent = super::absent(&parts, &[(Some(1), None), (None, Some(2002))]);
        let names: Vec<_> = absent
            .iter()
            .map(|a| a["title"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["Three", "Four"]);
        assert!(super::absent(&json!(null), &[]).is_empty());
    }
}

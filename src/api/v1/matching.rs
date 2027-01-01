//! Administrators tell Kodiac which TMDB title a movie or series really is.
use crate::{
    AppState,
    auth::User,
    error::{AppError, Result},
    scanner::metadata,
};
use axum::{
    Extension, Json, Router,
    extract::{Path, Query, State},
    routing::{get, put},
};
use serde::Deserialize;
use serde_json::{Value, json};

/// Build the search and assignment routes; both are for administrators only.
pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/match/search", get(search))
        .route("/api/v1/match/unknown", get(unknown))
        .route("/api/v1/match/{id}", put(assign))
}
/// Titles that could not be identified, with one of their files as a hint.
async fn unknown(State(s): State<AppState>, Extension(u): Extension<User>) -> Result<Json<Value>> {
    super::settings::admin(&s, &u).await?;
    let rows: Vec<(String, String, String, String)> = sqlx::query_as("SELECT m.id,'movie',m.title,i.path FROM movies m JOIN media_items i ON i.id=m.id AND i.available=1 WHERE m.tmdb_id IS NULL UNION ALL SELECT s.id,'show',s.title,min(i.path) FROM shows s JOIN seasons se ON se.show_id=s.id JOIN episodes e ON e.season_id=se.id JOIN media_items i ON i.id=e.id AND i.available=1 WHERE s.tmdb_id IS NULL GROUP BY s.id ORDER BY 3 LIMIT 200")
        .fetch_all(&s.pool)
        .await?;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|(id, kind, title, path)| {
            let file = std::path::Path::new(&path).file_name();
            json!({"id":id,"kind":kind,"title":title,"file":file.map(|f| f.to_string_lossy())})
        })
        .collect();
    Ok(Json(json!({"items":items})))
}
#[derive(Deserialize)]
struct Lookup {
    q: String,
    /// `show`, otherwise movies.
    kind: String,
}
pub(super) async fn configured(state: &AppState) -> Result<AppState> {
    let state = super::settings::effective(state).await?;
    if state.config.tmdb_token.as_deref().is_none_or(str::is_empty) {
        return Err(AppError::BadRequest(
            "Add a TMDB key under Settings, Metadata first".into(),
        ));
    }
    Ok(state)
}
pub(super) fn unreachable(_: anyhow::Error) -> AppError {
    // The original error can hold the request address with the key in it.
    AppError::BadRequest("TMDB did not answer. Try again in a moment.".into())
}
async fn search(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Query(lookup): Query<Lookup>,
) -> Result<Json<Value>> {
    super::settings::admin(&s, &u).await?;
    let q = lookup.q.trim();
    if q.is_empty() || q.chars().count() > 120 {
        return Err(AppError::BadRequest("Search for 1–120 characters".into()));
    }
    let s = configured(&s).await?;
    let kind = if lookup.kind == "show" { "tv" } else { "movie" };
    let query = [("query", q.to_owned()), ("include_adult", "false".into())];
    let found = metadata::get(&s, &format!("search/{kind}"), &query)
        .await
        .map_err(unreachable)?;
    let items: Vec<Value> = found["results"]
        .as_array()
        .into_iter()
        .flatten()
        .take(8)
        .map(|r| {
            let date = r["release_date"].as_str().or(r["first_air_date"].as_str());
            json!({
                "id":r["id"],
                "title":r["title"].as_str().or(r["name"].as_str()),
                "year":date.and_then(|d| d.get(..4)),
                "overview":r["overview"],
            })
        })
        .collect();
    Ok(Json(json!({"items":items})))
}
#[derive(Deserialize)]
struct Choice {
    tmdb_id: i64,
}
async fn assign(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Path(id): Path<String>,
    Json(choice): Json<Choice>,
) -> Result<Json<Value>> {
    super::settings::admin(&s, &u).await?;
    if choice.tmdb_id <= 0 {
        return Err(AppError::BadRequest("Choose a title".into()));
    }
    let movie: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM movies WHERE id=?)")
        .bind(&id)
        .fetch_one(&s.pool)
        .await?;
    let show: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM shows WHERE id=?)")
        .bind(&id)
        .fetch_one(&s.pool)
        .await?;
    if !movie && !show {
        return Err(AppError::NotFound);
    }
    let effective = configured(&s).await?;
    let route = format!("{}/{}", if movie { "movie" } else { "tv" }, choice.tmdb_id);
    let details = metadata::get(&effective, &route, &[])
        .await
        .map_err(unreachable)?;
    let title = details["title"]
        .as_str()
        .or(details["name"].as_str())
        .ok_or(AppError::NotFound)?
        .to_owned();
    let year: Option<i64> = details["release_date"]
        .as_str()
        .and_then(|d| d.get(..4)?.parse().ok());
    // Pictures beside the film stay; those Kodiac fetched for the wrong title go.
    let fetched = tokio::fs::canonicalize(&s.config.metadata_path)
        .await?
        .to_string_lossy()
        .into_owned();
    let mut tx = s.pool.begin_with("BEGIN IMMEDIATE").await?;
    if movie {
        sqlx::query(
            "DELETE FROM collection_movies WHERE movie_id=? AND collection_id LIKE 'tmdb:%'",
        )
        .bind(&id)
        .execute(&mut *tx)
        .await?;
        sqlx::query("UPDATE media_items SET title=?1,year=?4,rating=NULL,trailer_key=NULL,plot='',poster_path=CASE WHEN instr(poster_path,?2)=1 THEN NULL ELSE poster_path END,backdrop_path=CASE WHEN instr(backdrop_path,?2)=1 THEN NULL ELSE backdrop_path END WHERE id=?3")
            .bind(&title).bind(&fetched).bind(&id).bind(year).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO chosen_titles(item_id,title,year) VALUES(?,?,?) ON CONFLICT(item_id) DO UPDATE SET title=excluded.title,year=excluded.year")
            .bind(&id).bind(&title).bind(year).execute(&mut *tx).await?;
        sqlx::query("UPDATE movies SET tmdb_id=?,genres_json='[]' WHERE id=?")
            .bind(choice.tmdb_id)
            .bind(&id)
            .execute(&mut *tx)
            .await?;
    } else {
        sqlx::query("UPDATE shows SET tmdb_id=?1,title=?2,overview='',year=NULL,genres_json='[]',poster_path=CASE WHEN instr(poster_path,?3)=1 THEN NULL ELSE poster_path END,backdrop_path=CASE WHEN instr(backdrop_path,?3)=1 THEN NULL ELSE backdrop_path END WHERE id=?4")
            .bind(choice.tmdb_id).bind(&title).bind(&fetched).bind(&id).execute(&mut *tx).await?;
        sqlx::query("UPDATE media_items SET plot='' WHERE local_metadata=0 AND id IN(SELECT e.id FROM episodes e JOIN seasons se ON se.id=e.season_id WHERE se.show_id=?)")
            .bind(&id).execute(&mut *tx).await?;
        // Stills taken from the file itself are right whatever the series is called.
        sqlx::query("UPDATE episodes SET tmdb_id=NULL,still_path=CASE WHEN replace(still_path,char(92),'/') LIKE '%/extracted/%' THEN still_path END WHERE season_id IN(SELECT id FROM seasons WHERE show_id=?)")
            .bind(&id).execute(&mut *tx).await?;
        sqlx::query("UPDATE seasons SET overview='',poster_path=NULL WHERE show_id=?")
            .bind(&id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM show_airing WHERE show_id=?")
            .bind(&id)
            .execute(&mut *tx)
            .await?;
    }
    const FILES: &str = "SELECT ?1 UNION SELECT e.id FROM episodes e JOIN seasons se ON se.id=e.season_id WHERE se.show_id=?1";
    sqlx::query(&format!(
        "DELETE FROM item_people WHERE item_id IN({FILES})"
    ))
    .bind(&id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM title_logos WHERE title_id=?")
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(&format!("UPDATE tmdb_jobs SET revision=revision+1,attempts=0,completed_at=NULL,next_attempt_at=0 WHERE media_item_id IN({FILES})"))
        .bind(&id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"title":title})))
}

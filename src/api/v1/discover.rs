//! Everything TMDB knows, beside what is already here, and the wish list for the rest.
use super::matching::{configured, unreachable};
use crate::{
    AppState,
    auth::User,
    error::{AppError, Result},
    scanner::metadata,
};
use axum::{
    Extension, Json, Router,
    extract::{Path, Query, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, put},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;

/// Build the catalogue, picture and wish list routes.
pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/discover", get(browse))
        .route("/api/v1/discover/{kind}/{id}", get(details))
        .route("/api/v1/discover/picture/{size}/{name}", get(picture))
        .route("/api/v1/wishes", get(wishes))
        .route("/api/v1/wishes/{kind}/{id}", put(wish).delete(unwish))
}
/// Charts move slowly; asking twice a day is plenty.
const CHART_AGE: i64 = 43_200;

/// The name TMDB uses for a kind of title.
fn section(kind: &str) -> Result<&'static str> {
    match kind {
        "movie" => Ok("movie"),
        "show" => Ok("tv"),
        _ => Err(AppError::BadRequest("kind must be movie or show".into())),
    }
}
#[derive(Deserialize)]
struct Browse {
    /// `movie`, `show` or `anime`.
    #[serde(default)]
    kind: String,
    /// `trending`, `popular`, `top` or `new`.
    #[serde(default)]
    sort: String,
    /// TMDB genre number.
    genre: Option<u32>,
    #[serde(default)]
    q: String,
    page: Option<u32>,
}
type Question = (String, Vec<(&'static str, String)>);
/// The TMDB request behind a page; `today` is an ISO date.
fn question(b: &Browse, today: &str, season_ago: &str) -> Result<Question> {
    let page = b.page.unwrap_or(1).clamp(1, 500).to_string();
    let q = b.q.trim();
    if q.chars().count() > 120 {
        return Err(AppError::BadRequest("Search for 1–120 characters".into()));
    }
    let mut query = vec![("page", page), ("include_adult", "false".into())];
    if !q.is_empty() {
        query.push(("query", q.to_owned()));
        return Ok(("search/multi".into(), query));
    }
    let anime = b.kind == "anime";
    let section = if anime { "tv" } else { section(&b.kind)? };
    if b.sort == "trending" && b.genre.is_none() && !anime {
        return Ok((format!("trending/{section}/week"), query));
    }
    let date = if section == "tv" {
        ["first_air_date.gte", "first_air_date.lte"]
    } else {
        ["primary_release_date.gte", "primary_release_date.lte"]
    };
    let by = match b.sort.as_str() {
        "top" => {
            query.push(("vote_count.gte", "300".into()));
            "vote_average.desc"
        }
        "new" => {
            query.push((date[0], season_ago.to_owned()));
            query.push((date[1], today.to_owned()));
            "popularity.desc"
        }
        "" | "popular" | "trending" => "popularity.desc",
        _ => return Err(AppError::BadRequest("unknown order".into())),
    };
    query.push(("sort_by", by.into()));
    let mut genres: Vec<String> = b.genre.iter().map(u32::to_string).collect();
    if anime {
        genres.push("16".into());
        query.push(("with_original_language", "ja".into()));
    }
    if !genres.is_empty() {
        query.push(("with_genres", genres.join(",")));
    }
    Ok((format!("discover/{section}"), query))
}
/// One TMDB record in the words of this API. `kind` is known unless it was a mixed search.
fn entry(r: &Value, kind: Option<&str>) -> Option<Value> {
    let kind = match r["media_type"].as_str() {
        Some("movie") => "movie",
        Some("tv") => "show",
        Some(_) => return None,
        None => kind?,
    };
    let date = r["release_date"].as_str().or(r["first_air_date"].as_str());
    Some(json!({
        "tmdb_id":r["id"].as_i64()?,
        "kind":kind,
        "title":r["title"].as_str().or(r["name"].as_str())?,
        "year":date.and_then(|d| d.get(..4)?.parse::<i64>().ok()),
        "overview":r["overview"],
        "rating":r["vote_average"].as_f64().filter(|n| *n > 0.0),
        "poster":r["poster_path"].as_str().map(|p| p.trim_start_matches('/')),
        "backdrop":r["backdrop_path"].as_str().map(|p| p.trim_start_matches('/')),
    }))
}
/// Say of every entry whether it is in the library already and whether somebody wished for it.
async fn compare(s: &AppState, items: &mut [Value]) -> Result<()> {
    let owned: Vec<(String, i64, String)> = sqlx::query_as("SELECT 'movie',m.tmdb_id,m.id FROM movies m JOIN media_items i ON i.id=m.id AND i.available=1 WHERE m.tmdb_id>0 UNION ALL SELECT DISTINCT 'show',s.tmdb_id,s.id FROM shows s JOIN seasons se ON se.show_id=s.id JOIN episodes e ON e.season_id=se.id JOIN media_items i ON i.id=e.id AND i.available=1 WHERE s.tmdb_id>0")
        .fetch_all(&s.pool)
        .await?;
    let wished: Vec<(String, i64)> = sqlx::query_as("SELECT kind,tmdb_id FROM wishes")
        .fetch_all(&s.pool)
        .await?;
    let owned: HashMap<(&str, i64), &str> = owned
        .iter()
        .map(|(kind, tmdb, id)| ((kind.as_str(), *tmdb), id.as_str()))
        .collect();
    for item in items {
        let kind = item["kind"].as_str().unwrap_or("").to_owned();
        let tmdb = item["tmdb_id"].as_i64().unwrap_or(0);
        item["library_id"] = json!(owned.get(&(kind.as_str(), tmdb)));
        item["wished"] = json!(wished.iter().any(|(k, id)| *k == kind && *id == tmdb));
    }
    Ok(())
}
async fn browse(State(s): State<AppState>, Query(b): Query<Browse>) -> Result<Json<Value>> {
    let s = configured(&s).await?;
    let (today, season_ago): (String, String) =
        sqlx::query_as("SELECT date('now'),date('now','-120 days')")
            .fetch_one(&s.pool)
            .await?;
    let (route, query) = question(&b, &today, &season_ago)?;
    let found = metadata::get_within(&s, &route, &query, CHART_AGE)
        .await
        .map_err(unreachable)?;
    let kind = if b.kind == "movie" { "movie" } else { "show" };
    let mut items: Vec<Value> = found["results"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| entry(r, Some(kind)))
        .collect();
    compare(&s, &mut items).await?;
    Ok(Json(
        json!({"items":items,"pages":found["total_pages"].as_i64().unwrap_or(1).min(500)}),
    ))
}
async fn details(
    State(s): State<AppState>,
    Path((kind, id)): Path<(String, i64)>,
) -> Result<Json<Value>> {
    let section = section(&kind)?;
    let s = configured(&s).await?;
    let found = metadata::get_within(
        &s,
        &format!("{section}/{id}"),
        &[("append_to_response", "credits,videos".into())],
        CHART_AGE * 14,
    )
    .await
    .map_err(unreachable)?;
    let mut item = [entry(&found, Some(&kind)).ok_or(AppError::NotFound)?];
    compare(&s, &mut item).await?;
    let [mut item] = item;
    let names = |list: &Value, most: usize| -> Vec<Value> {
        list.as_array()
            .into_iter()
            .flatten()
            .take(most)
            .map(|x| x["name"].clone())
            .collect()
    };
    item["genres"] = json!(names(&found["genres"], 4));
    item["cast"] = json!(names(&found["credits"]["cast"], 6));
    item["runtime_minutes"] = found["runtime"].clone();
    item["seasons"] = found["number_of_seasons"].clone();
    item["trailer_key"] = json!(
        found["videos"]["results"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|v| v["site"] == "YouTube" && v["type"] == "Trailer")
            .find_map(|v| v["key"].as_str())
    );
    Ok(Json(item))
}
/// A TMDB picture through this server: the browser itself never talks to TMDB.
async fn picture(
    State(s): State<AppState>,
    Path((size, name)): Path<(String, String)>,
) -> Result<Response> {
    let plain = name
        .strip_suffix(".jpg")
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_alphanumeric()));
    if !["w342", "w1280"].contains(&size.as_str()) || !plain {
        return Err(AppError::NotFound);
    }
    let base = s.tmdb.image_base.trim_end_matches("w780");
    // Not through the shared budget: that one protects the TMDB API, not its picture server.
    let answer = s
        .tmdb
        .client
        .get(format!("{base}{size}/{name}"))
        .send()
        .await
        .map_err(|_| AppError::NotFound)?;
    let data = metadata::bounded(answer, 4 * 1024 * 1024)
        .await
        .map_err(|_| AppError::NotFound)?;
    if !data.starts_with(&[0xff, 0xd8, 0xff]) {
        return Err(AppError::NotFound);
    }
    Ok((
        [
            (header::CONTENT_TYPE, "image/jpeg"),
            (header::CACHE_CONTROL, "private, max-age=2592000, immutable"),
        ],
        data,
    )
        .into_response())
}
async fn wishes(State(s): State<AppState>, Extension(u): Extension<User>) -> Result<Json<Value>> {
    type Row = (
        String,
        i64,
        String,
        Option<i64>,
        Option<String>,
        String,
        String,
    );
    let rows: Vec<Row> = sqlx::query_as("SELECT w.kind,w.tmdb_id,w.title,w.year,w.poster,w.user_id,a.username FROM wishes w JOIN users a ON a.id=w.user_id ORDER BY w.created_at DESC,w.tmdb_id")
        .fetch_all(&s.pool)
        .await?;
    let mut items: Vec<Value> = rows
        .into_iter()
        .map(|(kind, id, title, year, poster, owner, by)| {
            json!({"kind":kind,"tmdb_id":id,"title":title,"year":year,"poster":poster,"by":by,"mine":owner==u.id})
        })
        .collect();
    compare(&s, &mut items).await?;
    Ok(Json(json!({"items":items})))
}
async fn wish(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Path((kind, id)): Path<(String, i64)>,
) -> Result<StatusCode> {
    // Title and poster come from TMDB, not from the request: everybody sees this list.
    let Json(item) = details(State(s.clone()), Path((kind.clone(), id))).await?;
    let open: i64 = sqlx::query_scalar("SELECT count(*) FROM wishes WHERE user_id=?")
        .bind(&u.id)
        .fetch_one(&s.pool)
        .await?;
    if open >= 500 {
        return Err(AppError::BadRequest("Your wish list is full".into()));
    }
    sqlx::query("INSERT INTO wishes(kind,tmdb_id,title,year,poster,user_id) VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING")
        .bind(kind)
        .bind(id)
        .bind(item["title"].as_str())
        .bind(item["year"].as_i64())
        .bind(item["poster"].as_str())
        .bind(u.id)
        .execute(&s.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
/// Take a wish back: one's own, or any as an administrator.
async fn unwish(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Path((kind, id)): Path<(String, i64)>,
) -> Result<StatusCode> {
    let gone = sqlx::query("DELETE FROM wishes WHERE kind=?1 AND tmdb_id=?2 AND (user_id=?3 OR EXISTS(SELECT 1 FROM users WHERE id=?3 AND is_admin=1))")
        .bind(&kind)
        .bind(id)
        .bind(u.id)
        .execute(&s.pool)
        .await?;
    if gone.rows_affected() == 0 {
        let there: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM wishes WHERE kind=? AND tmdb_id=?)")
                .bind(kind)
                .bind(id)
                .fetch_one(&s.pool)
                .await?;
        return Err(if there {
            AppError::Forbidden
        } else {
            AppError::NotFound
        });
    }
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(kind: &str, sort: &str, genre: Option<u32>, q: &str) -> Question {
        let browse = Browse {
            kind: kind.into(),
            sort: sort.into(),
            genre,
            q: q.into(),
            page: Some(2),
        };
        question(&browse, "2026-12-27", "2026-08-29").unwrap()
    }

    #[test]
    fn every_view_asks_the_matching_chart() {
        assert_eq!(ask("movie", "trending", None, "").0, "trending/movie/week");
        assert_eq!(ask("show", "popular", None, "").0, "discover/tv");
        assert_eq!(ask("", "", None, " dune ").0, "search/multi");
        let (route, query) = ask("anime", "new", Some(35), "");
        assert_eq!(route, "discover/tv");
        assert!(query.contains(&("with_genres", "35,16".into())));
        assert!(query.contains(&("first_air_date.lte", "2026-12-27".into())));
    }

    #[test]
    fn a_mixed_search_keeps_titles_and_drops_people() {
        let person = json!({"id":1,"media_type":"person","name":"Somebody"});
        assert!(entry(&person, None).is_none());
        let show = json!({"id":2,"media_type":"tv","name":"Dark","first_air_date":"2017-12-01","poster_path":"/a.jpg"});
        let show = entry(&show, Some("movie")).unwrap();
        assert_eq!(show["kind"], "show");
        assert_eq!(show["year"], 2017);
        assert_eq!(show["poster"], "a.jpg");
    }
}

//! Endpoints real Jellyfin clients call around browsing and playback: home rows, search
//! hints, favourites, watched state, chapters, media segments and harmless capability stubs.
use super::{
    check_user,
    dto::ItemsResponse,
    navigation::{self, ItemQuery},
};
use crate::{
    AppState,
    api::v1::home,
    auth::User,
    error::{AppError, Result},
};
use axum::{
    Extension, Json, Router,
    extract::{Path, Query, Request, State},
    http::{StatusCode, Uri, header},
    middleware::Next,
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use serde_json::{Value, json};
use std::collections::HashMap;

/// Literal path segments in the spelling the routes use. ASP.NET ignores case, so clients do too.
const SEGMENTS: &str = "System Info Public Ping Endpoint Users AuthenticateByName Me UserViews Views Shows Seasons Episodes NextUp Upcoming Sessions Capabilities Full Playing Progress Stopped Logout Items Latest Resume Suggestions Counts Filters Filters2 PlaybackInfo Images Primary Backdrop Thumb Logo Videos Subtitles ActiveEncodings Movies Recommendations Similar Search Hints DisplayPreferences Branding Configuration Css QuickConnect Enabled Initiate Connect Authorize AuthenticateWithQuickConnect Playback BitrateTest MediaSegments Genres Studios Persons Artists UserFavoriteItems FavoriteItems UserPlayedItems PlayedItems UserItems UserData ThemeMedia ThemeSongs SpecialFeatures LocalTrailers Intros Ancestors Localization Cultures Countries ParentalRatings Options Plugins Library VirtualFolders MediaFolders LiveTv Channels Packages ScheduledTasks Trickplay";
const ROOTS: &str = "System Users UserViews Shows Sessions Items Videos Movies Search DisplayPreferences Branding QuickConnect Playback MediaSegments Genres Studios Persons Artists UserFavoriteItems UserPlayedItems UserItems Localization Plugins Library LiveTv Channels Packages ScheduledTasks";
/// Lower-case query names that belong to Kodiac's own media URLs.
const NATIVE_QUERY: [&str; 6] = ["mode", "direct", "night", "session", "start", "size"];

fn canonical(segment: &str) -> &str {
    SEGMENTS
        .split(' ')
        .find(|s| s.eq_ignore_ascii_case(segment))
        .unwrap_or(match segment {
            s if s.eq_ignore_ascii_case("stream") => "stream",
            s if s.eq_ignore_ascii_case("hls") => "hls",
            s if s.eq_ignore_ascii_case("stream.vtt") => "Stream.vtt",
            s if s.eq_ignore_ascii_case("css.css") => "Css",
            s => s,
        })
}
/// Official SDKs write identifiers with dashes; Kodiac keeps the 32 bare digits.
pub fn undashed(text: &str) -> String {
    let guid = |s: &str| {
        s.len() == 36
            && s.bytes().enumerate().all(|(n, b)| match n {
                8 | 13 | 18 | 23 => b == b'-',
                _ => b.is_ascii_hexdigit(),
            })
    };
    text.split_inclusive([',', '|', '/', '='])
        .flat_map(|part| {
            let id = part.trim_end_matches([',', '|', '/', '=']);
            if guid(id) {
                [
                    id.replace('-', "").to_ascii_lowercase(),
                    part[id.len()..].to_owned(),
                ]
            } else {
                [part.to_owned(), String::new()]
            }
        })
        .collect()
}
/// Rewrite prefix, path case and camelCase query names to the implemented spelling.
fn normalized(uri: &Uri) -> Option<Uri> {
    let mut path = uri.path();
    for prefix in ["/emby/", "/jellyfin/"] {
        if path
            .get(..prefix.len())
            .is_some_and(|p| p.eq_ignore_ascii_case(prefix))
        {
            path = &path[prefix.len() - 1..];
        }
    }
    let root = path.trim_start_matches('/').split('/').next()?;
    if !ROOTS.split(' ').any(|r| r.eq_ignore_ascii_case(root)) {
        return None;
    }
    let mut result: String = path
        .trim_start_matches('/')
        .trim_end_matches('/')
        .split('/')
        .flat_map(|s| ["/".to_owned(), undashed(canonical(s))])
        .collect();
    if let Some(query) = uri.query() {
        result.push('?');
        for (n, pair) in query.split('&').enumerate() {
            if n > 0 {
                result.push('&');
            }
            let name = pair.split('=').next().unwrap_or("");
            let camel = name.starts_with(|c: char| c.is_ascii_lowercase())
                && !name.contains('_')
                && !NATIVE_QUERY.contains(&name);
            if camel {
                result.push(name.as_bytes()[0].to_ascii_uppercase() as char);
                result.push_str(&undashed(&pair.replace("%2C", ",").replace("%2c", ","))[1..]);
            } else {
                result.push_str(&undashed(pair));
            }
        }
    }
    result.parse().ok()
}
/// Accept `/emby` and `/jellyfin` prefixes, any path case and camelCase queries.
pub async fn normalize(mut req: Request, next: Next) -> Response {
    if let Some(uri) = normalized(req.uri()) {
        *req.uri_mut() = uri;
    }
    next.run(req).await
}

fn empty() -> Json<Value> {
    Json(json!({"Items":[],"TotalRecordCount":0,"StartIndex":0}))
}
/// Routes a client may call before it signs in.
pub fn public_router() -> Router<AppState> {
    let ping = || async { Json("Kodiac") };
    Router::new()
        .route("/System/Ping", get(ping).post(ping))
        .route(
            "/Branding/Configuration",
            get(|| async {
                Json(json!({"LoginDisclaimer":"","CustomCss":"","SplashscreenEnabled":false}))
            }),
        )
        .route(
            "/Branding/Css",
            get(|| async { ([(header::CONTENT_TYPE, "text/css")], "") }),
        )
}
/// Authenticated client endpoints beyond basic navigation.
pub fn protected_router() -> Router<AppState> {
    let mut router = Router::new()
        .route("/Users", get(users))
        .route("/System/Endpoint", get(|| async { Json(json!({"IsLocal":false,"IsInNetwork":true})) }))
        .route("/Items/Latest", get(latest))
        .route("/Users/{id}/Items/Latest", get(user_latest))
        .route("/UserItems/Resume", get(resume))
        .route("/Users/{id}/Items/Resume", get(user_resume))
        .route("/Shows/NextUp", get(next_up))
        .route("/Items/Suggestions", get(suggestions))
        .route("/Items/Counts", get(counts))
        .route("/Items/Filters", get(filters))
        .route("/Items/Filters2", get(filters))
        .route("/Items/{id}/Similar", get(similar))
        .route("/Movies/{id}/Similar", get(similar))
        .route("/Shows/{id}/Similar", get(similar))
        .route("/Movies/Recommendations", get(|| async { Json(json!([])) }))
        .route("/Search/Hints", get(hints))
        .route("/Genres", get(genres))
        .route("/UserFavoriteItems/{id}", post(favorite).delete(unfavorite))
        .route("/Users/{user}/FavoriteItems/{id}", post(user_favorite).delete(user_unfavorite))
        .route("/UserPlayedItems/{id}", post(played).delete(unplayed))
        .route("/Users/{user}/PlayedItems/{id}", post(user_played).delete(user_unplayed))
        .route("/UserItems/{id}/UserData", get(user_data))
        .route("/MediaSegments/{id}", get(segments))
        .route("/Playback/BitrateTest", get(bitrate_test))
        .route("/Videos/ActiveEncodings", delete(|| async { StatusCode::NO_CONTENT }))
        .route("/Sessions", get(|| async { Json(json!([])) }))
        .route("/Sessions/Playing/Ping", post(|| async { StatusCode::NO_CONTENT }))
        .route("/DisplayPreferences/{id}", get(preferences).post(|| async { StatusCode::NO_CONTENT }))
        .route("/Items/{id}/Images/Logo", get(logo))
        .route("/Items/{id}/Images/Logo/0", get(logo))
        .route("/Items/{id}/Images/Thumb", get(crate::streaming::backdrop))
        .route("/Items/{id}/ThemeMedia", get(|| async { Json(json!({"ThemeVideosResult":{"Items":[],"TotalRecordCount":0},"ThemeSongsResult":{"Items":[],"TotalRecordCount":0},"SoundtrackSongsResult":{"Items":[],"TotalRecordCount":0}})) }));
    for path in [
        "/Shows/Upcoming",
        "/Studios",
        "/Persons",
        "/Artists",
        "/Channels",
        "/Items/{id}/ThemeSongs",
        "/Items/{id}/Intros",
        "/Users/{user}/Items/{id}/Intros",
        "/Library/MediaFolders",
    ] {
        router = router.route(path, get(|| async { empty() }));
    }
    for path in [
        "/Items/{id}/SpecialFeatures",
        "/Items/{id}/LocalTrailers",
        "/Users/{user}/Items/{id}/SpecialFeatures",
        "/Users/{user}/Items/{id}/LocalTrailers",
        "/Items/{id}/Ancestors",
        "/Localization/Cultures",
        "/Localization/Countries",
        "/Localization/ParentalRatings",
        "/Localization/Options",
        "/Plugins",
        "/Packages",
        "/ScheduledTasks",
        "/Library/VirtualFolders",
    ] {
        router = router.route(path, get(|| async { Json(json!([])) }));
    }
    router
}
async fn users(State(s): State<AppState>, Extension(u): Extension<User>) -> Json<Value> {
    Json(json!([super::dto::user(&u, &s.server_id)]))
}
async fn profile(s: &AppState, u: &User) -> Result<String> {
    crate::api::v1::hierarchy::resolve_profile(&s.pool, u, None).await
}
/// Name of a person whose identifier a client sent.
pub async fn person_name(s: &AppState, id: &str) -> Result<Option<String>> {
    let names: Vec<String> = sqlx::query_scalar("SELECT name FROM people")
        .fetch_all(&s.pool)
        .await?;
    Ok(names.into_iter().find(|n| navigation::name_id(n) == id))
}
/// Tell clients which titles have their own lettering, one query for a whole page.
pub async fn add_logos(s: &AppState, items: &mut [Value]) -> Result<()> {
    let media = |v: &Value| v["ImageTags"]["Primary"].as_str().map(str::to_owned);
    let ids: Vec<String> = items.iter().filter_map(media).collect();
    let found: std::collections::HashSet<String> = sqlx::query_scalar("SELECT i.id FROM json_each(?) j JOIN media_items i ON i.id=j.value LEFT JOIN episodes e ON e.id=i.id LEFT JOIN seasons se ON se.id=e.season_id JOIN title_logos t ON t.title_id=COALESCE(se.show_id,i.id) WHERE t.logo_path IS NOT NULL")
        .bind(json!(ids).to_string())
        .fetch_all(&s.pool)
        .await?
        .into_iter()
        .collect();
    for value in items {
        let Some(id) = media(value).filter(|id| found.contains(id)) else {
            continue;
        };
        if matches!(value["Type"].as_str(), Some("Episode" | "Season")) {
            value["ParentLogoItemId"] = value["SeriesId"].clone();
            value["ParentLogoImageTag"] = json!(id);
        } else {
            value["ImageTags"]["Logo"] = json!(id);
        }
    }
    Ok(())
}
async fn logo(
    State(s): State<AppState>,
    Path(id): Path<String>,
    headers: axum::http::HeaderMap,
    method: axum::http::Method,
) -> Result<Response> {
    let media = match navigation::representative(&s, &id).await {
        Ok(item) => item.id,
        Err(AppError::NotFound) => id,
        Err(e) => return Err(e),
    };
    let path: Option<String> = sqlx::query_scalar("SELECT t.logo_path FROM media_items i LEFT JOIN episodes e ON e.id=i.id LEFT JOIN seasons se ON se.id=e.season_id JOIN title_logos t ON t.title_id=COALESCE(se.show_id,i.id) WHERE i.id=?")
        .bind(media)
        .fetch_optional(&s.pool)
        .await?
        .flatten();
    let path = path.ok_or(AppError::NotFound)?;
    crate::streaming::artwork_file(&s, &path, &headers, &method).await
}
/// Portrait of a person; clients ask for it like for a poster.
pub async fn portrait(
    s: &AppState,
    id: &str,
    headers: &axum::http::HeaderMap,
    method: &axum::http::Method,
) -> Result<Response> {
    let name = person_name(s, id).await?.ok_or(AppError::NotFound)?;
    let path: Option<String> = sqlx::query_scalar("SELECT photo_path FROM people WHERE name=?")
        .bind(name)
        .fetch_one(&s.pool)
        .await?;
    let path = path.ok_or(AppError::NotFound)?;
    crate::streaming::artwork_file(s, &path, headers, method).await
}
/// Page of one person.
pub async fn person(s: &AppState, id: &str) -> Result<Value> {
    let name = person_name(s, id).await?.ok_or(AppError::NotFound)?;
    let (bio, photo): (String, bool) =
        sqlx::query_as("SELECT bio,photo_path IS NOT NULL FROM people WHERE name=?")
            .bind(&name)
            .fetch_one(&s.pool)
            .await?;
    let tags = if photo {
        json!({"Primary":id})
    } else {
        json!({})
    };
    Ok(
        json!({"Id":id,"Name":name,"ServerId":*s.server_id,"Type":"Person","IsFolder":false,"Overview":bio,"ImageTags":tags,"BackdropImageTags":[],"UserData":{"PlaybackPositionTicks":0,"PlayCount":0,"IsFavorite":false,"Played":false,"Key":id}}),
    )
}
/// People, chapters and provider facts that only detail pages need.
pub async fn detail(s: &AppState, value: &mut Value, id: &str) -> Result<()> {
    let media = match navigation::representative(s, id).await {
        Ok(item) => item.id,
        Err(AppError::NotFound) => id.to_owned(),
        Err(e) => return Err(e),
    };
    let people: Vec<(String, String, bool)> =
        sqlx::query_as("SELECT ip.name,ip.role,p.photo_path IS NOT NULL FROM item_people ip JOIN people p ON p.name=ip.name WHERE ip.item_id=? ORDER BY ip.rowid LIMIT 40")
            .bind(&media)
            .fetch_all(&s.pool)
            .await?;
    value["People"] = people
        .iter()
        .map(|(name, role, photo)| {
            let id = navigation::name_id(name);
            json!({"Name":name,"Id":id,"Role":"","Type":role,"PrimaryImageTag":photo.then_some(&id)})
        })
        .collect::<Vec<_>>()
        .into();
    let row: Option<(Option<String>, Option<String>)> =
        sqlx::query_as("SELECT chapters_json,trailer_key FROM media_items WHERE id=?")
            .bind(&media)
            .fetch_optional(&s.pool)
            .await?;
    let (chapters, trailer) = row.unwrap_or_default();
    if value["IsFolder"] == false {
        let chapters: Vec<Value> =
            serde_json::from_str(chapters.as_deref().unwrap_or("[]")).unwrap_or_default();
        value["Chapters"] = chapters
            .iter()
            .enumerate()
            .filter_map(|(n, c)| {
                let start = c["start_time"]
                    .as_f64()
                    .or_else(|| c["start_time"].as_str()?.parse().ok())
                    .or_else(|| c["start_seconds"].as_f64())?;
                let title = c["tags"]["title"].as_str().or(c["title"].as_str());
                Some(json!({
                    "StartPositionTicks":(start*1e7) as i64,
                    "Name":title.map_or_else(||format!("Chapter {}",n+1),str::to_owned)
                }))
            })
            .collect::<Vec<_>>()
            .into();
    }
    if let Some(key) = trailer {
        value["RemoteTrailers"] =
            json!([{"Name":"Trailer","Url":format!("https://www.youtube.com/watch?v={key}")}]);
    }
    Ok(())
}
async fn latest(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Query(mut q): Query<ItemQuery>,
) -> Result<Json<Vec<Value>>> {
    // Groups new episodes under their series, like Jellyfin's GroupItems default.
    let shows = q.parent_id.as_deref() == Some(navigation::SERIES)
        || q.include_item_types.as_deref() == Some("Episode");
    q.include_item_types = Some(
        match (q.parent_id.as_deref(), shows) {
            (Some(navigation::MOVIES), _) => "Movie",
            (_, true) => "Series",
            _ => "Movie,Series",
        }
        .into(),
    );
    q.sort_by = Some("DateCreated".into());
    q.sort_order = Some("Descending".into());
    q.limit = q.limit.or(Some(20));
    Ok(Json(navigation::list(&s, &u, q).await?.items))
}
async fn user_latest(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Path(id): Path<String>,
    q: Query<ItemQuery>,
) -> Result<Json<Vec<Value>>> {
    check_user(&id, &u)?;
    latest(State(s), Extension(u), q).await
}
async fn resume(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Query(mut q): Query<ItemQuery>,
) -> Result<Json<ItemsResponse>> {
    q.include_item_types = Some("Movie,Episode".into());
    q.filters = Some("IsResumable".into());
    q.sort_by = Some("DatePlayed".into());
    q.sort_order = Some("Descending".into());
    q.limit = q.limit.or(Some(20));
    navigation::list(&s, &u, q).await.map(Json)
}
async fn user_resume(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Path(id): Path<String>,
    q: Query<ItemQuery>,
) -> Result<Json<ItemsResponse>> {
    check_user(&id, &u)?;
    resume(State(s), Extension(u), q).await
}
async fn native(s: &AppState, u: &User, ids: &[String]) -> Result<ItemsResponse> {
    let q = ItemQuery {
        entries: Some(navigation::native_entries(s, ids).await?),
        ..ItemQuery::default()
    };
    navigation::list(s, u, q).await
}
async fn next_up(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Query(q): Query<ItemQuery>,
) -> Result<Json<ItemsResponse>> {
    let profile = profile(&s, &u).await?;
    let ids: Vec<String> = home::next_up(&s, &profile, 200)
        .await?
        .into_iter()
        .map(|n| n.0)
        .collect();
    let mut result = native(&s, &u, &ids).await?;
    let series = q
        .series_id
        .or(q.parent_id.filter(|p| p != navigation::SERIES));
    if let Some(series) = series {
        result.items.retain(|i| i["SeriesId"] == series.as_str());
        if result.items.is_empty() {
            // Not started yet: the first unwatched episode is next.
            let first = ItemQuery {
                parent_id: Some(series),
                include_item_types: Some("Episode".into()),
                filters: Some("IsUnplayed".into()),
                sort_by: Some("ParentIndexNumber,IndexNumber".into()),
                limit: Some(1),
                ..ItemQuery::default()
            };
            result = navigation::list(&s, &u, first).await?;
        }
    }
    let offset = q.start_index.unwrap_or(0).max(0) as usize;
    result.total_record_count = result.items.len() as i64;
    result.start_index = offset as i64;
    result.items = result
        .items
        .into_iter()
        .skip(offset)
        .take(q.limit.unwrap_or(20).clamp(0, 200) as usize)
        .collect();
    Ok(Json(result))
}
/// Resolve a Jellyfin id to the native title id; an episode or season stands for its show.
async fn title(s: &AppState, id: &str) -> Result<String> {
    let media = match crate::db::item(&s.pool, id).await {
        Ok(item) => item.id,
        Err(AppError::NotFound) => navigation::representative(s, id).await?.id,
        Err(e) => return Err(e),
    };
    Ok(sqlx::query_scalar("SELECT COALESCE((SELECT se.show_id FROM episodes e JOIN seasons se ON se.id=e.season_id WHERE e.id=?1),?1)")
        .bind(media).fetch_one(&s.pool).await?)
}
async fn similar(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Path(id): Path<String>,
    Query(q): Query<ItemQuery>,
) -> Result<Json<ItemsResponse>> {
    let id = title(&s, &id).await?;
    let library = s.cache.library(&s.pool).await?;
    let taste = crate::api::v1::recommend::taste(&library, &[(id.clone(), 1.0)]);
    let ids = crate::api::v1::recommend::rank(
        &library,
        &taste,
        &[id].into(),
        &Default::default(),
        q.limit.unwrap_or(12).clamp(1, 50) as usize,
    );
    native(&s, &u, &ids).await.map(Json)
}
async fn suggestions(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Query(q): Query<ItemQuery>,
) -> Result<Json<ItemsResponse>> {
    let library = s.cache.library(&s.pool).await?;
    let plays = crate::api::v1::recommend::plays(&s, &profile(&s, &u).await?).await?;
    let weights = crate::api::v1::recommend::play_weights(&plays, crate::api::v1::recommend::now());
    let ids = crate::api::v1::recommend::rank(
        &library,
        &crate::api::v1::recommend::taste(&library, &weights),
        &crate::api::v1::recommend::seen(&plays),
        &Default::default(),
        q.limit.unwrap_or(12).clamp(1, 50) as usize,
    );
    native(&s, &u, &ids).await.map(Json)
}
async fn counts(State(s): State<AppState>) -> Result<Json<Value>> {
    let (movies, episodes, series): (i64, i64, i64) = sqlx::query_as("SELECT COALESCE(sum(kind='movie'),0),COALESCE(sum(kind='episode'),0),count(DISTINCT CASE WHEN kind='episode' THEN series_name END) FROM media_items WHERE available=1")
        .fetch_one(&s.pool).await?;
    Ok(Json(
        json!({"MovieCount":movies,"SeriesCount":series,"EpisodeCount":episodes,"ItemCount":movies+series+episodes,"ArtistCount":0,"ProgramCount":0,"TrailerCount":0,"SongCount":0,"AlbumCount":0,"MusicVideoCount":0,"BoxSetCount":0,"BookCount":0}),
    ))
}
/// Every genre name in the library.
pub async fn genre_names(s: &AppState) -> Result<Vec<String>> {
    Ok(sqlx::query_scalar("SELECT DISTINCT json_extract(g.value,'$.name') n FROM (SELECT genres_json FROM movies UNION ALL SELECT genres_json FROM shows) x,json_each(x.genres_json) g WHERE n IS NOT NULL ORDER BY n")
        .fetch_all(&s.pool).await?)
}
async fn genres(State(s): State<AppState>) -> Result<Json<Value>> {
    let items: Vec<Value> = genre_names(&s)
        .await?
        .iter()
        .map(|n| json!({"Name":n,"Id":navigation::name_id(n),"ServerId":*s.server_id,"Type":"Genre","ImageTags":{}}))
        .collect();
    Ok(Json(
        json!({"TotalRecordCount":items.len(),"StartIndex":0,"Items":items}),
    ))
}
async fn filters(State(s): State<AppState>) -> Result<Json<Value>> {
    let names = genre_names(&s).await?;
    let years: Vec<i64> = sqlx::query_scalar("SELECT DISTINCT year FROM media_items WHERE available=1 AND year IS NOT NULL ORDER BY year DESC")
        .fetch_all(&s.pool).await?;
    Ok(Json(
        json!({"Genres":names,"Years":years,"Tags":[],"OfficialRatings":[]}),
    ))
}
async fn hints(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Query(mut q): Query<ItemQuery>,
) -> Result<Json<Value>> {
    if q.include_item_types.is_none() {
        q.include_item_types = Some("Movie,Series,Episode".into());
    }
    q.limit = q.limit.or(Some(20));
    let found = navigation::list(&s, &u, q).await?;
    let hints: Vec<Value> = found
        .items
        .iter()
        .map(|i| json!({"ItemId":i["Id"],"Id":i["Id"],"Name":i["Name"],"Type":i["Type"],"MediaType":i["MediaType"],"ProductionYear":i["ProductionYear"],"IndexNumber":i["IndexNumber"],"ParentIndexNumber":i["ParentIndexNumber"],"RunTimeTicks":i["RunTimeTicks"],"Series":i["SeriesName"],"PrimaryImageTag":i["ImageTags"]["Primary"],"IsFolder":i["IsFolder"]}))
        .collect();
    Ok(Json(
        json!({"SearchHints":hints,"TotalRecordCount":found.total_record_count}),
    ))
}
async fn data(s: &AppState, u: &User, id: &str) -> Result<Json<Value>> {
    let q = ItemQuery {
        ids: Some(id.to_owned()),
        ..ItemQuery::default()
    };
    let item = navigation::list(s, u, q)
        .await?
        .items
        .into_iter()
        .next()
        .ok_or(AppError::NotFound)?;
    let mut data = item["UserData"].clone();
    data["ItemId"] = json!(id);
    Ok(Json(data))
}
async fn user_data(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    data(&s, &u, &id).await
}
async fn set_favorite(s: &AppState, u: &User, id: &str, listed: bool) -> Result<Json<Value>> {
    let change = home::Change {
        listed: Some(listed),
        reaction: None,
    };
    home::change(s, &profile(s, u).await?, &title(s, id).await?, change).await?;
    data(s, u, id).await
}
async fn set_played(s: &AppState, u: &User, id: &str, watched: bool) -> Result<Json<Value>> {
    let native = match crate::db::item(&s.pool, id).await {
        Ok(item) => item.id,
        Err(AppError::NotFound) => {
            let item = navigation::representative(s, id).await?;
            let series =
                navigation::series_id(item.series_name.as_deref().unwrap_or("Unknown series"));
            let column = if series == id { "se.show_id" } else { "se.id" };
            sqlx::query_scalar(&format!(
                "SELECT {column} FROM episodes e JOIN seasons se ON se.id=e.season_id WHERE e.id=?"
            ))
            .bind(item.id)
            .fetch_one(&s.pool)
            .await?
        }
        Err(e) => return Err(e),
    };
    home::mark(s, &profile(s, u).await?, &native, watched).await?;
    data(s, u, id).await
}
macro_rules! toggle {
    ($plain:ident,$scoped:ident,$action:ident,$value:literal) => {
        async fn $plain(
            State(s): State<AppState>,
            Extension(u): Extension<User>,
            Path(id): Path<String>,
        ) -> Result<Json<Value>> {
            $action(&s, &u, &id, $value).await
        }
        async fn $scoped(
            State(s): State<AppState>,
            Extension(u): Extension<User>,
            Path((user, id)): Path<(String, String)>,
        ) -> Result<Json<Value>> {
            check_user(&user, &u)?;
            $action(&s, &u, &id, $value).await
        }
    };
}
toggle!(favorite, user_favorite, set_favorite, true);
toggle!(unfavorite, user_unfavorite, set_favorite, false);
toggle!(played, user_played, set_played, true);
toggle!(unplayed, user_unplayed, set_played, false);

async fn segments(State(s): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>> {
    let rows: Vec<(String, f64, f64)> = sqlx::query_as("SELECT kind,start_seconds,end_seconds FROM media_segments WHERE media_item_id=? ORDER BY start_seconds")
        .bind(&id).fetch_all(&s.pool).await?;
    let items: Vec<Value> = rows
        .iter()
        .map(|(kind, start, end)| {
            let kind = match kind.as_str() {
                "intro" => "Intro",
                "credits" => "Outro",
                _ => "Recap",
            };
            json!({"Id":format!("{id}-{kind}"),"ItemId":id,"Type":kind,"StartTicks":(start*1e7) as i64,"EndTicks":(end*1e7) as i64})
        })
        .collect();
    Ok(Json(
        json!({"TotalRecordCount":items.len(),"StartIndex":0,"Items":items}),
    ))
}
/// `size` is a native query name and therefore arrives in either spelling.
async fn bitrate_test(Query(q): Query<HashMap<String, String>>) -> Response {
    let size = q
        .get("Size")
        .or(q.get("size"))
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(102_400)
        .clamp(1, 10_000_000);
    (
        [
            (header::CONTENT_TYPE, "application/octet-stream"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        vec![0u8; size],
    )
        .into_response()
}
async fn preferences(Path(id): Path<String>) -> Json<Value> {
    Json(
        json!({"Id":id,"SortBy":"SortName","SortOrder":"Ascending","RememberIndexing":false,"RememberSorting":false,"PrimaryImageHeight":250,"PrimaryImageWidth":250,"ScrollDirection":"Horizontal","ShowBackdrop":true,"ShowSidebar":false,"Client":"emby","CustomPrefs":{}}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clients_may_spell_paths_and_queries_their_way() {
        let to = |s: &str| normalized(&s.parse().unwrap()).map(|u| u.to_string());
        assert_eq!(
            to("/emby/users/AbC/items/latest?parentId=1&api_key=x&Limit=2").as_deref(),
            Some("/Users/AbC/Items/Latest?ParentId=1&api_key=x&Limit=2")
        );
        assert_eq!(
            to("/Items?ids=0028abcd-0028-0028-0028-0028abcd0028%2C1&fields=a-b").as_deref(),
            Some("/Items?Ids=0028abcd0028002800280028abcd0028,1&Fields=a-b")
        );
        assert_eq!(
            to("/Items/0028ABCD-0028-0028-0028-0028abcd0028/Images/primary").as_deref(),
            Some("/Items/0028abcd0028002800280028abcd0028/Images/Primary")
        );
        assert_eq!(
            to("/videos/1/stream.mp4?mode=remux&static=true").as_deref(),
            Some("/Videos/1/stream.mp4?mode=remux&Static=true")
        );
        // The native API, the web app and its assets stay untouched.
        assert_eq!(to("/api/v1/items/1?limit=2"), None);
        assert_eq!(to("/assets/Index.js"), None);
        assert_eq!(to("/"), None);
    }
}

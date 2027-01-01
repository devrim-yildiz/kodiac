//! Autopilot routes: track decisions, remembered choices, per-profile rules and library hints.
//!
//! Every route re-checks access on the server. The schema has no per-library
//! permission, so access means: authenticated session, a profile owned by that
//! session's account (404 otherwise), an available item (404 otherwise) whose
//! canonical path is inside the media root. Library hints require an administrator.

use super::hierarchy::resolve_profile;
use crate::{
    AppState,
    aether::resolver::{self, Choice, SubtitleMode},
    auth::User,
    db,
    error::{AppError, Result},
};
use axum::{
    Extension, Json, Router,
    extract::{Path, Query, State},
    http::StatusCode,
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};

/// Build Autopilot routes.
pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/items/{id}/autopilot", get(autopilot))
        .route("/api/v1/items/{id}/autopilot/choice", post(choice))
        .route(
            "/api/v1/profiles/{id}/playback-rules",
            get(rules).put(save_rule).delete(delete_rule),
        )
        .route("/api/v1/settings/library-hints", get(library_hints))
        .route("/api/v1/items/{id}/prewarm", post(prewarm))
        .route("/api/v1/items/{id}/audio", get(audio))
        .route("/api/v1/items/{id}/subtitles/{index}/ass", get(ass))
        .route("/api/v1/items/{id}/fonts", get(fonts))
        .route("/api/v1/items/{id}/fonts/{ordinal}", get(font))
}

/// Profile selection for item-scoped Autopilot routes.
#[derive(Default, Deserialize)]
pub struct ProfileSelector {
    /// Owned profile identifier; omission selects the account default.
    pub profile_id: Option<String>,
}

/// Load an item and confirm that its file is still inside the media root.
pub async fn authorized_item(state: &AppState, id: &str) -> Result<db::MediaItem> {
    let item = db::item(&state.pool, id).await?;
    crate::streaming::safe_path(state, &item.path).await?;
    Ok(item)
}

/// Resolve and serialize the Autopilot decision for an authorized profile.
pub async fn decision_json(
    state: &AppState,
    user: &User,
    item: &db::MediaItem,
    profile_id: &str,
) -> Result<Value> {
    let (decision, audio, subtitles) =
        resolver::decide(&state.pool, item, profile_id, &user.id).await?;
    let analysed: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM subtitle_analysis WHERE media_item_id=?)")
            .bind(&item.id)
            .fetch_one(&state.pool)
            .await?;
    let context = resolver::item_context(&state.pool, item).await?;
    Ok(json!({
        "profile_id": profile_id,
        "decision": decision,
        "audio": audio,
        "subtitles": subtitles,
        "analysed": analysed,
        "remembers_series": context.show_id.is_some(),
    }))
}

async fn autopilot(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
    Query(q): Query<ProfileSelector>,
) -> Result<Json<Value>> {
    let profile = resolve_profile(&state.pool, &user, q.profile_id.as_deref()).await?;
    let item = authorized_item(&state, &id).await?;
    Ok(Json(decision_json(&state, &user, &item, &profile).await?))
}

/// A manual change in the player. Absent fields are unchanged; `subtitle_index: null`
/// together with `subtitles_off: true` records "off".
#[derive(Deserialize)]
struct ChoiceInput {
    profile_id: Option<String>,
    audio_ordinal: Option<usize>,
    subtitle_index: Option<u64>,
    #[serde(default)]
    subtitles_off: bool,
    night_mode: Option<bool>,
}

async fn choice(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
    Json(input): Json<ChoiceInput>,
) -> Result<Json<Value>> {
    let profile = resolve_profile(&state.pool, &user, input.profile_id.as_deref()).await?;
    let item = authorized_item(&state, &id).await?;
    if input.subtitles_off && input.subtitle_index.is_some() {
        return Err(AppError::BadRequest(
            "subtitle_index and subtitles_off are mutually exclusive".into(),
        ));
    }
    resolver::learn(
        &state.pool,
        &item,
        &profile,
        &Choice {
            audio_ordinal: input.audio_ordinal,
            subtitle: if input.subtitles_off {
                Some(None)
            } else {
                input.subtitle_index.map(Some)
            },
            night_mode: input.night_mode,
        },
    )
    .await?;
    Ok(Json(decision_json(&state, &user, &item, &profile).await?))
}

async fn owned_profile(state: &AppState, user: &User, id: &str) -> Result<String> {
    resolve_profile(&state.pool, user, Some(id)).await
}

/// Scope, key, audio language, subtitle mode, subtitle language, night mode, origin, updated, show title.
type RuleListRow = (
    String,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<bool>,
    String,
    i64,
    Option<String>,
);

async fn rules(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    let profile = owned_profile(&state, &user, &id).await?;
    let rows: Vec<RuleListRow> = sqlx::query_as(
        "SELECT r.scope,r.scope_key,r.audio_language,r.subtitle_mode,r.subtitle_language,r.night_mode,r.origin,r.updated_at,s.title
         FROM playback_rules r LEFT JOIN shows s ON r.scope='series' AND s.id=r.scope_key
         WHERE r.profile_id=? ORDER BY r.scope,COALESCE(s.title,r.scope_key)",
    )
    .bind(&profile)
    .fetch_all(&state.pool)
    .await?;
    // What applies to a title without a series or genre rule, including the legacy account preference.
    let layers = resolver::layers(&state.pool, &profile, &user.id, &Default::default()).await?;
    let defaults = resolver::merge(&layers, &resolver::default_language(&state.pool).await?);
    Ok(Json(
        json!({"defaults": defaults, "items": rows.into_iter().map(|r| json!({
        "scope": r.0, "scope_key": r.1, "audio_language": r.2, "subtitle_mode": r.3,
        "subtitle_language": r.4, "night_mode": r.5, "origin": r.6, "updated_at": r.7, "title": r.8,
    })).collect::<Vec<_>>()}),
    ))
}

#[derive(Deserialize)]
struct RuleInput {
    scope: String,
    #[serde(default)]
    scope_key: String,
    audio_language: Option<String>,
    subtitle_mode: Option<String>,
    subtitle_language: Option<String>,
    night_mode: Option<bool>,
}

fn language(value: &Option<String>) -> Result<Option<String>> {
    match value.as_deref().map(str::trim) {
        None | Some("") => Ok(None),
        Some(v) if (2..=8).contains(&v.len()) && v.chars().all(|c| c.is_ascii_alphabetic()) => {
            Ok(Some(crate::aether::classify::normalize_language(v)))
        }
        Some(_) => Err(AppError::BadRequest("invalid language code".into())),
    }
}

async fn save_rule(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
    Json(input): Json<RuleInput>,
) -> Result<Json<Value>> {
    let profile = owned_profile(&state, &user, &id).await?;
    let key = input.scope_key.trim();
    let valid_key = match input.scope.as_str() {
        "global" => key.is_empty(),
        "genre" => {
            key == "anime"
                || (!key.is_empty() && key.len() <= 9 && key.chars().all(|c| c.is_ascii_digit()))
        }
        "series" => {
            sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM shows WHERE id=?)")
                .bind(key)
                .fetch_one(&state.pool)
                .await?
        }
        _ => {
            return Err(AppError::BadRequest(
                "scope must be global, genre or series".into(),
            ));
        }
    };
    if !valid_key {
        return Err(AppError::BadRequest(
            "invalid scope_key for this scope".into(),
        ));
    }
    let mode = match input.subtitle_mode.as_deref() {
        None | Some("") => None,
        Some(v) => Some(
            SubtitleMode::parse(v)
                .ok_or_else(|| AppError::BadRequest("invalid subtitle_mode".into()))?
                .as_str(),
        ),
    };
    sqlx::query("INSERT INTO playback_rules(profile_id,scope,scope_key,audio_language,subtitle_mode,subtitle_language,night_mode,origin) VALUES(?,?,?,?,?,?,?,'explicit') ON CONFLICT(profile_id,scope,scope_key) DO UPDATE SET audio_language=excluded.audio_language,subtitle_mode=excluded.subtitle_mode,subtitle_language=excluded.subtitle_language,night_mode=excluded.night_mode,origin='explicit',updated_at=unixepoch()")
        .bind(&profile)
        .bind(&input.scope)
        .bind(key)
        .bind(language(&input.audio_language)?)
        .bind(mode)
        .bind(language(&input.subtitle_language)?)
        .bind(input.night_mode)
        .execute(&state.pool)
        .await?;
    rules(State(state), Extension(user), Path(id)).await
}

#[derive(Deserialize)]
struct RuleKey {
    scope: String,
    #[serde(default)]
    scope_key: String,
}

async fn delete_rule(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
    Query(key): Query<RuleKey>,
) -> Result<StatusCode> {
    let profile = owned_profile(&state, &user, &id).await?;
    let result =
        sqlx::query("DELETE FROM playback_rules WHERE profile_id=? AND scope=? AND scope_key=?")
            .bind(profile)
            .bind(key.scope)
            .bind(key.scope_key)
            .execute(&state.pool)
            .await?;
    if result.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn library_hints(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
) -> Result<Json<Value>> {
    super::settings::admin(&state, &user).await?;
    let counts: Vec<(String, i64)> = sqlx::query_as(
        "SELECT c.status,count(*) FROM media_container_status c JOIN media_items i ON i.id=c.media_item_id WHERE i.available=1 GROUP BY c.status",
    )
    .fetch_all(&state.pool)
    .await?;
    let pending: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM media_items i WHERE i.available=1 AND NOT EXISTS(SELECT 1 FROM media_container_status c WHERE c.media_item_id=i.id)",
    )
    .fetch_one(&state.pool)
    .await?;
    // Titles only: file paths are not part of this response.
    let items: Vec<(String, String, String, String, String)> = sqlx::query_as(
        "SELECT i.id,i.title,i.kind,c.status,c.detail FROM media_container_status c JOIN media_items i ON i.id=c.media_item_id
         WHERE i.available=1 AND c.status IN ('moov_at_end','mkv_no_cues') ORDER BY i.title COLLATE NOCASE,i.id LIMIT 200",
    )
    .fetch_all(&state.pool)
    .await?;
    let roles: Vec<(String, i64)> =
        sqlx::query_as("SELECT role,count(*) FROM subtitle_track_roles GROUP BY role")
            .fetch_all(&state.pool)
            .await?;
    let subtitle_pending: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM media_items i WHERE i.available=1 AND NOT EXISTS(SELECT 1 FROM subtitle_analysis a WHERE a.media_item_id=i.id)",
    )
    .fetch_one(&state.pool)
    .await?;
    let palettes: Vec<(String, i64)> =
        sqlx::query_as("SELECT status,count(*) FROM artwork_palettes GROUP BY status")
            .fetch_all(&state.pool)
            .await?;
    // A copy that broke off leaves a file with a name and nothing in it.
    #[allow(clippy::type_complexity)]
    let empty: Vec<(String, String, Option<String>, Option<i64>, Option<i64>)> = sqlx::query_as(
        "SELECT id,title,series_name,season,episode FROM media_items WHERE available=1 AND size_bytes=0 ORDER BY series_name,season,episode,title LIMIT 200",
    )
    .fetch_all(&state.pool)
    .await?;
    let object = |rows: Vec<(String, i64)>| -> Value {
        rows.into_iter()
            .map(|(k, v)| (k, json!(v)))
            .collect::<serde_json::Map<_, _>>()
            .into()
    };
    Ok(Json(json!({
        "container": {"counts": object(counts), "pending": pending,
            "items": items.into_iter().map(|(id,title,kind,status,detail)| json!({"id":id,"title":title,"kind":kind,"status":status,"detail":detail})).collect::<Vec<_>>()},
        "empty": empty.into_iter().map(|(id,title,series,season,episode)| json!({"id":id,"title":title,"series":series,"season":season,"episode":episode})).collect::<Vec<_>>(),
        "subtitles": {"roles": object(roles), "pending": subtitle_pending},
        "artwork": object(palettes),
    })))
}

async fn prewarm(
    State(state): State<AppState>,
    Extension(user): Extension<User>,
    Path(id): Path<String>,
    Query(q): Query<ProfileSelector>,
) -> Result<Json<Value>> {
    let profile = resolve_profile(&state.pool, &user, q.profile_id.as_deref()).await?;
    let item = db::item(&state.pool, &id).await?;
    let path = crate::streaming::safe_path(&state, &item.path).await?;
    state
        .aether
        .prewarm
        .admit(&user.id)
        .map_err(|retry_after_seconds| AppError::Throttled {
            retry_after_seconds,
        })?;
    let runtime = state.aether.clone();
    // A stalled disk must not hold the request; the warm-up simply does not happen then.
    let cached = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        tokio::task::spawn_blocking(move || runtime.prewarm.warm(&path)),
    )
    .await
    .ok()
    .and_then(|joined| joined.ok())
    .and_then(|result| result.ok());
    Ok(Json(json!({
        "warmed": cached.is_some(),
        "cached": cached.unwrap_or(false),
        "autopilot": decision_json(&state, &user, &item, &profile).await?,
    })))
}

/// Audio-only stream options.
#[derive(Default, Deserialize)]
struct AudioQuery {
    /// Zero-based ordinal among audio streams.
    audio_index: Option<usize>,
    /// Start position in seconds.
    start_seconds: Option<f64>,
    /// Apply the night-mode chain.
    night: Option<bool>,
}

async fn audio(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<AudioQuery>,
) -> Result<axum::response::Response> {
    let item = db::item(&state.pool, &id).await?;
    let path = crate::streaming::safe_path(&state, &item.path).await?;
    let start = q.start_seconds.unwrap_or(0.0);
    if !start.is_finite() || !(0.0..=604800.0).contains(&start) {
        return Err(AppError::BadRequest("invalid start time".into()));
    }
    let tracks = resolver::audio_tracks(&item);
    let ordinal = q.audio_index.unwrap_or(0);
    let track = tracks
        .get(ordinal)
        .ok_or_else(|| AppError::BadRequest("invalid audio_index".into()))?;
    let filter = (q.night == Some(true)).then(|| crate::aether::night::filter(track.channels));
    crate::streaming::transcode::serve_audio(&state, &path, start, ordinal, filter).await
}

async fn ass(
    State(state): State<AppState>,
    Path((id, index)): Path<(String, u64)>,
) -> Result<axum::response::Response> {
    crate::streaming::subtitles::ass(&state, &id, index).await
}

async fn fonts(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>> {
    let item = authorized_item(&state, &id).await?;
    let _permit = state
        .subtitle_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| AppError::Busy)?;
    // A failed extraction is not an error for the viewer: the renderer has a fallback font.
    let fonts = crate::aether::fonts::ensure(&state, &item)
        .await
        .map(|(_, fonts)| fonts)
        .unwrap_or_default();
    Ok(Json(json!({"items": fonts.iter().map(|f| json!({
        "name": f.name,
        "bytes": f.bytes,
        "url": format!("/api/v1/items/{}/fonts/{}", item.id, f.ordinal),
    })).collect::<Vec<_>>()})))
}

async fn font(
    State(state): State<AppState>,
    Path((id, ordinal)): Path<(String, usize)>,
    headers: axum::http::HeaderMap,
    method: axum::http::Method,
) -> Result<axum::response::Response> {
    let item = authorized_item(&state, &id).await?;
    let (dir, fonts) = crate::aether::fonts::ensure(&state, &item)
        .await
        .map_err(|_| AppError::NotFound)?;
    let font = fonts.get(ordinal).ok_or(AppError::NotFound)?;
    // The manifest is server-written, but the served file is still confined to the font cache.
    let path = tokio::fs::canonicalize(dir.join(&font.file)).await?;
    let root =
        tokio::fs::canonicalize(state.config.metadata_path.join("aether").join("fonts")).await?;
    if !path.starts_with(root) {
        return Err(AppError::NotFound);
    }
    let mut response =
        crate::streaming::direct::serve(&path, &headers, &method, state.shutdown.clone()).await?;
    let mime = match font.file.rsplit('.').next() {
        Some("otf") => "font/otf",
        Some("ttc") => "font/collection",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        _ => "font/ttf",
    };
    response
        .headers_mut()
        .insert("content-type", mime.parse().unwrap());
    Ok(response)
}

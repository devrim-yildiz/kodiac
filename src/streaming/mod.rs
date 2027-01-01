//! Authenticated media delivery, artwork and path containment.
//!
//! The stream pipeline is implemented by functions rather than a `StreamPipeline`
//! type: resolve a catalog item, canonicalize its path, select audio, then dispatch
//! to [`direct`], [`transcode`] or [`hls`]. Audio ordinals are distinct from ffprobe
//! stream indices. Paths from the database are always rechecked against allowed roots.

pub mod direct;
pub mod hardware;
pub mod hls;
pub mod range;
pub mod subtitles;
pub mod transcode;
use crate::{
    AppState, db,
    error::{AppError, Result},
};
use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, Method},
    response::Response,
};
use serde::Deserialize;
use std::path::{Path as FsPath, PathBuf};

/// Native and Jellyfin stream options; absolute stream indices and audio ordinals differ.
#[derive(Default, Deserialize)]
pub struct StreamQuery {
    /// Delivery mode: direct, remux or transcode.
    pub mode: Option<String>,
    /// Zero-based ordinal among audio streams only.
    pub audio_index: Option<usize>,
    /// Absolute ffprobe audio stream index, translated to an audio-only ordinal.
    #[serde(rename = "AudioStreamIndex")]
    pub audio_stream_index: Option<u64>,
    /// Requested start position in seconds.
    pub start_seconds: Option<f64>,
    /// Jellyfin start position in 100-nanosecond ticks.
    #[serde(rename = "StartTimeTicks")]
    pub start_ticks: Option<u64>,
    /// Jellyfin Static flag; false requests a remux by default.
    #[serde(rename = "Static")]
    pub direct: Option<bool>,
    /// Night mode: process the audio for dialogue and lower dynamic range; video is never re-encoded for it.
    pub night: Option<bool>,
    /// Transcode height cap from the client; may only lower the server limit.
    pub max_height: Option<u32>,
}
/// Artwork options; `size=large` prefers the high-resolution copy when one is cached.
#[derive(Deserialize)]
pub struct ArtworkQuery {
    size: Option<String>,
    #[serde(rename = "MaxWidth", alias = "FillWidth", alias = "Width")]
    width: Option<String>,
}
impl ArtworkQuery {
    /// Kodiac names a size; Jellyfin apps say how wide the picture is shown.
    pub fn wanted(&self) -> Option<&str> {
        let narrow = |w: &String| w.parse().is_ok_and(|w: u32| w <= SMALL_WIDTH);
        match &self.width {
            Some(width) if narrow(width) => Some("small"),
            _ => self.size.as_deref(),
        }
    }
}
/// The DB is an index, never permission to read outside the configured media root.
pub async fn safe_path(state: &AppState, path: &str) -> Result<PathBuf> {
    let path = tokio::fs::canonicalize(FsPath::new(path)).await?;
    if !path.starts_with(&state.config.media_path) {
        return Err(AppError::NotFound);
    }
    Ok(path)
}
/// Validate stream options and dispatch original, remuxed or converted media.
pub async fn stream(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(query): Query<StreamQuery>,
    headers: HeaderMap,
    method: Method,
) -> Result<Response> {
    let item = db::item(&state.pool, &id).await?;
    let path = safe_path(&state, &item.path).await?;
    let start = query
        .start_seconds
        .unwrap_or_else(|| query.start_ticks.unwrap_or(0) as f64 / 10_000_000.0);
    if !start.is_finite() || !(0.0..=604800.0).contains(&start) {
        return Err(AppError::BadRequest("invalid start time".into()));
    }
    if query
        .max_height
        .is_some_and(|h| ![2160, 1440, 1080, 720, 480].contains(&h))
    {
        return Err(AppError::BadRequest("invalid max_height".into()));
    }
    let raw: Vec<serde_json::Value> = serde_json::from_str(&item.streams_json).unwrap_or_default();
    let audio: Vec<_> = raw.iter().filter(|s| s["codec_type"] == "audio").collect();
    let audio_index = if let Some(index) = query.audio_stream_index {
        Some(
            audio
                .iter()
                .position(|s| s["index"].as_u64() == Some(index))
                .ok_or_else(|| AppError::BadRequest("invalid AudioStreamIndex".into()))?,
        )
    } else {
        query.audio_index
    };
    if audio_index.is_some_and(|n| n >= audio.len()) {
        return Err(AppError::BadRequest("invalid audio_index".into()));
    }
    let selected_codec = audio_index
        .and_then(|n| audio[n]["codec_name"].as_str())
        .or(item.audio_codec.as_deref());
    let mode = query
        .mode
        .as_deref()
        .unwrap_or(if query.direct == Some(false) {
            "remux"
        } else {
            "direct"
        });
    let night = query.night == Some(true);
    let night_filter = night.then(|| {
        crate::aether::night::filter(
            audio
                .get(audio_index.unwrap_or(0))
                .and_then(|s| s["channels"].as_u64()),
        )
    });
    // A byte-for-byte file response cannot select or process a server-side audio track.
    let mode = if mode == "direct" && (audio_index.is_some() || night) {
        // Night mode re-encodes the audio, so only the video codec decides whether packets can be copied.
        if (night
            || matches!(
                selected_codec,
                None | Some("aac" | "mp3" | "ac3" | "eac3" | "alac")
            ))
            && matches!(item.video_codec.as_deref(), Some("h264" | "hevc" | "av1"))
        {
            "remux"
        } else {
            "transcode"
        }
    } else {
        mode
    };
    match mode {
        "direct" => direct::serve(&path, &headers, &method, state.shutdown.clone()).await,
        "remux" | "transcode" => {
            if method == Method::HEAD {
                return Response::builder()
                    .header("content-type", "video/mp4")
                    .header("accept-ranges", "none")
                    .header("cache-control", "no-store")
                    .body(axum::body::Body::empty())
                    .map_err(|e| AppError::Internal(e.into()));
            }
            if mode == "remux"
                && (!matches!(item.video_codec.as_deref(), Some("h264" | "hevc" | "av1"))
                    || (!night
                        && !matches!(
                            selected_codec,
                            None | Some("aac" | "mp3" | "ac3" | "eac3" | "alac")
                        )))
            {
                return Err(AppError::BadRequest(
                    "codecs cannot be remuxed to MP4; use mode=transcode".into(),
                ));
            }
            transcode::serve_processed(
                &state,
                &path,
                mode == "transcode",
                start,
                audio_index,
                night_filter,
                query.max_height,
            )
            .await
        }
        _ => Err(AppError::BadRequest(
            "mode must be direct, remux, or transcode".into(),
        )),
    }
}
/// Serve local or cached poster artwork for a media or virtual catalog item.
pub async fn poster(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(query): Query<ArtworkQuery>,
    headers: HeaderMap,
    method: Method,
) -> Result<Response> {
    artwork(&state, &id, false, query.wanted(), &headers, &method).await
}
/// Serve local or cached backdrop artwork for a media or virtual catalog item.
pub async fn backdrop(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(query): Query<ArtworkQuery>,
    headers: HeaderMap,
    method: Method,
) -> Result<Response> {
    artwork(&state, &id, true, query.wanted(), &headers, &method).await
}
async fn artwork(
    state: &AppState,
    id: &str,
    backdrop: bool,
    size: Option<&str>,
    headers: &HeaderMap,
    method: &Method,
) -> Result<Response> {
    let item = match db::item(&state.pool, id).await {
        Ok(item) => item,
        Err(AppError::NotFound) => {
            match crate::api::jellyfin::navigation::representative(state, id).await {
                Err(AppError::NotFound) if !backdrop => {
                    return crate::api::jellyfin::extra::portrait(state, id, headers, method).await;
                }
                found => found?,
            }
        }
        Err(e) => return Err(e),
    };
    let original = if backdrop {
        item.backdrop_path
    } else {
        item.poster_path
    };
    let original = if !backdrop
        && !original
            .as_ref()
            .is_some_and(|p| std::path::Path::new(p).starts_with(&state.config.media_path))
    {
        sqlx::query_scalar::<_, Option<String>>("SELECT still_path FROM episodes WHERE id=?")
            .bind(id)
            .fetch_optional(&state.pool)
            .await?
            .flatten()
            .or(original)
    } else {
        original
    };
    let original = match original {
        Some(path) => Some(sized(state, path, backdrop, size).await),
        None => None,
    };
    artwork_file(
        state,
        original.as_deref().ok_or(AppError::NotFound)?,
        headers,
        method,
    )
    .await
}
/// Width of the pictures on cards: enough for a sharp poster on a phone.
const SMALL_WIDTH: u32 = 440;
/// Width of a large picture that fills a phone.
const MEDIUM_WIDTH: u32 = 1280;
/// The copy of a picture in the size that was asked for. The original when there is none.
pub async fn sized(
    state: &AppState,
    original: String,
    backdrop: bool,
    size: Option<&str>,
) -> String {
    use crate::scanner::metadata::large_or_original as large;
    match size {
        Some("small") => shrunk(state, original, SMALL_WIDTH).await,
        Some("large") if backdrop => large(state, original).await,
        Some("medium") if backdrop => {
            shrunk(state, large(state, original).await, MEDIUM_WIDTH).await
        }
        _ => original,
    }
}
/// A narrower copy of a picture. The first request gets the original while the copy is made.
async fn shrunk(state: &AppState, original: String, width: u32) -> String {
    use sha2::Digest;
    let Ok(meta) = tokio::fs::metadata(&original).await else {
        return original;
    };
    if meta.len() < 40_000 {
        return original;
    }
    let key = format!(
        "{original}:{width}:{}:{:?}",
        meta.len(),
        meta.modified().ok()
    );
    let done = state
        .config
        .metadata_path
        .join("small")
        .join(format!("{:x}.jpg", sha2::Sha256::digest(key.as_bytes())));
    if tokio::fs::try_exists(&done).await.unwrap_or(false) {
        return done.to_string_lossy().into_owned();
    }
    tokio::spawn(shrink(state.clone(), original.clone(), done, width));
    original
}
// shortcut: copies of replaced pictures stay on disk, tidy up when the folder gets large.
async fn shrink(state: AppState, original: String, done: std::path::PathBuf, width: u32) {
    static MAKING: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let Ok(_permit) = MAKING.acquire().await else {
        return;
    };
    // Several cards may have asked for the same picture.
    if tokio::fs::try_exists(&done).await.unwrap_or(false) {
        return;
    }
    // The database names the file, but only the known folders may be read.
    let Ok(source) = tokio::fs::canonicalize(&original).await else {
        return;
    };
    let cache = tokio::fs::canonicalize(&state.config.metadata_path)
        .await
        .ok();
    if !source.starts_with(&state.config.media_path) && !cached_in(&source, cache.as_deref()) {
        return;
    }
    if let Some(folder) = done.parent() {
        let _ = tokio::fs::create_dir_all(folder).await;
    }
    let partial = done.with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
    let status = tokio::process::Command::new(&state.config.ffmpeg)
        .kill_on_drop(true)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .args(["-v", "error", "-y", "-threads", "1"])
        .args(["-protocol_whitelist", "file,pipe", "-i"])
        .arg(&source)
        .args(["-frames:v", "1", "-vf"])
        .arg(format!("scale='min({width},iw)':-2:flags=lanczos"))
        .args(["-pix_fmt", "yuvj420p", "-q:v", "4", "-f", "mjpeg"])
        .arg(&partial)
        .status();
    let made = tokio::time::timeout(std::time::Duration::from_secs(10), status).await;
    if !matches!(made, Ok(Ok(status)) if status.success())
        || tokio::fs::rename(&partial, &done).await.is_err()
    {
        let _ = tokio::fs::remove_file(&partial).await;
    }
}
fn cached_in(path: &std::path::Path, root: Option<&std::path::Path>) -> bool {
    root.is_some_and(|root| path.starts_with(root))
}
/// Serve artwork only after canonical containment checks against media/cache roots.
pub async fn artwork_file(
    state: &AppState,
    original: &str,
    headers: &HeaderMap,
    method: &Method,
) -> Result<Response> {
    let path = tokio::fs::canonicalize(original).await?;
    let cached = tokio::fs::canonicalize(&state.config.metadata_path)
        .await
        .ok();
    if !path.starts_with(&state.config.media_path) && !cached_in(&path, cached.as_deref()) {
        return Err(AppError::NotFound);
    }
    let mut response = direct::serve(&path, headers, method, state.shutdown.clone()).await?;
    // Artwork rarely changes: show the cached copy at once and refresh it in the background.
    response.headers_mut().insert(
        "cache-control",
        axum::http::HeaderValue::from_static(
            "private, max-age=3600, stale-while-revalidate=604800",
        ),
    );
    Ok(response)
}

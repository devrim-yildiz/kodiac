//! Bounded conversion of text subtitles to WebVTT, and Blu-ray picture subtitles as they are.

use crate::{
    AppState, db,
    error::{AppError, Result},
    streaming::safe_path,
};
use axum::{
    extract::{Path, Query, State},
    response::{IntoResponse, Response},
};
use serde_json::Value;
use sha2::Digest;
use std::{
    collections::HashMap,
    path::PathBuf,
    process::Stdio,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command};

/// Return whether the codec supports conversion to WebVTT.
pub fn is_text(codec: &str) -> bool {
    matches!(
        codec,
        "subrip" | "srt" | "ass" | "ssa" | "webvtt" | "mov_text" | "text"
    )
}
/// Picture subtitles the web player draws itself. Jellyfin clients see them as bitmaps.
pub fn is_drawable(codec: &str) -> bool {
    codec == "hdmv_pgs_subtitle"
}
/// A short passage instead of the whole track.
#[derive(serde::Deserialize)]
pub struct Passage {
    /// First second of the passage. Without it the whole track is served.
    from: Option<f64>,
}
/// Length of a passage. Long enough to follow the film while the whole track is read.
const PASSAGE_SECONDS: f64 = 180.0;
/// Largest accepted track.
const LIMIT: u64 = 16 * 1024 * 1024;
/// Files whose extracted tracks stay on disk.
const KEPT: usize = 400;

/// Serve a native subtitle track after validating the media and stream index.
pub async fn serve(
    State(state): State<AppState>,
    Path((id, index)): Path<(String, String)>,
    Query(passage): Query<Passage>,
) -> Result<Response> {
    if let Some(index) = index.strip_suffix(".sup") {
        let index = index.parse::<u64>().map_err(|_| AppError::NotFound)?;
        return pictures(&state, &id, index, passage.from.unwrap_or(0.0)).await;
    }
    let index = index
        .strip_suffix(".vtt")
        .unwrap_or(&index)
        .parse::<u64>()
        .map_err(|_| AppError::NotFound)?;
    extract(&state, &id, index, false, passage.from).await
}
/// A passage of a Blu-ray track, unchanged. Whole tracks can weigh more than 50 MB.
async fn pictures(state: &AppState, id: &str, index: u64, from: f64) -> Result<Response> {
    if !(0.0..=604_800.0).contains(&from) {
        return Err(AppError::BadRequest("invalid time".into()));
    }
    let item = db::item(&state.pool, id).await?;
    let streams: Vec<Value> = serde_json::from_str(&item.streams_json).unwrap_or_default();
    streams
        .iter()
        .find(|s| {
            s["index"].as_u64() == Some(index)
                && is_drawable(s["codec_name"].as_str().unwrap_or(""))
        })
        .ok_or(AppError::NotFound)?;
    let path = safe_path(state, &item.path).await?;
    let from = format!("{from:.3}");
    let mut command = ffmpeg(state, &["-ss", &from], &path);
    command.args(["-map", &format!("0:{index}"), "-c", "copy"]);
    command.args(["-t", &PASSAGE_SECONDS.to_string()]);
    command.args(["-output_ts_offset", &from, "-f", "sup", "pipe:1"]);
    let bytes = read(state, command, Duration::from_secs(30)).await?;
    Ok((
        [
            ("content-type", "application/octet-stream"),
            ("cache-control", "private, max-age=3600"),
        ],
        bytes,
    )
        .into_response())
}
/// Adapt Jellyfin subtitle paths to the same bounded WebVTT conversion path.
pub async fn jellyfin(
    State(state): State<AppState>,
    Path((id, source, index)): Path<(String, String, u64)>,
) -> Result<Response> {
    if id != source {
        return Err(AppError::NotFound);
    }
    extract(&state, &id, index, false, None).await
}
/// Serve an embedded ASS/SSA track unchanged so the browser can render its styling.
pub async fn ass(state: &AppState, id: &str, index: u64) -> Result<Response> {
    extract(state, id, index, true, None).await
}
async fn extract(
    state: &AppState,
    id: &str,
    index: u64,
    ass: bool,
    from: Option<f64>,
) -> Result<Response> {
    let item = db::item(&state.pool, id).await?;
    let streams: Vec<Value> = serde_json::from_str(&item.streams_json).unwrap_or_default();
    let stream = streams
        .iter()
        .find(|s| s["codec_type"] == "subtitle" && s["index"].as_u64() == Some(index))
        .ok_or(AppError::NotFound)?;
    if !is_text(stream["codec_name"].as_str().unwrap_or("")) {
        return Err(AppError::BadRequest(
            "bitmap subtitles require a native player".into(),
        ));
    }
    if ass
        && (!matches!(stream["codec_name"].as_str(), Some("ass" | "ssa"))
            || !stream["external_path"].is_null())
    {
        return Err(AppError::BadRequest(
            "this track has no ASS styling; use the WebVTT route".into(),
        ));
    }
    if from.is_some_and(|n| !(0.0..=604_800.0).contains(&n)) {
        return Err(AppError::BadRequest("invalid time".into()));
    }
    let external = stream["external_path"].as_str();
    let path = safe_path(state, external.unwrap_or(&item.path)).await?;
    let bytes = if external.is_some() {
        let mut command = ffmpeg(state, &[], &path);
        command.args(["-map", "0:0", "-f", "webvtt", "pipe:1"]);
        read(state, command, Duration::from_secs(30)).await?
    } else {
        let folder = folder(state, &item, &path).await?;
        let file = folder.join(format!("{index}.{}", if ass { "ass" } else { "vtt" }));
        if let Ok(bytes) = tokio::fs::read(&file).await {
            bytes
        } else if let Some(from) = from {
            // Reading a whole film for its text takes minutes; three of them take a moment.
            let mut command = ffmpeg(state, &["-ss", &format!("{from:.3}")], &path);
            command.args(["-map", &format!("0:{index}")]);
            command.args(["-t", &PASSAGE_SECONDS.to_string()]);
            command.args(["-output_ts_offset", &format!("{from:.3}")]);
            command.args(["-f", "webvtt", "pipe:1"]);
            read(state, command, Duration::from_secs(30)).await?
        } else {
            let tracks: Vec<(u64, bool)> = streams
                .iter()
                .filter(|s| s["codec_type"] == "subtitle" && s["external_path"].is_null())
                .filter_map(|s| {
                    let codec = s["codec_name"].as_str()?;
                    is_text(codec).then_some((s["index"].as_u64()?, matches!(codec, "ass" | "ssa")))
                })
                .collect();
            let state = state.clone();
            // Finishes even when the viewer has left, so the next visit is instant.
            tokio::spawn(async move { store(state, path, folder, tracks, index).await })
                .await
                .map_err(|_| AppError::Pipeline)??;
            tokio::fs::read(&file)
                .await
                .map_err(|_| AppError::Pipeline)?
        }
    };
    if bytes.len() as u64 > LIMIT {
        return Err(AppError::Pipeline);
    }
    Ok((
        [
            (
                "content-type",
                if ass {
                    "text/x-ssa; charset=utf-8"
                } else {
                    "text/vtt; charset=utf-8"
                },
            ),
            ("cache-control", "private, max-age=3600"),
        ],
        bytes,
    )
        .into_response())
}
fn ffmpeg(state: &AppState, input: &[&str], path: &std::path::Path) -> Command {
    let mut command = Command::new(&state.config.ffmpeg);
    command
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .args(["-v", "error", "-nostdin", "-y"])
        .args(["-protocol_whitelist", "file,pipe"])
        .args(input)
        .arg("-i")
        .arg(path);
    command
}
async fn read(state: &AppState, mut command: Command, limit: Duration) -> Result<Vec<u8>> {
    let _permit = slot(state).await?;
    let mut child = command.spawn().map_err(|_| AppError::Pipeline)?;
    let mut out = child
        .stdout
        .take()
        .ok_or(AppError::Pipeline)?
        .take(LIMIT + 1);
    let work = async {
        let mut bytes = Vec::new();
        out.read_to_end(&mut bytes).await?;
        let done = bytes.len() as u64 <= LIMIT && child.wait().await?.success();
        Ok::<_, std::io::Error>(done.then_some(bytes))
    };
    let result = tokio::select! {
        _ = state.shutdown.cancelled() => None,
        result = tokio::time::timeout(limit, work) => result.ok().and_then(|r| r.ok()).flatten(),
    };
    let _ = child.kill().await;
    result.ok_or(AppError::Pipeline)
}
async fn slot(state: &AppState) -> Result<tokio::sync::OwnedSemaphorePermit> {
    tokio::time::timeout(
        Duration::from_secs(10),
        state.subtitle_slots.clone().acquire_owned(),
    )
    .await
    .map_err(|_| AppError::Busy)?
    .map_err(|_| AppError::Busy)
}
/// Where the tracks of this exact file are kept; a replaced file gets a new folder.
async fn folder(state: &AppState, item: &db::MediaItem, path: &std::path::Path) -> Result<PathBuf> {
    let meta = tokio::fs::metadata(path).await?;
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis());
    Ok(state.config.metadata_path.join("subtitles").join(format!(
        "{:x}",
        sha2::Sha256::digest(format!("{}:{}:{modified}", item.id, meta.len()))
    )))
}
/// Read every text track in one pass over the file. One film is read once, whoever asks.
async fn store(
    state: AppState,
    path: PathBuf,
    folder: PathBuf,
    tracks: Vec<(u64, bool)>,
    wanted: u64,
) -> Result<()> {
    static READING: OnceLock<Mutex<HashMap<PathBuf, Arc<tokio::sync::Mutex<()>>>>> =
        OnceLock::new();
    let lock = {
        let mut reading = READING
            .get_or_init(Mutex::default)
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        reading.retain(|_, lock| Arc::strong_count(lock) > 1);
        reading.entry(folder.clone()).or_default().clone()
    };
    let _one = lock.lock().await;
    if tokio::fs::try_exists(&folder).await.unwrap_or(false) {
        return Ok(());
    }
    let root = folder.parent().ok_or(AppError::Pipeline)?.to_owned();
    tokio::fs::create_dir_all(&root).await?;
    tidy(root.clone()).await;
    // Passages have their own slots, so nobody waits for a long read of another film.
    static WHOLE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let _permit = WHOLE.acquire().await.map_err(|_| AppError::Busy)?;
    let only: Vec<_> = tracks.iter().copied().filter(|t| t.0 == wanted).collect();
    // One broken track must not cost the others: the second attempt reads the wanted one alone.
    for tracks in [tracks, only] {
        let partial = root.join(format!("part-{}", uuid::Uuid::new_v4().simple()));
        tokio::fs::create_dir(&partial).await?;
        let mut command = ffmpeg(&state, &[], &path);
        for (index, styled) in &tracks {
            for format in ["vtt", "ass"].iter().take(1 + usize::from(*styled)) {
                command
                    .args(["-map", &format!("0:{index}")])
                    .args(["-fs", &(LIMIT + 1).to_string()])
                    .args(["-f", if *format == "ass" { "ass" } else { "webvtt" }])
                    .arg(partial.join(format!("{index}.{format}")));
            }
        }
        let mut child = command
            .stdout(Stdio::null())
            .spawn()
            .map_err(|_| AppError::Pipeline)?;
        let done = tokio::select! {
            _ = state.shutdown.cancelled() => false,
            status = tokio::time::timeout(Duration::from_secs(900), child.wait()) =>
                matches!(status, Ok(Ok(status)) if status.success()),
        };
        let _ = child.kill().await;
        if done {
            tokio::fs::rename(&partial, &folder).await?;
            return Ok(());
        }
        let _ = tokio::fs::remove_dir_all(&partial).await;
        if state.shutdown.is_cancelled() {
            break;
        }
    }
    Err(AppError::Pipeline)
}
/// Drop the oldest folders beyond [`KEPT`] and leftovers of an interrupted run.
async fn tidy(root: PathBuf) {
    let _ = tokio::task::spawn_blocking(move || {
        let mut folders: Vec<_> = std::fs::read_dir(&root)?
            .flatten()
            .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
            .collect();
        folders.sort();
        let extra = folders.len().saturating_sub(KEPT);
        for (n, (modified, path)) in folders.into_iter().enumerate() {
            let left_over = path
                .file_name()
                .is_some_and(|n| n.to_string_lossy().starts_with("part-"))
                && modified
                    .elapsed()
                    .is_ok_and(|age| age > Duration::from_secs(3600));
            if n < extra || left_over {
                std::fs::remove_dir_all(path)?;
            }
        }
        Ok::<_, std::io::Error>(())
    })
    .await;
}

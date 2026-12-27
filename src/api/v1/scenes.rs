//! Moving pictures around playback: silent-start preview clips, seek thumbnails and the
//! intro and credits ranges behind the skip buttons. Everything is made on demand.
use crate::{
    AppState,
    db::MediaItem,
    error::{AppError, Result},
    streaming::{self, hardware},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::header,
    response::{IntoResponse, Response},
    routing::get,
};
use bytes::Bytes;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    process::Stdio,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{process::Command, sync::Semaphore};

/// Build preview clip, seek frame and skip range routes.
pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/titles/{id}/clip", get(clip))
        .route("/api/v1/items/{id}/frame", get(frame))
        .route("/api/v1/items/{id}/segments", get(segments))
}

/// Budgets and the frame cache; previews never compete with real playback for encoders.
pub struct Scenes {
    clips: Arc<Semaphore>,
    grabs: Semaphore,
    listening: Arc<Semaphore>,
    frames: Mutex<HashMap<(String, u32), (Instant, Bytes)>>,
}
impl Default for Scenes {
    fn default() -> Self {
        Self {
            clips: Arc::new(Semaphore::new(2)),
            grabs: Semaphore::new(3),
            listening: Arc::new(Semaphore::new(1)),
            frames: Mutex::default(),
        }
    }
}
const FRAMES: usize = 400;
const CLIP_SECONDS: f64 = 40.0;
/// Seek thumbnails are this many seconds apart.
const FRAME_STEP: u32 = 10;

/// A short scene from the film, or from the first episode of a show.
///
/// Only offered where a hardware encoder works: decoration must not cost a weak server its CPU.
async fn clip(State(s): State<AppState>, Path(id): Path<String>) -> Result<Response> {
    let effective = super::settings::effective(&s).await?;
    let enabled = super::settings::values(&s)
        .await?
        .get("preview_clips")
        .is_none_or(|v| v != "false");
    if !enabled
        || hardware::discover(&effective).await.first() == Some(&hardware::Backend::Software)
    {
        return Err(AppError::NotFound);
    }
    let media: Option<String> = sqlx::query_scalar("SELECT id FROM (SELECT id,0 season,0 episode FROM media_items WHERE id=?1 AND available=1 UNION ALL SELECT i.id,CASE WHEN se.season_number>0 THEN se.season_number ELSE 999 END,e.episode_number FROM seasons se JOIN episodes e ON e.season_id=se.id JOIN media_items i ON i.id=e.id AND i.available=1 WHERE se.show_id=?1) ORDER BY season,episode LIMIT 1")
        .bind(&id).fetch_optional(&s.pool).await?;
    let item = crate::db::item(&s.pool, &media.ok_or(AppError::NotFound)?).await?;
    let runtime = item.runtime_seconds.unwrap_or(0.0);
    if runtime < 120.0 {
        return Err(AppError::NotFound);
    }
    let path = streaming::safe_path(&s, &item.path).await?;
    let permit = s
        .scenes
        .clips
        .clone()
        .try_acquire_owned()
        .map_err(|_| AppError::Busy)?;
    // A third into the story: past the titles, before the ending.
    streaming::transcode::serve_clip(&s, &path, runtime * 0.33, CLIP_SECONDS, 720, permit).await
}

#[derive(Deserialize)]
struct At {
    t: f64,
}
/// One small picture near the requested second, for the seek bar.
async fn frame(
    State(s): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<At>,
) -> Result<Response> {
    if !q.t.is_finite() || !(0.0..=604_800.0).contains(&q.t) {
        return Err(AppError::BadRequest("invalid time".into()));
    }
    let slot = q.t as u32 / FRAME_STEP * FRAME_STEP;
    let key = (id.clone(), slot);
    let hit = {
        let mut frames = s.scenes.frames.lock().unwrap_or_else(|e| e.into_inner());
        frames.get_mut(&key).map(|entry| {
            entry.0 = Instant::now();
            entry.1.clone()
        })
    };
    let bytes = match hit {
        Some(bytes) => bytes,
        None => {
            let item = crate::db::item(&s.pool, &id).await?;
            if item.runtime_seconds.is_some_and(|n| f64::from(slot) >= n) {
                return Err(AppError::NotFound);
            }
            let path = streaming::safe_path(&s, &item.path).await?;
            let mut filter = String::from("scale=320:-2");
            if streaming::transcode::is_hdr(&s, &path).await {
                // The last chain needs no GPU device, which would cost more than the picture.
                let maps = hardware::tone_maps(&hardware::capabilities(&s).await);
                if let Some(map) = maps.last().filter(|m| m.starts_with("zscale")) {
                    filter.push_str(&format!(",{map}"));
                }
            }
            let _permit = tokio::time::timeout(Duration::from_secs(4), s.scenes.grabs.acquire())
                .await
                .map_err(|_| AppError::Busy)?
                .map_err(|_| AppError::Busy)?;
            let output = tokio::time::timeout(
                Duration::from_secs(8),
                Command::new(&s.config.ffmpeg)
                    .kill_on_drop(true)
                    .stdin(Stdio::null())
                    .stderr(Stdio::null())
                    .args(["-v", "error", "-nostdin", "-threads", "2"])
                    .args(["-protocol_whitelist", "file,pipe"])
                    // The nearest keyframe is close enough and needs a single decoded picture.
                    .args(["-skip_frame", "nokey", "-ss", &slot.to_string(), "-i"])
                    .arg(&path)
                    .args(["-map", "0:v:0", "-frames:v", "1", "-an", "-sn"])
                    .args(["-vf", &filter, "-q:v", "6"])
                    .args(["-f", "image2pipe", "-c:v", "mjpeg", "pipe:1"])
                    .output(),
            )
            .await
            .map_err(|_| AppError::Pipeline)??;
            if !output.status.success() || output.stdout.is_empty() {
                return Err(AppError::Pipeline);
            }
            let bytes = Bytes::from(output.stdout);
            let mut frames = s.scenes.frames.lock().unwrap_or_else(|e| e.into_inner());
            if frames.len() >= FRAMES
                && let Some(oldest) = frames
                    .iter()
                    .min_by_key(|(_, (used, _))| *used)
                    .map(|(k, _)| k.clone())
            {
                frames.remove(&oldest);
            }
            frames.insert(key, (Instant::now(), bytes.clone()));
            bytes
        }
    };
    Ok((
        [
            (header::CONTENT_TYPE, "image/jpeg"),
            (header::CACHE_CONTROL, "private, max-age=86400"),
        ],
        bytes,
    )
        .into_response())
}

/// One skippable range of an episode or film.
#[derive(Clone, Debug, PartialEq, Serialize, sqlx::FromRow)]
pub struct Segment {
    /// `intro`, `credits` or `recap`.
    pub kind: String,
    /// First second of the range.
    pub start_seconds: f64,
    /// Second to continue at.
    pub end_seconds: f64,
}
/// Ranges the file's own chapter names announce.
fn from_chapters(chapters: &str) -> Vec<Segment> {
    let chapters: Vec<Value> = serde_json::from_str(chapters).unwrap_or_default();
    let number = |v: &Value| v.as_f64().or_else(|| v.as_str()?.parse().ok());
    chapters
        .iter()
        .filter_map(|c| {
            let title = c["tags"]["title"].as_str()?.trim().to_lowercase();
            let word = |list: &[&str]| {
                title
                    .split(|c: char| !c.is_alphanumeric())
                    .any(|w| list.contains(&w))
            };
            let kind = if word(&["recap", "previously", "rückblick"]) {
                "recap"
            } else if word(&["intro", "opening", "op", "vorspann"]) {
                "intro"
            } else if word(&["credits", "ending", "outro", "ed", "abspann"]) {
                "credits"
            } else {
                return None;
            };
            let (start, end) = (number(&c["start_time"])?, number(&c["end_time"])?);
            // "Opening scene" chapters of ten minutes are story, not titles.
            (end - start >= 5.0 && (kind == "credits" || end - start <= 180.0)).then(|| Segment {
                kind: kind.into(),
                start_seconds: start,
                end_seconds: end,
            })
        })
        .collect()
}
/// Known ranges, and whether a background comparison is still looking for more.
async fn segments(State(s): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>> {
    let item = crate::db::item(&s.pool, &id).await?;
    let mut found: Vec<Segment> = sqlx::query_as("SELECT kind,start_seconds,end_seconds FROM media_segments WHERE media_item_id=? ORDER BY start_seconds")
        .bind(&id).fetch_all(&s.pool).await?;
    let mut pending = false;
    if found.is_empty() {
        let chapters: String =
            sqlx::query_scalar("SELECT chapters_json FROM media_items WHERE id=?")
                .bind(&id)
                .fetch_one(&s.pool)
                .await?;
        found = from_chapters(&chapters);
        if !found.is_empty() {
            store(&s, &id, &found, "chapter").await?;
        } else if item.kind == "episode" {
            pending = compare_in_background(&s, item).await?;
        }
    }
    Ok(Json(serde_json::json!({"items":found,"pending":pending})))
}
async fn store(s: &AppState, id: &str, found: &[Segment], source: &str) -> Result<()> {
    for segment in found {
        sqlx::query("INSERT OR REPLACE INTO media_segments(media_item_id,kind,start_seconds,end_seconds,source) VALUES(?,?,?,?,?)")
            .bind(id).bind(&segment.kind).bind(segment.start_seconds).bind(segment.end_seconds).bind(source)
            .execute(&s.pool).await?;
    }
    Ok(())
}
/// Compare this episode with its neighbour once. Returns whether a result may still arrive.
async fn compare_in_background(s: &AppState, item: MediaItem) -> Result<bool> {
    let done: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM audio_fingerprints WHERE media_item_id=?)")
            .bind(&item.id)
            .fetch_one(&s.pool)
            .await?;
    if done {
        return Ok(false);
    }
    let neighbour: Option<String> = sqlx::query_scalar("SELECT o.id FROM episodes e JOIN episodes o ON o.season_id=e.season_id AND o.id<>e.id JOIN media_items i ON i.id=o.id AND i.available=1 WHERE e.id=? ORDER BY o.episode_number<e.episode_number,abs(o.episode_number-e.episode_number),o.id LIMIT 1")
        .bind(&item.id).fetch_optional(&s.pool).await?;
    let Some(neighbour) = neighbour else {
        return Ok(false);
    };
    // One comparison at a time; a second request while it runs only learns that it runs.
    let Ok(permit) = s.scenes.listening.clone().try_acquire_owned() else {
        return Ok(true);
    };
    let other = crate::db::item(&s.pool, &neighbour).await?;
    let state = s.clone();
    tokio::spawn(async move {
        let _permit = permit;
        let work = async {
            compare(&state, &item, &other).await?;
            // An empty row marks the episode as checked, with or without a result.
            for id in [&item.id, &other.id] {
                sqlx::query("INSERT OR REPLACE INTO audio_fingerprints(media_item_id,modified_ns,data) VALUES(?,'',x'')")
                    .bind(id).execute(&state.pool).await?;
            }
            Ok::<_, AppError>(())
        };
        tokio::select! {
            _ = state.shutdown.cancelled() => {}
            result = tokio::time::timeout(Duration::from_secs(240), work) => {
                if !matches!(result, Ok(Ok(()))) {
                    tracing::warn!("intro comparison did not finish");
                }
            }
        }
    });
    Ok(true)
}

/// Seconds between two chromaprint values (4096-sample frames at 11025 Hz, two thirds overlap).
const POINT_SECONDS: f64 = 1365.0 / 11025.0;

async fn listen(s: &AppState, item: &MediaItem, start: f64, seconds: f64) -> Result<Vec<u32>> {
    let path = streaming::safe_path(s, &item.path).await?;
    let output = Command::new(&s.config.ffmpeg)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .args(["-v", "error", "-nostdin", "-threads", "1"])
        .args(["-protocol_whitelist", "file,pipe"])
        .args([
            "-ss",
            &format!("{start:.3}"),
            "-t",
            &format!("{seconds:.3}"),
        ])
        .arg("-i")
        .arg(&path)
        .args(["-map", "0:a:0", "-vn", "-sn", "-ac", "1", "-ar", "11025"])
        .args(["-f", "chromaprint", "-fp_format", "raw", "pipe:1"])
        .output()
        .await?;
    if !output.status.success() {
        return Err(AppError::Pipeline);
    }
    Ok(output
        .stdout
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| u32::from_le_bytes(*b))
        .collect())
}
/// Find the titles at the start and the credits at the end that both episodes share.
async fn compare(s: &AppState, a: &MediaItem, b: &MediaItem) -> Result<()> {
    let (Some(ra), Some(rb)) = (a.runtime_seconds, b.runtime_seconds) else {
        return Ok(());
    };
    if ra < 300.0 || rb < 300.0 {
        return Ok(());
    }
    let head = |runtime: f64| (runtime * 0.3).min(600.0);
    let tail = |runtime: f64| (runtime * 0.2).min(300.0);
    for (kind, sa, la, sb, lb) in [
        ("intro", 0.0, head(ra), 0.0, head(rb)),
        ("credits", ra - tail(ra), tail(ra), rb - tail(rb), tail(rb)),
    ] {
        // One after the other: both files usually live on the same disk.
        let pa = listen(s, a, sa, la).await?;
        let pb = listen(s, b, sb, lb).await?;
        let shared = tokio::task::spawn_blocking(move || shared_range(&pa, &pb))
            .await
            .map_err(|e| AppError::Internal(e.into()))?;
        if let Some((at_a, at_b, length)) = shared {
            for (item, start) in [(a, sa + at_a), (b, sb + at_b)] {
                let known = Segment {
                    kind: kind.into(),
                    start_seconds: start,
                    end_seconds: start + length,
                };
                store(s, &item.id, &[known], "audio").await?;
            }
        }
    }
    Ok(())
}
/// Longest passage both recordings share: start in each and length, in seconds.
fn shared_range(a: &[u32], b: &[u32]) -> Option<(f64, f64, f64)> {
    const SAME_BITS: u32 = 6;
    const MINIMUM: f64 = 15.0;
    const MAXIMUM: f64 = 150.0;
    // Equal values vote for a time shift; the true shift collects votes from the whole song.
    let mut places: HashMap<u32, Vec<usize>> = HashMap::new();
    for (n, value) in b.iter().enumerate() {
        places.entry(*value).or_default().push(n);
    }
    let mut votes: HashMap<isize, u32> = HashMap::new();
    for (n, value) in a.iter().enumerate() {
        // Silence repeats one value hundreds of times and says nothing.
        for m in places
            .get(value)
            .filter(|p| p.len() <= 12)
            .into_iter()
            .flatten()
        {
            *votes.entry(*m as isize - n as isize).or_default() += 1;
        }
    }
    let mut shifts: Vec<_> = votes.into_iter().filter(|v| v.1 >= 4).collect();
    shifts.sort_by_key(|v| std::cmp::Reverse(*v));
    let gap = (3.0 / POINT_SECONDS) as usize;
    let mut best: Option<(usize, usize, usize)> = None;
    for (shift, _) in shifts.into_iter().take(12) {
        let mut run: Option<(usize, usize)> = None;
        for n in 0..=a.len() {
            let same = n < a.len()
                && n.checked_add_signed(shift)
                    .and_then(|m| b.get(m))
                    .is_some_and(|v| (a[n] ^ v).count_ones() <= SAME_BITS);
            if same {
                run = Some(run.map_or((n, n), |r| (r.0, n)));
            }
            if let Some((from, to)) = run
                && (n == a.len() || n - to > gap)
            {
                if best.is_none_or(|x| to - from > x.2) {
                    best = Some((from, from.checked_add_signed(shift)?, to - from));
                }
                run = None;
            }
        }
    }
    let (from_a, from_b, length) = best?;
    let seconds = |n: usize| n as f64 * POINT_SECONDS;
    (MINIMUM..=MAXIMUM)
        .contains(&seconds(length))
        .then(|| (seconds(from_a), seconds(from_b), seconds(length)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_shared_song_is_found_at_its_own_place_in_each_episode() {
        // Cheap deterministic noise; only the passage in the middle is common.
        let noise = |seed: u32| {
            let mut x = seed;
            move || {
                x ^= x << 13;
                x ^= x >> 17;
                x ^= x << 5;
                x
            }
        };
        let (mut na, mut nb, mut song) = (noise(1), noise(77), noise(4242));
        let song: Vec<u32> = (0..700).map(|_| song()).collect();
        let mut a: Vec<u32> = (0..200).map(|_| na()).collect();
        let mut b: Vec<u32> = (0..900).map(|_| nb()).collect();
        a.extend(&song);
        // Another encode of the same song differs in a few bits.
        b.extend(song.iter().map(|v| v ^ 1));
        a.extend((0..500).map(|_| na()));
        b.extend((0..100).map(|_| nb()));
        // Some values survive the second encode unchanged.
        for n in (0..700).step_by(20) {
            b[900 + n] = song[n];
        }
        let (at_a, at_b, length) = shared_range(&a, &b).unwrap();
        assert!((at_a - 200.0 * POINT_SECONDS).abs() < 1.0);
        assert!((at_b - 900.0 * POINT_SECONDS).abs() < 1.0);
        assert!((length - 700.0 * POINT_SECONDS).abs() < 1.5);
        assert_eq!(shared_range(&a[..200], &b[..900]), None);
    }

    #[test]
    fn chapter_names_announce_ranges() {
        let found = from_chapters(
            r#"[{"start_time":"0.0","end_time":"90.0","tags":{"title":"Opening"}},
                {"start_time":"90.0","end_time":"900.0","tags":{"title":"Opening scene"}},
                {"start_time":"1300","end_time":"1390","tags":{"title":"ED"}},
                {"start_time":"900","end_time":"1300","tags":{"title":"Chapter 3"}}]"#,
        );
        assert_eq!(found.len(), 2);
        assert_eq!(
            (found[0].kind.as_str(), found[0].end_seconds),
            ("intro", 90.0)
        );
        assert_eq!(found[1].kind, "credits");
    }
}

//! Background analysis for AETHER: subtitle roles, container diagnosis, artwork palettes.
//!
//! Runs inside the artwork worker role, never in the scan path. Each call does a
//! bounded amount of work and returns whether anything was processed so the
//! caller can idle. All work is restartable: progress is the presence of rows.

use super::{
    artwork,
    classify::{self, CLASSIFIER_VERSION, Stats},
    container, resolver,
    subtitles::{self, Format},
};
use crate::{AppState, db::MediaItem};
use serde_json::Value;
use std::{process::Stdio, time::Duration};
use tokio::io::AsyncReadExt;

const SUBTITLE_BYTES: u64 = 8 * 1024 * 1024;
/// Classification needs line density, not the whole text. Reading a subtitle track means
/// reading the video around it, so only this part of longer files is sampled.
const SAMPLE_SECONDS: f64 = 360.0;
const WORK_BUDGET: Duration = Duration::from_secs(2);

/// Process a bounded slice of pending analysis; return whether any work was done.
pub async fn run_once(state: &AppState) -> anyhow::Result<bool> {
    let started = std::time::Instant::now();
    let mut worked = false;
    // Items without subtitle streams need no extraction; mark them in one statement.
    let marked = sqlx::query(
        "INSERT INTO subtitle_analysis(media_item_id,modified_ns,streams_length,classifier_version)
         SELECT i.id,i.modified_ns,length(i.streams_json),?1 FROM media_items i
         LEFT JOIN subtitle_analysis a ON a.media_item_id=i.id
         WHERE i.available=1 AND json_valid(i.streams_json)
           AND (a.media_item_id IS NULL OR a.modified_ns<>i.modified_ns OR a.streams_length<>length(i.streams_json) OR a.classifier_version<>?1)
           AND NOT EXISTS(SELECT 1 FROM json_each(i.streams_json) WHERE json_extract(value,'$.codec_type')='subtitle')
         ON CONFLICT(media_item_id) DO UPDATE SET modified_ns=excluded.modified_ns,streams_length=excluded.streams_length,classifier_version=excluded.classifier_version,analyzed_at=unixepoch()",
    )
    .bind(CLASSIFIER_VERSION)
    .execute(&state.pool)
    .await?;
    if marked.rows_affected() > 0 {
        sqlx::query("DELETE FROM subtitle_track_roles WHERE media_item_id IN (SELECT a.media_item_id FROM subtitle_analysis a JOIN media_items i ON i.id=a.media_item_id WHERE NOT EXISTS(SELECT 1 FROM json_each(i.streams_json) WHERE json_extract(value,'$.codec_type')='subtitle'))")
            .execute(&state.pool)
            .await?;
    }
    let item: Option<MediaItem> = sqlx::query_as(
        "SELECT i.* FROM media_items i LEFT JOIN subtitle_analysis a ON a.media_item_id=i.id
         WHERE i.available=1 AND (a.media_item_id IS NULL OR a.modified_ns<>i.modified_ns OR a.streams_length<>length(i.streams_json) OR a.classifier_version<>?)
         ORDER BY i.added_at DESC,i.id LIMIT 1",
    )
    .bind(CLASSIFIER_VERSION)
    .fetch_optional(&state.pool)
    .await?;
    if let Some(item) = item {
        analyse_subtitles(state, &item).await?;
        worked = true;
    }
    let containers: Vec<(String, String, String, i64)> = sqlx::query_as(
        "SELECT i.id,i.path,i.modified_ns,i.size_bytes FROM media_items i LEFT JOIN media_container_status c ON c.media_item_id=i.id
         WHERE i.available=1 AND (c.media_item_id IS NULL OR c.modified_ns<>i.modified_ns OR c.size_bytes<>i.size_bytes) LIMIT 25",
    )
    .fetch_all(&state.pool)
    .await?;
    for (id, path, modified, size) in containers {
        worked = true;
        let (status, detail) = match crate::streaming::safe_path(state, &path).await {
            Ok(path) => tokio::time::timeout(
                Duration::from_secs(20),
                tokio::task::spawn_blocking(move || container::inspect(&path)),
            )
            .await
            .ok()
            .and_then(|joined| joined.ok())
            .unwrap_or((container::Status::Unknown, "inspection timed out".into())),
            Err(_) => (container::Status::Unknown, "file unavailable".into()),
        };
        sqlx::query("INSERT INTO media_container_status(media_item_id,status,detail,modified_ns,size_bytes) VALUES(?,?,?,?,?) ON CONFLICT(media_item_id) DO UPDATE SET status=excluded.status,detail=excluded.detail,modified_ns=excluded.modified_ns,size_bytes=excluded.size_bytes,checked_at=unixepoch()")
            .bind(id).bind(status.as_str()).bind(detail).bind(modified).bind(size).execute(&state.pool).await?;
        if started.elapsed() > WORK_BUDGET {
            return Ok(true);
        }
    }
    for path in artwork::pending(state, 16).await? {
        worked = true;
        artwork::process(state, &path).await?;
        if started.elapsed() > WORK_BUDGET {
            return Ok(true);
        }
    }
    if !worked {
        artwork::refresh_oldest(state).await?;
    }
    Ok(worked)
}

fn format_for(codec: &str) -> Format {
    match codec {
        "ass" | "ssa" => Format::Ass,
        "webvtt" => Format::Vtt,
        _ => Format::Srt,
    }
}

async fn read_bounded(path: &std::path::Path) -> Option<String> {
    let mut bytes = Vec::new();
    tokio::fs::File::open(path)
        .await
        .ok()?
        .take(SUBTITLE_BYTES)
        .read_to_end(&mut bytes)
        .await
        .ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// Start of the sampled window, or `None` when the whole file is short enough to read.
fn sample_start(runtime: Option<f64>) -> Option<f64> {
    runtime
        .filter(|r| r.is_finite() && *r > SAMPLE_SECONDS * 2.0)
        .map(|r| r * 0.3)
}

/// Extract the sampled window of every embedded text subtitle in a single FFmpeg pass.
async fn extract_embedded(
    state: &AppState,
    item: &MediaItem,
    tracks: &[(u64, Format)],
) -> Option<Vec<(u64, String)>> {
    let source = crate::streaming::safe_path(state, &item.path).await.ok()?;
    let dir = state
        .config
        .metadata_path
        .join("aether")
        .join("tmp")
        .join(uuid::Uuid::new_v4().simple().to_string());
    tokio::fs::create_dir_all(&dir).await.ok()?;
    let mut command = tokio::process::Command::new(&state.config.ffmpeg);
    command
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .args([
            "-v",
            "error",
            "-nostdin",
            "-y",
            "-threads",
            "1",
            "-protocol_whitelist",
            "file,pipe",
        ]);
    if let Some(start) = sample_start(item.runtime_seconds) {
        command.args([
            "-ss",
            &format!("{start:.3}"),
            "-t",
            &SAMPLE_SECONDS.to_string(),
        ]);
    }
    command.arg("-i").arg(&source);
    let mut outputs = Vec::new();
    for (index, format) in tracks {
        let (muxer, extension) = match format {
            Format::Ass => ("ass", "ass"),
            Format::Vtt => ("webvtt", "vtt"),
            Format::Srt => ("srt", "srt"),
        };
        let output = dir.join(format!("{index}.{extension}"));
        command
            .args([
                "-map",
                &format!("0:{index}"),
                "-fs",
                &SUBTITLE_BYTES.to_string(),
                "-f",
                muxer,
            ])
            .arg(&output);
        outputs.push((*index, output));
    }
    let result = async {
        let mut child = command.spawn().ok()?;
        let finished = tokio::select! {
            _ = state.shutdown.cancelled() => None,
            status = tokio::time::timeout(Duration::from_secs(120), child.wait()) => status.ok().and_then(|s| s.ok()),
        };
        if finished.is_none() {
            let _ = child.kill().await;
            let _ = child.wait().await;
        }
        if !finished?.success() {
            return None;
        }
        let mut texts = Vec::new();
        for (index, output) in &outputs {
            texts.push((*index, read_bounded(output).await?));
        }
        Some(texts)
    }
    .await;
    let _ = tokio::fs::remove_dir_all(&dir).await;
    result
}

/// Classify all subtitle tracks of one item and replace its stored roles.
pub async fn analyse_subtitles(state: &AppState, item: &MediaItem) -> anyhow::Result<()> {
    let streams: Vec<Value> = serde_json::from_str(&item.streams_json).unwrap_or_default();
    let tracks: Vec<&Value> = streams
        .iter()
        .filter(|s| s["codec_type"] == "subtitle")
        .collect();
    let mut texts: Vec<(u64, Format, String)> = Vec::new();
    let mut embedded = Vec::new();
    for track in &tracks {
        let index = track["index"].as_u64().unwrap_or(0);
        let codec = track["codec_name"].as_str().unwrap_or("");
        if !crate::streaming::subtitles::is_text(codec) {
            continue;
        }
        if let Some(external) = track["external_path"].as_str() {
            if let Ok(path) = crate::streaming::safe_path(state, external).await
                && let Some(text) = read_bounded(&path).await
            {
                texts.push((index, Format::Srt, text));
            }
        } else {
            embedded.push((index, format_for(codec)));
        }
    }
    // A single unlabelled track per language has only one possible use: nothing to decide.
    let undecided = tracks.iter().any(|t| {
        let meta = resolver::track_meta(t);
        meta.forced
            || tracks
                .iter()
                .filter(|o| resolver::track_meta(o).language == meta.language)
                .count()
                > 1
    });
    let started = std::time::Instant::now();
    if undecided
        && !embedded.is_empty()
        && let Some(extracted) = extract_embedded(state, item, &embedded).await
    {
        for (index, text) in extracted {
            let format = embedded
                .iter()
                .find(|t| t.0 == index)
                .map_or(Format::Srt, |t| t.1);
            texts.push((index, format, text));
        }
    }
    // Leave the disk as much time as we took from it: someone may be watching.
    tokio::select! {
        _ = state.shutdown.cancelled() => {}
        _ = tokio::time::sleep(started.elapsed().min(Duration::from_secs(30))) => {}
    }
    let sample = sample_start(item.runtime_seconds);
    let stats: Vec<(u64, Stats)> = texts
        .iter()
        .map(|(index, format, text)| {
            let mut cues = subtitles::parse(*format, text);
            // Sidecar files are read whole; compare them over the same window.
            if let Some(start) = sample
                && !embedded.iter().any(|t| t.0 == *index)
            {
                cues.retain(|c| (start..start + SAMPLE_SECONDS).contains(&c.start));
            }
            let runtime = sample.map_or(item.runtime_seconds, |_| Some(SAMPLE_SECONDS));
            (*index, classify::stats(&cues, runtime))
        })
        .collect();
    let mut tx = state.pool.begin().await?;
    sqlx::query("DELETE FROM subtitle_track_roles WHERE media_item_id=?")
        .bind(&item.id)
        .execute(&mut *tx)
        .await?;
    for track in &tracks {
        let index = track["index"].as_u64().unwrap_or(0);
        let meta = resolver::track_meta(track);
        let own = stats.iter().find(|s| s.0 == index).map(|s| s.1);
        let sibling = tracks
            .iter()
            .filter(|other| {
                other["index"].as_u64() != Some(index)
                    && resolver::track_meta(other).language == meta.language
            })
            .filter_map(|other| stats.iter().find(|s| Some(s.0) == other["index"].as_u64()))
            .map(|s| s.1.cue_count)
            .max()
            .unwrap_or(0);
        let decision = classify::classify(&meta, own.as_ref(), sibling);
        let own = own.unwrap_or_default();
        sqlx::query("INSERT INTO subtitle_track_roles(media_item_id,stream_index,role,cue_count,lines_per_minute,positioned_ratio,sdh_ratio,decided_by) VALUES(?,?,?,?,?,?,?,?)")
            .bind(&item.id)
            .bind(index as i64)
            .bind(decision.role.as_str())
            .bind(own.cue_count as i64)
            .bind(own.lines_per_minute)
            .bind(own.positioned_ratio)
            .bind(own.sdh_ratio)
            .bind(decision.decided_by.as_str())
            .execute(&mut *tx)
            .await?;
    }
    let (modified, length): (String, i64) =
        sqlx::query_as("SELECT modified_ns,length(streams_json) FROM media_items WHERE id=?")
            .bind(&item.id)
            .fetch_one(&mut *tx)
            .await?;
    sqlx::query("INSERT INTO subtitle_analysis(media_item_id,modified_ns,streams_length,classifier_version) VALUES(?,?,?,?) ON CONFLICT(media_item_id) DO UPDATE SET modified_ns=excluded.modified_ns,streams_length=excluded.streams_length,classifier_version=excluded.classifier_version,analyzed_at=unixepoch()")
        .bind(&item.id).bind(modified).bind(length).bind(CLASSIFIER_VERSION).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

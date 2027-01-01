//! VOD HLS from one continuous encode per viewer.
//!
//! FFmpeg writes MPEG-TS into a pipe with a keyframe every six seconds. The producer task
//! cuts that stream at those keyframes and keeps a few segments in memory: no temporary
//! files, no process start per segment. A seek outside the window restarts the encode there.
//! FFmpeg pauses through pipe backpressure once it is far enough ahead of the player.
use crate::{
    AppState,
    auth::MediaToken,
    db,
    error::{AppError, Result},
};
use axum::{
    Extension,
    extract::{Path, Query, State},
    response::{IntoResponse, Response},
};
use bytes::Bytes;
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashMap},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{io::AsyncReadExt, sync::Notify};

/// Length of every segment except the last.
pub const SEGMENT_SECONDS: u32 = 6;
/// Finished segments kept ahead of and behind the player.
const AHEAD: u32 = 4;
const BEHIND: u32 = 1;
/// A paused or closed player gives its encoder back after this time.
const IDLE: Duration = Duration::from_secs(90);
const PACKET: usize = 188;
/// HLS audio selection shared by playlist and segment requests.
#[derive(Default, Deserialize)]
pub struct HlsQuery {
    /// Zero-based ordinal among audio streams only.
    pub audio_index: Option<usize>,
    /// Height request that can only lower the server limit.
    pub max_height: Option<u32>,
    /// Apply the night mode audio chain.
    pub night: Option<bool>,
    /// Distinguishes two players of the same account.
    pub session: Option<String>,
}
fn audio(item: &db::MediaItem, q: &HlsQuery) -> Result<()> {
    let streams: Vec<Value> = serde_json::from_str(&item.streams_json).unwrap_or_default();
    if q.audio_index.is_some_and(|n| {
        n >= streams
            .iter()
            .filter(|s| s["codec_type"] == "audio")
            .count()
    }) {
        return Err(AppError::BadRequest("invalid audio_index".into()));
    }
    Ok(())
}
fn duration(item: &db::MediaItem) -> Result<f64> {
    item.runtime_seconds
        .filter(|n| n.is_finite() && *n > 0.0 && *n <= 604800.0)
        .ok_or_else(|| AppError::BadRequest("HLS requires a probed duration".into()))
}
/// Build an authenticated six-second-segment VOD playlist over one continuous timeline.
pub async fn playlist(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<HlsQuery>,
    Extension(token): Extension<MediaToken>,
) -> Result<Response> {
    let item = db::item(&state.pool, &id).await?;
    audio(&item, &q)?;
    let duration = duration(&item)?;
    let token =
        reqwest::Url::parse_with_params("http://localhost", &[("api_key", &token.0)]).unwrap();
    let mut query = token.query().unwrap().to_string();
    if let Some(n) = q.audio_index {
        query.push_str(&format!("&audio_index={n}"));
    }
    if let Some(h) = q.max_height {
        query.push_str(&format!("&max_height={h}"));
    }
    if q.night == Some(true) {
        query.push_str("&night=true");
    }
    if let Some(session) = &q.session {
        if session.len() > 64
            || !session
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err(AppError::BadRequest("invalid session".into()));
        }
        query.push_str(&format!("&session={session}"));
    }
    let mut playlist = String::from(
        "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-INDEPENDENT-SEGMENTS\n",
    );
    for n in 0..(duration / 6.0).ceil() as usize {
        playlist.push_str(&format!(
            "#EXTINF:{:.6},\n/Videos/{id}/hls/{n}.ts?{query}\n",
            (duration - n as f64 * 6.0).min(6.0)
        ));
    }
    playlist.push_str("#EXT-X-ENDLIST\n");
    Ok((
        [
            ("content-type", "application/vnd.apple.mpegurl"),
            ("cache-control", "no-store"),
        ],
        playlist,
    )
        .into_response())
}

#[derive(Default)]
struct Window {
    segments: BTreeMap<u32, Bytes>,
    /// Segment FFmpeg is writing now.
    next: u32,
    /// Segment the player asked for last.
    wanted: u32,
    used: Option<Instant>,
    ended: bool,
}
/// One viewer's encode.
struct Session {
    window: Mutex<Window>,
    changed: Notify,
}
impl Session {
    fn window(&self) -> std::sync::MutexGuard<'_, Window> {
        self.window.lock().unwrap_or_else(|e| e.into_inner())
    }
}
struct Running {
    session: Arc<Session>,
    task: tokio::task::JoinHandle<()>,
}
/// Active HLS encodes by viewer and selection.
#[derive(Default)]
pub struct Sessions(tokio::sync::Mutex<HashMap<String, Arc<tokio::sync::Mutex<Option<Running>>>>>);

/// Splits an MPEG-TS byte stream at its video keyframes.
#[derive(Default)]
struct Splitter {
    pending: Vec<u8>,
    current: Vec<u8>,
    /// Offset in `current` of the last program table, where a new segment may begin.
    table: usize,
    /// Presentation time of the first keyframe and the number of cuts since.
    first: Option<f64>,
    cuts: u32,
}
/// Presentation time in seconds of a PES header, if it carries one.
fn presentation_time(pes: &[u8]) -> Option<f64> {
    let b = pes.get(..14).filter(|b| b[7] & 0x80 != 0)?;
    let ticks = u64::from(b[9] >> 1 & 7) << 30
        | u64::from(b[10]) << 22
        | u64::from(b[11] >> 1) << 15
        | u64::from(b[12]) << 7
        | u64::from(b[13] >> 1);
    Some(ticks as f64 / 90_000.0)
}
impl Splitter {
    /// Feed bytes; returns every segment that a new keyframe completed.
    fn push(&mut self, bytes: &[u8]) -> Vec<Bytes> {
        self.pending.extend_from_slice(bytes);
        let mut finished = Vec::new();
        let whole = self.pending.len() / PACKET * PACKET;
        for packet in self.pending[..whole].as_chunks::<PACKET>().0 {
            let pid = u16::from_be_bytes([packet[1] & 0x1f, packet[2]]);
            let unit_start = packet[1] & 0x40 != 0;
            if pid == 0 {
                self.table = self.current.len();
            }
            // Random access flag on the start of a video PES: a keyframe.
            let mut time = None;
            let video = unit_start && {
                let adaptation = packet[3] & 0x20 != 0;
                let offset = 4 + if adaptation {
                    1 + packet[4] as usize
                } else {
                    0
                };
                time = packet.get(offset..).and_then(presentation_time);
                adaptation
                    && packet[4] > 0
                    && packet[5] & 0x40 != 0
                    && packet
                        .get(offset..offset + 4)
                        .is_some_and(|p| p[..3] == [0, 0, 1] && p[3] & 0xf0 == 0xe0)
            };
            if video {
                let first = *self.first.get_or_insert(time.unwrap_or(0.0));
                let boundary = f64::from((self.cuts + 1) * SEGMENT_SECONDS);
                // Encoders may insert further keyframes; only one per interval is a boundary.
                if time.is_some_and(|t| t - first >= boundary - 0.1) {
                    self.cuts += 1;
                    let next = self.current.split_off(self.table);
                    finished.push(Bytes::from(std::mem::replace(&mut self.current, next)));
                    self.table = 0;
                }
            }
            self.current.extend_from_slice(packet);
        }
        self.pending.drain(..whole);
        finished
    }
}

/// Read FFmpeg until it ends, the viewer disappears or the server stops.
async fn produce(
    state: AppState,
    session: Arc<Session>,
    (mut child, mut stdout, initial): (tokio::process::Child, tokio::process::ChildStdout, Vec<u8>),
    _permit: tokio::sync::OwnedSemaphorePermit,
) {
    let mut splitter = Splitter::default();
    let mut buffer = vec![0u8; 64 * 1024];
    let mut chunk = initial;
    let finished = 'read: loop {
        for segment in splitter.push(&chunk) {
            let mut window = session.window();
            let n = window.next;
            window.segments.insert(n, segment);
            window.next += 1;
            let oldest = window.wanted.saturating_sub(BEHIND);
            window.segments.retain(|k, _| *k >= oldest);
            drop(window);
            session.changed.notify_waiters();
        }
        // Too far ahead: stop reading, the full pipe pauses FFmpeg.
        loop {
            let notified = session.changed.notified();
            let (full, idle) = {
                let window = session.window();
                (
                    window.next > window.wanted + AHEAD,
                    window.used.is_some_and(|t| t.elapsed() > IDLE),
                )
            };
            if idle {
                break 'read false;
            }
            if !full {
                break;
            }
            tokio::select! {
                _ = state.shutdown.cancelled() => break 'read false,
                _ = notified => {}
                _ = tokio::time::sleep(Duration::from_secs(5)) => {}
            }
        }
        let count = tokio::select! {
            _ = state.shutdown.cancelled() => break false,
            read = tokio::time::timeout(Duration::from_secs(30), stdout.read(&mut buffer)) => match read {
                Ok(Ok(count)) => count,
                _ => break false,
            }
        };
        if count == 0 {
            break true;
        }
        chunk = buffer[..count].to_vec();
    };
    let _ = child.kill().await;
    let _ = child.wait().await;
    let mut window = session.window();
    if finished && !splitter.current.is_empty() {
        let n = window.next;
        window.segments.insert(n, Bytes::from(splitter.current));
        window.next += 1;
    }
    if !finished {
        window.segments.clear();
    }
    window.ended = true;
    drop(window);
    session.changed.notify_waiters();
}

/// Serve one segment from the viewer's running encode, starting or moving it when needed.
pub async fn segment(
    State(state): State<AppState>,
    Path((id, segment)): Path<(String, String)>,
    Query(q): Query<HlsQuery>,
    Extension(token): Extension<MediaToken>,
) -> Result<Response> {
    let n = segment
        .strip_suffix(".ts")
        .ok_or(AppError::NotFound)?
        .parse::<u32>()
        .map_err(|_| AppError::NotFound)?;
    let item = db::item(&state.pool, &id).await?;
    audio(&item, &q)?;
    let start = f64::from(n) * f64::from(SEGMENT_SECONDS);
    if start >= duration(&item)? {
        return Err(AppError::NotFound);
    }
    let key = format!(
        "{}:{}:{id}:{:?}:{:?}:{:?}",
        token.0,
        q.session.as_deref().unwrap_or(""),
        q.audio_index,
        q.max_height,
        q.night
    );
    let slot = {
        let mut map = state.hls.0.lock().await;
        // Forget encodes that ended a while ago, and with them their last segments.
        map.retain(|k, slot| {
            *k == key
                || slot.try_lock().map_or(true, |running| {
                    running.as_ref().is_some_and(|r| {
                        !r.task.is_finished()
                            || r.session.window().used.is_some_and(|t| t.elapsed() < IDLE)
                    })
                })
        });
        map.entry(key).or_default().clone()
    };
    let session = {
        let mut running = slot.lock().await;
        let reusable = running.as_ref().is_some_and(|r| {
            let window = r.session.window();
            window.segments.contains_key(&n)
                || (!window.ended && n >= window.next && n <= window.next + 2)
        });
        if !reusable {
            if let Some(old) = running.take() {
                old.task.abort();
                let _ = old.task.await;
            }
            let path = super::safe_path(&state, &item.path).await?;
            let permit = state
                .transcodes
                .clone()
                .try_acquire_owned()
                .map_err(|_| AppError::Busy)?;
            let filter = (q.night == Some(true)).then(|| {
                let streams: Vec<Value> =
                    serde_json::from_str(&item.streams_json).unwrap_or_default();
                crate::aether::night::filter(
                    streams
                        .iter()
                        .filter(|s| s["codec_type"] == "audio")
                        .nth(q.audio_index.unwrap_or(0))
                        .and_then(|s| s["channels"].as_u64()),
                )
            });
            let process = super::transcode::start_transport(
                &state,
                &path,
                start,
                q.audio_index,
                filter,
                q.max_height,
            )
            .await?;
            let session = Arc::new(Session {
                window: Mutex::new(Window {
                    next: n,
                    wanted: n,
                    used: Some(Instant::now()),
                    ..Window::default()
                }),
                changed: Notify::new(),
            });
            let task = tokio::spawn(produce(state.clone(), session.clone(), process, permit));
            *running = Some(Running { session, task });
        }
        running.as_ref().expect("started above").session.clone()
    };
    let bytes = tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            let changed = session.changed.notified();
            {
                let mut window = session.window();
                window.wanted = n;
                window.used = Some(Instant::now());
                if let Some(bytes) = window.segments.get(&n) {
                    return Some(bytes.clone());
                }
                if window.ended {
                    return None;
                }
            }
            changed.await;
        }
    })
    .await
    .ok()
    .flatten()
    .ok_or(AppError::Pipeline)?;
    // Wake a producer that paused because it was far enough ahead.
    session.changed.notify_waiters();
    Ok((
        [
            ("content-type", "video/mp2t"),
            ("cache-control", "private, max-age=600"),
        ],
        bytes,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packet(pid: u16, key: Option<u64>, mark: u8) -> [u8; PACKET] {
        let mut p = [mark; PACKET];
        p[0] = 0x47;
        p[1] = 0x40 | (pid >> 8) as u8;
        p[2] = pid as u8;
        p[3] = 0x10;
        if let Some(seconds) = key {
            let pts = seconds * 90_000;
            p[3] = 0x30;
            p[4] = 1;
            p[5] = 0x40;
            p[6..10].copy_from_slice(&[0, 0, 1, 0xe0]);
            p[13] = 0x80;
            p[15] = 0x21 | ((pts >> 30) as u8 & 7) << 1;
            p[16] = (pts >> 22) as u8;
            p[17] = 1 | ((pts >> 15) as u8) << 1;
            p[18] = (pts >> 7) as u8;
            p[19] = 1 | (pts as u8) << 1;
        }
        p
    }

    #[test]
    fn segments_begin_with_the_table_before_a_keyframe() {
        let mut stream = Vec::new();
        for n in 0..3u8 {
            stream.extend(packet(0, None, n));
            stream.extend(packet(0x100, Some(600 + u64::from(n) * 6), n));
            // An extra keyframe inside the interval must not cut.
            stream.extend(packet(0x100, Some(602 + u64::from(n) * 6), n));
        }
        let mut splitter = Splitter::default();
        // Arbitrary read sizes must not matter.
        let segments: Vec<_> = stream.chunks(77).flat_map(|c| splitter.push(c)).collect();
        assert_eq!(segments.len(), 2);
        for (n, segment) in segments.iter().enumerate() {
            assert_eq!(segment.len(), 3 * PACKET);
            assert_eq!(&segment[1..3], &[0x40, 0]);
            assert_eq!(segment[100], n as u8);
        }
        assert_eq!(splitter.current.len(), 3 * PACKET);
    }
}

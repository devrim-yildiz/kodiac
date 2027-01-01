//! Supervised FFmpeg remuxing and conversion over bounded in-memory FIFO buffers.
//!
//! The transcoder is a set of async functions rather than a `Transcoder` struct.
//! An atomic `try_acquire_owned` on the shared Tokio semaphore admits each job;
//! its owned permit survives until the supervisor kills and reaps the process.
//! A four-entry channel applies backpressure to stdout reads (64 KiB per chunk).
//! Startup reads are separately capped at 8 MiB and twelve seconds.
//!
//! # Fragmented MP4 and Safari
//!
//! FFmpeg emits `ftyp`/`moov` followed by `moof`/`mdat`, using `empty_moov` and
//! `default_base_moof`. Audio retains the AAC sample-rate timescale written by the
//! muxer; this server does not rewrite MP4 audio timing boxes or impose a video
//! timescale on AAC. Safari/MSE must use the actual track timescales. Copy seeks
//! start at a preceding keyframe: `x-media-start-seconds` exposes that decode origin
//! so the browser can set its SourceBuffer timestamp offset. Hardware Safari playback
//! still requires device testing; a successful mux does not establish compatibility.

use super::hardware::Backend;
use crate::{
    AppState,
    error::{AppError, Result},
};
use axum::{body::Body, response::Response};
use bytes::Bytes;
use futures_util::StreamExt;
use std::{io, path::Path, process::Stdio, time::Duration};
use tokio::{
    io::AsyncReadExt,
    process::{Child, ChildStdout, Command},
    sync::{OwnedSemaphorePermit, mpsc},
};
use tokio_stream::wrappers::ReceiverStream;

/// A bounded channel provides pipe backpressure. The supervisor owns/reaps the child,
/// kills it on disconnect, shutdown, idle timeout or maximum runtime, and holds the
/// concurrency permit until the process has actually exited.
pub async fn serve(
    state: &AppState,
    path: &Path,
    transcode: bool,
    start_seconds: f64,
) -> Result<Response> {
    serve_selected(state, path, transcode, start_seconds, None).await
}

/// Map the first video and selected audio ordinal while dropping subtitle/data streams and metadata.
pub fn mapping_args(audio_index: Option<usize>) -> Vec<String> {
    vec![
        "-map".into(),
        "0:v:0".into(),
        "-map".into(),
        audio_index.map_or_else(|| "0:a:0?".into(), |n| format!("0:a:{n}")),
        "-sn".into(),
        "-dn".into(),
        "-map_metadata".into(),
        "-1".into(),
    ]
}
fn has_media_fragment(bytes: &[u8]) -> bool {
    let mut offset = 0;
    while offset + 8 <= bytes.len() {
        let size = u32::from_be_bytes(bytes[offset..offset + 4].try_into().unwrap()) as usize;
        if size < 8 {
            return false;
        }
        if &bytes[offset + 4..offset + 8] == b"mdat" && bytes.len() > offset + 8 {
            return true;
        }
        if size > bytes.len() - offset {
            return false;
        }
        offset += size;
    }
    false
}
/// Remux or encode one selected audio track using effective runtime settings.
///
/// # Errors
/// Returns busy if no permit is available, or a pipeline error if no backend initializes.
pub async fn serve_selected(
    state: &AppState,
    path: &Path,
    transcode: bool,
    start_seconds: f64,
    audio_index: Option<usize>,
) -> Result<Response> {
    serve_output(
        state,
        path,
        transcode,
        start_seconds,
        audio_index,
        Shape::Video,
        None,
        None,
        None,
    )
    .await
}
/// Like [`serve_selected`], with an optional audio filter chain (night mode) and a client
/// height request that can only lower the server limit.
///
/// A filter forces AAC encoding of the audio; in remux mode the video stays `-c:v copy`.
pub async fn serve_processed(
    state: &AppState,
    path: &Path,
    transcode: bool,
    start_seconds: f64,
    audio_index: Option<usize>,
    audio_filter: Option<String>,
    max_height: Option<u32>,
) -> Result<Response> {
    serve_output(
        state,
        path,
        transcode,
        start_seconds,
        audio_index,
        Shape::Video,
        audio_filter,
        max_height,
        None,
    )
    .await
}
/// Encode a short scene for a preview; the caller owns the budget.
pub async fn serve_clip(
    state: &AppState,
    path: &Path,
    start_seconds: f64,
    seconds: f64,
    max_height: u32,
    permit: OwnedSemaphorePermit,
) -> Result<Response> {
    serve_output(
        state,
        path,
        true,
        start_seconds,
        None,
        Shape::Video,
        None,
        Some(max_height),
        Some((seconds, permit)),
    )
    .await
}
/// Encode one audio stream to stereo AAC in fragmented MP4 without any video.
///
/// Used for seamless audio switching: the browser keeps its video element and
/// plays this stream in a second element. The seek is sample-accurate because
/// the audio is decoded, so `x-media-start-seconds` equals `start_seconds`.
/// Admission uses the separate auxiliary-audio budget, not the transcode budget.
pub async fn serve_audio(
    state: &AppState,
    path: &Path,
    start_seconds: f64,
    audio_index: usize,
    audio_filter: Option<String>,
) -> Result<Response> {
    serve_output(
        state,
        path,
        false,
        start_seconds,
        Some(audio_index),
        Shape::AudioOnly,
        audio_filter,
        None,
        None,
    )
    .await
}
/// Arguments that encode the selected audio to stereo AAC, optionally through a filter chain.
pub fn audio_encode_args(audio_filter: Option<&str>) -> Vec<String> {
    let mut args = Vec::new();
    if let Some(filter) = audio_filter {
        args.extend(["-af".to_owned(), filter.to_owned()]);
    }
    args.extend(["-c:a", "aac", "-b:a", "192k", "-ac", "2", "-ar", "48000"].map(str::to_owned));
    args
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum Shape {
    /// Fragmented MP4 with video and one audio stream.
    Video,
    /// Endless MPEG-TS with a keyframe every [`super::hls::SEGMENT_SECONDS`].
    Transport,
    /// Fragmented MP4 with one audio stream only.
    AudioOnly,
}
struct AbortOnDrop<T>(tokio::task::JoinHandle<T>);
impl<T> Drop for AbortOnDrop<T> {
    fn drop(&mut self) {
        self.0.abort();
    }
}
/// Start one H.264/AAC MPEG-TS encode that runs until the end of the file.
///
/// Returns the supervised child, its output pipe and the bytes read during startup.
pub(super) async fn start_transport(
    state: &AppState,
    path: &Path,
    start_seconds: f64,
    audio_index: Option<usize>,
    audio_filter: Option<String>,
    max_height: Option<u32>,
) -> Result<(Child, ChildStdout, Vec<u8>)> {
    let state = crate::api::v1::settings::effective(state).await?;
    let (child, stdout, initial, _) = launch(
        &state,
        path,
        true,
        start_seconds,
        audio_index,
        Shape::Transport,
        audio_filter.as_deref(),
        max_height,
        None,
    )
    .await?;
    Ok((child, stdout, initial))
}
/// One combination of encoder, frame location and tone mapping to try.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Attempt {
    backend: Backend,
    gpu_frames: bool,
    tone_map: Option<&'static str>,
}
/// Best quality and speed first; the plain variant of each backend stays as fallback.
fn attempts(backends: Vec<Backend>, tone_maps: &[&'static str]) -> Vec<Attempt> {
    let mut list = Vec::new();
    for backend in backends {
        let frames: &[bool] = if backend == Backend::Nvenc {
            &[true, false]
        } else {
            &[false]
        };
        for &gpu_frames in frames {
            for tone_map in tone_maps.iter().copied().map(Some) {
                list.push(Attempt {
                    backend,
                    gpu_frames,
                    tone_map,
                });
            }
            list.push(Attempt {
                backend,
                gpu_frames,
                tone_map: None,
            });
        }
        // A wrong picture beats no picture, but only after every tone mapped variant failed.
        let from = list.iter().position(|a| a.backend == backend).unwrap_or(0);
        list[from..].sort_by_key(|a| !tone_maps.is_empty() && a.tone_map.is_none());
    }
    list
}
async fn is_hevc(state: &AppState, path: &Path) -> bool {
    sqlx::query_scalar::<_, Option<String>>("SELECT video_codec FROM media_items WHERE path=?")
        .bind(path.to_string_lossy())
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten()
        .flatten()
        .is_some_and(|codec| codec == "hevc")
}
/// HDR10 and HLG sources need tone mapping when they become 8-bit H.264.
pub(crate) async fn is_hdr(state: &AppState, path: &Path) -> bool {
    let streams: Option<String> =
        sqlx::query_scalar("SELECT streams_json FROM media_items WHERE path=?")
            .bind(path.to_string_lossy())
            .fetch_optional(&state.pool)
            .await
            .ok()
            .flatten();
    serde_json::from_str::<Vec<serde_json::Value>>(&streams.unwrap_or_default())
        .unwrap_or_default()
        .iter()
        .any(|s| {
            s["codec_type"] == "video"
                && matches!(
                    s["color_transfer"].as_str(),
                    Some("smpte2084" | "arib-std-b67")
                )
        })
}
#[allow(clippy::too_many_arguments)]
async fn serve_output(
    state: &AppState,
    path: &Path,
    transcode: bool,
    start_seconds: f64,
    audio_index: Option<usize>,
    shape: Shape,
    audio_filter: Option<String>,
    max_height: Option<u32>,
    clip: Option<(f64, OwnedSemaphorePermit)>,
) -> Result<Response> {
    let effective = crate::api::v1::settings::effective(state).await?;
    let state = &effective;
    let audio_only = shape == Shape::AudioOnly;
    let budget = if audio_only {
        &state.aether.aux_audio
    } else {
        &state.transcodes
    };
    let (limit, permit) = match clip {
        Some((seconds, permit)) => (Some(seconds), permit),
        None => (
            None,
            budget
                .clone()
                .try_acquire_owned()
                .map_err(|_| AppError::Busy)?,
        ),
    };
    // A copy seek starts at a keyframe before the requested time. The probe that finds
    // that origin runs while FFmpeg starts instead of delaying it; both must succeed.
    let origin_probe = (!transcode && !audio_only && start_seconds > 0.0).then(|| {
        let (state, path) = (state.clone(), path.to_owned());
        AbortOnDrop(tokio::spawn(async move {
            remux_origin(&state, &path, start_seconds).await
        }))
    });
    let (mut child, mut stdout, initial, backend) = launch(
        state,
        path,
        transcode,
        start_seconds,
        audio_index,
        shape,
        audio_filter.as_deref(),
        max_height,
        limit,
    )
    .await?;
    let origin = match origin_probe {
        Some(mut probe) => match (&mut probe.0).await {
            Ok(Ok(origin)) => origin,
            _ => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                return Err(AppError::Pipeline);
            }
        },
        None => start_seconds,
    };
    let (tx, rx) = mpsc::channel::<std::result::Result<Bytes, io::Error>>(4);
    let shutdown = state.shutdown.clone();
    let max_duration = Duration::from_secs(state.config.transcode_max_seconds);
    tokio::spawn(async move {
        let _permit = permit;
        let deadline = tokio::time::sleep(max_duration);
        tokio::pin!(deadline);
        let mut buffer = vec![0u8; 64 * 1024];
        let result: io::Result<()> = async {
            loop {
                let count = tokio::select! {
                    _ = tx.closed() => return Ok(()),
                    _ = shutdown.cancelled() => return Err(io::Error::new(io::ErrorKind::Interrupted, "server shutdown")),
                    _ = &mut deadline => return Err(io::Error::new(io::ErrorKind::TimedOut, "transcode runtime exceeded")),
                    result = tokio::time::timeout(Duration::from_secs(30), stdout.read(&mut buffer)) => result.map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "ffmpeg output stalled"))??,
                };
                if count == 0 {
                    let status = tokio::time::timeout(Duration::from_secs(5), child.wait()).await.map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "ffmpeg did not exit"))??;
                    return if status.success() { Ok(()) } else { Err(io::Error::other(format!("ffmpeg exited with {status}"))) };
                }
                tokio::select! {
                    _ = shutdown.cancelled() => return Ok(()),
                    _ = &mut deadline => return Err(io::Error::new(io::ErrorKind::TimedOut, "transcode runtime exceeded")),
                    result = tokio::time::timeout(Duration::from_secs(30), tx.send(Ok(Bytes::copy_from_slice(&buffer[..count])))) => {
                        match result { Ok(Ok(())) => {}, Ok(Err(_)) => return Ok(()), Err(_) => return Err(io::Error::new(io::ErrorKind::TimedOut, "client stalled")) }
                    }
                }
            }
        }.await;
        let _ = child.kill().await;
        let _ = child.wait().await;
        if let Err(error) = result {
            tracing::warn!(%error, "ffmpeg pipeline ended");
            let _ = tokio::time::timeout(Duration::from_secs(1), tx.send(Err(error))).await;
        }
    });
    let stream = futures_util::stream::once(async { Ok::<_, io::Error>(Bytes::from(initial)) })
        .chain(ReceiverStream::new(rx));
    Response::builder()
        .header(
            "x-transcode-backend",
            if audio_only { "audio" } else { backend.name() },
        )
        .header(
            "content-type",
            match shape {
                Shape::Transport => "video/mp2t",
                Shape::AudioOnly => "audio/mp4",
                Shape::Video => "video/mp4",
            },
        )
        .header("cache-control", "no-store")
        .header("accept-ranges", "none")
        .header("x-media-start-seconds", format!("{origin:.6}"))
        .body(Body::from_stream(stream))
        .map_err(|e| AppError::Internal(e.into()))
}

/// Start FFmpeg with the first variant that really produces media.
#[allow(clippy::too_many_arguments)]
async fn launch(
    state: &AppState,
    path: &Path,
    transcode: bool,
    start_seconds: f64,
    audio_index: Option<usize>,
    shape: Shape,
    audio_filter: Option<&str>,
    max_height: Option<u32>,
    limit: Option<f64>,
) -> Result<(Child, ChildStdout, Vec<u8>, Backend)> {
    let segment = shape == Shape::Transport;
    let audio_only = shape == Shape::AudioOnly;
    let settings = crate::api::v1::settings::values(state).await?;
    let attempts = if transcode {
        let backends = super::hardware::discover(state).await;
        let wanted = settings.get("tone_mapping").is_none_or(|v| v != "false");
        let maps = if wanted && is_hdr(state, path).await {
            super::hardware::tone_maps(&super::hardware::capabilities(state).await)
        } else {
            vec![]
        };
        attempts(backends, &maps)
    } else {
        attempts(vec![Backend::Software], &[])
    };
    for attempt in attempts {
        let backend = attempt.backend;
        let mut command = Command::new(&state.config.ffmpeg);
        command
            .kill_on_drop(true)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-nostdin",
                "-protocol_whitelist",
                "file,pipe",
            ]);
        if transcode {
            command.args(backend.input_args(&state.config.vaapi_device, attempt.gpu_frames));
        }
        if start_seconds > 0.0 {
            command.args(["-ss", &format!("{start_seconds:.6}")]);
        }
        if let Some(seconds) = limit {
            command.args(["-t", &format!("{seconds:.3}")]);
        }
        command.arg("-i").arg(path);
        if audio_only {
            command.args([
                "-map".to_owned(),
                format!("0:a:{}", audio_index.unwrap_or(0)),
                "-vn".into(),
                "-sn".into(),
                "-dn".into(),
                "-map_metadata".into(),
                "-1".into(),
            ]);
            command.args(audio_encode_args(audio_filter));
        } else {
            command.args(mapping_args(audio_index));
        }
        if audio_only {
            // Codec arguments were added together with the mapping above.
        } else if transcode {
            let quality = super::hardware::Quality::resolve(&settings, max_height);
            let mut args = backend.output_args(quality, attempt.gpu_frames, attempt.tone_map);
            if backend == Backend::Software
                && let Some(n) = args.iter().position(|a| a == "-preset")
            {
                args[n + 1] = settings
                    .get("transcode_preset")
                    .cloned()
                    .unwrap_or("ultrafast".into());
            }
            if segment && let Some(n) = args.iter().position(|a| a == "-force_key_frames") {
                args[n + 1] = format!("expr:gte(t,n_forced*{})", super::hls::SEGMENT_SECONDS);
            }
            command.args(args);
            if let Some(filter) = audio_filter {
                command.args(["-af", filter, "-ac", "2"]);
            }
        } else if audio_filter.is_some() {
            // Night mode on the remux path: packets of the video are still copied.
            command.args(["-c:v", "copy"]);
            if is_hevc(state, path).await {
                command.args(["-tag:v", "hvc1"]);
            }
            command.args(audio_encode_args(audio_filter));
        } else {
            // Safari plays HEVC in MP4 only under this tag; other codecs ignore the request.
            command.args(["-c", "copy"]);
            if is_hevc(state, path).await {
                command.args(["-tag:v", "hvc1"]);
            }
        }
        if segment {
            command.args([
                "-output_ts_offset",
                &format!("{start_seconds:.6}"),
                "-muxdelay",
                "0",
                "-muxpreload",
                "0",
                "-mpegts_flags",
                "+pat_pmt_at_frames",
                "-f",
                "mpegts",
                "pipe:1",
            ]);
        } else {
            command.args([
                "-movflags",
                // Not delay_moov: with some AC-3 files FFmpeg 9 then never writes a byte.
                "+frag_keyframe+empty_moov+default_base_moof",
                "-frag_duration",
                "100000",
                "-flush_packets",
                "1",
                "-f",
                "mp4",
                "pipe:1",
            ]);
        }
        let Ok(mut child) = command.spawn() else {
            continue;
        };
        let mut stdout = child.stdout.take().ok_or(AppError::Pipeline)?;
        // Hold the initialization segment until an actual media fragment arrives.
        // FFmpeg can emit ftyp/moov and THEN fail to initialize a GPU encoder.
        let startup = tokio::select! {
            _ = state.shutdown.cancelled()=>None,
            result = tokio::time::timeout(Duration::from_secs(12), async {
                let mut initial = Vec::new(); let mut buffer = [0u8;16384];
                loop {
                    let count = stdout.read(&mut buffer).await.ok()?;
                    if count==0 || initial.len()+count>8*1024*1024 { return None }
                    initial.extend_from_slice(&buffer[..count]);
                    if (segment && initial.len()>=188*3 && initial[0]==0x47) || (!segment && has_media_fragment(&initial)) { return Some(initial) }
                }
            }) => result.ok().flatten(),
        };
        if let Some(initial) = startup {
            tracing::info!(backend = backend.name(), "stream encoder initialized");
            if transcode && backend != Backend::Software {
                *state
                    .aether
                    .working_encoder
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()) = Some(backend);
            }
            return Ok((child, stdout, initial, backend));
        }
        let _ = child.kill().await;
        let _ = child.wait().await;
        tracing::warn!(?attempt, "encoder initialization failed; trying fallback");
    }
    Err(AppError::Pipeline)
}

/// The MP4 pipe normalizes its first decode timestamp to zero. A copy seek starts
/// at a preceding keyframe; expose that actual origin so browser MSE can map the
/// bytes back to the full media timeline rather than shifting footage by a GOP.
async fn remux_origin(state: &AppState, path: &Path, seconds: f64) -> Result<f64> {
    let mut child = Command::new(&state.config.ffprobe)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .args([
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-select_streams",
            "v:0",
            "-read_intervals",
            &format!("{seconds:.6}%+#1"),
            "-show_entries",
            "packet=pts_time,dts_time:stream=has_b_frames,avg_frame_rate:format=start_time",
            "-of",
            "json",
        ])
        .arg(path)
        .spawn()
        .map_err(|_| AppError::Pipeline)?;
    let mut stdout = child.stdout.take().ok_or(AppError::Pipeline)?.take(16385);
    let result = tokio::time::timeout(Duration::from_secs(5), async {
        let mut bytes = Vec::new();
        stdout.read_to_end(&mut bytes).await?;
        anyhow::ensure!(bytes.len() <= 16384, "seek probe output too large");
        anyhow::ensure!(child.wait().await?.success(), "seek probe failed");
        let json: serde_json::Value = serde_json::from_slice(&bytes)?;
        let origin = first_decode_time(&json)
            .ok_or_else(|| anyhow::anyhow!("seek probe has no decode timestamp"))?;
        anyhow::ensure!(
            origin.is_finite() && origin <= seconds + 1.0 && origin >= -60.0,
            "invalid seek origin"
        );
        Ok::<f64, anyhow::Error>(origin)
    })
    .await;
    let _ = child.kill().await;
    let _ = child.wait().await;
    result.map_err(|_| AppError::Pipeline)?.map_err(|error| {
        tracing::warn!(%error, "remux seek origin unavailable");
        AppError::Pipeline
    })
}

/// When the first copied packet is decoded, counted from the start of the file.
/// Matroska leaves that time out after a seek; FFmpeg then takes the display time
/// minus the frames the decoder holds back, so the same is done here.
fn first_decode_time(probe: &serde_json::Value) -> Option<f64> {
    let number = |v: &serde_json::Value| v.as_str()?.parse::<f64>().ok();
    let packet = &probe["packets"][0];
    let stream = &probe["streams"][0];
    let dts = number(&packet["dts_time"]).or_else(|| {
        let (frames, seconds) = stream["avg_frame_rate"].as_str()?.split_once('/')?;
        let rate = frames.parse::<f64>().ok()? / seconds.parse::<f64>().ok()?;
        let held = stream["has_b_frames"].as_f64().unwrap_or(0.0);
        let delay = if rate.is_normal() { held / rate } else { 0.0 };
        Some(number(&packet["pts_time"])? - delay)
    })?;
    Some(dts - number(&probe["format"]["start_time"]).unwrap_or(0.0))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_missing_decode_time_is_worked_out_like_ffmpeg_does() {
        let mut probe = serde_json::json!({
            "packets": [{"pts_time": "4.963000"}],
            "streams": [{"has_b_frames": 2, "avg_frame_rate": "24000/1001"}],
            "format": {"start_time": "0.000000"}
        });
        assert!((first_decode_time(&probe).unwrap() - 4.8796).abs() < 0.001);
        probe["packets"][0]["dts_time"] = "4.900000".into();
        assert_eq!(first_decode_time(&probe), Some(4.9));
        probe["packets"] = serde_json::json!([]);
        assert_eq!(first_decode_time(&probe), None);
    }
    #[test]
    fn audio_mapping_uses_audio_ordinal_not_absolute_index() {
        assert!(
            mapping_args(Some(2))
                .windows(2)
                .any(|w| w == ["-map", "0:a:2"])
        );
        assert!(mapping_args(None).contains(&"0:a:0?".into()));
        assert!(!has_media_fragment(b"\0\0\0\x10ftypisom0000"));
        assert!(has_media_fragment(b"\0\0\0\x09mdatx"));
        let night = audio_encode_args(Some("anull"));
        assert_eq!(&night[..2], ["-af", "anull"]);
        assert!(night.windows(2).any(|w| w == ["-c:a", "aac"]));
        assert!(!audio_encode_args(None).contains(&"-af".to_owned()));
    }

    #[test]
    fn untoned_hdr_is_the_last_resort_of_each_backend() {
        let list = attempts(vec![Backend::Nvenc, Backend::Software], &["a", "b"]);
        let plain: Vec<_> = list
            .iter()
            .map(|a| (a.backend == Backend::Nvenc, a.gpu_frames, a.tone_map))
            .collect();
        assert_eq!(plain[0], (true, true, Some("a")));
        assert_eq!(plain[5], (true, false, None));
        assert_eq!(plain[6], (false, false, Some("a")));
        assert_eq!(attempts(vec![Backend::Software], &[]).len(), 1);
    }
}

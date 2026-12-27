//! AETHER: Kodiac Autopilot.
//!
//! Subtitle role classification, rule-based audio and subtitle selection with
//! per-series memory, read-only container diagnosis, artwork placeholders and
//! palettes. See `docs/AETHER.md` for the design, failure modes and what is
//! deliberately not built. Nothing here writes to the media directory.

pub mod artwork;
pub mod classify;
pub mod color;
pub mod container;
pub mod fonts;
pub mod night;
pub mod prewarm;
pub mod resolver;
pub mod subtitles;
pub mod thumbhash;
pub mod worker;

use std::sync::Arc;
use tokio::sync::Semaphore;

/// Process-wide AETHER state shared through [`crate::AppState`].
pub struct Runtime {
    /// Bounded cache of warmed file handles and the per-account prewarm budget.
    pub prewarm: prewarm::Prewarm,
    /// Admission budget for audio-only streams, separate from remux and conversion.
    ///
    /// An audio-only encode costs a few percent of one core, so it must not take a
    /// video conversion slot, but it is still a supervised FFmpeg process and bounded.
    pub aux_audio: Arc<Semaphore>,
    /// Serializes font extraction so concurrent requests do not extract the same file twice.
    pub font_lock: tokio::sync::Mutex<()>,
    /// Hardware encoder that last produced media, tried first so a broken one is not probed per seek.
    pub working_encoder: std::sync::Mutex<Option<crate::streaming::hardware::Backend>>,
}
impl Runtime {
    /// Allocate budgets relative to the configured transcode limit.
    pub fn new(max_transcodes: usize) -> Self {
        Self {
            prewarm: prewarm::Prewarm::default(),
            aux_audio: Arc::new(Semaphore::new((max_transcodes * 2).clamp(2, 16))),
            font_lock: tokio::sync::Mutex::new(()),
            working_encoder: std::sync::Mutex::default(),
        }
    }
}

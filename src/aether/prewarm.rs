//! Speculative prewarm: touch the head and tail of a file before playback is requested.
//!
//! The first and last 256 KiB hold `ftyp`/`moov` or the EBML head and, for most
//! files, the Matroska cues or a trailing `moov`. Reading them pulls those pages
//! into the OS cache and wakes a sleeping disk. A small LRU keeps the handles
//! open. Handles are never shared with responses (a shared handle shares its
//! offset); the gain is purely the warmed cache, and it is small on a warm SSD.

use std::{
    collections::{HashMap, VecDeque},
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};

/// Maximum number of warmed handles kept open.
pub const CAPACITY: usize = 8;
/// Bytes read from each end of the file.
pub const EDGE_BYTES: u64 = 256 * 1024;
/// Requests allowed per account in one window.
pub const BUDGET: u32 = 12;
/// Length of the budget window.
pub const WINDOW: Duration = Duration::from_secs(10);

/// Prewarm cache and per-account request budget.
#[derive(Default)]
pub struct Prewarm {
    handles: Mutex<VecDeque<(PathBuf, File)>>,
    budgets: Mutex<HashMap<String, (Instant, u32)>>,
}

impl Prewarm {
    /// Count one request against the account's budget; `Err` carries seconds until the window resets.
    pub fn admit(&self, account: &str) -> Result<(), u64> {
        self.admit_at(account, Instant::now())
    }
    fn admit_at(&self, account: &str, now: Instant) -> Result<(), u64> {
        let mut budgets = self.budgets.lock().unwrap_or_else(|e| e.into_inner());
        if budgets.len() > 512 {
            budgets.retain(|_, (start, _)| now.duration_since(*start) < WINDOW);
        }
        let entry = budgets.entry(account.to_owned()).or_insert((now, 0));
        if now.duration_since(entry.0) >= WINDOW {
            *entry = (now, 0);
        }
        if entry.1 >= BUDGET {
            return Err((WINDOW - now.duration_since(entry.0)).as_secs().max(1));
        }
        entry.1 += 1;
        Ok(())
    }
    /// Whether a handle for this path is currently cached.
    pub fn contains(&self, path: &Path) -> bool {
        self.handles
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .any(|(cached, _)| cached == path)
    }
    /// Number of cached handles.
    pub fn len(&self) -> usize {
        self.handles.lock().unwrap_or_else(|e| e.into_inner()).len()
    }
    /// Whether no handle is cached.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
    /// Open the file, read both edges and keep the handle. Blocking; returns whether it was already cached.
    ///
    /// The path must already be canonical and inside the media root.
    pub fn warm(&self, path: &Path) -> std::io::Result<bool> {
        {
            let mut handles = self.handles.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(position) = handles.iter().position(|(cached, _)| cached == path) {
                let entry = handles.remove(position).unwrap();
                handles.push_front(entry);
                return Ok(true);
            }
        }
        // I/O happens without the lock so a slow disk cannot block other accounts.
        let mut file = File::open(path)?;
        let length = file.metadata()?.len();
        let mut buffer = vec![0u8; 64 * 1024];
        let mut read_span = |file: &mut File, start: u64, count: u64| -> std::io::Result<()> {
            file.seek(SeekFrom::Start(start))?;
            let mut remaining = count;
            while remaining > 0 {
                let want = remaining.min(buffer.len() as u64) as usize;
                let got = file.read(&mut buffer[..want])?;
                if got == 0 {
                    break;
                }
                remaining -= got as u64;
            }
            Ok(())
        };
        read_span(&mut file, 0, EDGE_BYTES.min(length))?;
        if length > EDGE_BYTES {
            let tail = EDGE_BYTES.min(length - EDGE_BYTES);
            read_span(&mut file, length - tail, tail)?;
        }
        let mut handles = self.handles.lock().unwrap_or_else(|e| e.into_inner());
        if !handles.iter().any(|(cached, _)| cached == path) {
            handles.push_front((path.to_owned(), file));
            handles.truncate(CAPACITY);
        }
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lru_is_bounded_and_reuses_entries() {
        let dir = tempfile::tempdir().unwrap();
        let prewarm = Prewarm::default();
        let paths: Vec<PathBuf> = (0..CAPACITY + 3)
            .map(|n| {
                let path = dir.path().join(format!("{n}.bin"));
                std::fs::write(&path, vec![n as u8; if n == 0 { 700 * 1024 } else { 10 }]).unwrap();
                path
            })
            .collect();
        assert!(!prewarm.warm(&paths[0]).unwrap());
        assert!(prewarm.warm(&paths[0]).unwrap());
        for path in &paths[1..CAPACITY] {
            assert!(!prewarm.warm(path).unwrap());
        }
        assert_eq!(prewarm.len(), CAPACITY);
        // Touch the oldest so it survives the next insertions.
        assert!(prewarm.warm(&paths[0]).unwrap());
        for path in &paths[CAPACITY..] {
            prewarm.warm(path).unwrap();
        }
        assert_eq!(prewarm.len(), CAPACITY);
        assert!(prewarm.contains(&paths[0]));
        assert!(!prewarm.contains(&paths[1]));
        assert!(prewarm.warm(&dir.path().join("missing")).is_err());
        assert_eq!(prewarm.len(), CAPACITY);
    }

    #[test]
    fn budget_is_per_account_and_resets_after_the_window() {
        let prewarm = Prewarm::default();
        let start = Instant::now();
        for _ in 0..BUDGET {
            assert!(prewarm.admit_at("a", start).is_ok());
        }
        let wait = prewarm
            .admit_at("a", start + Duration::from_secs(3))
            .unwrap_err();
        assert!((1..=10).contains(&wait));
        assert!(prewarm.admit_at("b", start).is_ok());
        assert!(prewarm.admit_at("a", start + WINDOW).is_ok());
    }
}

//! In-memory projections that live exactly as long as the data they were built from.
//!
//! SQLite triggers bump the `catalog` and `history` counters in `change_versions`. A cached
//! value is served only while its counters match, also when another process wrote the change.

use crate::{api::v1::recommend::Library, error::Result};
use bytes::Bytes;
use sqlx::SqlitePool;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

/// Counters read once per request.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Versions {
    /// Titles, artwork, people and collections.
    pub catalog: i64,
    /// Playback history and per-profile lists.
    pub history: i64,
}
/// Read both change counters.
pub async fn versions(pool: &SqlitePool) -> Result<Versions> {
    let rows: Vec<(String, i64)> = sqlx::query_as("SELECT name,version FROM change_versions")
        .fetch_all(pool)
        .await?;
    let get = |name| rows.iter().find(|r| r.0 == name).map_or(0, |r| r.1);
    Ok(Versions {
        catalog: get("catalog"),
        history: get("history"),
    })
}

/// Recommendations fade with age, so an unchanged response is still rebuilt now and then.
const MAX_AGE: Duration = Duration::from_secs(1800);
const MAX_RESPONSES: usize = 64;

struct Entry {
    versions: Versions,
    created: Instant,
    body: Bytes,
}
/// Bounded caches shared by all requests.
#[derive(Default)]
pub struct Cache {
    responses: Mutex<HashMap<String, Entry>>,
    /// Abilities of the configured FFmpeg build.
    pub(crate) ffmpeg: tokio::sync::OnceCell<crate::streaming::hardware::Capabilities>,
    library: tokio::sync::Mutex<Option<(i64, Arc<Library>)>>,
}
impl Cache {
    /// Serialized response for `key`, if nothing it depends on has changed.
    pub fn response(&self, key: &str, versions: Versions) -> Option<Bytes> {
        let map = self.responses.lock().unwrap_or_else(|e| e.into_inner());
        map.get(key)
            .filter(|e| e.versions == versions && e.created.elapsed() < MAX_AGE)
            .map(|e| e.body.clone())
    }
    /// Remember a serialized response; the oldest entry makes room.
    pub fn store(&self, key: String, versions: Versions, body: Bytes) {
        let mut map = self.responses.lock().unwrap_or_else(|e| e.into_inner());
        if map.len() >= MAX_RESPONSES
            && !map.contains_key(&key)
            && let Some(oldest) = map
                .iter()
                .min_by_key(|(_, e)| e.created)
                .map(|(k, _)| k.clone())
        {
            map.remove(&oldest);
        }
        map.insert(
            key,
            Entry {
                versions,
                created: Instant::now(),
                body,
            },
        );
    }
    /// Recommendation features for the current catalog. Concurrent callers share one build.
    pub async fn library(&self, pool: &SqlitePool) -> Result<Arc<Library>> {
        let mut slot = self.library.lock().await;
        let version = versions(pool).await?.catalog;
        if let Some((built, library)) = slot.as_ref()
            && *built == version
        {
            return Ok(library.clone());
        }
        let library = Arc::new(crate::api::v1::recommend::load(pool).await?);
        *slot = Some((version, library.clone()));
        Ok(library)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_response_lives_as_long_as_its_versions() {
        let cache = Cache::default();
        let old = Versions {
            catalog: 1,
            history: 1,
        };
        cache.store("home".into(), old, Bytes::from_static(b"x"));
        assert!(cache.response("home", old).is_some());
        assert!(
            cache
                .response("home", Versions { history: 2, ..old })
                .is_none()
        );
        assert!(cache.response("other", old).is_none());
        for n in 0..200 {
            cache.store(n.to_string(), old, Bytes::new());
        }
        assert_eq!(cache.responses.lock().unwrap().len(), MAX_RESPONSES);
    }
}

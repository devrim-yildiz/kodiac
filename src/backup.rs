//! Daily copies of the catalog database, so watch history survives a broken disk or update.
use crate::{AppState, error::Result};
use std::{path::PathBuf, time::Duration};

/// Copies kept beside the database.
const KEPT: usize = 5;
const EVERY: Duration = Duration::from_secs(24 * 3600);

/// One finished copy.
#[derive(serde::Serialize)]
pub struct Backup {
    /// File name inside the backup folder.
    pub name: String,
    /// Unix seconds when it was finished.
    pub created_at: u64,
    /// Size on disk.
    pub bytes: u64,
}
/// Folder that holds the copies.
pub fn folder(state: &AppState) -> PathBuf {
    state
        .config
        .db_path
        .parent()
        .unwrap_or(std::path::Path::new("."))
        .join("backups")
}
/// Finished copies, newest first.
pub async fn list(state: &AppState) -> Vec<Backup> {
    let folder = folder(state);
    tokio::task::spawn_blocking(move || {
        let mut found: Vec<_> = std::fs::read_dir(folder)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().into_string().ok()?;
                // Files someone else put here are neither shown nor removed.
                (name.starts_with("kodiac-") && name.ends_with(".db")).then_some(())?;
                let meta = entry.metadata().ok()?;
                let created = meta.modified().ok()?;
                Some(Backup {
                    name,
                    created_at: created
                        .duration_since(std::time::UNIX_EPOCH)
                        .ok()?
                        .as_secs(),
                    bytes: meta.len(),
                })
            })
            .collect();
        found.sort_by(|a, b| b.name.cmp(&a.name));
        found
    })
    .await
    .unwrap_or_default()
}
/// Write a compact, consistent copy while the server keeps running.
///
/// # Errors
/// Returns filesystem or SQLite errors; an unfinished copy is removed.
pub async fn create(state: &AppState) -> Result<()> {
    static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _one = ONE.lock().await;
    let folder = folder(state);
    tokio::fs::create_dir_all(&folder).await?;
    let stamp: String = sqlx::query_scalar("SELECT strftime('%Y-%m-%d-%H%M%S','now','localtime')")
        .fetch_one(&state.pool)
        .await?;
    let partial = folder.join("unfinished.tmp");
    let _ = tokio::fs::remove_file(&partial).await;
    let copied = sqlx::query("VACUUM INTO ?")
        .bind(partial.to_string_lossy().into_owned())
        .execute(&state.pool)
        .await;
    if let Err(error) = copied {
        let _ = tokio::fs::remove_file(&partial).await;
        return Err(error.into());
    }
    #[cfg(unix)]
    {
        // The copy holds password hashes, like the database itself.
        use std::os::unix::fs::PermissionsExt;
        tokio::fs::set_permissions(&partial, std::fs::Permissions::from_mode(0o600)).await?;
    }
    tokio::fs::rename(&partial, folder.join(format!("kodiac-{stamp}.db"))).await?;
    for old in list(state).await.into_iter().skip(KEPT) {
        let _ = tokio::fs::remove_file(folder.join(old.name)).await;
    }
    Ok(())
}
/// Copy once a day for as long as the server runs.
pub async fn run(state: AppState) {
    loop {
        let age = list(&state).await.first().map(|b| {
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |now| now.as_secs().saturating_sub(b.created_at))
        });
        // Shortly after the start there is more urgent work than a copy.
        let wait = age.map_or(Duration::from_secs(120), |age| {
            EVERY
                .saturating_sub(Duration::from_secs(age))
                .max(Duration::from_secs(120))
        });
        tokio::select! {
            _ = state.shutdown.cancelled() => return,
            _ = tokio::time::sleep(wait) => {}
        }
        if let Err(error) = create(&state).await {
            tracing::warn!(%error, "database backup failed");
            tokio::select! {
                _ = state.shutdown.cancelled() => return,
                _ = tokio::time::sleep(Duration::from_secs(3600)) => {}
            }
        }
    }
}

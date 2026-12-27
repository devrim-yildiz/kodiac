//! Embedded Matroska font attachments, extracted into a bounded cache.
//!
//! Fonts are dumped with FFmpeg into `<metadata>/aether/fonts/<key>/` under names
//! chosen by the server; attachment file names from the container are never used
//! as paths. Limits: 16 MiB per font, 64 fonts and 64 MiB per item, 512 MiB for
//! the whole cache with oldest-first eviction. Nothing is written to the media root.

use crate::{AppState, db::MediaItem};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::io::AsyncReadExt;

/// Largest single font kept.
pub const MAX_FONT_BYTES: u64 = 16 * 1024 * 1024;
/// Largest total per item.
pub const MAX_ITEM_BYTES: u64 = 64 * 1024 * 1024;
/// Most fonts per item.
pub const MAX_ITEM_FONTS: usize = 64;
/// Largest total cache size before old items are evicted.
pub const MAX_CACHE_BYTES: u64 = 512 * 1024 * 1024;

/// One cached font.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Font {
    /// Position in the manifest; the URL segment.
    pub ordinal: usize,
    /// Display name from the attachment, sanitized; never used as a path.
    pub name: String,
    /// File name inside the item's cache directory.
    pub file: String,
    /// Size in bytes.
    pub bytes: u64,
}

fn cache_root(state: &AppState) -> PathBuf {
    state.config.metadata_path.join("aether").join("fonts")
}

async fn item_dir(state: &AppState, item: &MediaItem) -> anyhow::Result<PathBuf> {
    let stamp: String = sqlx::query_scalar("SELECT modified_ns FROM media_items WHERE id=?")
        .bind(&item.id)
        .fetch_one(&state.pool)
        .await?;
    let key = format!(
        "{:x}",
        Sha256::digest(format!("{}\n{}\n{}", item.id, stamp, item.size_bytes).as_bytes())
    );
    Ok(cache_root(state).join(&key[..32]))
}

/// Keep letters, digits and a few separators; cap the length.
pub fn display_name(raw: &str) -> String {
    let name: String = raw
        .chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.'))
        .take(80)
        .collect();
    if name.trim().is_empty() {
        "font".into()
    } else {
        name.trim().to_owned()
    }
}

/// Extension for the cached file, from a fixed allow-list.
pub fn extension(name: &str, mimetype: &str) -> &'static str {
    let lower = name.to_ascii_lowercase();
    for ext in ["otf", "ttc", "woff2", "woff", "ttf"] {
        if lower.ends_with(&format!(".{ext}")) {
            return ext;
        }
    }
    if mimetype.contains("opentype") || mimetype.contains("otf") {
        "otf"
    } else {
        "ttf"
    }
}

/// Whether an attachment stream record looks like a font.
pub fn is_font(stream: &Value) -> bool {
    let codec = stream["codec_name"].as_str().unwrap_or("");
    let mime = stream["tags"]["mimetype"]
        .as_str()
        .unwrap_or("")
        .to_ascii_lowercase();
    let name = stream["tags"]["filename"]
        .as_str()
        .unwrap_or("")
        .to_ascii_lowercase();
    stream["codec_type"] == "attachment"
        && (matches!(codec, "ttf" | "otf")
            || mime.contains("font")
            || mime.contains("truetype")
            || mime.contains("opentype")
            || [".ttf", ".otf", ".ttc", ".woff", ".woff2"]
                .iter()
                .any(|e| name.ends_with(e)))
}

async fn attachments(state: &AppState, path: &Path) -> anyhow::Result<Vec<Value>> {
    let mut child = tokio::process::Command::new(&state.config.ffprobe)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .args([
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-show_entries",
            "stream=index,codec_type,codec_name:stream_tags=filename,mimetype",
            "-of",
            "json",
        ])
        .arg(path)
        .spawn()?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| anyhow::anyhow!("missing ffprobe stdout"))?
        .take(1024 * 1024 + 1);
    let result = tokio::time::timeout(Duration::from_secs(20), async {
        let mut bytes = Vec::new();
        stdout.read_to_end(&mut bytes).await?;
        anyhow::ensure!(bytes.len() <= 1024 * 1024, "ffprobe output too large");
        anyhow::ensure!(child.wait().await?.success(), "ffprobe failed");
        Ok::<Value, anyhow::Error>(serde_json::from_slice(&bytes)?)
    })
    .await;
    let _ = child.kill().await;
    let _ = child.wait().await;
    Ok(result??["streams"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(is_font)
        .collect())
}

/// Return the cached fonts of an item, extracting them on first use.
///
/// Extraction failure yields an empty list; the caller renders with the fallback font.
pub async fn ensure(state: &AppState, item: &MediaItem) -> anyhow::Result<(PathBuf, Vec<Font>)> {
    let dir = item_dir(state, item).await?;
    let manifest = dir.join("manifest.json");
    let _guard = state.aether.font_lock.lock().await;
    if let Ok(bytes) = tokio::fs::read(&manifest).await
        && let Ok(fonts) = serde_json::from_slice::<Vec<Font>>(&bytes)
    {
        return Ok((dir, fonts));
    }
    let source = crate::streaming::safe_path(state, &item.path)
        .await
        .map_err(|_| anyhow::anyhow!("source unavailable"))?;
    let streams = attachments(state, &source).await.unwrap_or_default();
    tokio::fs::create_dir_all(&dir).await?;
    let mut fonts = Vec::new();
    if !streams.is_empty() {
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
                "-protocol_whitelist",
                "file,pipe",
            ]);
        let mut planned = Vec::new();
        for (ordinal, stream) in streams.iter().take(MAX_ITEM_FONTS).enumerate() {
            let Some(index) = stream["index"].as_u64() else {
                continue;
            };
            let raw = stream["tags"]["filename"].as_str().unwrap_or("");
            let file = format!(
                "{ordinal}.{}",
                extension(raw, stream["tags"]["mimetype"].as_str().unwrap_or(""))
            );
            command
                .arg(format!("-dump_attachment:{index}"))
                .arg(dir.join(&file));
            planned.push((ordinal, display_name(raw), file));
        }
        command.arg("-i").arg(&source);
        // FFmpeg exits non-zero here because no output file is given; the dumped files are the result.
        if let Ok(mut child) = command.spawn() {
            let finished = tokio::select! {
                _ = state.shutdown.cancelled() => false,
                status = tokio::time::timeout(Duration::from_secs(60), child.wait()) => status.is_ok(),
            };
            if !finished {
                let _ = child.kill().await;
                let _ = child.wait().await;
            }
        }
        let mut total = 0u64;
        for (_, name, file) in planned {
            let path = dir.join(&file);
            let Ok(metadata) = tokio::fs::metadata(&path).await else {
                continue;
            };
            let bytes = metadata.len();
            if bytes == 0 || bytes > MAX_FONT_BYTES || total + bytes > MAX_ITEM_BYTES {
                let _ = tokio::fs::remove_file(&path).await;
                continue;
            }
            total += bytes;
            fonts.push(Font {
                ordinal: fonts.len(),
                name,
                file,
                bytes,
            });
        }
    }
    tokio::fs::write(&manifest, serde_json::to_vec(&fonts)?).await?;
    let root = cache_root(state);
    let keep = dir.clone();
    let _ = tokio::task::spawn_blocking(move || evict(&root, &keep, MAX_CACHE_BYTES)).await;
    Ok((dir, fonts))
}

/// Remove the oldest item directories until the cache fits; `keep` is never removed.
pub fn evict(root: &Path, keep: &Path, limit: u64) -> u64 {
    let mut entries: Vec<(std::time::SystemTime, PathBuf, u64)> = Vec::new();
    let Ok(dirs) = std::fs::read_dir(root) else {
        return 0;
    };
    for dir in dirs.flatten() {
        // Do not follow symlinks out of the cache.
        let Ok(metadata) = std::fs::symlink_metadata(dir.path()) else {
            continue;
        };
        if !metadata.is_dir() {
            continue;
        }
        let mut size = 0;
        if let Ok(files) = std::fs::read_dir(dir.path()) {
            for file in files.flatten() {
                if let Ok(m) = std::fs::symlink_metadata(file.path())
                    && m.is_file()
                {
                    size += m.len();
                }
            }
        }
        entries.push((
            metadata.modified().unwrap_or(std::time::UNIX_EPOCH),
            dir.path(),
            size,
        ));
    }
    let mut total: u64 = entries.iter().map(|e| e.2).sum();
    entries.sort();
    for (_, path, size) in entries {
        if total <= limit {
            break;
        }
        if path == keep {
            continue;
        }
        if std::fs::remove_dir_all(&path).is_ok() {
            total -= size;
        }
    }
    total
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn names_never_become_paths() {
        assert_eq!(display_name("../../etc/passwd"), "....etcpasswd");
        assert_eq!(display_name("Noto Sans-Bold.ttf"), "Noto Sans-Bold.ttf");
        assert_eq!(display_name("///"), "font");
        assert_eq!(extension("X.OTF", ""), "otf");
        assert_eq!(extension("evil.sh", "application/x-truetype-font"), "ttf");
        assert_eq!(extension("../../x.exe", "font/opentype"), "otf");
        assert!(is_font(
            &json!({"codec_type":"attachment","codec_name":"ttf"})
        ));
        assert!(is_font(
            &json!({"codec_type":"attachment","codec_name":"none","tags":{"mimetype":"application/x-truetype-font"}})
        ));
        assert!(!is_font(
            &json!({"codec_type":"attachment","codec_name":"mjpeg","tags":{"filename":"cover.jpg","mimetype":"image/jpeg"}})
        ));
        assert!(!is_font(
            &json!({"codec_type":"subtitle","codec_name":"ttf"})
        ));
    }

    #[test]
    fn eviction_removes_oldest_first_and_spares_the_current_item() {
        let root = tempfile::tempdir().unwrap();
        let dir = |name: &str, bytes: usize, age: u64| {
            let path = root.path().join(name);
            std::fs::create_dir(&path).unwrap();
            std::fs::write(path.join("0.ttf"), vec![0u8; bytes]).unwrap();
            let time = std::time::SystemTime::now() - Duration::from_secs(age);
            let mut options = std::fs::OpenOptions::new();
            #[cfg(unix)]
            options.read(true);
            #[cfg(windows)]
            {
                // Directories open only with FILE_FLAG_BACKUP_SEMANTICS.
                use std::os::windows::fs::OpenOptionsExt;
                options.write(true).custom_flags(0x0200_0000);
            }
            options.open(&path).unwrap().set_modified(time).unwrap();
            path
        };
        let (old, mid, new) = (
            dir("old", 400, 300),
            dir("mid", 400, 200),
            dir("new", 400, 100),
        );
        assert_eq!(evict(root.path(), &new, 2000), 1200);
        assert_eq!(evict(root.path(), &old, 900), 800);
        assert!(old.exists() && !mid.exists() && new.exists());
        assert_eq!(evict(root.path(), &new, 0), 400);
        assert!(!old.exists() && new.exists());
        assert_eq!(evict(&root.path().join("absent"), &new, 0), 0);
    }
}

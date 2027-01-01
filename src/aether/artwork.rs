//! Artwork placeholders and palettes: decode with FFmpeg, hash, store, attach to responses.
//!
//! FFmpeg is already a runtime dependency and decodes every artwork format the
//! server stores, so no image crate is added. Decoding yields at most a 32 by 32
//! RGB frame through a bounded pipe.

use super::{color, thumbhash};
use crate::AppState;
use serde_json::{Value, json};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::io::AsyncReadExt;

/// Parse a binary PPM (`P6`) image with 8-bit samples.
pub fn parse_ppm(bytes: &[u8]) -> Option<(usize, usize, &[u8])> {
    let mut position = 0;
    let mut token = || {
        while bytes.get(position)?.is_ascii_whitespace() {
            position += 1;
        }
        let start = position;
        while !bytes.get(position)?.is_ascii_whitespace() {
            position += 1;
        }
        std::str::from_utf8(&bytes[start..position]).ok()
    };
    if token()? != "P6" {
        return None;
    }
    let width: usize = token()?.parse().ok()?;
    let height: usize = token()?.parse().ok()?;
    if token()? != "255" || width == 0 || height == 0 || width > 100 || height > 100 {
        return None;
    }
    let data = bytes.get(position + 1..position + 1 + width * height * 3)?;
    Some((width, height, data))
}

/// Compute `(thumbhash hex, palette JSON)` for decoded RGB pixels.
pub fn analyse(width: usize, height: usize, rgb: &[u8]) -> Option<(String, Value)> {
    let hash = thumbhash::encode(width, height, rgb)?;
    let palette = color::palette(rgb);
    Some((
        thumbhash::to_hex(&hash),
        serde_json::to_value(palette).ok()?,
    ))
}

/// Decode an artwork file to a small RGB frame. The path must already be contained.
pub async fn decode(state: &AppState, path: &Path) -> anyhow::Result<Vec<u8>> {
    let mut child = tokio::process::Command::new(&state.config.ffmpeg)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .args([
            "-v",
            "error",
            "-nostdin",
            "-threads",
            "1",
            "-protocol_whitelist",
            "file,pipe",
            "-i",
        ])
        .arg(path)
        .args([
            "-frames:v",
            "1",
            "-vf",
            "scale=32:32:force_original_aspect_ratio=decrease:flags=area",
            "-pix_fmt",
            "rgb24",
            "-f",
            "image2pipe",
            "-c:v",
            "ppm",
            "pipe:1",
        ])
        .spawn()?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| anyhow::anyhow!("missing ffmpeg stdout"))?
        .take(64 * 1024);
    let result = tokio::time::timeout(Duration::from_secs(20), async {
        let mut bytes = Vec::new();
        stdout.read_to_end(&mut bytes).await?;
        anyhow::ensure!(child.wait().await?.success(), "artwork decode failed");
        Ok::<_, anyhow::Error>(bytes)
    })
    .await;
    let _ = child.kill().await;
    let _ = child.wait().await;
    result?
}

async fn stamp(path: &Path) -> Option<String> {
    let metadata = tokio::fs::metadata(path).await.ok()?;
    let modified = metadata
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_nanos();
    Some(format!("{}:{modified}", metadata.len()))
}

/// Analyse one artwork path and store the outcome, including failures so they are not retried in a loop.
pub async fn process(state: &AppState, original: &str) -> anyhow::Result<()> {
    let outcome = async {
        let path = tokio::fs::canonicalize(original).await?;
        let cache = tokio::fs::canonicalize(&state.config.metadata_path)
            .await
            .ok();
        anyhow::ensure!(
            path.starts_with(&state.config.media_path)
                || cache.is_some_and(|root| path.starts_with(root)),
            "artwork outside allowed roots"
        );
        let stamp = stamp(&path)
            .await
            .ok_or_else(|| anyhow::anyhow!("artwork unreadable"))?;
        let bytes = decode(state, &path).await?;
        let (width, height, rgb) =
            parse_ppm(&bytes).ok_or_else(|| anyhow::anyhow!("unexpected decoder output"))?;
        let (hash, palette) =
            analyse(width, height, rgb).ok_or_else(|| anyhow::anyhow!("hash failed"))?;
        Ok::<_, anyhow::Error>((stamp, hash, palette))
    }
    .await;
    match outcome {
        Ok((stamp, hash, palette)) => {
            sqlx::query("INSERT INTO artwork_palettes(path,source_stamp,status,thumbhash,palette_json) VALUES(?,?,'ready',?,?) ON CONFLICT(path) DO UPDATE SET source_stamp=excluded.source_stamp,status='ready',thumbhash=excluded.thumbhash,palette_json=excluded.palette_json,checked_at=unixepoch()")
                .bind(original).bind(stamp).bind(hash).bind(palette.to_string()).execute(&state.pool).await?;
        }
        Err(error) => {
            tracing::debug!(%error, "artwork palette unavailable");
            let stamp = stamp(Path::new(original)).await.unwrap_or_default();
            sqlx::query("INSERT INTO artwork_palettes(path,source_stamp,status) VALUES(?,?,'failed') ON CONFLICT(path) DO UPDATE SET source_stamp=excluded.source_stamp,status='failed',thumbhash=NULL,palette_json=NULL,checked_at=unixepoch()")
                .bind(original).bind(stamp).execute(&state.pool).await?;
        }
    }
    Ok(())
}

/// Artwork paths referenced by the catalog that have no palette row yet.
pub async fn pending(state: &AppState, limit: i64) -> anyhow::Result<Vec<String>> {
    Ok(sqlx::query_scalar(
        "SELECT p FROM (
            SELECT poster_path AS p FROM media_items WHERE available=1 AND poster_path IS NOT NULL
            UNION SELECT backdrop_path FROM media_items WHERE available=1 AND backdrop_path IS NOT NULL
            UNION SELECT poster_path FROM shows WHERE poster_path IS NOT NULL
            UNION SELECT backdrop_path FROM shows WHERE backdrop_path IS NOT NULL
            UNION SELECT still_path FROM episodes WHERE still_path IS NOT NULL
        ) WHERE p NOT IN (SELECT path FROM artwork_palettes) LIMIT ?",
    )
    .bind(limit)
    .fetch_all(&state.pool)
    .await?)
}

/// Re-check the least recently verified palette; a changed file is analysed again.
pub async fn refresh_oldest(state: &AppState) -> anyhow::Result<()> {
    let row: Option<(String, String)> = sqlx::query_as(
        "SELECT path,source_stamp FROM artwork_palettes WHERE checked_at<unixepoch()-3600 ORDER BY checked_at LIMIT 1",
    )
    .fetch_optional(&state.pool)
    .await?;
    if let Some((path, old)) = row {
        if stamp(Path::new(&path)).await.unwrap_or_default() == old {
            sqlx::query("UPDATE artwork_palettes SET checked_at=unixepoch() WHERE path=?")
                .bind(path)
                .execute(&state.pool)
                .await?;
        } else {
            process(state, &path).await?;
        }
    }
    Ok(())
}

/// Item id, then hash and palette JSON for poster and backdrop.
type PaletteRow = (
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

/// Add `artwork.poster` and `artwork.backdrop` (ThumbHash plus palette) to catalog
/// objects that carry an `id`. Items without analysed artwork are left unchanged.
///
/// The poster path mirrors [`crate::streaming::poster`]: an episode still replaces
/// a poster that does not live in the media root.
pub async fn attach(state: &AppState, items: &mut [Value]) -> crate::error::Result<()> {
    let ids: Vec<&str> = items.iter().filter_map(|i| i["id"].as_str()).collect();
    if ids.is_empty() {
        return Ok(());
    }
    let root = state.config.media_path.to_string_lossy().into_owned();
    let rows: Vec<PaletteRow> = sqlx::query_as(
        "SELECT j.value,pp.thumbhash,pp.palette_json,bp.thumbhash,bp.palette_json
         FROM json_each(?1) j
         LEFT JOIN media_items i ON i.id=j.value
         LEFT JOIN episodes e ON e.id=i.id
         LEFT JOIN shows s ON s.id=j.value AND i.id IS NULL
         LEFT JOIN artwork_palettes pp ON pp.status='ready' AND pp.path=CASE
             WHEN i.id IS NULL THEN s.poster_path
             WHEN i.poster_path IS NOT NULL AND substr(i.poster_path,1,length(?2))=?2 THEN i.poster_path
             ELSE COALESCE(e.still_path,i.poster_path) END
         LEFT JOIN artwork_palettes bp ON bp.status='ready' AND bp.path=COALESCE(i.backdrop_path,s.backdrop_path)
         WHERE pp.path IS NOT NULL OR bp.path IS NOT NULL",
    )
    .bind(serde_json::to_string(&ids).map_err(|e| crate::error::AppError::Internal(e.into()))?)
    .bind(root)
    .fetch_all(&state.pool)
    .await?;
    if rows.is_empty() {
        return Ok(());
    }
    let entry = |hash: &Option<String>, palette: &Option<String>| {
        let hash = hash.as_ref()?;
        let palette: Value = serde_json::from_str(palette.as_ref()?).ok()?;
        Some(json!({"hash":hash,"palette":palette}))
    };
    for item in items.iter_mut() {
        let Some(row) = item["id"]
            .as_str()
            .and_then(|id| rows.iter().find(|r| r.0 == id))
        else {
            continue;
        };
        let (poster, backdrop) = (entry(&row.1, &row.2), entry(&row.3, &row.4));
        if poster.is_some() || backdrop.is_some() {
            item["artwork"] = json!({"poster":poster,"backdrop":backdrop});
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ppm_parsing_is_strict_and_bounded() {
        let mut image = b"P6\n2 1\n255\n".to_vec();
        image.extend_from_slice(&[255, 0, 0, 0, 0, 255]);
        let (w, h, data) = parse_ppm(&image).unwrap();
        assert_eq!((w, h, data.len()), (2, 1, 6));
        let (hash, palette) = analyse(w, h, data).unwrap();
        assert!(hash.len() >= 10);
        assert!(palette["text_contrast"].as_f64().unwrap() >= 7.0);
        assert!(parse_ppm(b"P6\n2 1\n255\n\0\0").is_none());
        assert!(parse_ppm(b"P5\n2 1\n255\n\0\0").is_none());
        assert!(parse_ppm(b"P6\n500 500\n255\n").is_none());
        assert!(parse_ppm(b"P6").is_none());
        assert!(parse_ppm(b"").is_none());
    }
}

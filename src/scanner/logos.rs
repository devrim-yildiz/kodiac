//! Title lettering, portraits and the next air date from TMDB, fetched when nothing else waits.
use super::metadata;
use crate::AppState;
use serde_json::Value;
use sha2::{Digest, Sha256};

/// Portraits kept per title; the page shows no more.
const FACES: usize = 14;

/// Lettering in the wanted language, then English, then without words.
fn choose<'a>(images: &'a Value, language: &str) -> Option<&'a str> {
    let logos = images["logos"].as_array()?;
    [Some(language), Some("en"), None]
        .into_iter()
        .find_map(|wanted| {
            logos
                .iter()
                .filter(|l| l["iso_639_1"].as_str() == wanted)
                .filter_map(|l| l["file_path"].as_str())
                .find(|p| p.ends_with(".png"))
        })
}
/// Look up one title. Returns false when every title has been looked up.
pub async fn run_once(state: &AppState) -> anyhow::Result<bool> {
    let effective = crate::api::v1::settings::effective(state).await?;
    let state = &effective;
    if state.config.tmdb_token.as_deref().is_none_or(str::is_empty) {
        return Ok(false);
    }
    let next: Option<(String, String, i64)> = sqlx::query_as("SELECT id,kind,tmdb_id FROM (SELECT id,'movie' AS kind,tmdb_id FROM movies UNION ALL SELECT id,'tv',tmdb_id FROM shows) t WHERE tmdb_id>0 AND NOT EXISTS(SELECT 1 FROM title_logos WHERE title_id=t.id AND (logo_path IS NOT NULL OR checked_at>unixepoch()-2592000)) LIMIT 1")
        .fetch_optional(&state.pool)
        .await?;
    let Some((id, kind, tmdb)) = next else {
        return next_episode(state).await;
    };
    let (mut logo, mut faces) = (None, Vec::new());
    // A title without an answer is asked again next month, not in a loop.
    if let Err(error) = look_up(state, &kind, tmdb, &mut logo, &mut faces).await {
        tracing::warn!(%error, "title lettering skipped");
    }
    let mut tx = state.pool.begin_with("BEGIN IMMEDIATE").await?;
    sqlx::query("INSERT INTO title_logos(title_id,logo_path) VALUES(?,?) ON CONFLICT(title_id) DO UPDATE SET logo_path=excluded.logo_path,checked_at=unixepoch()")
        .bind(&id)
        .bind(logo)
        .execute(&mut *tx)
        .await?;
    for (name, path, tmdb) in faces {
        sqlx::query("UPDATE people SET photo_path=COALESCE(photo_path,?),tmdb_id=COALESCE(tmdb_id,?) WHERE name=?")
            .bind(path)
            .bind(tmdb)
            .bind(name)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(true)
}
/// Ask when a series goes on: every three days, and the day after an episode was shown.
async fn next_episode(state: &AppState) -> anyhow::Result<bool> {
    let next: Option<(String, i64)> = sqlx::query_as("SELECT s.id,s.tmdb_id FROM shows s LEFT JOIN show_airing a ON a.show_id=s.id WHERE s.tmdb_id>0 AND (a.show_id IS NULL OR a.checked_at<unixepoch()-259200 OR (a.air_date<date('now') AND a.checked_at<unixepoch()-43200)) LIMIT 1")
        .fetch_optional(&state.pool)
        .await?;
    let Some((id, tmdb)) = next else {
        return Ok(false);
    };
    let show = match metadata::get_within(state, &format!("tv/{tmdb}"), &[], 43_200).await {
        Ok(show) => show,
        Err(error) => {
            tracing::warn!(%error, "next episode skipped");
            Value::Null
        }
    };
    let next = &show["next_episode_to_air"];
    sqlx::query("INSERT INTO show_airing(show_id,air_date,season,episode,name) VALUES(?,?,?,?,?) ON CONFLICT(show_id) DO UPDATE SET air_date=excluded.air_date,season=excluded.season,episode=excluded.episode,name=excluded.name,checked_at=unixepoch()")
        .bind(&id)
        .bind(next["air_date"].as_str().filter(|d| d.len() == 10))
        .bind(next["season_number"].as_i64())
        .bind(next["episode_number"].as_i64())
        .bind(next["name"].as_str())
        .execute(&state.pool)
        .await?;
    Ok(true)
}
async fn look_up(
    state: &AppState,
    kind: &str,
    tmdb: i64,
    logo: &mut Option<String>,
    faces: &mut Vec<(String, String, Option<i64>)>,
) -> anyhow::Result<()> {
    let language = state.config.tmdb_language.get(..2).unwrap_or("en");
    let images = metadata::get(
        state,
        &format!("{kind}/{tmdb}/images"),
        &[("include_image_language", format!("{language},en,null"))],
    )
    .await?;
    if let Some(name) = choose(&images, language) {
        *logo = Some(picture(state, "w500", name).await?);
    }
    let credits = metadata::get(state, &format!("{kind}/{tmdb}/credits"), &[]).await?;
    for person in credits["cast"].as_array().into_iter().flatten().take(FACES) {
        if let (Some(name), Some(file)) = (person["name"].as_str(), person["profile_path"].as_str())
        {
            faces.push((
                name.to_owned(),
                picture(state, "w185", file).await?,
                person["id"].as_i64(),
            ));
        }
    }
    Ok(())
}
/// Keep one small picture in the metadata folder.
async fn picture(state: &AppState, size: &str, name: &str) -> anyhow::Result<String> {
    let kind = name.rsplit('.').next().unwrap_or("");
    let magic: &[u8] = match kind {
        "png" => &[0x89, b'P', b'N', b'G'],
        "jpg" => &[0xff, 0xd8, 0xff],
        _ => anyhow::bail!("unexpected TMDB picture type"),
    };
    anyhow::ensure!(
        name.starts_with('/') && !name[1..].contains('/') && !name.contains(".."),
        "invalid TMDB image path"
    );
    let folder = state.config.metadata_path.join("logos");
    tokio::fs::create_dir_all(&folder).await?;
    let file = folder.join(format!("{:x}.{kind}", Sha256::digest(name.as_bytes())));
    if !tokio::fs::try_exists(&file).await? {
        let base = state.tmdb.image_base.trim_end_matches("w780");
        let request = state.tmdb.client.get(format!("{base}{size}{name}"));
        let data = metadata::bounded(state.tmdb.send(request).await?, 4 * 1024 * 1024).await?;
        anyhow::ensure!(data.starts_with(magic), "invalid TMDB picture");
        let partial = file.with_extension("part");
        tokio::fs::write(&partial, data).await?;
        tokio::fs::rename(&partial, &file).await?;
    }
    Ok(file.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lettering_prefers_the_language_then_english_and_skips_vectors() {
        let logo =
            |lang: Option<&str>, path: &str| serde_json::json!({"iso_639_1":lang,"file_path":path});
        let all = serde_json::json!({"logos":[logo(None,"/none.png"),logo(Some("en"),"/en.svg"),logo(Some("en"),"/en.png"),logo(Some("de"),"/de.png")]});
        assert_eq!(choose(&all, "de"), Some("/de.png"));
        assert_eq!(choose(&all, "fr"), Some("/en.png"));
        assert_eq!(choose(&serde_json::json!({}), "de"), None);
    }
}

//! Server-side audio and subtitle selection from layered per-profile rules.
//!
//! Precedence per field: series rule, genre rules, global rule, legacy account
//! preference, built-in default. [`resolve`] is pure; the `load_*` helpers read
//! SQLite. Audio ordinals (position among audio streams) and absolute ffprobe
//! stream indices are kept distinct, as everywhere else in the server.

use super::classify::{self, DecidedBy, Role, TrackMeta, normalize_language};
use crate::{
    db::MediaItem,
    error::{AppError, Result},
};
use serde::Serialize;
use serde_json::Value;
use sqlx::SqlitePool;

/// Subtitle behaviour of a rule.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SubtitleMode {
    /// Full subtitles for foreign audio, signs/forced only for audio in the wanted language.
    AutoSmart,
    /// Always show a full track when one exists.
    AlwaysFull,
    /// Only signs/songs or forced tracks.
    SignsOnly,
    /// Never select subtitles automatically.
    Off,
}
impl SubtitleMode {
    /// Stable database and API spelling.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::AutoSmart => "auto_smart",
            Self::AlwaysFull => "always_full",
            Self::SignsOnly => "signs_only",
            Self::Off => "off",
        }
    }
    /// Parse the stored spelling.
    pub fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "auto_smart" => Self::AutoSmart,
            "always_full" => Self::AlwaysFull,
            "signs_only" => Self::SignsOnly,
            "off" => Self::Off,
            _ => return None,
        })
    }
}

/// Where an effective setting came from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Scope {
    /// Rule for this series.
    Series,
    /// Rule for one of the item's genres.
    Genre,
    /// Profile-wide rule.
    Global,
    /// Legacy account preference from migration 0008.
    Account,
    /// Built-in default.
    Default,
}

/// One rule layer; `None` inherits.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Rule {
    /// Wanted audio language.
    pub audio_language: Option<String>,
    /// Subtitle behaviour.
    pub subtitle_mode: Option<SubtitleMode>,
    /// Wanted subtitle language; defaults to the audio language.
    pub subtitle_language: Option<String>,
    /// Night mode default.
    pub night_mode: Option<bool>,
    /// Whether the rule was learned from a manual change in the player.
    pub learned: bool,
}

/// An audio stream as the resolver sees it.
#[derive(Clone, Debug, Serialize)]
pub struct AudioTrack {
    /// Zero-based position among audio streams.
    pub ordinal: usize,
    /// Absolute ffprobe stream index.
    pub index: u64,
    /// Normalized language.
    pub language: String,
    /// Container default disposition.
    pub default: bool,
    /// Channel count when probed.
    pub channels: Option<u64>,
    /// Codec name.
    pub codec: String,
    /// Track title.
    pub title: String,
}

/// A subtitle stream with its classified role.
#[derive(Clone, Debug, Serialize)]
pub struct SubtitleTrack {
    /// Absolute ffprobe stream index.
    pub index: u64,
    /// Normalized language.
    pub language: String,
    /// Track title.
    pub title: String,
    /// Codec name.
    pub codec: String,
    /// Whether the browser can render it.
    pub text: bool,
    /// Classified role.
    pub role: Role,
    /// Evidence for the role.
    pub decided_by: DecidedBy,
    /// Cues per minute when analysed.
    pub lines_per_minute: Option<f64>,
    /// Parsed cue count when analysed.
    pub cue_count: Option<i64>,
}

/// Effective settings after merging all layers.
#[derive(Clone, Debug, Serialize)]
pub struct Effective {
    /// Wanted audio language.
    pub audio_language: String,
    /// Layer that supplied the audio language.
    pub audio_scope: Scope,
    /// Whether that layer was learned from a manual change.
    pub audio_learned: bool,
    /// Subtitle behaviour.
    pub subtitle_mode: SubtitleMode,
    /// Layer that supplied the subtitle behaviour.
    pub subtitle_scope: Scope,
    /// Whether that layer was learned from a manual change.
    pub subtitle_learned: bool,
    /// Wanted subtitle language.
    pub subtitle_language: String,
    /// Night mode default.
    pub night_mode: bool,
}

/// The selection for one item and profile.
#[derive(Clone, Debug, Serialize)]
pub struct Decision {
    /// Selected audio ordinal, absent when the item has no audio stream.
    pub audio_ordinal: Option<usize>,
    /// Whether the selected audio is the track a plain direct play would use.
    pub audio_is_container_default: bool,
    /// Language of the selected audio.
    pub audio_language: Option<String>,
    /// Selected subtitle stream index, absent for none.
    pub subtitle_index: Option<u64>,
    /// Role of the selected subtitle.
    pub subtitle_role: Option<Role>,
    /// Night mode default.
    pub night_mode: bool,
    /// Short status line for audio, for example `Original audio · Remembered for this series`.
    pub audio_status: String,
    /// Short status line for subtitles, for example `Auto · Signs & Songs`.
    pub subtitle_status: String,
    /// Merged settings and their sources.
    pub effective: Effective,
}

/// Merge layers in precedence order; the first `Some` per field wins.
pub fn merge(layers: &[(Scope, Rule)], default_language: &str) -> Effective {
    let pick_audio = layers.iter().find_map(|(scope, rule)| {
        rule.audio_language
            .clone()
            .map(|v| (v, *scope, rule.learned))
    });
    let pick_mode = layers
        .iter()
        .find_map(|(scope, rule)| rule.subtitle_mode.map(|v| (v, *scope, rule.learned)));
    let (audio_language, audio_scope, audio_learned) =
        pick_audio.unwrap_or((default_language.to_owned(), Scope::Default, false));
    let (subtitle_mode, subtitle_scope, subtitle_learned) =
        pick_mode.unwrap_or((SubtitleMode::AutoSmart, Scope::Default, false));
    // The subtitle language follows the viewer's own language, not a per-series audio choice:
    // watching one series in Japanese must not turn the wanted subtitle language to Japanese.
    let subtitle_language = layers
        .iter()
        .find_map(|(_, rule)| rule.subtitle_language.clone())
        .or_else(|| {
            layers
                .iter()
                .filter(|(scope, _)| matches!(scope, Scope::Global | Scope::Account))
                .find_map(|(_, rule)| rule.audio_language.clone())
        })
        .unwrap_or_else(|| default_language.to_owned());
    Effective {
        audio_language: normalize_language(&audio_language),
        audio_scope,
        audio_learned,
        subtitle_mode,
        subtitle_scope,
        subtitle_learned,
        subtitle_language: normalize_language(&subtitle_language),
        night_mode: layers
            .iter()
            .find_map(|(_, rule)| rule.night_mode)
            .unwrap_or(false),
    }
}

fn role_label(role: Role) -> &'static str {
    match role {
        Role::Full => "Full subtitles",
        Role::SignsSongs => "Signs & Songs",
        Role::Forced => "Forced only",
        Role::Sdh => "SDH",
        Role::Commentary => "Commentary",
    }
}

/// English display name for the languages the settings offer; other codes are shown as-is.
pub fn language_label(code: &str) -> String {
    match code {
        "deu" => "German",
        "eng" => "English",
        "jpn" => "Japanese",
        "fra" => "French",
        "spa" => "Spanish",
        "ita" => "Italian",
        "und" => "Unknown language",
        other => return other.to_uppercase(),
    }
    .to_owned()
}

/// Choose audio and subtitles. Pure and deterministic.
pub fn resolve(
    effective: Effective,
    audio: &[AudioTrack],
    subtitles: &[SubtitleTrack],
) -> Decision {
    let container_default = audio.iter().position(|t| t.default).unwrap_or(0);
    let selected = audio
        .iter()
        .position(|t| t.language == effective.audio_language)
        .or((!audio.is_empty()).then_some(container_default));
    let audio_language = selected.map(|n| audio[n].language.clone());
    // Unknown audio language is treated as the viewer's language: never force full subtitles on a guess.
    let foreign = audio_language
        .as_deref()
        .is_some_and(|l| l != "und" && l != effective.subtitle_language);
    let wanted = |roles: &[Role]| {
        roles.iter().find_map(|role| {
            subtitles
                .iter()
                .find(|t| t.text && t.role == *role && t.language == effective.subtitle_language)
        })
    };
    let partial = || wanted(&[Role::SignsSongs, Role::Forced]);
    let full = || wanted(&[Role::Full, Role::Sdh]);
    let subtitle = match effective.subtitle_mode {
        SubtitleMode::Off => None,
        SubtitleMode::SignsOnly => partial(),
        // "Always" means always: without a track in the wanted language, any full track will do.
        SubtitleMode::AlwaysFull => full().or_else(|| {
            [Role::Full, Role::Sdh]
                .iter()
                .find_map(|role| subtitles.iter().find(|t| t.text && t.role == *role))
        }),
        SubtitleMode::AutoSmart => {
            if foreign {
                full()
            } else {
                partial()
            }
        }
    };
    let remembered = |scope: Scope, learned: bool| match (scope, learned) {
        (Scope::Series, true) => " · Remembered for this series",
        (Scope::Series, false) => " · Series rule",
        (Scope::Genre, _) => " · Genre rule",
        _ => "",
    };
    let audio_status = match (&audio_language, selected) {
        (Some(language), Some(_)) => format!(
            "{}{}",
            if foreign {
                format!("Original audio · {}", language_label(language))
            } else {
                language_label(language)
            },
            remembered(effective.audio_scope, effective.audio_learned)
        ),
        _ => "No audio".to_owned(),
    };
    let mode_label = match effective.subtitle_mode {
        SubtitleMode::AutoSmart => "Auto",
        SubtitleMode::AlwaysFull => "Always on",
        SubtitleMode::SignsOnly => "Signs only",
        SubtitleMode::Off => "Off",
    };
    let subtitle_status = match (effective.subtitle_mode, subtitle) {
        (SubtitleMode::Off, _) => format!(
            "Off{}",
            remembered(effective.subtitle_scope, effective.subtitle_learned)
        ),
        (_, Some(track)) => format!(
            "{mode_label} · {}{}",
            role_label(track.role),
            remembered(effective.subtitle_scope, effective.subtitle_learned)
        ),
        (_, None) => format!(
            "{mode_label} · None needed{}",
            remembered(effective.subtitle_scope, effective.subtitle_learned)
        ),
    };
    Decision {
        audio_ordinal: selected,
        audio_is_container_default: selected.is_none_or(|n| n == container_default),
        audio_language,
        subtitle_index: subtitle.map(|t| t.index),
        subtitle_role: subtitle.map(|t| t.role),
        night_mode: effective.night_mode,
        audio_status,
        subtitle_status,
        effective,
    }
}

/// Read audio tracks from the stored probe.
pub fn audio_tracks(item: &MediaItem) -> Vec<AudioTrack> {
    let streams: Vec<Value> = serde_json::from_str(&item.streams_json).unwrap_or_default();
    streams
        .iter()
        .filter(|s| s["codec_type"] == "audio")
        .enumerate()
        .map(|(ordinal, s)| AudioTrack {
            ordinal,
            index: s["index"].as_u64().unwrap_or(0),
            language: normalize_language(s["tags"]["language"].as_str().unwrap_or("")),
            default: s["disposition"]["default"].as_i64() == Some(1),
            channels: s["channels"].as_u64(),
            codec: s["codec_name"].as_str().unwrap_or("").to_owned(),
            title: s["tags"]["title"].as_str().unwrap_or("").to_owned(),
        })
        .collect()
}

/// Read subtitle tracks and their stored roles; unanalysed tracks are classified from metadata.
pub async fn subtitle_tracks(pool: &SqlitePool, item: &MediaItem) -> Result<Vec<SubtitleTrack>> {
    let streams: Vec<Value> = serde_json::from_str(&item.streams_json).unwrap_or_default();
    let stored: Vec<(i64, String, String, f64, i64)> = sqlx::query_as(
        "SELECT stream_index,role,decided_by,lines_per_minute,cue_count FROM subtitle_track_roles WHERE media_item_id=?",
    )
    .bind(&item.id)
    .fetch_all(pool)
    .await?;
    Ok(streams
        .iter()
        .filter(|s| s["codec_type"] == "subtitle")
        .map(|s| {
            let index = s["index"].as_u64().unwrap_or(0);
            let meta = track_meta(s);
            let codec = s["codec_name"].as_str().unwrap_or("").to_owned();
            let row = stored.iter().find(|r| r.0 as u64 == index);
            let fallback = classify::classify(&meta, None, 0);
            SubtitleTrack {
                index,
                text: crate::streaming::subtitles::is_text(&codec)
                    || crate::streaming::subtitles::is_drawable(&codec),
                codec,
                role: row.map_or(fallback.role, |r| Role::parse(&r.1)),
                decided_by: row.map_or(fallback.decided_by, |r| match r.2.as_str() {
                    "metadata" => DecidedBy::Metadata,
                    "content" => DecidedBy::Content,
                    _ => DecidedBy::Default,
                }),
                lines_per_minute: row.map(|r| r.3),
                cue_count: row.map(|r| r.4),
                language: meta.language,
                title: meta.title,
            }
        })
        .collect())
}

/// Extract classifier metadata from one ffprobe stream record.
pub fn track_meta(stream: &Value) -> TrackMeta {
    TrackMeta {
        language: normalize_language(stream["tags"]["language"].as_str().unwrap_or("")),
        title: stream["tags"]["title"].as_str().unwrap_or("").to_owned(),
        forced: stream["disposition"]["forced"].as_i64() == Some(1),
    }
}

/// Series identity and genre keys used to look up rules for an item.
#[derive(Clone, Debug, Default)]
pub struct ItemContext {
    /// Owning show for episodes.
    pub show_id: Option<String>,
    /// Genre rule keys in precedence order: `anime`, then TMDB genre ids.
    pub genres: Vec<String>,
}

/// Load the show and genre keys of an item.
pub async fn item_context(pool: &SqlitePool, item: &MediaItem) -> Result<ItemContext> {
    let show: Option<(String, String)> = sqlx::query_as(
        "SELECT s.id,s.genres_json FROM episodes e JOIN seasons se ON se.id=e.season_id JOIN shows s ON s.id=se.show_id WHERE e.id=?",
    )
    .bind(&item.id)
    .fetch_optional(pool)
    .await?;
    let genres_json = match &show {
        Some((_, genres)) => Some(genres.clone()),
        None => {
            sqlx::query_scalar::<_, String>("SELECT genres_json FROM movies WHERE id=?")
                .bind(&item.id)
                .fetch_optional(pool)
                .await?
        }
    };
    let mut genres = Vec::new();
    if item.is_anime {
        genres.push("anime".to_owned());
    }
    if let Some(list) = genres_json.and_then(|g| serde_json::from_str::<Vec<Value>>(&g).ok()) {
        genres.extend(
            list.iter()
                .filter_map(|g| g["id"].as_i64())
                .take(16)
                .map(|id| id.to_string()),
        );
    }
    Ok(ItemContext {
        show_id: show.map(|s| s.0),
        genres,
    })
}

type RuleRow = (
    String,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<bool>,
    String,
);

fn rule(row: &RuleRow) -> Rule {
    Rule {
        audio_language: row.2.clone(),
        subtitle_mode: row.3.as_deref().and_then(SubtitleMode::parse),
        subtitle_language: row.4.clone(),
        night_mode: row.5,
        learned: row.6 == "learned",
    }
}

/// Load the rule layers that apply to an item for one profile, in precedence order.
///
/// The caller must already have verified that the profile belongs to the session.
pub async fn layers(
    pool: &SqlitePool,
    profile_id: &str,
    user_id: &str,
    context: &ItemContext,
) -> Result<Vec<(Scope, Rule)>> {
    let rows: Vec<RuleRow> = sqlx::query_as(
        "SELECT scope,scope_key,audio_language,subtitle_mode,subtitle_language,night_mode,origin FROM playback_rules WHERE profile_id=?",
    )
    .bind(profile_id)
    .fetch_all(pool)
    .await?;
    let mut layers = Vec::new();
    if let Some(show) = &context.show_id
        && let Some(row) = rows.iter().find(|r| r.0 == "series" && &r.1 == show)
    {
        layers.push((Scope::Series, rule(row)));
    }
    for genre in &context.genres {
        if let Some(row) = rows.iter().find(|r| r.0 == "genre" && &r.1 == genre) {
            layers.push((Scope::Genre, rule(row)));
        }
    }
    if let Some(row) = rows.iter().find(|r| r.0 == "global") {
        layers.push((Scope::Global, rule(row)));
    }
    // Legacy account preferences apply only when the account actually saved them.
    let legacy: Option<String> =
        sqlx::query_scalar("SELECT values_json FROM user_preferences WHERE user_id=?")
            .bind(user_id)
            .fetch_optional(pool)
            .await?;
    if let Some(value) = legacy.and_then(|v| serde_json::from_str::<Value>(&v).ok()) {
        layers.push((
            Scope::Account,
            Rule {
                audio_language: value["audio_language_preference"]
                    .as_str()
                    .map(str::to_owned),
                subtitle_mode: match value["subtitle_mode"].as_str() {
                    Some("off") => Some(SubtitleMode::Off),
                    Some("forced") => Some(SubtitleMode::SignsOnly),
                    Some("always") => Some(SubtitleMode::AlwaysFull),
                    _ => None,
                },
                ..Rule::default()
            },
        ));
    }
    Ok(layers)
}

/// Server default language used when no layer names one.
pub async fn default_language(pool: &SqlitePool) -> Result<String> {
    Ok(sqlx::query_scalar::<_, String>(
        "SELECT value FROM server_settings WHERE key='audio_language_preference'",
    )
    .fetch_optional(pool)
    .await?
    .unwrap_or_else(|| "eng".to_owned()))
}

/// Resolve the selection for an item and an already authorized profile.
pub async fn decide(
    pool: &SqlitePool,
    item: &MediaItem,
    profile_id: &str,
    user_id: &str,
) -> Result<(Decision, Vec<AudioTrack>, Vec<SubtitleTrack>)> {
    let context = item_context(pool, item).await?;
    let layers = layers(pool, profile_id, user_id, &context).await?;
    let effective = merge(&layers, &default_language(pool).await?);
    let audio = audio_tracks(item);
    let subtitles = subtitle_tracks(pool, item).await?;
    Ok((resolve(effective, &audio, &subtitles), audio, subtitles))
}

/// A manual change made in the player.
#[derive(Clone, Debug, Default)]
pub struct Choice {
    /// Chosen audio ordinal.
    pub audio_ordinal: Option<usize>,
    /// Chosen subtitle: `Some(None)` is "off", `Some(Some(index))` a track.
    pub subtitle: Option<Option<u64>>,
    /// Night mode toggle.
    pub night_mode: Option<bool>,
}

/// Persist a manual change as learned rules. Languages and roles are derived
/// from the item's own tracks, never from client-supplied labels.
///
/// Audio and subtitle choices are remembered per series; movies have no series
/// and are not remembered. Night mode is remembered profile-wide.
pub async fn learn(
    pool: &SqlitePool,
    item: &MediaItem,
    profile_id: &str,
    choice: &Choice,
) -> Result<()> {
    let audio = audio_tracks(item);
    let subtitles = subtitle_tracks(pool, item).await?;
    let context = item_context(pool, item).await?;
    let mut audio_language = None;
    if let Some(ordinal) = choice.audio_ordinal {
        let track = audio
            .get(ordinal)
            .ok_or_else(|| AppError::BadRequest("invalid audio_ordinal".into()))?;
        if track.language != "und" {
            audio_language = Some(track.language.clone());
        }
    }
    let mut subtitle = None;
    if let Some(selection) = choice.subtitle {
        subtitle = Some(match selection {
            None => (SubtitleMode::Off, None),
            Some(index) => {
                let track = subtitles
                    .iter()
                    .find(|t| t.index == index)
                    .ok_or_else(|| AppError::BadRequest("invalid subtitle_index".into()))?;
                (
                    if track.role.is_partial() {
                        SubtitleMode::SignsOnly
                    } else {
                        SubtitleMode::AlwaysFull
                    },
                    (track.language != "und").then(|| track.language.clone()),
                )
            }
        });
    }
    let mut tx = pool.begin().await?;
    if let Some(show) = &context.show_id
        && (audio_language.is_some() || subtitle.is_some())
    {
        sqlx::query("INSERT INTO playback_rules(profile_id,scope,scope_key,origin) VALUES(?,'series',?,'learned') ON CONFLICT(profile_id,scope,scope_key) DO UPDATE SET updated_at=unixepoch()")
            .bind(profile_id).bind(show).execute(&mut *tx).await?;
        if let Some(language) = &audio_language {
            sqlx::query("UPDATE playback_rules SET audio_language=? WHERE profile_id=? AND scope='series' AND scope_key=?")
                .bind(language).bind(profile_id).bind(show).execute(&mut *tx).await?;
        }
        if let Some((mode, language)) = &subtitle {
            sqlx::query("UPDATE playback_rules SET subtitle_mode=?,subtitle_language=COALESCE(?,subtitle_language) WHERE profile_id=? AND scope='series' AND scope_key=?")
                .bind(mode.as_str()).bind(language).bind(profile_id).bind(show).execute(&mut *tx).await?;
        }
    }
    if let Some(night) = choice.night_mode {
        sqlx::query("INSERT INTO playback_rules(profile_id,scope,scope_key,night_mode,origin) VALUES(?,'global','',?,'learned') ON CONFLICT(profile_id,scope,scope_key) DO UPDATE SET night_mode=excluded.night_mode,updated_at=unixepoch()")
            .bind(profile_id).bind(night).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn audio(languages: &[&str]) -> Vec<AudioTrack> {
        languages
            .iter()
            .enumerate()
            .map(|(ordinal, language)| AudioTrack {
                ordinal,
                index: ordinal as u64 + 1,
                language: (*language).into(),
                default: ordinal == 0,
                channels: Some(2),
                codec: "aac".into(),
                title: String::new(),
            })
            .collect()
    }
    fn subtitle(index: u64, language: &str, role: Role) -> SubtitleTrack {
        SubtitleTrack {
            index,
            language: language.into(),
            title: String::new(),
            codec: "ass".into(),
            text: true,
            role,
            decided_by: DecidedBy::Content,
            lines_per_minute: None,
            cue_count: None,
        }
    }
    fn tracks() -> (Vec<AudioTrack>, Vec<SubtitleTrack>) {
        (
            audio(&["jpn", "deu"]),
            vec![
                subtitle(3, "deu", Role::Full),
                subtitle(4, "deu", Role::SignsSongs),
                subtitle(5, "deu", Role::Sdh),
            ],
        )
    }
    fn global(language: &str) -> (Scope, Rule) {
        (
            Scope::Global,
            Rule {
                audio_language: Some(language.into()),
                ..Rule::default()
            },
        )
    }

    #[test]
    fn dub_gets_signs_only_and_original_audio_gets_full_subtitles() {
        let (audio, subtitles) = tracks();
        // German viewer, German dub available: dub plus signs.
        let dub = resolve(merge(&[global("deu")], "eng"), &audio, &subtitles);
        assert_eq!(dub.audio_ordinal, Some(1));
        assert_eq!(dub.subtitle_index, Some(4));
        assert_eq!(dub.subtitle_status, "Auto · Signs & Songs");
        assert!(!dub.audio_is_container_default);
        // The same viewer chose Japanese for this series: full German subtitles.
        let series = (
            Scope::Series,
            Rule {
                audio_language: Some("jpn".into()),
                learned: true,
                ..Rule::default()
            },
        );
        let original = resolve(merge(&[series, global("deu")], "eng"), &audio, &subtitles);
        assert_eq!(original.audio_ordinal, Some(0));
        assert_eq!(original.subtitle_index, Some(3));
        assert_eq!(original.subtitle_role, Some(Role::Full));
        assert_eq!(
            original.audio_status,
            "Original audio · Japanese · Remembered for this series"
        );
        assert_eq!(original.effective.subtitle_language, "deu");
    }

    #[test]
    fn modes_and_fallbacks() {
        let (audio, subtitles) = tracks();
        let with = |mode| {
            let mut layer = global("deu");
            layer.1.subtitle_mode = Some(mode);
            resolve(merge(&[layer], "eng"), &audio, &subtitles)
        };
        assert_eq!(with(SubtitleMode::Off).subtitle_index, None);
        assert_eq!(with(SubtitleMode::AlwaysFull).subtitle_index, Some(3));
        assert_eq!(with(SubtitleMode::SignsOnly).subtitle_index, Some(4));
        // No track in the wanted language: nothing is guessed in auto mode.
        let english = resolve(merge(&[global("eng")], "eng"), &audio, &subtitles);
        assert_eq!(english.audio_ordinal, Some(0));
        assert_eq!(english.subtitle_index, None);
        assert_eq!(english.subtitle_status, "Auto · None needed");
        // SDH stands in when there is no plain full track; commentary and bitmap never do.
        let mut limited = vec![
            subtitle(7, "deu", Role::Commentary),
            subtitle(8, "deu", Role::Sdh),
            subtitle(9, "deu", Role::Full),
        ];
        limited[2].text = false;
        let fallback = resolve(
            merge(&[global("deu")], "eng"),
            &super::tests::audio(&["jpn"]),
            &limited,
        );
        assert_eq!(fallback.subtitle_index, Some(8));
        // Unknown audio language never forces full subtitles.
        let unknown = resolve(
            merge(&[global("deu")], "eng"),
            &super::tests::audio(&["und"]),
            &subtitles,
        );
        assert_eq!(unknown.subtitle_index, Some(4));
        // No audio at all is not an error.
        let silent = resolve(merge(&[], "eng"), &[], &[]);
        assert_eq!((silent.audio_ordinal, silent.subtitle_index), (None, None));
    }

    #[test]
    fn precedence_is_series_then_genre_then_global_then_account() {
        let layers = [
            (
                Scope::Series,
                Rule {
                    subtitle_mode: Some(SubtitleMode::Off),
                    ..Rule::default()
                },
            ),
            (
                Scope::Genre,
                Rule {
                    audio_language: Some("jpn".into()),
                    subtitle_mode: Some(SubtitleMode::AlwaysFull),
                    night_mode: Some(true),
                    ..Rule::default()
                },
            ),
            global("deu"),
            (
                Scope::Account,
                Rule {
                    audio_language: Some("fra".into()),
                    ..Rule::default()
                },
            ),
        ];
        let effective = merge(&layers, "eng");
        assert_eq!(effective.audio_language, "jpn");
        assert_eq!(effective.audio_scope, Scope::Genre);
        assert_eq!(effective.subtitle_mode, SubtitleMode::Off);
        assert_eq!(effective.subtitle_scope, Scope::Series);
        assert_eq!(effective.subtitle_language, "deu");
        assert!(effective.night_mode);
        let empty = merge(&[], "ger");
        assert_eq!(empty.audio_language, "deu");
        assert_eq!(empty.subtitle_mode, SubtitleMode::AutoSmart);
        assert_eq!(empty.audio_scope, Scope::Default);
    }
}

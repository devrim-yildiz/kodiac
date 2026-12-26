//! Conservative subtitle role classification from track metadata and cue statistics.
//!
//! The role steers only the default choice. Uncertain tracks are `full`, and a
//! label that contradicts dense dialogue content is distrusted in favour of `full`.

use super::subtitles::Cue;
use serde::Serialize;

/// Bump when the rules change so stored roles are recomputed.
pub const CLASSIFIER_VERSION: i64 = 1;

/// What a subtitle track is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    /// Complete dialogue translation or transcript.
    Full,
    /// On-screen text and song lyrics only.
    SignsSongs,
    /// Flagged forced track: foreign-language passages only.
    Forced,
    /// Dialogue plus sound descriptions for deaf and hard-of-hearing viewers.
    Sdh,
    /// Commentary transcript.
    Commentary,
}
impl Role {
    /// Stable database and API spelling.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Full => "full",
            Self::SignsSongs => "signs_songs",
            Self::Forced => "forced",
            Self::Sdh => "sdh",
            Self::Commentary => "commentary",
        }
    }
    /// Parse the stored spelling; unknown values are treated as `full`.
    pub fn parse(value: &str) -> Self {
        match value {
            "signs_songs" => Self::SignsSongs,
            "forced" => Self::Forced,
            "sdh" => Self::Sdh,
            "commentary" => Self::Commentary,
            _ => Self::Full,
        }
    }
    /// Whether the track carries only partial text (signs, songs or forced passages).
    pub fn is_partial(self) -> bool {
        matches!(self, Self::SignsSongs | Self::Forced)
    }
}

/// Which evidence decided a role.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DecidedBy {
    /// Disposition flags or the track title.
    Metadata,
    /// Cue statistics.
    Content,
    /// Nothing pointed anywhere; the conservative default applied.
    Default,
}
impl DecidedBy {
    /// Stable database and API spelling.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Metadata => "metadata",
            Self::Content => "content",
            Self::Default => "default",
        }
    }
}

/// Cue statistics of one track.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
pub struct Stats {
    /// Number of parsed cues.
    pub cue_count: usize,
    /// Cues per minute of media runtime.
    pub lines_per_minute: f64,
    /// Share of explicitly positioned cues, 0 to 1.
    pub positioned_ratio: f64,
    /// Share of cues that are sound descriptions, 0 to 1.
    pub sdh_ratio: f64,
}

/// Track facts known without reading the subtitle text.
#[derive(Clone, Debug, Default)]
pub struct TrackMeta {
    /// Normalized three-letter language or `und`.
    pub language: String,
    /// Track title from the container or sidecar suffix.
    pub title: String,
    /// Container forced disposition.
    pub forced: bool,
}

/// A classification with its evidence.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Decision {
    /// Assigned role.
    pub role: Role,
    /// Evidence class.
    pub decided_by: DecidedBy,
}

/// Dialogue tracks are comfortably above this; signs tracks are far below.
const DENSE_LINES_PER_MINUTE: f64 = 6.0;
const SPARSE_LINES_PER_MINUTE: f64 = 2.5;

/// Compute cue statistics. `runtime_seconds` falls back to the last cue end.
pub fn stats(cues: &[Cue], runtime_seconds: Option<f64>) -> Stats {
    if cues.is_empty() {
        return Stats::default();
    }
    let span = cues.iter().map(|c| c.end).fold(0.0, f64::max);
    let seconds = runtime_seconds
        .filter(|n| n.is_finite() && *n > 0.0)
        .unwrap_or(span)
        .max(60.0);
    let count = cues.len() as f64;
    Stats {
        cue_count: cues.len(),
        lines_per_minute: count / (seconds / 60.0),
        positioned_ratio: cues.iter().filter(|c| c.positioned).count() as f64 / count,
        sdh_ratio: cues
            .iter()
            .filter(|c| is_sound_description(&c.text))
            .count() as f64
            / count,
    }
}

/// `[Tür knallt]`, `(seufzt)`, `♪ ...`, or a leading upper-case speaker label.
pub fn is_sound_description(text: &str) -> bool {
    let text = text.trim().trim_start_matches(['-', ' ']);
    if text.contains('♪') || text.contains('♫') {
        return true;
    }
    let bracketed = |open: char, close: char| {
        text.find(open).is_some_and(|start| {
            text[start..].find(close).is_some_and(|len| {
                len > 2
                    && text[start + 1..start + len]
                        .chars()
                        .any(char::is_alphabetic)
            })
        })
    };
    if bracketed('[', ']') || (text.starts_with('(') && bracketed('(', ')')) {
        return true;
    }
    // "ANNA: ..." speaker labels are an SDH convention.
    text.split_once(':').is_some_and(|(label, rest)| {
        let letters = label.chars().filter(|c| c.is_alphabetic()).count();
        letters >= 3
            && label.len() <= 24
            && !rest.trim().is_empty()
            && label
                .chars()
                .all(|c| c.is_uppercase() || c.is_whitespace() || c == '.' || c == '-')
    })
}

fn title_has(title: &str, words: &[&str]) -> bool {
    let title = title.to_lowercase();
    title
        .split(|c: char| !c.is_alphanumeric())
        .any(|token| words.contains(&token))
}

/// Classify one track. `sibling_max_cues` is the largest cue count among other
/// analysed tracks of the same language, used to recognise a sparse companion track.
pub fn classify(meta: &TrackMeta, stats: Option<&Stats>, sibling_max_cues: usize) -> Decision {
    let by = |role, decided_by| Decision { role, decided_by };
    let dense = stats.is_some_and(|s| s.lines_per_minute >= DENSE_LINES_PER_MINUTE);
    if title_has(&meta.title, &["commentary", "kommentar", "commentaire"]) {
        return by(Role::Commentary, DecidedBy::Metadata);
    }
    let titled_sdh = title_has(
        &meta.title,
        &["sdh", "cc", "hi", "hörgeschädigte", "hearing", "gehörlose"],
    );
    let titled_partial = title_has(
        &meta.title,
        &[
            "signs",
            "songs",
            "sign",
            "song",
            "schilder",
            "typeset",
            "typesetting",
            "s&s",
        ],
    ) || meta.title.to_lowercase().contains("signs & songs")
        || meta.title.to_lowercase().contains("signs/songs");
    let titled_forced = title_has(&meta.title, &["forced", "erzwungen", "zwangsuntertitel"]);
    if (meta.forced || titled_forced || titled_partial) && !titled_sdh {
        // A label that contradicts dialogue-dense content is not trusted.
        if dense {
            return by(Role::Full, DecidedBy::Content);
        }
        return by(
            if titled_partial {
                Role::SignsSongs
            } else {
                Role::Forced
            },
            DecidedBy::Metadata,
        );
    }
    if titled_sdh {
        return by(Role::Sdh, DecidedBy::Metadata);
    }
    let Some(stats) = stats.filter(|s| s.cue_count > 0) else {
        return by(Role::Full, DecidedBy::Default);
    };
    if stats.cue_count >= 5 && stats.sdh_ratio >= 0.08 {
        return by(Role::Sdh, DecidedBy::Content);
    }
    if stats.lines_per_minute <= SPARSE_LINES_PER_MINUTE
        && (stats.positioned_ratio >= 0.5 || sibling_max_cues >= stats.cue_count * 4)
    {
        return by(Role::SignsSongs, DecidedBy::Content);
    }
    by(Role::Full, DecidedBy::Content)
}

/// Fold common two- and three-letter codes onto one spelling per language.
pub fn normalize_language(value: &str) -> String {
    let value = value.trim().to_ascii_lowercase();
    match value.as_str() {
        "de" | "ger" | "deu" => "deu",
        "en" | "eng" => "eng",
        "ja" | "jpn" | "jp" => "jpn",
        "fr" | "fre" | "fra" => "fra",
        "es" | "spa" => "spa",
        "it" | "ita" => "ita",
        "" => "und",
        other => return other.to_owned(),
    }
    .to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::aether::subtitles::{Format, parse};

    fn meta(title: &str, forced: bool) -> TrackMeta {
        TrackMeta {
            language: "deu".into(),
            title: title.into(),
            forced,
        }
    }
    fn dialogue(count: usize, seconds: f64) -> Vec<Cue> {
        (0..count)
            .map(|n| {
                let start = n as f64 * seconds / count as f64;
                Cue {
                    start,
                    end: start + 2.0,
                    text: format!("Das ist Dialogzeile {n}."),
                    positioned: false,
                }
            })
            .collect()
    }

    #[test]
    fn full_signs_and_sdh_from_content_alone() {
        let runtime = Some(1440.0);
        let full = stats(&dialogue(300, 1440.0), runtime);
        assert!(full.lines_per_minute > 12.0);
        assert_eq!(classify(&meta("", false), Some(&full), 15).role, Role::Full);
        let mut signs = dialogue(15, 1440.0);
        signs.iter_mut().for_each(|c| c.positioned = true);
        let signs = stats(&signs, runtime);
        let decision = classify(&meta("", false), Some(&signs), 300);
        assert_eq!(decision.role, Role::SignsSongs);
        assert_eq!(decision.decided_by, DecidedBy::Content);
        let mut sdh = dialogue(300, 1440.0);
        for cue in sdh.iter_mut().step_by(6) {
            cue.text = "[Tür knallt]".into();
        }
        let sdh = stats(&sdh, runtime);
        assert!(sdh.sdh_ratio > 0.15);
        assert_eq!(classify(&meta("", false), Some(&sdh), 300).role, Role::Sdh);
    }

    #[test]
    fn metadata_decides_but_dense_content_overrides_a_wrong_forced_flag() {
        assert_eq!(
            classify(&meta("Signs & Songs", false), None, 0).role,
            Role::SignsSongs
        );
        assert_eq!(classify(&meta("", true), None, 0).role, Role::Forced);
        assert_eq!(
            classify(&meta("Director's Commentary", true), None, 0).role,
            Role::Commentary
        );
        assert_eq!(
            classify(&meta("Deutsch SDH", false), None, 0).role,
            Role::Sdh
        );
        let dense = stats(&dialogue(300, 1440.0), Some(1440.0));
        let decision = classify(&meta("Forced", true), Some(&dense), 0);
        assert_eq!(decision.role, Role::Full);
        assert_eq!(decision.decided_by, DecidedBy::Content);
    }

    #[test]
    fn doubt_resolves_to_full() {
        // Sparse but unpositioned and without a denser sibling: could be a quiet film.
        let sparse = stats(&dialogue(20, 1440.0), Some(1440.0));
        assert_eq!(
            classify(&meta("", false), Some(&sparse), 0).role,
            Role::Full
        );
        // Positioned but dialogue-dense: a typeset full track.
        let mut typeset = dialogue(300, 1440.0);
        typeset.iter_mut().for_each(|c| c.positioned = true);
        let typeset = stats(&typeset, Some(1440.0));
        assert_eq!(
            classify(&meta("", false), Some(&typeset), 0).role,
            Role::Full
        );
        // Nothing analysed at all.
        let decision = classify(&meta("Deutsch", false), None, 0);
        assert_eq!(
            (decision.role, decision.decided_by),
            (Role::Full, DecidedBy::Default)
        );
        assert_eq!(
            classify(&meta("", false), Some(&Stats::default()), 0).role,
            Role::Full
        );
    }

    #[test]
    fn sound_descriptions_and_languages() {
        for text in [
            "[Geräusch]",
            "- [lacht] Na gut.",
            "(seufzt)",
            "♪ La la ♪",
            "ANNA: Komm her.",
        ] {
            assert!(is_sound_description(text), "{text}");
        }
        for text in [
            "Na gut.",
            "Er sagte: komm her.",
            "[]",
            "Das (wirklich) nicht",
            "10:30 Uhr",
        ] {
            assert!(!is_sound_description(text), "{text}");
        }
        assert_eq!(normalize_language("GER"), "deu");
        assert_eq!(normalize_language("ja"), "jpn");
        assert_eq!(normalize_language(""), "und");
        assert_eq!(normalize_language("kor"), "kor");
        let cues = parse(Format::Srt, "1\n00:00:01,000 --> 00:00:02,000\n[Musik]\n");
        assert_eq!(stats(&cues, None).sdh_ratio, 1.0);
    }
}

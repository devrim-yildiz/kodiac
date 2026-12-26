//! Bounded SRT, WebVTT and ASS/SSA parsers for subtitle role analysis.
//!
//! The parsers extract only what the classifier needs: cue timing, visible text
//! and whether a cue is explicitly positioned away from the default bottom-centre
//! dialogue line. They never fail: malformed input yields fewer cues. Input is
//! capped by the caller; cue count is capped at [`MAX_CUES`].

/// Upper bound on parsed cues; later cues are ignored.
pub const MAX_CUES: usize = 20_000;

/// One subtitle event.
#[derive(Clone, Debug, PartialEq)]
pub struct Cue {
    /// Start time in seconds.
    pub start: f64,
    /// End time in seconds.
    pub end: f64,
    /// Visible text with markup and override tags removed.
    pub text: String,
    /// Whether the cue is placed explicitly (`\pos`, `\move`, non-default alignment or cue settings).
    pub positioned: bool,
}

/// Subtitle text format selected by codec or file extension.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    /// SubRip.
    Srt,
    /// WebVTT.
    Vtt,
    /// Advanced SubStation Alpha or SSA.
    Ass,
}

/// Parse subtitle text in the given format.
pub fn parse(format: Format, input: &str) -> Vec<Cue> {
    let input = input.trim_start_matches('\u{feff}');
    match format {
        Format::Srt => parse_srt(input),
        Format::Vtt => parse_vtt(input),
        Format::Ass => parse_ass(input),
    }
}

/// Parse `HH:MM:SS,mmm`, `MM:SS.mmm` or `H:MM:SS.cc` into seconds.
pub fn timestamp(value: &str) -> Option<f64> {
    let value = value.trim().replace(',', ".");
    let mut seconds = 0.0;
    let parts: Vec<&str> = value.split(':').collect();
    if parts.is_empty() || parts.len() > 3 {
        return None;
    }
    for part in &parts {
        let number: f64 = part.parse().ok()?;
        if !number.is_finite() || number < 0.0 {
            return None;
        }
        seconds = seconds * 60.0 + number;
    }
    Some(seconds)
}

fn timing(line: &str) -> Option<(f64, f64, &str)> {
    let (start, rest) = line.split_once("-->")?;
    let rest = rest.trim_start();
    let (end, settings) = match rest.find(char::is_whitespace) {
        Some(n) => (&rest[..n], rest[n..].trim()),
        None => (rest, ""),
    };
    Some((timestamp(start)?, timestamp(end)?, settings))
}

/// Remove `<tags>` and `{override blocks}`; report whether an override positions the cue.
fn strip(text: &str) -> (String, bool) {
    let mut out = String::with_capacity(text.len());
    let mut positioned = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '{' => {
                let mut block = String::new();
                for d in chars.by_ref() {
                    if d == '}' {
                        break;
                    }
                    block.push(d);
                }
                positioned |= override_positions(&block);
            }
            '<' => {
                let mut closed = false;
                let mut tag = String::new();
                for d in chars.by_ref() {
                    if d == '>' {
                        closed = true;
                        break;
                    }
                    tag.push(d);
                    if tag.len() > 64 {
                        break;
                    }
                }
                if !closed {
                    out.push('<');
                    out.push_str(&tag);
                }
            }
            '\\' if matches!(chars.peek(), Some('N' | 'n' | 'h')) => {
                chars.next();
                out.push(' ');
            }
            _ => out.push(c),
        }
    }
    (
        out.split_whitespace().collect::<Vec<_>>().join(" "),
        positioned,
    )
}

/// Whether an ASS override block moves the event away from the default dialogue position.
fn override_positions(block: &str) -> bool {
    for tag in block.split('\\').skip(1) {
        let tag = tag.trim();
        if tag.starts_with("pos(") || tag.starts_with("move(") {
            return true;
        }
        // \an2 is bottom-centre, the default dialogue position. \a uses the legacy numbering.
        if let Some(n) = tag.strip_prefix("an")
            && let Ok(n) = n.trim().parse::<u8>()
        {
            return n != 2;
        }
        if let Some(n) = tag.strip_prefix('a')
            && let Ok(n) = n.trim().parse::<u8>()
        {
            return n != 2;
        }
    }
    false
}

fn parse_srt(input: &str) -> Vec<Cue> {
    let mut cues = Vec::new();
    let mut lines = input.lines().peekable();
    while let Some(line) = lines.next() {
        let Some((start, end, settings)) = timing(line) else {
            continue;
        };
        let mut text = String::new();
        while let Some(next) = lines.peek() {
            if next.trim().is_empty() {
                break;
            }
            // A bare counter directly followed by a timing line starts the next cue.
            if !text.is_empty() {
                text.push('\n');
            }
            text.push_str(lines.next().unwrap());
        }
        let (text, tagged) = strip(&text);
        push(
            &mut cues,
            start,
            end,
            text,
            tagged || settings.contains("X1:"),
        );
        if cues.len() >= MAX_CUES {
            break;
        }
    }
    cues
}

fn parse_vtt(input: &str) -> Vec<Cue> {
    let mut cues = Vec::new();
    let mut lines = input.lines().peekable();
    let mut skipping = false;
    while let Some(line) = lines.next() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            skipping = false;
            continue;
        }
        if trimmed.starts_with("NOTE") || trimmed.starts_with("STYLE") || trimmed == "REGION" {
            skipping = true;
        }
        if skipping {
            continue;
        }
        let Some((start, end, settings)) = timing(line) else {
            continue;
        };
        let mut text = String::new();
        while let Some(next) = lines.peek() {
            if next.trim().is_empty() {
                break;
            }
            if !text.is_empty() {
                text.push('\n');
            }
            text.push_str(lines.next().unwrap());
        }
        let (text, tagged) = strip(&text);
        // `line:` and `position:` place a cue; `align:` alone only justifies the text.
        let placed = settings.split_whitespace().any(|s| {
            s.strip_prefix("line:")
                .is_some_and(|v| !matches!(v, "auto" | "-1"))
                || s.strip_prefix("position:")
                    .is_some_and(|v| !matches!(v, "auto" | "50%"))
                || s.starts_with("region:")
        });
        push(&mut cues, start, end, text, tagged || placed);
        if cues.len() >= MAX_CUES {
            break;
        }
    }
    cues
}

fn parse_ass(input: &str) -> Vec<Cue> {
    let mut cues = Vec::new();
    let mut section = String::new();
    let mut style_format: Vec<String> = Vec::new();
    let mut event_format: Vec<String> = Vec::new();
    // Style name -> whether its alignment differs from bottom-centre.
    let mut styles: Vec<(String, bool)> = Vec::new();
    for line in input.lines() {
        let line = line.trim();
        if line.starts_with('[') && line.ends_with(']') {
            section = line.to_ascii_lowercase();
            continue;
        }
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let value = value.trim_start();
        match (section.as_str(), key.trim()) {
            ("[v4+ styles]" | "[v4 styles]", "Format") => {
                style_format = value.split(',').map(|s| s.trim().to_lowercase()).collect();
            }
            ("[v4+ styles]" | "[v4 styles]", "Style") => {
                let fields: Vec<&str> = value.split(',').map(str::trim).collect();
                let name = style_format
                    .iter()
                    .position(|f| f == "name")
                    .and_then(|n| fields.get(n));
                let alignment = style_format
                    .iter()
                    .position(|f| f == "alignment")
                    .and_then(|n| fields.get(n))
                    .and_then(|v| v.parse::<u8>().ok());
                if let Some(name) = name {
                    // SSA v4 numbers bottom-centre as 2 as well.
                    styles.push((
                        name.trim_start_matches('*').to_owned(),
                        alignment.is_some_and(|a| a != 2),
                    ));
                }
            }
            ("[events]", "Format") => {
                event_format = value.split(',').map(|s| s.trim().to_lowercase()).collect();
            }
            ("[events]", "Dialogue") => {
                if event_format.is_empty() {
                    event_format = [
                        "layer", "start", "end", "style", "name", "marginl", "marginr", "marginv",
                        "effect", "text",
                    ]
                    .map(str::to_owned)
                    .to_vec();
                }
                // Text is the last field and may itself contain commas.
                let fields: Vec<&str> = value.splitn(event_format.len(), ',').collect();
                let field = |name: &str| {
                    event_format
                        .iter()
                        .position(|f| f == name)
                        .and_then(|n| fields.get(n))
                        .copied()
                };
                let (Some(start), Some(end)) = (
                    field("start").and_then(timestamp),
                    field("end").and_then(timestamp),
                ) else {
                    continue;
                };
                let style = field("style").unwrap_or("").trim().trim_start_matches('*');
                let styled = styles.iter().any(|(name, placed)| name == style && *placed);
                let (text, tagged) = strip(field("text").unwrap_or(""));
                push(&mut cues, start, end, text, tagged || styled);
                if cues.len() >= MAX_CUES {
                    break;
                }
            }
            _ => {}
        }
    }
    cues
}

fn push(cues: &mut Vec<Cue>, start: f64, end: f64, text: String, positioned: bool) {
    if text.is_empty() || end < start {
        return;
    }
    cues.push(Cue {
        start,
        end,
        text,
        positioned,
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn srt_cues_tags_and_alignment() {
        let cues = parse(
            Format::Srt,
            "\u{feff}1\n00:00:01,000 --> 00:00:02,500\n<i>Hallo</i> Welt\nzweite Zeile\n\n2\n00:00:03,000 --> 00:00:04,000\n{\\an8}SCHILD\n\nbroken\n",
        );
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].text, "Hallo Welt zweite Zeile");
        assert!(!cues[0].positioned);
        assert_eq!(cues[0].end, 2.5);
        assert!(cues[1].positioned);
        assert_eq!(cues[1].text, "SCHILD");
    }

    #[test]
    fn vtt_settings_notes_and_short_timestamps() {
        let cues = parse(
            Format::Vtt,
            "WEBVTT\n\nNOTE a comment\nspanning lines\n\nid\n00:01.000 --> 00:02.000 line:10% align:center\nOben\n\n01:00:00.000 --> 01:00:01.000 align:center\n<v Anna>Unten</v>\n",
        );
        assert_eq!(cues.len(), 2);
        assert!(cues[0].positioned);
        assert_eq!(cues[0].start, 1.0);
        assert!(!cues[1].positioned);
        assert_eq!(cues[1].text, "Unten");
        assert_eq!(cues[1].start, 3600.0);
    }

    #[test]
    fn ass_overrides_styles_and_commas_in_text() {
        let ass = "[Script Info]\nScriptType: v4.00+\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, Alignment\nStyle: Default,Arial,40,2\nStyle: Sign,Arial,30,8\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Ja, wirklich.\\NZweite\nDialogue: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,{\\pos(320,60)\\b1}BAHNHOF\nDialogue: 0,0:00:05.00,0:00:06.00,Sign,,0,0,0,,Laden\nDialogue: 0,0:00:07.00,0:00:08.00,Default,,0,0,0,,{\\an2}unten\nDialogue: 0,0:00:09.00,0:00:10.00,Default,,0,0,0,,{\\move(1,2,3,4)}Zug\nComment: 0,0:00:09.00,0:00:10.00,Default,,0,0,0,,ignored\n";
        let cues = parse(Format::Ass, ass);
        assert_eq!(cues.len(), 5);
        assert_eq!(cues[0].text, "Ja, wirklich. Zweite");
        assert_eq!(
            cues.iter().map(|c| c.positioned).collect::<Vec<_>>(),
            [false, true, true, false, true]
        );
    }

    #[test]
    fn malformed_input_never_panics_and_is_bounded() {
        assert!(parse(Format::Srt, "--> -->\n{{{{<<<<").is_empty());
        assert!(parse(Format::Ass, "[Events]\nDialogue: x").is_empty());
        assert!(parse(Format::Vtt, "00:00:05.000 --> 00:00:01.000\nreversed").is_empty());
        let many = "00:00:01,000 --> 00:00:02,000\nx\n\n".repeat(MAX_CUES + 50);
        assert_eq!(parse(Format::Srt, &many).len(), MAX_CUES);
        assert_eq!(timestamp("1:02:03.5"), Some(3723.5));
        assert_eq!(timestamp("nope"), None);
    }
}

//! Explainable title similarity: genres, people, plot words, collections, year and rating.
//! Scoring is pure over in-memory features; SQL only loads them in a few set-based queries.
use crate::{AppState, error::Result};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

type Sparse = HashMap<String, f32>;

const MIN_RELEVANCE: f32 = 0.25;
const GENRE_W: f32 = 0.40;
const TEXT_W: f32 = 0.15;
const DIRECTOR_W: f32 = 0.35;
const DIRECTOR_CAP: f32 = 0.5;
const ACTOR_W: f32 = 0.10;
const ACTOR_CAP: f32 = 0.25;
const COLLECTION_W: f32 = 0.5;
const YEAR_W: f32 = 0.05;
const RATING_W: f32 = 0.05;
const ANIME_W: f32 = 0.25;
const FRANCHISE_CAP: usize = 4;
const POOL: usize = 60;
const MMR_LAMBDA: f32 = 0.85;
const HALF_LIFE_DAYS: f32 = 60.0;
const TITLE_CAP: f32 = 1.5;

const STOP_WORDS: &[&str] = &[
    "about", "above", "after", "again", "against", "along", "also", "although", "another",
    "around", "because", "before", "being", "below", "between", "both", "could", "during", "each",
    "either", "every", "from", "have", "having", "here", "however", "into", "itself", "just",
    "like", "many", "might", "more", "most", "much", "must", "never", "other", "others", "over",
    "really", "same", "shall", "should", "since", "some", "such", "than", "that", "their", "them",
    "then", "there", "these", "they", "this", "those", "through", "together", "under", "until",
    "upon", "very", "were", "what", "when", "where", "whether", "which", "while", "whom", "whose",
    "will", "with", "within", "without", "would", "your", "yours", "story", "movie", "film",
    "series", "dass", "eine", "einem", "einen", "einer", "eines", "auch", "aber", "wird", "werden",
    "wenn", "dann", "ihre", "ihrem", "ihren", "seine", "seinem", "seinen", "sich", "sind", "nicht",
    "noch", "schon", "durch", "zwischen", "gegen", "unter", "nach", "bevor", "nachdem", "wieder",
    "immer", "diese", "dieser", "diesem", "diesen", "alle", "allem", "kann", "können", "mehr",
    "zum", "zur", "vom", "beim", "hier", "dort", "welche", "welcher", "welchen", "keine", "keinen",
];

/// One catalog movie or show as loaded from SQL (episodes are already mapped to their show).
pub struct RawTitle {
    pub id: String,
    pub anime: bool,
    pub year: Option<i64>,
    pub rating: Option<f64>,
    pub overview: String,
    pub genres_json: String,
}

/// Normalised features: genre and word vectors are unit length, people are kept as names.
#[derive(Default)]
pub struct Features {
    pub id: String,
    pub anime: bool,
    pub year: Option<i64>,
    pub rating: Option<f64>,
    genres: Sparse,
    terms: Sparse,
    directors: Vec<String>,
    actors: Vec<String>,
    collections: Vec<String>,
}

/// Every movie and show in the library, indexed by id.
pub struct Library {
    titles: Vec<Features>,
    index: HashMap<String, usize>,
    /// Actor rarity in 0..=1: idf divided by the largest possible idf.
    actor_idf: HashMap<String, f32>,
}

/// What a title is compared against: one title, or a weighted taste profile.
#[derive(Default)]
pub struct Seed {
    genres: Sparse,
    terms: Sparse,
    directors: HashMap<String, f32>,
    actors: HashMap<String, f32>,
    collections: HashSet<String>,
    anime: f32,
    year: Option<i64>,
}

/// One playback row, with the episode already mapped to its show.
pub struct Play {
    pub title: String,
    pub position_ticks: i64,
    pub completed: bool,
    pub updated_at: i64,
    pub runtime_seconds: Option<f64>,
}

fn idf(df: usize, n: usize) -> f32 {
    ((n as f32 + 1.0) / (df as f32 + 1.0)).ln() + 1.0
}

fn unit(mut v: Sparse) -> Sparse {
    let norm = v.values().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 0.0 {
        for x in v.values_mut() {
            *x /= norm;
        }
    }
    v
}

fn normalise_max(mut v: HashMap<String, f32>) -> HashMap<String, f32> {
    let max = v.values().copied().fold(0.0, f32::max);
    if max > 0.0 {
        for x in v.values_mut() {
            *x /= max;
        }
    }
    v
}

fn dot(a: &Sparse, b: &Sparse) -> f32 {
    let (small, big) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    small
        .iter()
        .filter_map(|(k, v)| big.get(k).map(|w| v * w))
        .sum()
}

fn add(into: &mut Sparse, from: &Sparse, w: f32) {
    for (k, v) in from {
        *into.entry(k.clone()).or_default() += v * w;
    }
}

/// Maps German and English spellings of the same genre to one key.
fn normalise_genre(name: &str) -> String {
    let lower = name.trim().to_lowercase();
    let mapped: &str = match lower.as_str() {
        "abenteuer" => "adventure",
        "action & abenteuer" => "action & adventure",
        "dokumentarfilm" => "documentary",
        "familie" => "family",
        "historie" => "history",
        "komödie" => "comedy",
        "kriegsfilm" => "war",
        "krimi" => "crime",
        "liebesfilm" => "romance",
        "musik" => "music",
        "tv-film" => "tv movie",
        "science-fiction" | "sci-fi" => "science fiction",
        other => other,
    };
    mapped.to_owned()
}

fn genre_names(json: &str) -> Vec<String> {
    let mut names: Vec<String> = serde_json::from_str::<Vec<Value>>(json)
        .unwrap_or_default()
        .iter()
        .filter_map(|g| match g["name"].as_str() {
            Some(name) => Some(normalise_genre(name)),
            None => g["id"].as_i64().map(|id| format!("id:{id}")),
        })
        .collect();
    names.sort();
    names.dedup();
    names
}

fn term_counts(text: &str) -> HashMap<String, u32> {
    let mut counts = HashMap::new();
    for word in text
        .split(|c: char| !c.is_alphabetic())
        .filter(|w| w.chars().count() >= 4)
    {
        let word = word.to_lowercase();
        if !STOP_WORDS.contains(&word.as_str()) {
            *counts.entry(word).or_default() += 1;
        }
    }
    counts
}

impl Library {
    pub fn new(
        raw: Vec<RawTitle>,
        members: &[(String, String)],
        people: &[(String, String, String)],
    ) -> Self {
        let n = raw.len();
        let mut index = HashMap::with_capacity(n);
        let mut titles = Vec::with_capacity(n);
        let mut genre_lists = Vec::with_capacity(n);
        let mut term_lists = Vec::with_capacity(n);
        for r in raw {
            index.insert(r.id.clone(), titles.len());
            genre_lists.push(genre_names(&r.genres_json));
            term_lists.push(term_counts(&r.overview));
            titles.push(Features {
                id: r.id,
                anime: r.anime,
                year: r.year,
                rating: r.rating,
                ..Features::default()
            });
        }
        let mut genre_df: HashMap<String, usize> = HashMap::new();
        for names in &genre_lists {
            for g in names {
                *genre_df.entry(g.clone()).or_default() += 1;
            }
        }
        let mut term_df: HashMap<String, usize> = HashMap::new();
        for counts in &term_lists {
            for w in counts.keys() {
                *term_df.entry(w.clone()).or_default() += 1;
            }
        }
        for (i, f) in titles.iter_mut().enumerate() {
            f.genres = unit(
                genre_lists[i]
                    .iter()
                    .map(|g| (g.clone(), idf(genre_df[g], n)))
                    .collect(),
            );
            f.terms = unit(
                term_lists[i]
                    .iter()
                    .map(|(w, c)| (w.clone(), (1.0 + (*c as f32).ln()) * idf(term_df[w], n)))
                    .collect(),
            );
        }
        let mut actor_df: HashMap<String, usize> = HashMap::new();
        for (id, name, role) in people {
            let Some(&i) = index.get(id) else { continue };
            match role.as_str() {
                "Director" => titles[i].directors.push(name.clone()),
                "Actor" => {
                    titles[i].actors.push(name.clone());
                    *actor_df.entry(name.clone()).or_default() += 1;
                }
                _ => {}
            }
        }
        let max_idf = idf(0, n);
        let actor_idf = actor_df
            .into_iter()
            .map(|(name, df)| (name, idf(df, n) / max_idf))
            .collect();
        for (collection, movie) in members {
            if let Some(&i) = index.get(movie) {
                titles[i].collections.push(collection.clone());
            }
        }
        Self {
            titles,
            index,
            actor_idf,
        }
    }

    pub fn get(&self, id: &str) -> Option<&Features> {
        self.index.get(id).map(|&i| &self.titles[i])
    }
}

impl Seed {
    pub fn of(f: &Features) -> Self {
        Self {
            genres: f.genres.clone(),
            terms: f.terms.clone(),
            directors: f.directors.iter().map(|d| (d.clone(), 1.0)).collect(),
            actors: f.actors.iter().map(|a| (a.clone(), 1.0)).collect(),
            collections: f.collections.iter().cloned().collect(),
            anime: if f.anime { 1.0 } else { 0.0 },
            year: f.year,
        }
    }

    fn is_empty(&self) -> bool {
        self.genres.is_empty()
            && self.terms.is_empty()
            && self.directors.is_empty()
            && self.actors.is_empty()
            && self.collections.is_empty()
    }
}

/// Weighted taste profile from playback weights. Weights come from `play_weights`.
pub fn taste(lib: &Library, weights: &[(String, f32)]) -> Seed {
    let mut genres = Sparse::new();
    let mut terms = Sparse::new();
    let mut directors: HashMap<String, f32> = HashMap::new();
    let mut actors: HashMap<String, f32> = HashMap::new();
    let mut collections = HashSet::new();
    let mut total = 0.0;
    let mut anime = 0.0;
    for (id, w) in weights {
        let Some(f) = lib.get(id) else { continue };
        total += w;
        if f.anime {
            anime += w;
        }
        add(&mut genres, &f.genres, *w);
        add(&mut terms, &f.terms, *w);
        for d in &f.directors {
            *directors.entry(d.clone()).or_default() += w;
        }
        for a in &f.actors {
            *actors.entry(a.clone()).or_default() += w;
        }
        collections.extend(f.collections.iter().cloned());
    }
    if total <= 0.0 {
        return Seed::default();
    }
    Seed {
        genres: unit(genres),
        terms: unit(terms),
        directors: normalise_max(directors),
        actors: normalise_max(actors),
        collections,
        anime: anime / total,
        year: None,
    }
}

/// What two titles share: genres, plot words, people and franchise. MIN_RELEVANCE applies to
/// this alone, so a good rating never lifts an unrelated title into the list.
fn relevance(seed: &Seed, c: &Features, lib: &Library) -> f32 {
    let mut s = GENRE_W * dot(&seed.genres, &c.genres) + TEXT_W * dot(&seed.terms, &c.terms);
    let directors: f32 = c
        .directors
        .iter()
        .filter_map(|d| seed.directors.get(d))
        .sum();
    s += (DIRECTOR_W * directors).min(DIRECTOR_CAP);
    let actors: f32 = c
        .actors
        .iter()
        .filter_map(|a| {
            seed.actors
                .get(a)
                .map(|w| *w * lib.actor_idf.get(a).copied().unwrap_or(0.0))
        })
        .sum();
    s += (ACTOR_W * actors).min(ACTOR_CAP);
    if c.collections.iter().any(|x| seed.collections.contains(x)) {
        s += COLLECTION_W;
    }
    s
}

/// Ranking score: relevance adjusted by year, rating and anime preference.
pub fn score(seed: &Seed, c: &Features, lib: &Library) -> f32 {
    let mut s = relevance(seed, c, lib);
    if let (Some(a), Some(b)) = (seed.year, c.year) {
        s += YEAR_W * (1.0 - (a - b).abs() as f32 / 10.0).max(0.0);
    }
    if let Some(r) = c.rating {
        s += RATING_W * ((r as f32 - 6.0) / 3.0).clamp(-1.0, 1.0);
    }
    let anime = if c.anime { 1.0 } else { 0.0 };
    s - ANIME_W * (anime - seed.anime).abs()
}

fn similarity(a: &Features, b: &Features) -> f32 {
    0.5 * (dot(&a.genres, &b.genres) + dot(&a.terms, &b.terms))
}

/// Top titles for the seed: skips `skip`, halves `demote`, caps franchises, and spreads results (MMR).
pub fn rank(
    lib: &Library,
    seed: &Seed,
    skip: &HashSet<String>,
    demote: &HashSet<String>,
    limit: usize,
) -> Vec<String> {
    if seed.is_empty() {
        return Vec::new();
    }
    let mut scored: Vec<(f32, usize)> = lib
        .titles
        .iter()
        .enumerate()
        .filter(|(_, f)| !skip.contains(&f.id))
        .filter(|(_, f)| relevance(seed, f, lib) >= MIN_RELEVANCE)
        .map(|(i, f)| {
            let mut s = score(seed, f, lib);
            if demote.contains(&f.id) {
                s *= 0.5;
            }
            (s, i)
        })
        .collect();
    scored.sort_by(|a, b| {
        b.0.total_cmp(&a.0)
            .then_with(|| lib.titles[a.1].id.cmp(&lib.titles[b.1].id))
    });
    scored.truncate(POOL);
    let mut picked: Vec<usize> = Vec::new();
    let mut franchise: HashMap<String, usize> = HashMap::new();
    while picked.len() < limit {
        let mut best: Option<(f32, usize)> = None;
        for (pos, &(s, i)) in scored.iter().enumerate() {
            let f = &lib.titles[i];
            if f.collections
                .iter()
                .any(|c| franchise.get(c).is_some_and(|&n| n >= FRANCHISE_CAP))
            {
                continue;
            }
            let redundancy = picked
                .iter()
                .map(|&j| similarity(f, &lib.titles[j]))
                .fold(0.0, f32::max);
            let mmr = MMR_LAMBDA * s - (1.0 - MMR_LAMBDA) * redundancy;
            if best.is_none_or(|(b, _)| mmr > b) {
                best = Some((mmr, pos));
            }
        }
        let Some((_, pos)) = best else { break };
        let (_, i) = scored.swap_remove(pos);
        for c in &lib.titles[i].collections {
            *franchise.entry(c.clone()).or_default() += 1;
        }
        picked.push(i);
    }
    picked
        .into_iter()
        .map(|i| lib.titles[i].id.clone())
        .collect()
}

fn engagement(p: &Play) -> f32 {
    if p.completed {
        return 1.0;
    }
    match p.runtime_seconds {
        // Barely started (under 5 percent) counts little.
        Some(r) if r > 0.0 && (p.position_ticks as f64) < 0.05 * r * 10_000_000.0 => 0.1,
        _ => 0.5,
    }
}

/// Recency-weighted (half-life 60 days) engagement per title, capped so one series cannot dominate.
pub fn play_weights(plays: &[Play], now: i64) -> Vec<(String, f32)> {
    let mut sums: HashMap<&str, f32> = HashMap::new();
    for p in plays {
        let days = (now - p.updated_at).max(0) as f32 / 86_400.0;
        let recency = 0.5_f32.powf(days / HALF_LIFE_DAYS);
        *sums.entry(p.title.as_str()).or_default() += recency * engagement(p);
    }
    sums.into_iter()
        .map(|(title, w)| (title.to_owned(), w.min(TITLE_CAP)))
        .collect()
}

/// Titles already finished or in progress: never recommended on Home.
pub fn seen(plays: &[Play]) -> HashSet<String> {
    plays
        .iter()
        .filter(|p| p.completed || p.position_ticks > 0)
        .map(|p| p.title.clone())
        .collect()
}

/// The title watched last, not counting what was only opened for a moment.
pub fn latest(plays: &[Play]) -> Option<&str> {
    plays
        .iter()
        .filter(|p| engagement(p) > 0.1)
        .max_by_key(|p| p.updated_at)
        .map(|p| p.title.as_str())
}

/// Parts of a film series that come before a part already seen: nobody goes back to them next.
pub fn earlier_parts(lib: &Library, seen: &HashSet<String>) -> Vec<String> {
    let seen: Vec<&Features> = seen.iter().filter_map(|id| lib.get(id)).collect();
    lib.titles
        .iter()
        .filter(|f| {
            seen.iter()
                .any(|s| f.year < s.year && f.collections.iter().any(|c| s.collections.contains(c)))
        })
        .map(|f| f.id.clone())
        .collect()
}

/// Titles with a completed play: ranked lower in `similar`.
pub fn completed(plays: &[Play]) -> HashSet<String> {
    plays
        .iter()
        .filter(|p| p.completed)
        .map(|p| p.title.clone())
        .collect()
}

pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}

/// Playback rows of one profile, with episodes mapped to their show.
pub async fn plays(s: &AppState, profile: &str) -> Result<Vec<Play>> {
    #[allow(clippy::type_complexity)]
    let rows: Vec<(Option<String>, i64, i64, i64, Option<f64>)> = sqlx::query_as(
        "SELECT CASE WHEN i.kind='episode' THEN se.show_id ELSE i.id END,h.position_ticks,h.completed,h.updated_at,i.runtime_seconds FROM playback_history h JOIN media_items i ON i.id=h.media_item_id AND i.available=1 LEFT JOIN episodes e ON e.id=i.id LEFT JOIN seasons se ON se.id=e.season_id WHERE h.profile_id=?",
    )
    .bind(profile)
    .fetch_all(&s.pool)
    .await?;
    Ok(rows
        .into_iter()
        .filter_map(
            |(title, position_ticks, completed, updated_at, runtime_seconds)| {
                Some(Play {
                    title: title?,
                    position_ticks,
                    completed: completed != 0,
                    updated_at,
                    runtime_seconds,
                })
            },
        )
        .collect())
}

/// Loads every available movie and show with three set-based queries.
pub async fn load(pool: &sqlx::SqlitePool) -> Result<Library> {
    #[allow(clippy::type_complexity)]
    let raw: Vec<(String, i64, Option<i64>, Option<f64>, Option<String>, Option<String>)> =
        sqlx::query_as(
            "SELECT i.id,i.is_anime,i.year,i.rating,i.plot,m.genres_json FROM media_items i JOIN movies m ON m.id=i.id WHERE i.available=1 UNION ALL SELECT s.id,max(i.is_anime),s.year,avg(i.rating),s.overview,s.genres_json FROM shows s JOIN seasons se ON se.show_id=s.id JOIN episodes e ON e.season_id=se.id JOIN media_items i ON i.id=e.id AND i.available=1 GROUP BY s.id",
        )
        .fetch_all(pool)
        .await?;
    // Series people are stored on episodes: aggregate them onto the show.
    let people: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT DISTINCT COALESCE(se.show_id,ip.item_id),ip.name,ip.role FROM item_people ip JOIN media_items i ON i.id=ip.item_id AND i.available=1 LEFT JOIN episodes e ON e.id=ip.item_id LEFT JOIN seasons se ON se.id=e.season_id WHERE ip.role IN('Actor','Director')",
    )
    .fetch_all(pool)
    .await?;
    let members: Vec<(String, String)> =
        sqlx::query_as("SELECT collection_id,movie_id FROM collection_members")
            .fetch_all(pool)
            .await?;
    let raw = raw
        .into_iter()
        .map(|(id, anime, year, rating, overview, genres)| RawTitle {
            id,
            anime: anime == 1,
            year,
            rating,
            overview: overview.unwrap_or_default(),
            genres_json: genres.unwrap_or_else(|| "[]".into()),
        })
        .collect();
    Ok(Library::new(raw, &members, &people))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NOW: i64 = 1_000_000_000;

    fn genres(names: &[&str]) -> String {
        json!(
            names
                .iter()
                .map(|n| json!({ "name": n }))
                .collect::<Vec<_>>()
        )
        .to_string()
    }

    fn raw(id: &str, genres_json: String) -> RawTitle {
        RawTitle {
            id: id.into(),
            anime: false,
            year: Some(2000),
            rating: None,
            overview: String::new(),
            genres_json,
        }
    }

    fn person(id: &str, name: &str, role: &str) -> (String, String, String) {
        (id.into(), name.into(), role.into())
    }

    fn set(ids: &[&str]) -> HashSet<String> {
        ids.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn rare_genre_beats_common_genre() {
        let mut titles = vec![
            raw("a", genres(&["Drama", "Horror"])),
            raw("b", genres(&["Horror"])),
            raw("c", genres(&["Drama"])),
        ];
        for i in 0..7 {
            titles.push(raw(&format!("f{i}"), genres(&["Drama"])));
        }
        let lib = Library::new(titles, &[], &[]);
        let seed = Seed::of(lib.get("a").unwrap());
        let b = score(&seed, lib.get("b").unwrap(), &lib);
        let c = score(&seed, lib.get("c").unwrap(), &lib);
        assert!(b > c, "rare Horror {b} should beat common Drama {c}");
    }

    #[test]
    fn shared_director_beats_shared_common_genre() {
        let mut titles = vec![
            raw("a", genres(&["Drama", "Thriller"])),
            raw("d", genres(&[])),
            raw("e", genres(&["Drama"])),
        ];
        for i in 0..6 {
            titles.push(raw(&format!("f{i}"), genres(&["Drama"])));
        }
        let people = [
            person("a", "Nolan", "Director"),
            person("d", "Nolan", "Director"),
        ];
        let lib = Library::new(titles, &[], &people);
        let seed = Seed::of(lib.get("a").unwrap());
        let director = score(&seed, lib.get("d").unwrap(), &lib);
        let genre = score(&seed, lib.get("e").unwrap(), &lib);
        assert!(director > genre, "director {director} vs genre {genre}");
    }

    #[test]
    fn german_and_english_genres_match() {
        let lib = Library::new(
            vec![
                raw("a", genres(&["Komödie", "Abenteuer"])),
                raw("b", genres(&["Comedy", "Adventure"])),
            ],
            &[],
            &[],
        );
        let (a, b) = (lib.get("a").unwrap(), lib.get("b").unwrap());
        assert!(a.genres.contains_key("comedy") && a.genres.contains_key("adventure"));
        assert!(score(&Seed::of(a), b, &lib) > GENRE_W * 0.99);
    }

    #[test]
    fn collection_bonus_is_capped_at_four_in_results() {
        let titles = vec![
            raw("s", genres(&["Drama"])),
            raw("m1", genres(&[])),
            raw("m2", genres(&[])),
            raw("m3", genres(&[])),
            raw("m4", genres(&[])),
            raw("m5", genres(&[])),
            raw("m6", genres(&[])),
        ];
        let members: Vec<(String, String)> = ["s", "m1", "m2", "m3", "m4", "m5", "m6"]
            .iter()
            .map(|m| ("c1".to_string(), m.to_string()))
            .collect();
        let lib = Library::new(titles, &members, &[]);
        let seed = Seed::of(lib.get("s").unwrap());
        let ids = rank(&lib, &seed, &set(&["s"]), &HashSet::new(), 12);
        assert_eq!(ids.len(), FRANCHISE_CAP);
    }

    #[test]
    fn a_seen_part_hides_the_parts_before_it() {
        let mut titles = vec![
            raw("one", genres(&["Drama"])),
            raw("two", genres(&["Drama"])),
            raw("three", genres(&["Drama"])),
            raw("other", genres(&["Drama"])),
        ];
        for (title, year) in titles.iter_mut().zip([2001, 2003, 2005, 1999]) {
            title.year = Some(year);
        }
        let members = ["one", "two", "three"].map(|m| ("c".to_string(), m.to_string()));
        let lib = Library::new(titles, &members, &[]);
        assert_eq!(earlier_parts(&lib, &set(&["two"])), ["one"]);
    }

    #[test]
    fn a_title_opened_for_a_moment_is_not_the_latest() {
        let play = |title: &str, seconds: i64, updated_at: i64| Play {
            title: title.into(),
            position_ticks: seconds * 10_000_000,
            completed: false,
            updated_at,
            runtime_seconds: Some(1000.0),
        };
        let plays = [play("watched", 500, NOW), play("opened", 10, NOW + 60)];
        assert_eq!(latest(&plays), Some("watched"));
        assert_eq!(latest(&plays[1..]), None);
    }

    #[test]
    fn unrelated_title_is_not_returned() {
        let mut unrelated = raw("u", genres(&["Musik"]));
        unrelated.year = Some(1950);
        unrelated.rating = Some(5.0);
        let lib = Library::new(vec![raw("s", genres(&["Horror"])), unrelated], &[], &[]);
        let seed = Seed::of(lib.get("s").unwrap());
        assert!(rank(&lib, &seed, &set(&["s"]), &HashSet::new(), 12).is_empty());
        assert!(rank(&lib, &Seed::default(), &HashSet::new(), &HashSet::new(), 12).is_empty());
    }

    #[test]
    fn taste_weights_follow_recency_and_engagement() {
        let play = |title: &str,
                    completed: bool,
                    position_ticks: i64,
                    updated_at: i64,
                    runtime: Option<f64>| Play {
            title: title.into(),
            position_ticks,
            completed,
            updated_at,
            runtime_seconds: runtime,
        };
        let plays = vec![
            play("x", true, 0, NOW, None),
            play("y", true, 0, NOW - 60 * 86_400, None),
            play("z", false, 50 * 10_000_000, NOW, Some(100.0)),
            play("w", false, 10_000_000, NOW, Some(100.0)),
        ];
        let w: HashMap<String, f32> = play_weights(&plays, NOW).into_iter().collect();
        assert!((w["x"] - 1.0).abs() < 1e-4);
        assert!((w["y"] - 0.5).abs() < 1e-4, "60 days old is half weight");
        assert!((w["z"] - 0.5).abs() < 1e-4);
        assert!((w["w"] - 0.1).abs() < 1e-4, "under 5 percent counts little");
    }

    #[test]
    fn long_series_is_capped() {
        let plays: Vec<Play> = (0..10)
            .map(|_| Play {
                title: "show".into(),
                position_ticks: 0,
                completed: true,
                updated_at: NOW,
                runtime_seconds: None,
            })
            .collect();
        let w: HashMap<String, f32> = play_weights(&plays, NOW).into_iter().collect();
        assert!((w["show"] - TITLE_CAP).abs() < 1e-4);
    }
}

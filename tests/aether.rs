//! AETHER integration tests: migration, access checks, classification, resolver memory.
//!
//! Default tests need no FFmpeg: subtitles are sidecar files and audio streams are
//! injected into the synthetic catalog. Tests marked `ignored` generate real media
//! with FFmpeg in a temporary directory. No test touches a configured library.
use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode},
};
use kodiac::{AppState, aether, auth, config::Config, db, router, scanner};
use serde_json::{Value, json};
use std::{
    net::{IpAddr, Ipv4Addr},
    path::{Path, PathBuf},
};
use tempfile::TempDir;
use tower::ServiceExt;

struct Fixture {
    dir: TempDir,
    state: AppState,
    app: Router,
    token: String,
}

fn srt_time(seconds: f64) -> String {
    let ms = (seconds * 1000.0).round() as u64;
    format!(
        "{:02}:{:02}:{:02},{:03}",
        ms / 3_600_000,
        ms / 60_000 % 60,
        ms / 1000 % 60,
        ms % 1000
    )
}
/// About 300 dialogue cues across 24 minutes.
fn full_srt() -> String {
    (0..300)
        .map(|n| {
            let start = n as f64 * 4.7 + 1.0;
            format!(
                "{}\n{} --> {}\nDas ist Dialogzeile {n}.\n\n",
                n + 1,
                srt_time(start),
                srt_time(start + 2.5)
            )
        })
        .collect()
}
/// The same dialogue with a sound description every sixth cue.
fn sdh_srt() -> String {
    (0..300)
        .map(|n| {
            let start = n as f64 * 4.7 + 1.0;
            let text = if n % 6 == 0 {
                "[Tür knallt]".to_owned()
            } else {
                format!("Das ist Dialogzeile {n}.")
            };
            format!(
                "{}\n{} --> {}\n{text}\n\n",
                n + 1,
                srt_time(start),
                srt_time(start + 2.5)
            )
        })
        .collect()
}
/// Fifteen positioned sign cues.
fn signs_srt() -> String {
    (0..15)
        .map(|n| {
            let start = n as f64 * 90.0 + 20.0;
            format!(
                "{}\n{} --> {}\n{{\\an8}}SCHILD {n}\n\n",
                n + 1,
                srt_time(start),
                srt_time(start + 3.0)
            )
        })
        .collect()
}
fn signs_ass() -> String {
    let mut ass = String::from(
        "[Script Info]\nScriptType: v4.00+\nPlayResX: 640\nPlayResY: 360\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Sign,Kodiac Test Sans,36,&H0000FFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,0,8,10,10,10,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n",
    );
    for n in 0..15 {
        let start = n as f64 * 90.0 + 1.0;
        let stamp = |s: f64| {
            format!(
                "{}:{:02}:{:05.2}",
                (s / 3600.0) as u32,
                (s / 60.0) as u32 % 60,
                s % 60.0
            )
        };
        ass.push_str(&format!(
            "Dialogue: 0,{},{},Sign,,0,0,0,,{{\\pos(320,60)\\c&H00FF00&}}SCHILD {n}\n",
            stamp(start),
            stamp(start + 60.0)
        ));
    }
    ass
}

impl Fixture {
    async fn new(ffprobe: &str, prepare: impl FnOnce(&Path)) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let media = dir.path().join("media");
        std::fs::create_dir(&media).unwrap();
        prepare(&media);
        let password = dir.path().join("password.secret");
        std::fs::write(&password, "a-test-password-only").unwrap();
        let config = Config {
            role: kodiac::config::Role::All,
            media_path: std::fs::canonicalize(media).unwrap(),
            bind: IpAddr::V4(Ipv4Addr::LOCALHOST),
            port: 0,
            db_path: dir.path().join("test.db"),
            admin_user: "admin".into(),
            admin_password_file: Some(password),
            ffmpeg: PathBuf::from("ffmpeg"),
            ffprobe: PathBuf::from(ffprobe),
            max_transcodes: 2,
            scan_interval_seconds: 0,
            transcode_max_seconds: 60,
            tmdb_token: None,
            tmdb_language: "en-US".into(),
            metadata_path: dir.path().join("metadata"),
            hw_accel: "software".into(),
            vaapi_device: "/dev/dri/renderD128".into(),
            secure_cookie: false,
            cors_origins: vec![],
        };
        let pool = db::connect(&config).await.unwrap();
        auth::bootstrap(&pool, &config).await.unwrap();
        let state = AppState::new(pool, config).await.unwrap();
        scanner::scan(&state).await.unwrap();
        let app = router(state.clone()).unwrap();
        let mut fixture = Self {
            dir,
            state,
            app,
            token: String::new(),
        };
        fixture.token = fixture.login("admin", "a-test-password-only").await;
        fixture
    }
    /// A series folder with two episodes and three German sidecar subtitle tracks each.
    async fn sidecars() -> Self {
        let fixture = Self::new("/nonexistent/ffprobe", |media| {
            let season = media.join("Anime/Sternenfahrt/Season 1");
            std::fs::create_dir_all(&season).unwrap();
            for episode in 1..=2 {
                let stem = format!("Sternenfahrt - S01E0{episode}");
                std::fs::write(season.join(format!("{stem}.mkv")), b"not really matroska").unwrap();
                std::fs::write(season.join(format!("{stem}.deu.srt")), full_srt()).unwrap();
                std::fs::write(season.join(format!("{stem}.deu.2.srt")), signs_srt()).unwrap();
                std::fs::write(season.join(format!("{stem}.deu.3.srt")), sdh_srt()).unwrap();
            }
            std::fs::write(media.join("Solo Film (2020).mp4"), b"0123456789").unwrap();
        })
        .await;
        // ffprobe is absent here, so give the episodes a Japanese and a German audio stream.
        let rows: Vec<(String, String)> =
            sqlx::query_as("SELECT id,streams_json FROM media_items WHERE kind='episode'")
                .fetch_all(&fixture.state.pool)
                .await
                .unwrap();
        assert_eq!(rows.len(), 2);
        for (id, streams) in rows {
            let mut streams: Vec<Value> = serde_json::from_str(&streams).unwrap();
            for stream in &mut streams {
                stream["index"] = json!(stream["index"].as_u64().unwrap() + 3);
            }
            let mut all = vec![
                json!({"index":0,"codec_type":"video","codec_name":"h264"}),
                json!({"index":1,"codec_type":"audio","codec_name":"aac","channels":2,"tags":{"language":"jpn"},"disposition":{"default":1}}),
                json!({"index":2,"codec_type":"audio","codec_name":"aac","channels":2,"tags":{"language":"ger"},"disposition":{"default":0}}),
            ];
            all.extend(streams);
            sqlx::query("UPDATE media_items SET streams_json=?,runtime_seconds=1440 WHERE id=?")
                .bind(Value::Array(all).to_string())
                .bind(id)
                .execute(&fixture.state.pool)
                .await
                .unwrap();
        }
        fixture
    }
    async fn login(&self, username: &str, password: &str) -> String {
        let response = self
            .app
            .clone()
            .oneshot(
                Request::post("/Users/AuthenticateByName")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({"Username":username,"Pw":password}).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        value(response).await["AccessToken"]
            .as_str()
            .unwrap()
            .to_owned()
    }
    async fn send(
        &self,
        token: Option<&str>,
        method: &str,
        path: &str,
        body: Value,
    ) -> axum::response::Response {
        let mut request = Request::builder()
            .method(method)
            .uri(path)
            .header("content-type", "application/json");
        if let Some(token) = token {
            request = request.header("x-emby-token", token);
        }
        self.app
            .clone()
            .oneshot(
                request
                    .body(if body.is_null() {
                        Body::empty()
                    } else {
                        Body::from(body.to_string())
                    })
                    .unwrap(),
            )
            .await
            .unwrap()
    }
    async fn request(&self, method: &str, path: &str, body: Value) -> axum::response::Response {
        self.send(Some(&self.token), method, path, body).await
    }
    async fn json(&self, method: &str, path: &str, body: Value) -> Value {
        let response = self.request(method, path, body).await;
        assert!(
            response.status().is_success(),
            "{method} {path}: {}",
            response.status()
        );
        value(response).await
    }
    async fn analyse_all(&self) {
        for _ in 0..200 {
            if !aether::worker::run_once(&self.state).await.unwrap() {
                return;
            }
        }
        panic!("background analysis did not settle");
    }
    async fn episode(&self, number: i64) -> String {
        sqlx::query_scalar("SELECT id FROM media_items WHERE kind='episode' AND episode=?")
            .bind(number)
            .fetch_one(&self.state.pool)
            .await
            .unwrap()
    }
    async fn default_profile(&self) -> String {
        self.json("GET", "/api/v1/profiles", Value::Null).await["items"][0]["id"]
            .as_str()
            .unwrap()
            .to_owned()
    }
    /// Create a regular account and return its token.
    async fn second_account(&self) -> String {
        let response = self
            .request(
                "POST",
                "/api/v1/users",
                json!({"username":"guest","password":"another-test-password","is_admin":false}),
            )
            .await;
        assert!(response.status().is_success(), "{}", response.status());
        self.login("guest", "another-test-password").await
    }
}
async fn value(response: axum::response::Response) -> Value {
    serde_json::from_slice(
        &to_bytes(response.into_body(), 4 * 1024 * 1024)
            .await
            .unwrap(),
    )
    .unwrap()
}
fn role_of(autopilot: &Value, index: u64) -> &str {
    autopilot["subtitles"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["index"] == index)
        .unwrap()["role"]
        .as_str()
        .unwrap()
}
fn index_with_role(autopilot: &Value, role: &str) -> u64 {
    autopilot["subtitles"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["role"] == role)
        .unwrap_or_else(|| panic!("no {role} track in {}", autopilot["subtitles"]))["index"]
        .as_u64()
        .unwrap()
}

/// The three scenarios from the brief on whatever fixture provides two audio and three subtitle tracks.
async fn dub_original_and_next_episode(f: &Fixture) {
    let profile = f.default_profile().await;
    let (first, second) = (f.episode(1).await, f.episode(2).await);
    f.json(
        "PUT",
        &format!("/api/v1/profiles/{profile}/playback-rules"),
        json!({"scope":"global","audio_language":"deu"}),
    )
    .await;
    // Roles come from content alone: the tracks carry no titles and no forced flag.
    let dub = f
        .json(
            "GET",
            &format!("/api/v1/items/{first}/autopilot"),
            Value::Null,
        )
        .await;
    assert_eq!(dub["analysed"], true);
    let (full, signs, sdh) = (
        index_with_role(&dub, "full"),
        index_with_role(&dub, "signs_songs"),
        index_with_role(&dub, "sdh"),
    );
    assert_eq!(dub["subtitles"].as_array().unwrap().len(), 3);
    for track in dub["subtitles"].as_array().unwrap() {
        assert_eq!(track["decided_by"], "content", "{track}");
        assert_eq!(track["language"], "deu");
    }
    // Scenario 1, dub: German audio, signs and songs only.
    assert_eq!(dub["decision"]["audio_ordinal"], 1);
    assert_eq!(dub["decision"]["audio_language"], "deu");
    assert_eq!(dub["decision"]["subtitle_index"], signs);
    assert_eq!(dub["decision"]["subtitle_status"], "Auto · Signs & Songs");
    // Scenario 2, original audio: the viewer switches to Japanese by hand.
    let original = f
        .json(
            "POST",
            &format!("/api/v1/items/{first}/autopilot/choice"),
            json!({"profile_id":profile,"audio_ordinal":0}),
        )
        .await;
    assert_eq!(original["decision"]["audio_ordinal"], 0);
    assert_eq!(original["decision"]["subtitle_index"], full);
    assert_eq!(original["decision"]["subtitle_role"], "full");
    assert_eq!(
        original["decision"]["audio_status"],
        "Original audio · Japanese · Remembered for this series"
    );
    // Scenario 3: the next episode inherits the choice without any request from the client.
    let next = f
        .json(
            "GET",
            &format!("/api/v1/items/{second}/autopilot?profile_id={profile}"),
            Value::Null,
        )
        .await;
    assert_eq!(next["decision"]["audio_ordinal"], 0);
    assert_eq!(next["decision"]["subtitle_role"], "full");
    assert_eq!(
        role_of(&next, next["decision"]["subtitle_index"].as_u64().unwrap()),
        "full"
    );
    assert_eq!(next["remembers_series"], true);
    // A manual subtitle change is remembered too, and SDH was never chosen on its own.
    let off = f
        .json(
            "POST",
            &format!("/api/v1/items/{second}/autopilot/choice"),
            json!({"subtitles_off":true}),
        )
        .await;
    assert_eq!(off["decision"]["subtitle_index"], Value::Null);
    let back = f
        .json(
            "GET",
            &format!("/api/v1/items/{first}/autopilot"),
            Value::Null,
        )
        .await;
    assert_eq!(back["decision"]["subtitle_index"], Value::Null);
    assert_eq!(
        back["decision"]["subtitle_status"],
        "Off · Remembered for this series"
    );
    let picked = f
        .json(
            "POST",
            &format!("/api/v1/items/{first}/autopilot/choice"),
            json!({"subtitle_index":sdh}),
        )
        .await;
    assert_eq!(
        picked["decision"]["effective"]["subtitle_mode"],
        "always_full"
    );
    // Another profile of the same account is unaffected.
    let other = f
        .json("POST", "/api/v1/profiles", json!({"name":"Kino"}))
        .await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let untouched = f
        .json(
            "GET",
            &format!("/api/v1/items/{first}/autopilot?profile_id={other}"),
            Value::Null,
        )
        .await;
    assert_eq!(untouched["decision"]["effective"]["audio_scope"], "default");
    // Clearing the remembered series restores the global rule.
    let rules = f
        .json(
            "GET",
            &format!("/api/v1/profiles/{profile}/playback-rules"),
            Value::Null,
        )
        .await;
    let series = rules["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["scope"] == "series")
        .unwrap()
        .clone();
    assert_eq!(series["origin"], "learned");
    assert_eq!(series["title"], "Sternenfahrt");
    let cleared = f
        .request(
            "DELETE",
            &format!(
                "/api/v1/profiles/{profile}/playback-rules?scope=series&scope_key={}",
                series["scope_key"].as_str().unwrap()
            ),
            Value::Null,
        )
        .await;
    assert_eq!(cleared.status(), StatusCode::NO_CONTENT);
    let restored = f
        .json(
            "GET",
            &format!("/api/v1/items/{second}/autopilot"),
            Value::Null,
        )
        .await;
    assert_eq!(restored["decision"]["audio_ordinal"], 1);
    assert_eq!(restored["decision"]["subtitle_index"], signs);
}

#[tokio::test]
async fn sidecar_tracks_are_classified_and_series_choices_carry_to_the_next_episode() {
    let f = Fixture::sidecars().await;
    // Before analysis nothing is hidden and nothing is guessed from content.
    let first = f.episode(1).await;
    let early = f
        .json(
            "GET",
            &format!("/api/v1/items/{first}/autopilot"),
            Value::Null,
        )
        .await;
    assert_eq!(early["analysed"], false);
    assert_eq!(early["subtitles"].as_array().unwrap().len(), 3);
    assert!(
        early["subtitles"]
            .as_array()
            .unwrap()
            .iter()
            .all(|t| t["role"] == "full" && t["decided_by"] == "default")
    );
    f.analyse_all().await;
    dub_original_and_next_episode(&f).await;
    // Stored metrics are plausible and the movie without subtitles is marked analysed.
    let rows: Vec<(String, i64, f64, f64, f64)> = sqlx::query_as("SELECT role,cue_count,lines_per_minute,positioned_ratio,sdh_ratio FROM subtitle_track_roles WHERE media_item_id=? ORDER BY cue_count,role")
        .bind(&first).fetch_all(&f.state.pool).await.unwrap();
    assert_eq!(rows[0].0, "signs_songs");
    // Only the sampled window of the long file counts.
    assert_eq!((rows[0].1, rows[0].3), (4, 1.0));
    assert!(rows[1].2 > 12.0 && rows[2].2 > 12.0);
    assert!(rows.iter().any(|r| r.0 == "sdh" && r.4 > 0.15));
    let analysed: i64 = sqlx::query_scalar("SELECT count(*) FROM subtitle_analysis")
        .fetch_one(&f.state.pool)
        .await
        .unwrap();
    assert_eq!(analysed, 3);
    // Re-running is idempotent, and a changed sidecar set is analysed again.
    assert!(!aether::worker::run_once(&f.state).await.unwrap());
    sqlx::query("UPDATE media_items SET streams_json=json_remove(streams_json,'$[5]') WHERE id=?")
        .bind(&first)
        .execute(&f.state.pool)
        .await
        .unwrap();
    assert!(aether::worker::run_once(&f.state).await.unwrap());
    let remaining: i64 =
        sqlx::query_scalar("SELECT count(*) FROM subtitle_track_roles WHERE media_item_id=?")
            .bind(&first)
            .fetch_one(&f.state.pool)
            .await
            .unwrap();
    assert_eq!(remaining, 2);
}

#[tokio::test]
async fn foreign_profiles_missing_items_and_regular_accounts_are_refused() {
    let f = Fixture::sidecars().await;
    let profile = f.default_profile().await;
    let first = f.episode(1).await;
    let guest = f.second_account().await;
    let guest_profile = value(
        f.send(Some(&guest), "GET", "/api/v1/profiles", Value::Null)
            .await,
    )
    .await["items"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_ne!(profile, guest_profile);
    let rules = format!("/api/v1/profiles/{profile}/playback-rules");
    // A session may never read or change another account's profile.
    for (method, path, body) in [
        (
            "GET",
            format!("/api/v1/items/{first}/autopilot?profile_id={profile}"),
            Value::Null,
        ),
        (
            "POST",
            format!("/api/v1/items/{first}/autopilot/choice"),
            json!({"profile_id":profile,"audio_ordinal":0}),
        ),
        ("GET", rules.clone(), Value::Null),
        (
            "PUT",
            rules.clone(),
            json!({"scope":"global","subtitle_mode":"off"}),
        ),
        ("DELETE", format!("{rules}?scope=global"), Value::Null),
    ] {
        let response = f.send(Some(&guest), method, &path, body).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{method} {path}");
    }
    let untouched: i64 = sqlx::query_scalar("SELECT count(*) FROM playback_rules")
        .fetch_one(&f.state.pool)
        .await
        .unwrap();
    assert_eq!(untouched, 0);
    // The guest can use its own profile, and the result does not leak into the administrator's.
    let own = f
        .send(
            Some(&guest),
            "POST",
            &format!("/api/v1/items/{first}/autopilot/choice"),
            json!({"audio_ordinal":1}),
        )
        .await;
    assert_eq!(own.status(), StatusCode::OK);
    let admin = f
        .json(
            "GET",
            &format!("/api/v1/items/{first}/autopilot"),
            Value::Null,
        )
        .await;
    assert_eq!(admin["decision"]["effective"]["audio_scope"], "default");
    // Library hints are administrator data.
    assert_eq!(
        f.send(
            Some(&guest),
            "GET",
            "/api/v1/settings/library-hints",
            Value::Null
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        f.request("GET", "/api/v1/settings/library-hints", Value::Null)
            .await
            .status(),
        StatusCode::OK
    );
    // No session, unknown and unavailable items.
    for path in [
        format!("/api/v1/items/{first}/autopilot"),
        rules.clone(),
        "/api/v1/settings/library-hints".to_owned(),
    ] {
        assert_eq!(
            f.send(None, "GET", &path, Value::Null).await.status(),
            StatusCode::UNAUTHORIZED,
            "{path}"
        );
    }
    assert_eq!(
        f.request("GET", "/api/v1/items/does-not-exist/autopilot", Value::Null)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    sqlx::query("UPDATE media_items SET available=0 WHERE id=?")
        .bind(&first)
        .execute(&f.state.pool)
        .await
        .unwrap();
    assert_eq!(
        f.request(
            "GET",
            &format!("/api/v1/items/{first}/autopilot"),
            Value::Null
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    // A catalog row pointing outside the media root is not served either.
    let second = f.episode(2).await;
    let outside = f.dir.path().join("outside.mkv");
    std::fs::write(&outside, b"x").unwrap();
    sqlx::query("UPDATE media_items SET path=? WHERE id=?")
        .bind(outside.to_string_lossy())
        .bind(&second)
        .execute(&f.state.pool)
        .await
        .unwrap();
    assert_eq!(
        f.request(
            "GET",
            &format!("/api/v1/items/{second}/autopilot"),
            Value::Null
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn rule_input_is_validated_and_legacy_preferences_still_apply() {
    let f = Fixture::sidecars().await;
    f.analyse_all().await;
    let profile = f.default_profile().await;
    let first = f.episode(1).await;
    let rules = format!("/api/v1/profiles/{profile}/playback-rules");
    for body in [
        json!({"scope":"planet"}),
        json!({"scope":"global","scope_key":"x"}),
        json!({"scope":"series","scope_key":"no-such-show"}),
        json!({"scope":"genre","scope_key":"drama"}),
        json!({"scope":"global","subtitle_mode":"sometimes"}),
        json!({"scope":"global","audio_language":"d"}),
        json!({"scope":"global","audio_language":"de1"}),
    ] {
        assert_eq!(
            f.request("PUT", &rules, body.clone()).await.status(),
            StatusCode::BAD_REQUEST,
            "{body}"
        );
    }
    for body in [
        json!({"audio_ordinal":9}),
        json!({"subtitle_index":99}),
        json!({"subtitle_index":3,"subtitles_off":true}),
    ] {
        assert_eq!(
            f.request(
                "POST",
                &format!("/api/v1/items/{first}/autopilot/choice"),
                body.clone()
            )
            .await
            .status(),
            StatusCode::BAD_REQUEST,
            "{body}"
        );
    }
    // An account that saved 0008 preferences keeps their meaning: "off" stays off.
    f.json("PUT", "/api/v1/preferences", json!({"audio_language_preference":"jpn","subtitle_mode":"off","home_sections":["continue"]})).await;
    let legacy = f
        .json(
            "GET",
            &format!("/api/v1/items/{first}/autopilot"),
            Value::Null,
        )
        .await;
    assert_eq!(legacy["decision"]["effective"]["subtitle_scope"], "account");
    assert_eq!(legacy["decision"]["subtitle_index"], Value::Null);
    assert_eq!(legacy["decision"]["audio_ordinal"], 0);
    // An anime genre rule outranks it; a two-letter code is normalized.
    f.json("PUT", &rules, json!({"scope":"genre","scope_key":"anime","audio_language":"de","subtitle_mode":"always_full","night_mode":true})).await;
    let genre = f
        .json(
            "GET",
            &format!("/api/v1/items/{first}/autopilot"),
            Value::Null,
        )
        .await;
    assert_eq!(genre["decision"]["effective"]["audio_scope"], "genre");
    assert_eq!(genre["decision"]["audio_language"], "deu");
    assert_eq!(genre["decision"]["subtitle_role"], "full");
    assert_eq!(genre["decision"]["night_mode"], true);
    // Night mode toggled in the player is remembered profile-wide, movies remember no tracks.
    let movie: String = sqlx::query_scalar("SELECT id FROM media_items WHERE kind='movie'")
        .fetch_one(&f.state.pool)
        .await
        .unwrap();
    let toggled = f
        .json(
            "POST",
            &format!("/api/v1/items/{movie}/autopilot/choice"),
            json!({"night_mode":true}),
        )
        .await;
    assert_eq!(toggled["decision"]["night_mode"], true);
    assert_eq!(toggled["remembers_series"], false);
    let stored: Vec<(String, String)> =
        sqlx::query_as("SELECT scope,origin FROM playback_rules WHERE profile_id=? ORDER BY scope")
            .bind(&profile)
            .fetch_all(&f.state.pool)
            .await
            .unwrap();
    assert_eq!(
        stored,
        [
            ("genre".to_owned(), "explicit".to_owned()),
            ("global".to_owned(), "learned".to_owned())
        ]
    );
}

#[tokio::test]
async fn palettes_ride_along_in_catalog_responses_and_cascade_with_their_owner() {
    let f = Fixture::sidecars().await;
    let movie: String = sqlx::query_scalar("SELECT id FROM media_items WHERE kind='movie'")
        .fetch_one(&f.state.pool)
        .await
        .unwrap();
    let poster = f.state.config.media_path.join("poster.jpg");
    std::fs::write(&poster, b"jpeg placeholder").unwrap();
    sqlx::query("UPDATE media_items SET poster_path=? WHERE id=?")
        .bind(poster.to_string_lossy())
        .bind(&movie)
        .execute(&f.state.pool)
        .await
        .unwrap();
    let before = f.json("GET", "/api/v1/movies", Value::Null).await;
    assert!(before["items"][0].get("artwork").is_none());
    let (hash, palette) = aether::artwork::analyse(2, 3, &[200u8, 60, 30].repeat(6)).unwrap();
    sqlx::query("INSERT INTO artwork_palettes(path,source_stamp,status,thumbhash,palette_json) VALUES(?,'s','ready',?,?)")
        .bind(poster.to_string_lossy()).bind(&hash).bind(palette.to_string()).execute(&f.state.pool).await.unwrap();
    for path in [
        "/api/v1/movies".to_owned(),
        format!("/api/v1/movies/{movie}"),
    ] {
        let body = f.json("GET", &path, Value::Null).await;
        let item = if body["items"].is_array() {
            &body["items"][0]
        } else {
            &body
        };
        assert_eq!(item["artwork"]["poster"]["hash"], hash.as_str(), "{path}");
        assert!(
            item["artwork"]["poster"]["palette"]["text_contrast"]
                .as_f64()
                .unwrap()
                >= 7.0
        );
        assert!(
            item["artwork"]["poster"]["palette"]["background"]["hex"]
                .as_str()
                .unwrap()
                .starts_with('#')
        );
        assert_eq!(item["artwork"]["backdrop"], Value::Null);
        // File paths never appear in catalog responses.
        assert!(!body.to_string().contains("poster.jpg"));
    }
    let home = f.json("GET", "/api/v1/hub/home", Value::Null).await;
    assert_eq!(
        home["recently_added"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == movie.as_str())
            .unwrap()["artwork"]["poster"]["hash"],
        hash.as_str()
    );
    // Undecodable artwork is recorded as failed once instead of being retried forever.
    f.analyse_all().await;
    let failed: i64 =
        sqlx::query_scalar("SELECT count(*) FROM artwork_palettes WHERE status='failed'")
            .fetch_one(&f.state.pool)
            .await
            .unwrap();
    assert_eq!(failed, 0, "the only artwork already has a palette");
    // Deleting an item removes its roles, analysis marker and container status.
    let first = f.episode(1).await;
    for table in [
        "subtitle_track_roles",
        "subtitle_analysis",
        "media_container_status",
    ] {
        let count: i64 = sqlx::query_scalar(&format!(
            "SELECT count(*) FROM {table} WHERE media_item_id=?"
        ))
        .bind(&first)
        .fetch_one(&f.state.pool)
        .await
        .unwrap();
        assert!(count > 0, "{table}");
    }
    sqlx::query("DELETE FROM media_items WHERE id=?")
        .bind(&first)
        .execute(&f.state.pool)
        .await
        .unwrap();
    for table in [
        "subtitle_track_roles",
        "subtitle_analysis",
        "media_container_status",
    ] {
        let count: i64 = sqlx::query_scalar(&format!(
            "SELECT count(*) FROM {table} WHERE media_item_id=?"
        ))
        .bind(&first)
        .fetch_one(&f.state.pool)
        .await
        .unwrap();
        assert_eq!(count, 0, "{table}");
    }
    let hints = f
        .json("GET", "/api/v1/settings/library-hints", Value::Null)
        .await;
    assert_eq!(hints["container"]["pending"], 0);
    assert!(
        !hints
            .to_string()
            .contains(&*f.state.config.media_path.to_string_lossy())
    );
}

fn ffmpeg(args: &[&str]) {
    let status = std::process::Command::new("ffmpeg")
        .args(["-v", "error", "-y"])
        .args(args)
        .status()
        .unwrap();
    assert!(status.success(), "ffmpeg {args:?}");
}
fn test_font() -> Option<PathBuf> {
    std::env::var_os("KODIAC_TEST_FONT")
        .map(PathBuf::from)
        .into_iter()
        .chain(
            [
                "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
                "/usr/share/fonts/dejavu/DejaVuSans.ttf",
                "/usr/share/fonts/TTF/DejaVuSans.ttf",
                "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
                "/System/Library/Fonts/Supplemental/Arial.ttf",
                "/Library/Fonts/Arial.ttf",
            ]
            .map(PathBuf::from),
        )
        .find(|p| p.is_file())
}
/// Two episodes of a real Matroska file: Japanese and German audio, three untitled German subtitle tracks.
fn real_series(media: &Path) {
    let season = media.join("Anime/Sternenfahrt/Season 1");
    std::fs::create_dir_all(&season).unwrap();
    let work = media.parent().unwrap();
    std::fs::write(work.join("full.srt"), full_srt()).unwrap();
    std::fs::write(work.join("signs.ass"), signs_ass()).unwrap();
    std::fs::write(work.join("sdh.srt"), sdh_srt()).unwrap();
    let first = season.join("Sternenfahrt - S01E01.mkv");
    let (full, signs, sdh) = (
        work.join("full.srt"),
        work.join("signs.ass"),
        work.join("sdh.srt"),
    );
    let mut args: Vec<String> = [
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=160x90:rate=2",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=330:sample_rate=48000",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=660:sample_rate=48000",
    ]
    .map(str::to_owned)
    .to_vec();
    for input in [&full, &signs, &sdh] {
        args.extend(["-i".to_owned(), input.to_string_lossy().into_owned()]);
    }
    args.extend(
        [
            "-map",
            "0:v",
            "-map",
            "1:a",
            "-map",
            "2:a",
            "-map",
            "3",
            "-map",
            "4",
            "-map",
            "5",
            "-t",
            "1440",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-g",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "48k",
            "-c:s:0",
            "srt",
            "-c:s:1",
            "ass",
            "-c:s:2",
            "srt",
            "-metadata:s:a:0",
            "language=jpn",
            "-metadata:s:a:1",
            "language=ger",
            "-disposition:a:0",
            "default",
            "-disposition:a:1",
            "0",
            "-metadata:s:s:0",
            "language=ger",
            "-metadata:s:s:1",
            "language=ger",
            "-metadata:s:s:2",
            "language=ger",
            "-disposition:s:0",
            "0",
            "-disposition:s:1",
            "0",
            "-disposition:s:2",
            "0",
        ]
        .map(str::to_owned),
    );
    if let Some(font) = test_font() {
        args.extend([
            "-attach".to_owned(),
            font.to_string_lossy().into_owned(),
            "-metadata:s:t:0".to_owned(),
            "mimetype=application/x-truetype-font".to_owned(),
            "-metadata:s:t:0".to_owned(),
            "filename=KodiacTestSans.ttf".to_owned(),
        ]);
    }
    args.push(first.to_string_lossy().into_owned());
    ffmpeg(&args.iter().map(String::as_str).collect::<Vec<_>>());
    std::fs::copy(&first, season.join("Sternenfahrt - S01E02.mkv")).unwrap();
}

#[tokio::test]
#[ignore = "requires ffmpeg and ffprobe on PATH"]
async fn real_matroska_roles_and_the_three_scenarios() {
    let f = Fixture::new("ffprobe", real_series).await;
    f.analyse_all().await;
    let first = f.episode(1).await;
    let autopilot = f
        .json(
            "GET",
            &format!("/api/v1/items/{first}/autopilot"),
            Value::Null,
        )
        .await;
    let audio = autopilot["audio"].as_array().unwrap();
    assert_eq!(
        audio
            .iter()
            .map(|a| a["language"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["jpn", "deu"]
    );
    let codecs: Vec<&str> = autopilot["subtitles"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["codec"].as_str().unwrap())
        .collect();
    assert_eq!(codecs, ["subrip", "ass", "subrip"]);
    assert_eq!(role_of(&autopilot, 3), "full");
    assert_eq!(role_of(&autopilot, 4), "signs_songs");
    assert_eq!(role_of(&autopilot, 5), "sdh");
    dub_original_and_next_episode(&f).await;
    // A healthy Matroska file written to a seekable output has cues.
    let status: Vec<String> = sqlx::query_scalar("SELECT status FROM media_container_status")
        .fetch_all(&f.state.pool)
        .await
        .unwrap();
    assert_eq!(status, ["ok", "ok"]);
    // The extraction scratch directory is removed again.
    let scratch = f.state.config.metadata_path.join("aether/tmp");
    assert!(
        std::fs::read_dir(&scratch)
            .map(|mut d| d.next().is_none())
            .unwrap_or(true)
    );
}

#[tokio::test]
#[ignore = "requires ffmpeg and ffprobe on PATH"]
async fn container_problems_and_artwork_palettes_from_real_files() {
    let f = Fixture::new("ffprobe", |media| {
        let source = [
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=160x90:rate=10",
            "-t",
            "4",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
        ];
        let path = |name: &str| media.join(name).to_string_lossy().into_owned();
        ffmpeg(&[&source[..], &[&path("Slow Start (2020).mp4")]].concat());
        ffmpeg(
            &[
                &source[..],
                &["-movflags", "+faststart", &path("Fast Start (2021).mp4")],
            ]
            .concat(),
        );
        ffmpeg(&[&source[..], &[&path("Indexed (2022).mkv")]].concat());
        // Matroska written to a pipe cannot seek back to add cues.
        let piped = std::process::Command::new("ffmpeg")
            .args(["-v", "error"])
            .args(source)
            .args(["-f", "matroska", "pipe:1"])
            .output()
            .unwrap();
        assert!(piped.status.success());
        std::fs::write(media.join("Piped (2023).mkv"), piped.stdout).unwrap();
        // Very bright, very dark and strongly saturated posters.
        for (name, color) in [
            ("Slow Start (2020)", "white"),
            ("Fast Start (2021)", "black"),
            ("Indexed (2022)", "0xff00ff"),
            ("Piped (2023)", "0x1e90ff"),
        ] {
            ffmpeg(&[
                "-f",
                "lavfi",
                "-i",
                &format!("color=c={color}:s=200x300"),
                "-frames:v",
                "1",
                &path(&format!("{name}-poster.jpg")),
            ]);
        }
        std::fs::write(media.join("broken.txt"), b"x").unwrap();
    })
    .await;
    // Catalog snapshot before analysis, to prove analysis writes nothing into the media directory.
    let listing = |root: &Path| {
        let mut files: Vec<(String, u64, std::time::SystemTime)> = std::fs::read_dir(root)
            .unwrap()
            .map(|e| {
                let e = e.unwrap();
                let m = e.metadata().unwrap();
                (
                    e.file_name().to_string_lossy().into_owned(),
                    m.len(),
                    m.modified().unwrap(),
                )
            })
            .collect();
        files.sort();
        files
    };
    let before = listing(&f.state.config.media_path);
    f.analyse_all().await;
    assert_eq!(before, listing(&f.state.config.media_path));
    let status: Vec<(String, String)> = sqlx::query_as("SELECT i.title,c.status FROM media_container_status c JOIN media_items i ON i.id=c.media_item_id ORDER BY i.title").fetch_all(&f.state.pool).await.unwrap();
    let expect = |title: &str| {
        status
            .iter()
            .find(|s| s.0 == title)
            .unwrap_or_else(|| panic!("{title} in {status:?}"))
            .1
            .clone()
    };
    assert_eq!(expect("Slow Start"), "moov_at_end");
    assert_eq!(expect("Fast Start"), "ok");
    assert_eq!(expect("Indexed"), "ok");
    assert_eq!(expect("Piped"), "mkv_no_cues");
    let hints = f
        .json("GET", "/api/v1/settings/library-hints", Value::Null)
        .await;
    assert_eq!(hints["container"]["counts"]["moov_at_end"], 1);
    assert_eq!(hints["container"]["counts"]["mkv_no_cues"], 1);
    assert_eq!(hints["container"]["items"].as_array().unwrap().len(), 2);
    // Every decoded poster produced a compliant palette.
    let palettes: Vec<(String, String)> =
        sqlx::query_as("SELECT path,palette_json FROM artwork_palettes WHERE status='ready'")
            .fetch_all(&f.state.pool)
            .await
            .unwrap();
    assert_eq!(palettes.len(), 4, "{palettes:?}");
    for (path, palette) in &palettes {
        let palette: Value = serde_json::from_str(palette).unwrap();
        assert!(
            palette["text_contrast"].as_f64().unwrap() >= 7.0,
            "{path} {palette}"
        );
        assert!(
            palette["accent_contrast"].as_f64().unwrap() >= 7.0,
            "{path} {palette}"
        );
    }
    let movies = f.json("GET", "/api/v1/movies", Value::Null).await;
    assert!(
        movies["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|m| m["artwork"]["poster"]["hash"].is_string())
    );
}

async fn bytes(response: axum::response::Response) -> Vec<u8> {
    to_bytes(response.into_body(), 64 * 1024 * 1024)
        .await
        .unwrap()
        .to_vec()
}

#[tokio::test]
async fn prewarm_is_authorized_bounded_and_throttled() {
    let f = Fixture::sidecars().await;
    let profile = f.default_profile().await;
    let (first, second) = (f.episode(1).await, f.episode(2).await);
    let guest = f.second_account().await;
    // Another account's profile, an unknown item and no session are refused before any file is opened.
    assert_eq!(
        f.send(
            Some(&guest),
            "POST",
            &format!("/api/v1/items/{first}/prewarm?profile_id={profile}"),
            Value::Null
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        f.request("POST", "/api/v1/items/nope/prewarm", Value::Null)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        f.send(
            None,
            "POST",
            &format!("/api/v1/items/{first}/prewarm"),
            Value::Null
        )
        .await
        .status(),
        StatusCode::UNAUTHORIZED
    );
    assert!(f.state.aether.prewarm.is_empty());
    let warm = f
        .json(
            "POST",
            &format!("/api/v1/items/{first}/prewarm"),
            Value::Null,
        )
        .await;
    assert_eq!(
        (warm["warmed"].clone(), warm["cached"].clone()),
        (json!(true), json!(false))
    );
    assert_eq!(warm["autopilot"]["subtitles"].as_array().unwrap().len(), 3);
    assert_eq!(
        f.json(
            "POST",
            &format!("/api/v1/items/{first}/prewarm"),
            Value::Null
        )
        .await["cached"],
        true
    );
    assert_eq!(f.state.aether.prewarm.len(), 1);
    // A row pointing outside the media root is refused and not cached.
    let outside = f.dir.path().join("outside.mkv");
    std::fs::write(&outside, b"x").unwrap();
    sqlx::query("UPDATE media_items SET path=? WHERE id=?")
        .bind(outside.to_string_lossy())
        .bind(&second)
        .execute(&f.state.pool)
        .await
        .unwrap();
    assert_eq!(
        f.request(
            "POST",
            &format!("/api/v1/items/{second}/prewarm"),
            Value::Null
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(f.state.aether.prewarm.len(), 1);
    // The per-account budget is 12 per window; the guest's budget is separate.
    let mut last = StatusCode::OK;
    for _ in 0..aether::prewarm::BUDGET {
        last = f
            .request(
                "POST",
                &format!("/api/v1/items/{first}/prewarm"),
                Value::Null,
            )
            .await
            .status();
    }
    assert_eq!(last, StatusCode::TOO_MANY_REQUESTS);
    let throttled = f
        .request(
            "POST",
            &format!("/api/v1/items/{first}/prewarm"),
            Value::Null,
        )
        .await;
    assert!(
        throttled.headers()["retry-after"]
            .to_str()
            .unwrap()
            .parse::<u64>()
            .unwrap()
            >= 1
    );
    assert_eq!(
        f.send(
            Some(&guest),
            "POST",
            &format!("/api/v1/items/{first}/prewarm"),
            Value::Null
        )
        .await
        .status(),
        StatusCode::OK
    );
    assert!(f.state.aether.prewarm.len() <= aether::prewarm::CAPACITY);
}

#[tokio::test]
async fn player_routes_validate_input_without_starting_processes() {
    let f = Fixture::sidecars().await;
    let first = f.episode(1).await;
    let permits = f.state.aether.aux_audio.available_permits();
    for query in [
        "audio_index=7",
        "start_seconds=-1",
        "start_seconds=nan",
        "start_seconds=9999999",
    ] {
        assert_eq!(
            f.request(
                "GET",
                &format!("/api/v1/items/{first}/audio?{query}"),
                Value::Null
            )
            .await
            .status(),
            StatusCode::BAD_REQUEST,
            "{query}"
        );
    }
    assert_eq!(
        f.send(
            None,
            "GET",
            &format!("/api/v1/items/{first}/audio"),
            Value::Null
        )
        .await
        .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        f.request("GET", "/api/v1/items/nope/audio", Value::Null)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(f.state.aether.aux_audio.available_permits(), permits);
    // Sidecar SubRip has no ASS styling; unknown streams do not exist.
    assert_eq!(
        f.request(
            "GET",
            &format!("/api/v1/items/{first}/subtitles/3/ass"),
            Value::Null
        )
        .await
        .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        f.request(
            "GET",
            &format!("/api/v1/items/{first}/subtitles/42/ass"),
            Value::Null
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    // Without a working ffprobe there are simply no fonts; the renderer falls back.
    assert_eq!(
        f.json("GET", &format!("/api/v1/items/{first}/fonts"), Value::Null)
            .await["items"],
        json!([])
    );
    assert_eq!(
        f.request(
            "GET",
            &format!("/api/v1/items/{first}/fonts/0"),
            Value::Null
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        f.send(
            None,
            "GET",
            &format!("/api/v1/items/{first}/fonts"),
            Value::Null
        )
        .await
        .status(),
        StatusCode::UNAUTHORIZED
    );
    // Night mode cannot be a byte-for-byte response, and an undecodable file fails cleanly.
    let night = f
        .request(
            "GET",
            &format!("/api/v1/items/{first}/stream?night=true"),
            Value::Null,
        )
        .await;
    assert_eq!(night.status(), StatusCode::BAD_GATEWAY);
    assert_eq!(f.state.transcodes.available_permits(), 2);
}

fn ffmpeg_output(args: &[&str]) -> String {
    let output = std::process::Command::new("ffmpeg")
        .args(["-hide_banner", "-nostats"])
        .args(args)
        .output()
        .unwrap();
    String::from_utf8_lossy(&output.stderr).into_owned() + &String::from_utf8_lossy(&output.stdout)
}
/// Integrated loudness and loudness range of a file, optionally of one time window.
fn loudness(path: &Path, window: Option<(f64, f64)>) -> (f64, f64) {
    let filter = match window {
        Some((from, to)) => format!("atrim={from}:{to},ebur128"),
        None => "ebur128".to_owned(),
    };
    let report = ffmpeg_output(&[
        "-i",
        &path.to_string_lossy(),
        "-af",
        &filter,
        "-f",
        "null",
        "-",
    ]);
    let summary = &report[report.rfind("Summary").expect("ebur128 summary")..];
    let field = |name: &str| -> f64 {
        let at = summary.find(name).unwrap() + name.len();
        summary[at..]
            .split_whitespace()
            .next()
            .unwrap()
            .parse()
            .unwrap()
    };
    (field("I:"), field("LRA:"))
}
fn stream_hash(path: &Path, map: &str) -> String {
    let report = ffmpeg_output(&[
        "-v",
        "error",
        "-i",
        &path.to_string_lossy(),
        "-map",
        map,
        "-c",
        "copy",
        "-f",
        "streamhash",
        "-hash",
        "sha256",
        "-",
    ]);
    // FFmpeg up to 8 writes "0,v,SHA256=<hash>", later versions "0, <size>, <hash>".
    let line = report.lines().rfind(|l| l.starts_with("0,")).expect("hash");
    line.rsplit([',', '=']).next().unwrap().trim().to_owned()
}
fn probe(path: &Path) -> Value {
    let output = std::process::Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,codec_name,channels:format=start_time",
            "-of",
            "json",
        ])
        .arg(path)
        .output()
        .unwrap();
    serde_json::from_slice(&output.stdout).unwrap()
}
/// A 60 s film with 5.1 audio: quiet centre "dialogue", loud bursts elsewhere at 10-15 s, 30-35 s, 50-55 s.
fn surround_film(media: &Path) {
    let out = media.join("Nachtfilm (2024).mkv");
    ffmpeg(&[
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=160x90:rate=10:duration=60",
        "-f",
        "lavfi",
        "-i",
        "anoisesrc=color=pink:sample_rate=48000:duration=60:seed=1,highpass=f=300,lowpass=f=3000,tremolo=f=4:d=0.9,volume=-7dB",
        "-f",
        "lavfi",
        "-i",
        "anoisesrc=color=white:sample_rate=48000:duration=60:seed=3,lowpass=f=8000,volume='if(between(mod(t,20),10,15),-16dB,-44dB)':eval=frame",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=45:sample_rate=48000:duration=60,volume='if(between(mod(t,20),10,15),-12dB,-60dB)':eval=frame",
        "-filter_complex",
        "[2:a]asplit=4[fl][fr][bl][br];[fl][fr][1:a][3:a][bl][br]join=inputs=6:channel_layout=5.1[a]",
        "-map",
        "0:v",
        "-map",
        "[a]",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-g",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "ac3",
        "-b:a",
        "448k",
        &out.to_string_lossy(),
    ]);
}

#[tokio::test]
#[ignore = "requires ffmpeg and ffprobe on PATH"]
async fn night_mode_copies_video_lowers_loudness_range_and_lifts_dialogue() {
    let f = Fixture::new("ffprobe", surround_film).await;
    let id: String = sqlx::query_scalar("SELECT id FROM media_items")
        .fetch_one(&f.state.pool)
        .await
        .unwrap();
    let source = f.state.config.media_path.join("Nachtfilm (2024).mkv");
    let save = |name: &str, data: Vec<u8>| {
        let path = f.dir.path().join(name);
        std::fs::write(&path, data).unwrap();
        path
    };
    // Audio-only streams: plain and night, both stereo AAC without video.
    let plain = f
        .request("GET", &format!("/api/v1/items/{id}/audio"), Value::Null)
        .await;
    assert_eq!(plain.status(), StatusCode::OK);
    assert_eq!(plain.headers()["content-type"], "audio/mp4");
    assert_eq!(plain.headers()["x-media-start-seconds"], "0.000000");
    let plain = save("plain.mp4", bytes(plain).await);
    let night = save(
        "night.mp4",
        bytes(
            f.request(
                "GET",
                &format!("/api/v1/items/{id}/audio?night=true"),
                Value::Null,
            )
            .await,
        )
        .await,
    );
    for path in [&plain, &night] {
        let streams = probe(path)["streams"].clone();
        assert_eq!(
            streams,
            json!([{"codec_type":"audio","codec_name":"aac","channels":2}]),
            "{}",
            path.display()
        );
    }
    let (plain_i, plain_lra) = loudness(&plain, None);
    let (night_i, night_lra) = loudness(&night, None);
    let (plain_dialogue, _) = loudness(&plain, Some((20.0, 28.0)));
    let (night_dialogue, _) = loudness(&night, Some((20.0, 28.0)));
    let (plain_burst, _) = loudness(&plain, Some((10.5, 14.5)));
    let (night_burst, _) = loudness(&night, Some((10.5, 14.5)));
    println!(
        "AETHER night mode via server: plain I={plain_i} LRA={plain_lra} dialogue={plain_dialogue} burst={plain_burst}; night I={night_i} LRA={night_lra} dialogue={night_dialogue} burst={night_burst}"
    );
    assert!(
        night_lra <= plain_lra - 5.0,
        "LRA {plain_lra} -> {night_lra}"
    );
    assert!(
        night_dialogue >= plain_dialogue + 4.0,
        "dialogue {plain_dialogue} -> {night_dialogue}"
    );
    assert!(night_burst - night_dialogue < (plain_burst - plain_dialogue) - 5.0);
    // Night mode on the stream route: the video packets are the source packets.
    let remux = f
        .request(
            "GET",
            &format!("/api/v1/items/{id}/stream?night=true"),
            Value::Null,
        )
        .await;
    assert_eq!(remux.status(), StatusCode::OK);
    assert_eq!(remux.headers()["x-transcode-backend"], "software");
    let remux = save("remux-night.mp4", bytes(remux).await);
    let streams = probe(&remux)["streams"].clone();
    assert_eq!(streams[0]["codec_name"], "h264");
    assert_eq!(
        streams[1],
        json!({"codec_type":"audio","codec_name":"aac","channels":2})
    );
    assert_eq!(
        stream_hash(&remux, "0:v:0"),
        stream_hash(&source, "0:v:0"),
        "video packets must be copied unchanged"
    );
    let (_, remux_lra) = loudness(&remux, None);
    assert!(
        (remux_lra - night_lra).abs() < 1.5,
        "{remux_lra} vs {night_lra}"
    );
    // Seeking: the audio-only stream starts exactly at the requested time; the remux reports its keyframe origin.
    let seek = f
        .request(
            "GET",
            &format!("/api/v1/items/{id}/audio?start_seconds=41.5&night=true"),
            Value::Null,
        )
        .await;
    assert_eq!(seek.headers()["x-media-start-seconds"], "41.500000");
    let seek = save("seek.mp4", bytes(seek).await);
    let duration = ffmpeg_output(&["-i", &seek.to_string_lossy(), "-f", "null", "-"]);
    assert!(duration.contains("time=00:00:18."), "{duration}");
    let origin = f
        .request(
            "GET",
            &format!("/api/v1/items/{id}/stream?mode=remux&night=true&start_seconds=41.5"),
            Value::Null,
        )
        .await;
    assert_eq!(origin.status(), StatusCode::OK);
    // Keyframes are two seconds apart; the copy seek lands on the one at 40 s.
    let reported: f64 = origin.headers()["x-media-start-seconds"]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!((39.9..40.1).contains(&reported), "{reported}");
    drop(origin);
    // Everything was released.
    tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
    assert_eq!(f.state.transcodes.available_permits(), 2);
    assert_eq!(f.state.aether.aux_audio.available_permits(), 4);
}

#[tokio::test]
#[ignore = "requires ffmpeg and ffprobe on PATH"]
async fn audio_streams_release_their_permit_on_disconnect_and_refuse_when_exhausted() {
    use futures_util::StreamExt;
    let f = Fixture::new("ffprobe", real_series).await;
    let first = f.episode(1).await;
    let budget = f.state.aether.aux_audio.clone();
    assert_eq!(budget.available_permits(), 4);
    // Four viewers hold a stream each; a fifth is refused instead of queueing.
    let mut open = Vec::new();
    for _ in 0..4 {
        let response = f
            .request(
                "GET",
                &format!("/api/v1/items/{first}/audio?audio_index=1"),
                Value::Null,
            )
            .await;
        assert_eq!(response.status(), StatusCode::OK);
        let mut body = response.into_body().into_data_stream();
        assert!(body.next().await.unwrap().unwrap().len() > 8);
        open.push(body);
    }
    assert_eq!(budget.available_permits(), 0);
    assert_eq!(
        f.request("GET", &format!("/api/v1/items/{first}/audio"), Value::Null)
            .await
            .status(),
        StatusCode::SERVICE_UNAVAILABLE
    );
    // The transcode budget is untouched by audio-only streams.
    assert_eq!(f.state.transcodes.available_permits(), 2);
    // Disconnecting kills and reaps FFmpeg, then returns the permit.
    drop(open);
    let started = std::time::Instant::now();
    while budget.available_permits() < 4 {
        assert!(
            started.elapsed() < std::time::Duration::from_secs(10),
            "permits were not released"
        );
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    // Server shutdown cancels a running stream as well.
    let response = f
        .request("GET", &format!("/api/v1/items/{first}/audio"), Value::Null)
        .await;
    let mut body = response.into_body().into_data_stream();
    body.next().await.unwrap().unwrap();
    f.state.shutdown.cancel();
    while budget.available_permits() < 4 {
        assert!(
            started.elapsed() < std::time::Duration::from_secs(20),
            "shutdown did not release the permit"
        );
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
}

#[tokio::test]
#[ignore = "requires ffmpeg and ffprobe on PATH"]
async fn ass_tracks_and_embedded_fonts_are_served_from_a_bounded_cache() {
    let f = Fixture::new("ffprobe", real_series).await;
    let first = f.episode(1).await;
    let ass = f
        .request(
            "GET",
            &format!("/api/v1/items/{first}/subtitles/4/ass"),
            Value::Null,
        )
        .await;
    assert_eq!(ass.status(), StatusCode::OK);
    assert_eq!(ass.headers()["content-type"], "text/x-ssa; charset=utf-8");
    let text = String::from_utf8(bytes(ass).await).unwrap();
    assert!(
        text.contains("[V4+ Styles]") && text.contains("Style: Sign,Kodiac Test Sans"),
        "{}",
        &text[..text.len().min(400)]
    );
    assert!(text.contains("\\pos(320,60)") && text.matches("Dialogue:").count() == 15);
    // The plain SubRip track is not offered as ASS; WebVTT still works for it.
    assert_eq!(
        f.request(
            "GET",
            &format!("/api/v1/items/{first}/subtitles/3/ass"),
            Value::Null
        )
        .await
        .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        f.request(
            "GET",
            &format!("/api/v1/videos/{first}/subtitles/3.vtt"),
            Value::Null
        )
        .await
        .status(),
        StatusCode::OK
    );
    let fonts = f
        .json("GET", &format!("/api/v1/items/{first}/fonts"), Value::Null)
        .await;
    let Some(font) = test_font() else {
        assert_eq!(fonts["items"], json!([]));
        eprintln!("no test font on this machine; font extraction assertions skipped");
        return;
    };
    assert_eq!(fonts["items"].as_array().unwrap().len(), 1, "{fonts}");
    assert_eq!(fonts["items"][0]["name"], "KodiacTestSans.ttf");
    let served = f
        .request(
            "GET",
            fonts["items"][0]["url"].as_str().unwrap(),
            Value::Null,
        )
        .await;
    assert_eq!(served.status(), StatusCode::OK);
    assert_eq!(served.headers()["content-type"], "font/ttf");
    assert_eq!(bytes(served).await, std::fs::read(font).unwrap());
    assert_eq!(
        f.request(
            "GET",
            &format!("/api/v1/items/{first}/fonts/1"),
            Value::Null
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    // The cache lives under the metadata directory, uses server-chosen names, and is reused.
    let cache = f.state.config.metadata_path.join("aether/fonts");
    let dirs: Vec<_> = std::fs::read_dir(&cache)
        .unwrap()
        .map(|d| d.unwrap().path())
        .collect();
    assert_eq!(dirs.len(), 1);
    let mut names: Vec<String> = std::fs::read_dir(&dirs[0])
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert_eq!(names, ["0.ttf", "manifest.json"]);
    let stamp = std::fs::metadata(dirs[0].join("0.ttf"))
        .unwrap()
        .modified()
        .unwrap();
    f.json("GET", &format!("/api/v1/items/{first}/fonts"), Value::Null)
        .await;
    assert_eq!(
        std::fs::metadata(dirs[0].join("0.ttf"))
            .unwrap()
            .modified()
            .unwrap(),
        stamp
    );
    assert!(
        std::fs::read_dir(
            f.state
                .config
                .media_path
                .join("Anime/Sternenfahrt/Season 1")
        )
        .unwrap()
        .all(|e| e.unwrap().file_name().to_string_lossy().ends_with(".mkv"))
    );
}

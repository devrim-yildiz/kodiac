//! Signing in with a short code: a television shows it, somebody who is signed in confirms it.
use crate::{
    AppState,
    auth::{self, User},
    error::{AppError, Result},
};
use axum::{
    Extension, Json, Router,
    extract::{Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

const VALID: Duration = Duration::from_secs(600);
/// Anybody can ask for a code, so the waiting ones are bounded.
const WAITING: usize = 100;

struct Wish {
    code: String,
    device: String,
    since: Instant,
    user: Option<User>,
}
/// Devices waiting for somebody to confirm their code, by secret.
#[derive(Default)]
pub struct Wishes(Mutex<HashMap<String, Wish>>);
impl Wishes {
    fn open(&self) -> std::sync::MutexGuard<'_, HashMap<String, Wish>> {
        let mut wishes = self.0.lock().unwrap_or_else(|e| e.into_inner());
        wishes.retain(|_, w| w.since.elapsed() < VALID);
        wishes
    }
    fn ask(&self, device: String) -> Result<(String, String)> {
        let mut wishes = self.open();
        if wishes.len() >= WAITING {
            return Err(AppError::Busy);
        }
        let code = loop {
            let number = uuid::Uuid::new_v4().as_u128() % 1_000_000;
            let code = format!("{number:06}");
            if wishes.values().all(|w| w.code != code) {
                break code;
            }
        };
        let secret = auth::new_token();
        wishes.insert(
            secret.clone(),
            Wish {
                code: code.clone(),
                device,
                since: Instant::now(),
                user: None,
            },
        );
        Ok((secret, code))
    }
    /// Let the device with this code in as `user` and return its name.
    fn confirm(&self, code: &str, user: &User) -> Result<String> {
        let digits: String = code.chars().filter(char::is_ascii_digit).collect();
        let mut wishes = self.open();
        let wish = wishes
            .values_mut()
            .find(|w| w.code == digits && w.user.is_none())
            .ok_or(AppError::NotFound)?;
        wish.user = Some(user.clone());
        Ok(wish.device.clone())
    }
    /// The confirmed account, once. `None` while nobody has confirmed the code.
    fn redeem(&self, secret: &str) -> Result<Option<User>> {
        let mut wishes = self.open();
        if wishes.get(secret).ok_or(AppError::NotFound)?.user.is_none() {
            return Ok(None);
        }
        Ok(wishes.remove(secret).and_then(|w| w.user))
    }
}

/// Routes of the device that wants in.
pub fn public_router() -> Router<AppState> {
    Router::new()
        .route("/QuickConnect/Enabled", get(|| async { Json(true) }))
        .route("/QuickConnect/Initiate", get(initiate).post(initiate))
        .route("/QuickConnect/Connect", get(connect))
        .route("/Users/AuthenticateWithQuickConnect", post(authenticate))
        .route("/api/v1/login/code", post(browser))
}
/// Routes of the person who confirms.
pub fn protected_router() -> Router<AppState> {
    Router::new()
        .route("/QuickConnect/Authorize", post(authorize))
        .route("/api/v1/me/devices", post(confirm))
}

/// `Device="Living room"` out of the Jellyfin authorization header.
fn named(headers: &HeaderMap, key: &str) -> Option<String> {
    ["authorization", "x-emby-authorization"]
        .iter()
        .filter_map(|name| headers.get(*name)?.to_str().ok())
        .flat_map(|v| v.split(','))
        .find_map(|part| {
            let part = part.trim();
            let (name, value) = part
                .strip_prefix("MediaBrowser ")
                .unwrap_or(part)
                .split_once('=')?;
            name.trim().eq_ignore_ascii_case(key).then(|| {
                value
                    .trim()
                    .trim_matches('"')
                    .chars()
                    .filter(|c| !c.is_control())
                    .take(60)
                    .collect()
            })
        })
}
fn state_of(headers: &HeaderMap, secret: &str, code: &str, done: bool) -> Value {
    json!({
        "Authenticated":done,"Secret":secret,"Code":code,
        "DeviceId":named(headers, "DeviceId").unwrap_or_default(),
        "DeviceName":named(headers, "Device").unwrap_or_default(),
        "AppName":named(headers, "Client").unwrap_or_default(),
        "AppVersion":named(headers, "Version").unwrap_or_default(),
        "DateAdded":super::dto::iso(std::time::SystemTime::now()),
    })
}
async fn initiate(State(s): State<AppState>, headers: HeaderMap) -> Result<Json<Value>> {
    let device = named(&headers, "Device")
        .or_else(|| named(&headers, "Client"))
        .unwrap_or_else(|| "New device".into());
    let (secret, code) = s.quick.ask(device)?;
    Ok(Json(state_of(&headers, &secret, &code, false)))
}
#[derive(Deserialize)]
struct Secret {
    #[serde(alias = "Secret")]
    secret: String,
}
async fn connect(
    State(s): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<Secret>,
) -> Result<Json<Value>> {
    let (code, done) = {
        let wishes = s.quick.open();
        let wish = wishes.get(&q.secret).ok_or(AppError::NotFound)?;
        (wish.code.clone(), wish.user.is_some())
    };
    Ok(Json(state_of(&headers, &q.secret, &code, done)))
}
async fn authenticate(State(s): State<AppState>, Json(q): Json<Secret>) -> Result<Response> {
    let user = s.quick.redeem(&q.secret)?.ok_or(AppError::Unauthorized)?;
    let token = auth::issue(&s, &user.id).await?;
    Ok(super::signed_in(&s, &user, &token))
}
/// The same for Kodiac's own page: poll with the secret until somebody has confirmed the code.
async fn browser(State(s): State<AppState>, Json(q): Json<Secret>) -> Result<Response> {
    let Some(user) = s.quick.redeem(&q.secret)? else {
        return Ok((StatusCode::ACCEPTED, Json(json!({"waiting":true}))).into_response());
    };
    let token = auth::issue(&s, &user.id).await?;
    Ok((
        [(header::SET_COOKIE, auth::cookie(&s, &token, auth::STAY))],
        Json(json!({"user":user.username})),
    )
        .into_response())
}
#[derive(Deserialize)]
struct Code {
    #[serde(alias = "Code")]
    code: String,
}
async fn authorize(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Query(q): Query<Code>,
) -> Result<Json<Value>> {
    s.quick.confirm(&q.code, &u)?;
    Ok(Json(json!(true)))
}
async fn confirm(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Json(q): Json<Code>,
) -> Result<Json<Value>> {
    Ok(Json(json!({"device":s.quick.confirm(&q.code, &u)?})))
}

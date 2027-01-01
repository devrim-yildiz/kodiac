//! Open Kodiac windows of one account: remote control.
//!
//! Every window holds one event stream. Nothing is stored; a closed window is gone.
use crate::{
    AppState,
    auth::User,
    error::{AppError, Result},
};
use axum::{
    Extension, Json, Router,
    extract::{Path, Query, State},
    http::StatusCode,
    response::sse::{Event, KeepAlive, Sse},
    routing::{get, post, put},
};
use futures_util::Stream;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    convert::Infallible,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::broadcast;

/// Build the device list, presence and command routes.
pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/devices/events", get(events))
        .route("/api/v1/devices/{id}/state", put(report))
        .route("/api/v1/devices/{id}/command", post(command))
        .route("/api/v1/titles/{id}", get(title))
}

/// What a window is playing right now.
#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Playback {
    item_id: Option<String>,
    #[serde(default)]
    title: String,
    #[serde(default)]
    subtitle: String,
    #[serde(default)]
    picture: String,
    #[serde(default)]
    playing: bool,
    #[serde(default)]
    position: f64,
    #[serde(default)]
    duration: f64,
    #[serde(default)]
    volume: f64,
    #[serde(default)]
    has_next: bool,
}
struct Device {
    user: String,
    name: String,
    /// Tells a reconnect apart from the stream it replaced.
    connection: u64,
    playback: Playback,
    reported: Instant,
}
#[derive(Clone)]
struct Message {
    user: String,
    /// One window, or every window of the account.
    device: Option<String>,
    body: Arc<str>,
}
/// Online windows and the channel that reaches them.
pub struct Devices {
    online: Mutex<HashMap<String, Device>>,
    channel: broadcast::Sender<Message>,
}
impl Default for Devices {
    fn default() -> Self {
        Self {
            online: Mutex::default(),
            channel: broadcast::channel(64).0,
        }
    }
}
const PER_ACCOUNT: usize = 20;
impl Devices {
    fn online(&self) -> std::sync::MutexGuard<'_, HashMap<String, Device>> {
        self.online.lock().unwrap_or_else(|e| e.into_inner())
    }
    /// The account's windows as JSON; positions are moved forward to now.
    fn list(&self, user: &str) -> Arc<str> {
        let online = self.online();
        let mut items: Vec<_> = online
            .iter()
            .filter(|(_, d)| d.user == user)
            .map(|(id, d)| {
                let mut playback = d.playback.clone();
                if playback.playing {
                    playback.position += d.reported.elapsed().as_secs_f64();
                }
                (d.name.clone(), id.clone(), playback)
            })
            .collect();
        items.sort_by(|a, b| (&a.0, &a.1).cmp(&(&b.0, &b.1)));
        json!({"type":"devices","items":items.into_iter().map(|(name,id,playback)|json!({"id":id,"name":name,"playback":playback})).collect::<Vec<_>>()})
            .to_string()
            .into()
    }
    fn announce(&self, user: &str) {
        let _ = self.channel.send(Message {
            user: user.into(),
            device: None,
            body: self.list(user),
        });
    }
}
/// Signs the window off when its stream ends, however that happens.
struct Presence {
    devices: Arc<Devices>,
    id: String,
    user: String,
    connection: u64,
}
impl Drop for Presence {
    fn drop(&mut self) {
        let mut online = self.devices.online();
        if online
            .get(&self.id)
            .is_some_and(|d| d.connection == self.connection)
        {
            online.remove(&self.id);
            drop(online);
            self.devices.announce(&self.user);
        }
    }
}
/// Window ids are chosen by the browser.
pub(super) fn valid(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}
/// Text other windows display: bounded and without control characters.
pub(super) fn short(text: &str, limit: usize) -> String {
    text.chars()
        .filter(|c| !c.is_control())
        .take(limit)
        .collect()
}

#[derive(Deserialize)]
struct Hello {
    device: String,
    name: String,
}
async fn events(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Query(q): Query<Hello>,
) -> Result<Sse<impl Stream<Item = std::result::Result<Event, Infallible>>>> {
    if !valid(&q.device) {
        return Err(AppError::BadRequest("invalid device".into()));
    }
    let devices = s.devices.clone();
    let connection = rand_id();
    {
        let mut online = devices.online();
        let mine = online.values().filter(|d| d.user == u.id).count();
        let known = online.get(&q.device);
        // An id belongs to the account that opened it for as long as it is online.
        if known.is_some_and(|d| d.user != u.id) || (known.is_none() && mine >= PER_ACCOUNT) {
            return Err(AppError::Busy);
        }
        let playback = online
            .remove(&q.device)
            .map(|d| d.playback)
            .unwrap_or_default();
        online.insert(
            q.device.clone(),
            Device {
                user: u.id.clone(),
                name: short(&q.name, 60),
                connection,
                playback,
                reported: Instant::now(),
            },
        );
    }
    let receiver = devices.channel.subscribe();
    let presence = Presence {
        devices: devices.clone(),
        id: q.device,
        user: u.id.clone(),
        connection,
    };
    devices.announce(&u.id);
    let stream = futures_util::stream::unfold(
        (receiver, presence, s.shutdown.clone()),
        |(mut receiver, presence, shutdown)| async move {
            loop {
                let message = tokio::select! {
                    _ = shutdown.cancelled() => return None,
                    message = receiver.recv() => message,
                };
                let body = match message {
                    Ok(m)
                        if m.user == presence.user
                            && m.device.as_ref().is_none_or(|d| *d == presence.id) =>
                    {
                        m.body
                    }
                    Ok(_) => continue,
                    // Whatever was missed, the current list is all that matters.
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        presence.devices.list(&presence.user)
                    }
                    Err(broadcast::error::RecvError::Closed) => return None,
                };
                return Some((
                    Ok(Event::default().data(&*body)),
                    (receiver, presence, shutdown),
                ));
            }
        },
    );
    Ok(Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(20))))
}
/// One title as shelves show it, so playback that moves over keeps its series and season.
async fn title(State(s): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>> {
    super::curation::titles_in_order(&s, &[id])
        .await?
        .pop()
        .map(Json)
        .ok_or(AppError::NotFound)
}
fn rand_id() -> u64 {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}
async fn report(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Path(id): Path<String>,
    Json(mut playback): Json<Playback>,
) -> Result<StatusCode> {
    playback.title = short(&playback.title, 200);
    playback.subtitle = short(&playback.subtitle, 200);
    // Other windows load this picture: only our own artwork qualifies.
    if !playback.picture.starts_with("/api/v1/") || playback.picture.len() > 300 {
        playback.picture.clear();
    }
    {
        let mut online = s.devices.online();
        let device = online
            .get_mut(&id)
            .filter(|d| d.user == u.id)
            .ok_or(AppError::NotFound)?;
        device.playback = playback;
        device.reported = Instant::now();
    }
    s.devices.announce(&u.id);
    Ok(StatusCode::NO_CONTENT)
}
#[derive(Deserialize)]
struct Command {
    action: String,
    value: Option<f64>,
    item_id: Option<String>,
}
async fn command(
    State(s): State<AppState>,
    Extension(u): Extension<User>,
    Path(id): Path<String>,
    Json(c): Json<Command>,
) -> Result<Json<Value>> {
    if !["play", "pause", "seek", "volume", "next", "stop", "open"].contains(&c.action.as_str())
        || c.value.is_some_and(|v| !v.is_finite() || v < 0.0)
        || c.item_id.as_ref().is_some_and(|id| id.len() > 200)
    {
        return Err(AppError::BadRequest("invalid command".into()));
    }
    if !s.devices.online().get(&id).is_some_and(|d| d.user == u.id) {
        return Err(AppError::NotFound);
    }
    let _ = s.devices.channel.send(Message {
        user: u.id,
        device: Some(id),
        body: json!({"type":"command","action":c.action,"value":c.value,"item_id":c.item_id})
            .to_string()
            .into(),
    });
    Ok(Json(json!({"sent":true})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accounts_only_see_their_own_windows_and_leaving_signs_off() {
        let devices = Arc::new(Devices::default());
        for (id, user) in [("window-one", "a"), ("window-two", "b")] {
            devices.online().insert(
                id.into(),
                Device {
                    user: user.into(),
                    name: id.into(),
                    connection: 1,
                    playback: Playback::default(),
                    reported: Instant::now(),
                },
            );
        }
        assert!(devices.list("a").contains("window-one"));
        assert!(!devices.list("a").contains("window-two"));
        let leave = |connection| {
            drop(Presence {
                devices: devices.clone(),
                id: "window-one".into(),
                user: "a".into(),
                connection,
            })
        };
        // The stream a reconnect replaced must not sign the new one off.
        leave(0);
        assert!(devices.list("a").contains("window-one"));
        leave(1);
        assert!(!devices.list("a").contains("window-one"));
        assert!(!valid("../etc") && valid("3f2c1b7a-0000"));
    }
}

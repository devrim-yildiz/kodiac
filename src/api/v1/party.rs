//! Watching together: windows of several accounts that share one playback state.
//!
//! Nothing is stored. A round ends a minute after its last window has left.
use super::devices::{short, valid};
use crate::{
    AppState,
    error::{AppError, Result},
};
use axum::{
    Json, Router,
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
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::sync::broadcast;

/// Build the routes that open, join and steer a round.
pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/v1/party", post(open))
        .route("/api/v1/party/{code}", put(steer))
        .route("/api/v1/party/{code}/events", get(events))
        .route("/api/v1/party/{code}/cheer", post(cheer))
}
#[derive(Clone, Deserialize, Serialize)]
struct Playing {
    item_id: String,
    playing: bool,
    position: f64,
}
impl Playing {
    fn check(&self) -> Result<()> {
        if self.item_id.is_empty()
            || self.item_id.len() > 200
            || !(0.0..=604_800.0).contains(&self.position)
        {
            return Err(AppError::BadRequest("invalid playback state".into()));
        }
        Ok(())
    }
}
struct Party {
    now: Playing,
    since: Instant,
    /// Window id to the name others see and its connection.
    members: HashMap<String, (String, u64)>,
    channel: broadcast::Sender<Arc<str>>,
}
impl Party {
    /// The shared state as JSON, moved forward to this moment.
    fn state(&self, by: Option<&str>) -> Value {
        let mut now = self.now.clone();
        if now.playing {
            now.position += self.since.elapsed().as_secs_f64();
        }
        let mut names: Vec<_> = self.members.values().map(|m| &m.0).collect();
        names.sort();
        json!({"type":"state","now":now,"by":by,"name":by.and_then(|id| self.members.get(id)).map(|m| &m.0),"names":names})
    }
    fn send(&self, body: Value) {
        let _ = self.channel.send(body.to_string().into());
    }
}
/// Rounds that are open right now.
#[derive(Default)]
pub struct Parties(Mutex<HashMap<String, Party>>);
const ROUNDS: usize = 50;
const MEMBERS: usize = 12;
const EMPTY_FOR: Duration = Duration::from_secs(60);
impl Parties {
    fn all(&self) -> std::sync::MutexGuard<'_, HashMap<String, Party>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}
/// Leaves the round when the window's stream ends, however that happens.
struct Seat {
    parties: Arc<Parties>,
    code: String,
    device: String,
    connection: u64,
}
impl Drop for Seat {
    fn drop(&mut self) {
        let mut all = self.parties.all();
        let Some(party) = all.get_mut(&self.code) else {
            return;
        };
        if party
            .members
            .get(&self.device)
            .is_some_and(|m| m.1 == self.connection)
        {
            let name = party.members.remove(&self.device).map(|m| m.0);
            let state = party.state(None);
            party.send(json!({"type":"left","name":name,"names":state["names"]}));
            if party.members.is_empty() {
                end_later(self.parties.clone(), self.code.clone());
            }
        }
    }
}
/// A reload or a short loss of connection must not end the evening.
fn end_later(parties: Arc<Parties>, code: String) {
    let Ok(runtime) = tokio::runtime::Handle::try_current() else {
        return;
    };
    runtime.spawn(async move {
        tokio::time::sleep(EMPTY_FOR).await;
        let mut all = parties.all();
        if all.get(&code).is_some_and(|p| p.members.is_empty()) {
            all.remove(&code);
        }
    });
}
async fn open(State(s): State<AppState>, Json(now): Json<Playing>) -> Result<Json<Value>> {
    now.check()?;
    let code = uuid::Uuid::new_v4().simple().to_string()[..12].to_owned();
    let mut all = s.parties.all();
    if all.len() >= ROUNDS {
        return Err(AppError::Busy);
    }
    all.insert(
        code.clone(),
        Party {
            now,
            since: Instant::now(),
            members: HashMap::new(),
            channel: broadcast::channel(64).0,
        },
    );
    drop(all);
    end_later(s.parties.clone(), code.clone());
    Ok(Json(json!({"code":code})))
}
#[derive(Deserialize)]
struct Join {
    device: String,
    name: String,
}
async fn events(
    State(s): State<AppState>,
    Path(code): Path<String>,
    Query(q): Query<Join>,
) -> Result<Sse<impl Stream<Item = std::result::Result<Event, Infallible>>>> {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let name = short(q.name.trim(), 60);
    if !valid(&q.device) || name.is_empty() {
        return Err(AppError::BadRequest("invalid device".into()));
    }
    let connection = NEXT.fetch_add(1, Ordering::Relaxed);
    let (receiver, first) = {
        let mut all = s.parties.all();
        let party = all.get_mut(&code).ok_or(AppError::NotFound)?;
        let known = party.members.contains_key(&q.device);
        if !known && party.members.len() >= MEMBERS {
            return Err(AppError::Busy);
        }
        party
            .members
            .insert(q.device.clone(), (name.clone(), connection));
        let state = party.state(None);
        if !known {
            party.send(json!({"type":"joined","name":name,"names":state["names"]}));
        }
        (party.channel.subscribe(), Arc::from(state.to_string()))
    };
    let seat = Seat {
        parties: s.parties.clone(),
        code,
        device: q.device,
        connection,
    };
    let stream = futures_util::stream::unfold(
        (receiver, seat, s.shutdown.clone(), Some(first)),
        |(mut receiver, seat, shutdown, first): (_, _, _, Option<Arc<str>>)| async move {
            let body = match first {
                Some(body) => body,
                None => {
                    let message = tokio::select! {
                        _ = shutdown.cancelled() => return None,
                        message = receiver.recv() => message,
                    };
                    match message {
                        Ok(body) => body,
                        // Whatever was missed, only the current state matters.
                        Err(broadcast::error::RecvError::Lagged(_)) => {
                            let all = seat.parties.all();
                            all.get(&seat.code)?.state(None).to_string().into()
                        }
                        Err(broadcast::error::RecvError::Closed) => return None,
                    }
                }
            };
            Some((
                Ok(Event::default().data(&*body)),
                (receiver, seat, shutdown, None),
            ))
        },
    );
    Ok(Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(20))))
}
#[derive(Deserialize)]
struct Steer {
    device: String,
    #[serde(flatten)]
    now: Playing,
}
async fn steer(
    State(s): State<AppState>,
    Path(code): Path<String>,
    Json(input): Json<Steer>,
) -> Result<StatusCode> {
    input.now.check()?;
    let mut all = s.parties.all();
    let party = all
        .get_mut(&code)
        .filter(|p| p.members.contains_key(&input.device))
        .ok_or(AppError::NotFound)?;
    party.now = input.now;
    party.since = Instant::now();
    let state = party.state(Some(&input.device));
    party.send(state);
    Ok(StatusCode::NO_CONTENT)
}
#[derive(Deserialize)]
struct Cheer {
    device: String,
    emoji: usize,
}
async fn cheer(
    State(s): State<AppState>,
    Path(code): Path<String>,
    Json(input): Json<Cheer>,
) -> Result<StatusCode> {
    if input.emoji >= 6 {
        return Err(AppError::BadRequest("unknown reaction".into()));
    }
    let all = s.parties.all();
    let party = all.get(&code).ok_or(AppError::NotFound)?;
    let (name, _) = party.members.get(&input.device).ok_or(AppError::NotFound)?;
    party.send(json!({"type":"cheer","name":name,"emoji":input.emoji}));
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn position_runs_on_and_a_replaced_connection_keeps_its_seat() {
        let parties = Arc::new(Parties::default());
        parties.all().insert(
            "round".into(),
            Party {
                now: Playing {
                    item_id: "film".into(),
                    playing: true,
                    position: 100.0,
                },
                since: Instant::now() - Duration::from_secs(5),
                members: HashMap::from([("window".into(), ("Mia".into(), 2))]),
                channel: broadcast::channel(4).0,
            },
        );
        let leave = |connection| {
            drop(Seat {
                parties: parties.clone(),
                code: "round".into(),
                device: "window".into(),
                connection,
            })
        };
        let names = || parties.all()["round"].state(None)["names"].clone();
        let position = parties.all()["round"].state(None)["now"]["position"].clone();
        assert!((105.0..106.0).contains(&position.as_f64().unwrap()));
        leave(1);
        assert_eq!(names(), json!(["Mia"]));
        leave(2);
        assert_eq!(names(), json!([]));
    }
}

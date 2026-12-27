//! Answers Jellyfin apps that ask the home network for a server.
use crate::AppState;
use serde_json::json;
use std::net::{IpAddr, SocketAddr};
use tokio::net::UdpSocket;

const PORT: u16 = 7359;

/// Only neighbours are answered, so nobody can bounce traffic off this server.
fn is_neighbour(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => ip.is_private() || ip.is_loopback() || ip.is_link_local(),
        IpAddr::V6(_) => false,
    }
}
fn asks(message: &[u8]) -> bool {
    String::from_utf8_lossy(message)
        .to_ascii_lowercase()
        .contains("who is jellyfinserver")
}
/// The address under which this neighbour reaches the server.
async fn own_address(asker: SocketAddr) -> std::io::Result<IpAddr> {
    // Connecting a UDP socket sends nothing; it only picks the way.
    let probe = UdpSocket::bind("0.0.0.0:0").await?;
    probe.connect(asker).await?;
    Ok(probe.local_addr()?.ip())
}
/// Answer until shutdown. Without the port, apps need the address typed in as before.
pub async fn run(state: AppState) {
    if state.config.bind.is_loopback() {
        return;
    }
    let socket = match UdpSocket::bind(("0.0.0.0", PORT)).await {
        Ok(socket) => socket,
        Err(error) => {
            tracing::warn!(%error, port = PORT, "apps cannot find this server by themselves");
            return;
        }
    };
    let mut buffer = [0; 256];
    loop {
        let (length, asker) = tokio::select! {
            _ = state.shutdown.cancelled() => return,
            received = socket.recv_from(&mut buffer) => match received {
                Ok(received) => received,
                // Windows reports the closed port of an earlier asker here.
                Err(_) => {
                    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                    continue;
                }
            },
        };
        if !is_neighbour(asker.ip()) || !asks(&buffer[..length]) {
            continue;
        }
        let Ok(ip) = own_address(asker).await else {
            continue;
        };
        let answer = json!({
            "Address":format!("http://{ip}:{}", state.config.port),
            "Id":*state.server_id,"Name":"Kodiac","EndpointAddress":null,
        });
        let _ = socket.send_to(answer.to_string().as_bytes(), asker).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn only_neighbours_who_ask_get_an_answer() {
        assert!(asks(b"Who is JellyfinServer?") && !asks(b"hello"));
        assert!(is_neighbour("192.168.1.5".parse().unwrap()));
        assert!(!is_neighbour("8.8.8.8".parse().unwrap()));
        let me = own_address("127.0.0.1:9".parse().unwrap()).await.unwrap();
        assert!(me.is_loopback());
    }
}

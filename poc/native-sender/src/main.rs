//! Experiment: a native (non-browser) sender talking to a browser receiver.
//! Signaling is JSON lines on stdin/stdout, relayed by ../run.mjs.

use std::sync::Arc;

use bytes::BytesMut;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::watch;
use webrtc::data_channel::{DataChannel, DataChannelEvent};
use webrtc::peer_connection::{
    PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCConfigurationBuilder,
    RTCIceCandidateInit, RTCPeerConnectionIceEvent, RTCPeerConnectionState, RTCSessionDescription,
};

const CHUNK: usize = 64 * 1024;
const SEND_BUFFER_LIMIT: usize = 8 * 1024 * 1024;

fn base_pattern() -> Vec<u8> {
    let mut x: u32 = 0x1234_5678;
    let mut out = Vec::with_capacity(CHUNK);
    for _ in 0..CHUNK / 4 {
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        out.extend_from_slice(&x.to_le_bytes());
    }
    out
}

fn say(value: Value) {
    println!("{value}");
}

struct Handler {
    session: u64,
}

#[async_trait::async_trait]
impl PeerConnectionEventHandler for Handler {
    async fn on_ice_candidate(&self, event: RTCPeerConnectionIceEvent) {
        if let Ok(candidate) = event.candidate.to_json() {
            say(json!({ "type": "candidate", "session": self.session, "candidate": candidate }));
        }
    }

    async fn on_connection_state_change(&self, state: RTCPeerConnectionState) {
        eprintln!("[native] connection {state}");
    }
}

async fn pump(dc: Arc<dyn DataChannel>, mut offset: u64, size: u64, window: u64, mut acked: watch::Receiver<u64>) {
    let mut chunk = base_pattern();
    while offset < size {
        while window > 0 && offset.saturating_sub(*acked.borrow()) >= window {
            if acked.changed().await.is_err() {
                return;
            }
        }
        chunk[..8].copy_from_slice(&offset.to_le_bytes());
        // Blocks while SEND_BUFFER_LIMIT bytes are still outstanding.
        if let Err(error) = dc.send(BytesMut::from(&chunk[..])).await {
            eprintln!("[native] send stopped at {offset}: {error}");
            return;
        }
        offset += CHUNK as u64;
    }
    // Hash of the whole test file, to compare with the browser's BLAKE3.
    let mut hasher = blake3::Hasher::new();
    for at in (0..size).step_by(CHUNK) {
        chunk[..8].copy_from_slice(&at.to_le_bytes());
        hasher.update(&chunk);
    }
    let end = json!({ "type": "end", "senderBlake3": hasher.finalize().to_hex().to_string() });
    let _ = dc.send_text(&end.to_string()).await;
}

async fn serve(dc: Arc<dyn DataChannel>) {
    let (ack_tx, ack_rx) = watch::channel(0u64);
    while let Some(event) = dc.poll().await {
        match event {
            DataChannelEvent::OnMessage(message) => {
                let Ok(m) = serde_json::from_slice::<Value>(&message.data) else { continue };
                if m["type"] == "ack" {
                    let _ = ack_tx.send(m["written"].as_u64().unwrap_or(0));
                } else if m["type"] == "start" {
                    let number = |key: &str| m[key].as_u64().unwrap_or(0);
                    let _ = ack_tx.send(number("offset"));
                    tokio::spawn(pump(dc.clone(), number("offset"), number("size"), number("window"), ack_rx.clone()));
                }
            }
            DataChannelEvent::OnClose => break,
            _ => {}
        }
    }
}

/// The address of the interface that would reach the internet. Nothing is sent.
fn local_ip() -> std::io::Result<std::net::IpAddr> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0")?;
    socket.connect("192.0.2.1:9")?;
    Ok(socket.local_addr()?.ip())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let address = format!("{}:0", local_ip()?);
    let mut connection: Option<Box<dyn PeerConnection>> = None;
    let mut session = 0;
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    say(json!({ "type": "ready" }));

    while let Some(line) = lines.next_line().await? {
        let m: Value = serde_json::from_str(&line)?;
        if m["type"] == "hello" {
            session = m["session"].as_u64().unwrap_or(0);
            if let Some(old) = connection.take() {
                let _ = old.close().await;
            }
            let pc = PeerConnectionBuilder::new()
                .with_configuration(RTCConfigurationBuilder::new().build())
                .with_handler(Arc::new(Handler { session }))
                .with_udp_addrs(vec![address.clone()])
                .with_data_channel_send_buffer_limit(SEND_BUFFER_LIMIT)
                .build()
                .await?;
            let dc = pc.create_data_channel("data", None).await?;
            tokio::spawn(serve(dc));
            let offer = pc.create_offer(None).await?;
            pc.set_local_description(offer).await?;
            let sdp = pc.local_description().await.ok_or("no local description")?.sdp;
            say(json!({ "type": "offer", "session": session, "sdp": sdp }));
            connection = Some(Box::new(pc));
        } else if m["session"].as_u64() == Some(session) {
            let Some(pc) = &connection else { continue };
            if m["type"] == "answer" {
                let sdp = m["sdp"].as_str().unwrap_or_default().to_string();
                let fingerprint = sdp.lines().any(|l| l.starts_with("a=fingerprint:"));
                eprintln!("[native] peer DTLS fingerprint visible: {fingerprint}");
                pc.set_remote_description(RTCSessionDescription::answer(sdp)?).await?;
            } else if m["type"] == "candidate" {
                let candidate: RTCIceCandidateInit = serde_json::from_value(m["candidate"].clone())?;
                if let Err(error) = pc.add_ice_candidate(candidate).await {
                    eprintln!("[native] candidate ignored: {error}");
                }
            }
        }
    }
    Ok(())
}

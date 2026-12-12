//! Sending without any server, on one network: a small signaling hub that runs inside the
//! sending program, and nearby discovery. It does the job `services/signaling` does on the
//! internet, and no more: put two devices in a room and pass sealed messages between them.
//! It cannot read them. Nothing is logged or stored.
//!
//! The hub listens on one network address, never on all of them. Only the program itself may
//! take the sender's place in it (a connection from the same address), and whoever joins is
//! still held to the same code comparison and approval as on the internet.

use std::collections::HashMap;
use std::io;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};
use tokio::task::JoinHandle;
use tokio::time::timeout;
use tokio_tungstenite::accept_async_with_config;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;

use crate::protocol::{Invitation, from_base64, to_base64};

const HELLO_WITHIN: Duration = Duration::from_secs(10);
const RECIPIENT_FOR: Duration = Duration::from_secs(15 * 60);
const MAX_RECIPIENTS: usize = 3;
const MAX_MESSAGES: u32 = 200;
const MAX_CONNECTIONS: usize = 16;
const DATA_LIMIT: usize = 12_000;

type Outgoing = UnboundedSender<String>;

#[derive(Default)]
struct Room {
    /// Set by the sending program when it takes its place; recipients must ask for it.
    name: Option<[u8; 16]>,
    sender: Option<(u64, Outgoing)>,
    recipients: HashMap<u64, Outgoing>,
    next: u64,
    connections: usize,
}

/// A running hub for one invitation. Dropping it stops it.
pub struct Hub {
    address: SocketAddr,
    task: JoinHandle<()>,
}

impl Hub {
    /// Listens on `address` (port 0 for any) for one invitation: the room is the one the
    /// sending program registers from this same address.
    /// Must be called inside a Tokio runtime.
    pub fn start(address: SocketAddr) -> io::Result<Hub> {
        let listener = std::net::TcpListener::bind(address)?;
        listener.set_nonblocking(true)?;
        let address = listener.local_addr()?;
        let listener = TcpListener::from_std(listener)?;
        let shared = Arc::new(Mutex::new(Room::default()));
        let task = tokio::spawn(async move {
            while let Ok((stream, from)) = listener.accept().await {
                let shared = shared.clone();
                {
                    let mut room = shared.lock().expect("hub state");
                    if room.connections >= MAX_CONNECTIONS {
                        continue;
                    }
                    room.connections += 1;
                }
                tokio::spawn(async move {
                    // The program's own connections come from its own address.
                    let own = from.ip() == address.ip();
                    serve(stream, own, shared.clone()).await;
                    shared.lock().expect("hub state").connections -= 1;
                });
            }
        });
        Ok(Hub { address, task })
    }

    pub fn address(&self) -> SocketAddr {
        self.address
    }

    /// Where the sending program and its recipients connect.
    pub fn url(&self) -> String {
        format!("ws://{}/signal", self.address)
    }
}

impl Drop for Hub {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn say(to: &Outgoing, message: &Value) {
    let _ = to.send(message.to_string());
}

async fn serve(stream: TcpStream, own: bool, shared: Arc<Mutex<Room>>) {
    let limits = WebSocketConfig::default()
        .max_message_size(Some(16 * 1024))
        .max_frame_size(Some(16 * 1024));
    let handshake = accept_async_with_config(stream, Some(limits));
    let Ok(Ok(socket)) = timeout(HELLO_WITHIN, handshake).await else {
        return;
    };
    let (mut write, mut read) = socket.split();
    let (outgoing, mut queued) = unbounded_channel::<String>();
    let writer = tokio::spawn(async move {
        while let Some(text) = queued.recv().await {
            if write.send(Message::text(text)).await.is_err() {
                break;
            }
        }
        let _ = write.close().await;
    });

    let mut role = Role::New;
    let mut count = 0;
    let mut wait = HELLO_WITHIN;
    loop {
        let Ok(next) = timeout(wait, read.next()).await else {
            break;
        };
        let Some(Ok(Message::Text(text))) = next else {
            if matches!(next, Some(Ok(Message::Ping(_) | Message::Pong(_)))) {
                continue;
            }
            break;
        };
        count += 1;
        if count > MAX_MESSAGES {
            say(&outgoing, &json!({ "type": "error", "code": "full" }));
            break;
        }
        match handle(text.as_str(), &mut role, own, &shared, &outgoing) {
            Step::Go => {}
            Step::Fail(code) => {
                say(&outgoing, &json!({ "type": "error", "code": code }));
                break;
            }
        }
        wait = match role {
            Role::New => HELLO_WITHIN,
            Role::Recipient(_) => RECIPIENT_FOR,
            // The sender stays as long as the invitation does.
            Role::Sender(_) => Duration::from_secs(8 * 24 * 3600),
        };
    }
    leave(&role, &shared);
    drop(outgoing);
    let _ = timeout(Duration::from_secs(2), writer).await;
}

#[derive(Clone, Copy)]
enum Role {
    New,
    Sender(u64),
    Recipient(u64),
}

enum Step {
    Go,
    Fail(&'static str),
}

fn handle(
    text: &str,
    role: &mut Role,
    own: bool,
    shared: &Arc<Mutex<Room>>,
    me: &Outgoing,
) -> Step {
    let Ok(message) = serde_json::from_str::<Value>(text) else {
        return Step::Fail("bad");
    };
    let mut hub = shared.lock().expect("hub state");
    match (*role, message["type"].as_str()) {
        (Role::New, Some("register")) => {
            let owner = message["owner"].as_str().and_then(from_base64::<32>);
            // The room is a hash of the token, so only its owner can take the sender's place.
            let Some(room) = owner
                .filter(|_| own)
                .map(|owner| Invitation::from_parts(owner, [0; 16]).room())
                .filter(|room| hub.name.is_none_or(|name| name == *room))
            else {
                return Step::Fail("bad");
            };
            hub.name = Some(room);
            hub.next += 1;
            let id = hub.next;
            if let Some((_, old)) = hub.sender.replace((id, me.clone())) {
                say(&old, &json!({ "type": "error", "code": "closed" }));
            }
            *role = Role::Sender(id);
            say(
                me,
                &json!({ "type": "registered", "room": to_base64(&room) }),
            );
            Step::Go
        }
        (Role::New, Some("join")) => {
            let asked = message["room"].as_str().and_then(from_base64::<16>);
            if asked.is_none() {
                return Step::Fail("bad");
            }
            if hub.sender.is_none() || hub.name != asked {
                return Step::Fail("offline");
            }
            if hub.recipients.len() >= MAX_RECIPIENTS {
                return Step::Fail("full");
            }
            hub.next += 1;
            let id = hub.next;
            hub.recipients.insert(id, me.clone());
            *role = Role::Recipient(id);
            say(me, &json!({ "type": "joined" }));
            Step::Go
        }
        (Role::Recipient(id), Some("msg")) => {
            match (message["data"].as_str(), hub.sender.as_ref()) {
                (Some(data), Some((_, sender))) if valid_data(data) => {
                    say(sender, &json!({ "type": "msg", "from": id, "data": data }));
                    Step::Go
                }
                _ => Step::Fail("bad"),
            }
        }
        (Role::Sender(_), Some("msg")) => {
            let to = message["to"]
                .as_u64()
                .and_then(|id| hub.recipients.get(&id));
            match (message["data"].as_str(), to) {
                (Some(data), Some(to)) if valid_data(data) => {
                    say(to, &json!({ "type": "msg", "data": data }));
                    Step::Go
                }
                (Some(data), None) if valid_data(data) => Step::Go,
                _ => Step::Fail("bad"),
            }
        }
        (Role::Sender(_), Some("drop")) => {
            if let Some(to) = message["to"]
                .as_u64()
                .and_then(|id| hub.recipients.remove(&id))
            {
                say(&to, &json!({ "type": "error", "code": "closed" }));
            }
            Step::Go
        }
        _ => Step::Fail("bad"),
    }
}

fn valid_data(data: &str) -> bool {
    !data.is_empty()
        && data.len() <= DATA_LIMIT
        && data
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn leave(role: &Role, shared: &Arc<Mutex<Room>>) {
    let mut hub = shared.lock().expect("hub state");
    match *role {
        Role::Recipient(id) => {
            if hub.recipients.remove(&id).is_some()
                && let Some((_, sender)) = &hub.sender
            {
                say(sender, &json!({ "type": "left", "from": id }));
            }
        }
        Role::Sender(id) => {
            // Only if it was not replaced by the same program coming back.
            if hub.sender.as_ref().is_some_and(|(held, _)| *held == id) {
                hub.sender = None;
                for (_, recipient) in hub.recipients.drain() {
                    say(&recipient, &json!({ "type": "error", "code": "offline" }));
                }
            }
        }
        Role::New => {}
    }
}

/// An address on this computer's local network to listen and connect from: the first private
/// IPv4 address of an interface that is up, as the system lists them.
pub fn network_address() -> Option<IpAddr> {
    // The address that would reach the internet is the one other devices can reach; when
    // offline, the first private address of an interface that is not a loopback.
    let private = |ip: &IpAddr| matches!(ip, IpAddr::V4(v4) if v4.is_private());
    Some(crate::sender::local_ip()).filter(private).or_else(|| {
        if_addrs::get_if_addrs()
            .ok()?
            .into_iter()
            .filter(|interface| !interface.is_loopback())
            .map(|interface| interface.ip())
            .find(private)
    })
}

// ---- Nearby discovery -------------------------------------------------------------------
//
// A sending program that was asked to send on this network announces its invitation for as long
// as it is waiting, and only then: nothing is announced when nobody is sending, and a
// receiving program only listens while the person has its "nearby" screen open. The
// announcement holds the room and the secret from the link, so that anyone on the network
// can join the room. What keeps the wrong device out is the code both people compare and the
// sender's approval, which are not optional here (docs/SECURITY_THREAT_MODEL.md).

use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};
use tokio::sync::mpsc::UnboundedReceiver;

const SERVICE: &str = "_passage._tcp.local.";

/// Something found nearby: what the person may pick, and what is needed to join it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Nearby {
    /// Tells it apart from others for as long as it is announced; carries nothing about it.
    pub id: String,
    /// What the sender chose to show, or a generic name.
    pub name: String,
    pub address: IpAddr,
    pub port: u16,
    /// The part of the link from `#` on.
    pub link: String,
}

impl Nearby {
    pub fn signal_url(&self) -> String {
        match self.address {
            IpAddr::V4(v4) => format!("ws://{v4}:{}/signal", self.port),
            IpAddr::V6(v6) => format!("ws://[{v6}]:{}/signal", self.port),
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Seen {
    Found(Nearby),
    Gone(String),
}

/// Announces one invitation until dropped.
pub struct Advertisement {
    daemon: ServiceDaemon,
    fullname: String,
}

fn label(text: &str) -> String {
    // Control characters, and the ones that change the direction of text or hide it.
    let clean: String = text
        .chars()
        .filter(|c| {
            !c.is_control()
                && !matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2064}' | '\u{2066}'..='\u{2069}' | '\u{FEFF}')
        })
        .take(40)
        .collect();
    let clean = clean.trim();
    if clean.is_empty() {
        "A device on this network".into()
    } else {
        clean.into()
    }
}

/// `link` is the link or at least the part from `#` on. `name` is shown to whoever looks.
pub fn advertise(
    address: IpAddr,
    port: u16,
    link: &str,
    name: &str,
) -> Result<Advertisement, String> {
    let (room, secret) = crate::protocol::parse_link(link).ok_or("not a link")?;
    let instance = to_base64(&crate::protocol::random::<6>());
    let properties = [
        ("v", "1".to_string()),
        ("room", to_base64(&room)),
        ("secret", to_base64(&secret)),
        ("name", label(name)),
    ];
    let host = format!("passage-{instance}.local.");
    let info = ServiceInfo::new(SERVICE, &instance, &host, address, port, &properties[..])
        .map_err(|error| error.to_string())?;
    let fullname = info.get_fullname().to_string();
    let daemon = ServiceDaemon::new().map_err(|error| error.to_string())?;
    daemon.register(info).map_err(|error| error.to_string())?;
    Ok(Advertisement { daemon, fullname })
}

impl Drop for Advertisement {
    fn drop(&mut self) {
        // Say it is gone, so that nobody is offered it for a while after.
        let _ = self.daemon.unregister(&self.fullname);
        std::thread::sleep(Duration::from_millis(100));
        let _ = self.daemon.shutdown();
    }
}

/// Looks for announcements until dropped.
pub struct Browser {
    daemon: ServiceDaemon,
    task: JoinHandle<()>,
}

pub fn browse() -> Result<(Browser, UnboundedReceiver<Seen>), String> {
    let daemon = ServiceDaemon::new().map_err(|error| error.to_string())?;
    let events = daemon.browse(SERVICE).map_err(|error| error.to_string())?;
    let (found, seen) = unbounded_channel();
    let task = tokio::spawn(async move {
        while let Ok(event) = events.recv_async().await {
            let message = match event {
                ServiceEvent::ServiceResolved(info) => nearby(&info).map(Seen::Found),
                ServiceEvent::ServiceRemoved(_, fullname) => Some(Seen::Gone(fullname)),
                _ => None,
            };
            if let Some(message) = message
                && found.send(message).is_err()
            {
                break;
            }
        }
    });
    Ok((Browser { daemon, task }, seen))
}

impl Drop for Browser {
    fn drop(&mut self) {
        self.task.abort();
        let _ = self.daemon.shutdown();
    }
}

/// Everything in an announcement is untrusted: shape first.
fn nearby(info: &mdns_sd::ResolvedService) -> Option<Nearby> {
    let text = |key: &str| info.get_property_val_str(key);
    if text("v")? != "1" {
        return None;
    }
    let (room, secret) = (text("room")?, text("secret")?);
    from_base64::<16>(room)?;
    from_base64::<16>(secret)?;
    // Only addresses on a local network; a name or number from anywhere else is not offered.
    let address = info
        .get_addresses_v4()
        .into_iter()
        .map(IpAddr::V4)
        .find(|ip| matches!(ip, IpAddr::V4(v4) if v4.is_private() || v4.is_link_local()))?;
    Some(Nearby {
        id: info.get_fullname().to_string(),
        name: label(text("name").unwrap_or_default()),
        address,
        port: info.get_port(),
        link: format!("#1.{room}.{secret}"),
    })
}

#[cfg(test)]
mod tests {
    use super::label;

    #[test]
    fn a_name_from_the_network_cannot_hide_or_reverse_text() {
        assert_eq!(label("Kitchen\u{202e}gpj.exe\u{0}\n"), "Kitchengpj.exe");
        assert_eq!(label("\u{200b}\u{feff}"), "A device on this network");
        assert_eq!(label(&"x".repeat(100)).chars().count(), 40);
    }
}

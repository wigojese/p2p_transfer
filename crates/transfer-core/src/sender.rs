//! The native sender's side of one invitation, matching `apps/web/src/net/sender.ts`:
//! register, answer whoever knows the secret, compare codes, approve one recipient.
//! One task owns all the state; everything else only sends it messages.
//! Nothing is logged, and no file name, size or content is sent.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, UdpSocket};
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use tokio::time::{Instant, interval, sleep, timeout};
use tokio_tungstenite::connect_async_with_config;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use webrtc::data_channel::{DataChannel, DataChannelEvent};
use webrtc::peer_connection::{
    PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCConfigurationBuilder,
    RTCIceCandidateInit, RTCIceServer, RTCPeerConnectionIceEvent, RTCSessionDescription,
};

use crate::protocol::{
    Candidate, Control, Direction, Invitation, Reason, Sealer, Setup, commitment, fingerprint_of,
    from_base64, parse_control, parse_setup, random, short_code, to_base64,
};

/// A public address helper only. There is no relay (TURN) address, so none can be used.
pub const STUN: &str = "stun:stun.cloudflare.com:3478";

const OPEN_WITHIN: Duration = Duration::from_secs(30);
const CONNECT_WITHIN: Duration = Duration::from_secs(10);
const PING_EVERY: Duration = Duration::from_secs(3);
const LOST_AFTER: Duration = Duration::from_secs(10);
const MAX_HANDSHAKES: usize = 3;
const RETRIES: u32 = 5;

pub struct Options {
    /// The signaling server, for example `wss://example.invalid/signal`.
    pub signal_url: String,
    /// The origin of the receive page, for the link.
    pub site: String,
    /// Show a code and wait for approval before anyone is connected.
    pub ask_first: bool,
    /// Address helpers. Normally just [`STUN`].
    pub stun: Vec<String>,
    pub expires_after: Duration,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Event {
    LinkReady(String),
    /// With a code, the sender is waiting for [`Command::Approve`].
    RecipientConnected {
        code: Option<String>,
    },
    RecipientLeft,
    ConnectionLost,
    Expired,
    Unreachable,
}

pub enum Command {
    Approve,
    Reject,
    Revoke,
    End,
}

/// Starts one invitation. Must be called inside a Tokio runtime. Dropping the command
/// sender ends it; the event channel closes once everything is closed.
pub fn start(options: Options) -> (UnboundedSender<Command>, UnboundedReceiver<Event>) {
    let (commands, from_user) = unbounded_channel();
    let (events, to_user) = unbounded_channel();
    tokio::spawn(run(options, from_user, events));
    (commands, to_user)
}

/// Which peer connection something is about. The session number tells apart two
/// connections that the server gave the same id.
#[derive(Clone, Copy)]
struct Key {
    id: u64,
    session: u64,
}

enum Input {
    Server(u64, String),
    ServerClosed(u64),
    Reconnect,
    Candidate(Key, Candidate),
    Channel(Key, DataChannelEvent),
    OpenTimeout(Key),
}

struct Handler {
    key: Key,
    inbox: UnboundedSender<Input>,
}

#[async_trait::async_trait]
impl PeerConnectionEventHandler for Handler {
    async fn on_ice_candidate(&self, event: RTCPeerConnectionIceEvent) {
        let Ok(found) = event.candidate.to_json() else {
            return;
        };
        if found.candidate.is_empty() {
            return;
        }
        let candidate = Candidate {
            candidate: found.candidate,
            sdp_mid: found.sdp_mid,
            sdp_mline_index: found.sdp_mline_index,
        };
        let _ = self.inbox.send(Input::Candidate(self.key, candidate));
    }
}

struct Peer {
    session: u64,
    sn: String,
    pc: Arc<dyn PeerConnection>,
    channel: Arc<dyn DataChannel>,
    open: bool,
    answered: bool,
    heard: Instant,
    /// The random value behind the commitment, until it has been revealed.
    secret: Option<[u8; 32]>,
}

struct Sender {
    options: Options,
    invitation: Invitation,
    sealer: Sealer,
    inbox: UnboundedSender<Input>,
    events: UnboundedSender<Event>,
    /// Text frames for the signaling server; replaced on every reconnection.
    server: Option<UnboundedSender<String>>,
    generation: u64,
    sessions: u64,
    peers: HashMap<u64, Peer>,
    holder: Option<u64>,
    approved: bool,
    closed_for: Option<Reason>,
    registered: bool,
    retries: u32,
    over: bool,
}

async fn run(
    options: Options,
    mut commands: UnboundedReceiver<Command>,
    events: UnboundedSender<Event>,
) {
    let (inbox, mut inputs) = unbounded_channel();
    let invitation = Invitation::new();
    let sealer = Sealer::new(
        &invitation.room(),
        &invitation.secret,
        Direction::ToRecipient,
    );
    let expiry = sleep(options.expires_after);
    tokio::pin!(expiry);
    let mut expiry_done = false;
    let mut pings = interval(PING_EVERY);
    let mut sender = Sender {
        options,
        invitation,
        sealer,
        inbox,
        events,
        server: None,
        generation: 0,
        sessions: 0,
        peers: HashMap::new(),
        holder: None,
        approved: false,
        closed_for: None,
        registered: false,
        retries: 0,
        over: false,
    };
    sender.listen();

    while !sender.over {
        tokio::select! {
            command = commands.recv() => match command {
                Some(Command::Approve) => sender.approve().await,
                Some(Command::Reject) => sender.reject().await,
                Some(Command::Revoke) => sender.stop(Reason::Revoked).await,
                Some(Command::End) | None => break,
            },
            Some(input) = inputs.recv() => sender.handle(input).await,
            _ = pings.tick() => sender.ping().await,
            _ = &mut expiry, if !expiry_done => {
                expiry_done = true;
                if !sender.approved {
                    sender.stop(Reason::Expired).await;
                    sender.emit(Event::Expired);
                }
            }
        }
    }

    sender.stop(Reason::Ended).await;
    // Time for the goodbyes to leave before the runtime may be shut down.
    sleep(Duration::from_millis(600)).await;
}

impl Sender {
    fn emit(&self, event: Event) {
        let _ = self.events.send(event);
    }

    /// Connects to the signaling server and registers the room.
    fn listen(&mut self) {
        self.generation += 1;
        let generation = self.generation;
        let (outgoing, mut queued) = unbounded_channel::<String>();
        let register = json!({ "type": "register", "owner": to_base64(&self.invitation.owner) });
        let _ = outgoing.send(register.to_string());
        self.server = Some(outgoing);
        let url = self.options.signal_url.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            let limits = WebSocketConfig::default()
                .max_message_size(Some(64 * 1024))
                .max_frame_size(Some(64 * 1024));
            let connecting = connect_async_with_config(url, Some(limits), false);
            if let Ok(Ok((socket, _))) = timeout(CONNECT_WITHIN, connecting).await {
                let (mut write, mut read) = socket.split();
                loop {
                    tokio::select! {
                        frame = queued.recv() => match frame {
                            Some(frame) => {
                                if write.send(Message::text(frame)).await.is_err() {
                                    break;
                                }
                            }
                            None => break,
                        },
                        message = read.next() => match message {
                            Some(Ok(Message::Text(text))) => {
                                let _ = inbox.send(Input::Server(generation, text.to_string()));
                            }
                            Some(Ok(_)) => {}
                            _ => break,
                        },
                    }
                }
                let _ = write.close().await;
            }
            let _ = inbox.send(Input::ServerClosed(generation));
        });
    }

    /// Seals a setup message and hands it to the server for one visitor.
    fn tell(&self, to: u64, message: &Setup) {
        let (Some(server), Ok(plain)) = (&self.server, serde_json::to_vec(message)) else {
            return;
        };
        let frame = json!({ "type": "msg", "to": to, "data": self.sealer.seal(&plain) });
        let _ = server.send(frame.to_string());
    }

    async fn say(&self, id: u64, message: &Control) {
        let Some(peer) = self.peers.get(&id).filter(|peer| peer.open) else {
            return;
        };
        if let Ok(text) = serde_json::to_string(message) {
            let _ = peer.channel.send_text(&text).await;
        }
    }

    async fn drop_peer(&mut self, id: u64, reason: Option<Reason>) {
        if let Some(reason) = reason {
            self.say(id, &Control::Bye { reason }).await;
        }
        let Some(peer) = self.peers.remove(&id) else {
            return;
        };
        if self.holder == Some(id) {
            self.holder = None;
        }
        tokio::spawn(async move {
            // Unlike a browser, webrtc-rs drops what is still queued when a channel
            // closes, so the goodbye gets time to leave first.
            sleep(Duration::from_millis(500)).await;
            let _ = peer.channel.close().await;
            let _ = peer.pc.close().await;
        });
    }

    /// The invitation stops working; the room stays so that later visitors can be told why.
    async fn stop(&mut self, reason: Reason) {
        self.closed_for = Some(reason);
        for id in self.peers.keys().copied().collect::<Vec<_>>() {
            let told = (self.holder == Some(id)).then_some(reason);
            self.drop_peer(id, told).await;
        }
    }

    async fn approve(&mut self) {
        let Some(id) = self.holder.filter(|_| !self.approved) else {
            return;
        };
        self.approved = true;
        self.say(id, &Control::Approved).await;
    }

    /// The one refused is told so; anyone later finds the link withdrawn.
    async fn reject(&mut self) {
        if let Some(id) = self.holder {
            self.drop_peer(id, Some(Reason::Refused)).await;
        }
        self.stop(Reason::Revoked).await;
    }

    /// The other side went quiet or closed the channel.
    async fn lost(&mut self, id: u64) {
        let held = self.holder == Some(id);
        self.drop_peer(id, None).await;
        if held {
            self.emit(if self.approved {
                Event::ConnectionLost
            } else {
                Event::RecipientLeft
            });
        }
    }

    async fn ping(&mut self) {
        for id in self.peers.keys().copied().collect::<Vec<_>>() {
            match self.peers.get(&id) {
                Some(peer) if peer.open && peer.heard.elapsed() > LOST_AFTER => self.lost(id).await,
                _ => self.say(id, &Control::Ping).await,
            }
        }
    }

    fn current(&self, key: Key) -> bool {
        self.peers
            .get(&key.id)
            .is_some_and(|peer| peer.session == key.session)
    }

    async fn handle(&mut self, input: Input) {
        match input {
            Input::Server(generation, text) if generation == self.generation => {
                self.heard_server(&text).await;
            }
            // After approval the direct channel no longer depends on the server.
            Input::ServerClosed(generation) if generation == self.generation && !self.approved => {
                self.server = None;
                if self.registered && self.retries < RETRIES {
                    self.retries += 1;
                    let inbox = self.inbox.clone();
                    let wait = Duration::from_secs(self.retries.into());
                    tokio::spawn(async move {
                        sleep(wait).await;
                        let _ = inbox.send(Input::Reconnect);
                    });
                } else {
                    self.emit(Event::Unreachable);
                    self.over = true;
                }
            }
            Input::Reconnect if !self.approved => self.listen(),
            Input::Candidate(key, candidate) if self.current(key) => {
                let sn = self.peers[&key.id].sn.clone();
                self.tell(key.id, &Setup::Candidate { sn, candidate });
            }
            Input::Channel(key, event) if self.current(key) => match event {
                DataChannelEvent::OnOpen => self.opened(key.id).await,
                DataChannelEvent::OnMessage(message) => {
                    self.heard_peer(key.id, &message.data).await;
                }
                DataChannelEvent::OnClose => self.lost(key.id).await,
                _ => {}
            },
            Input::OpenTimeout(key) if self.current(key) && !self.peers[&key.id].open => {
                self.drop_peer(key.id, None).await;
            }
            _ => {}
        }
    }

    async fn heard_server(&mut self, text: &str) {
        let Ok(message) = serde_json::from_str::<Value>(text) else {
            return;
        };
        match (message["type"].as_str(), message["from"].as_u64()) {
            (Some("registered"), _) => {
                self.retries = 0;
                if !self.registered {
                    self.registered = true;
                    self.emit(Event::LinkReady(self.invitation.link(&self.options.site)));
                }
            }
            (Some("msg"), Some(from)) => {
                if let Some(data) = message["data"].as_str() {
                    self.setup(from, data).await;
                }
            }
            (Some("left"), Some(from)) => {
                let waiting = self.holder == Some(from);
                if !self.peers.contains_key(&from) || (waiting && self.approved) {
                    return;
                }
                self.drop_peer(from, None).await;
                if waiting {
                    self.emit(Event::RecipientLeft);
                }
            }
            _ => {}
        }
    }

    async fn setup(&mut self, from: u64, data: &str) {
        // Nothing is answered unless it was sealed with the secret from the link.
        let Some(message) = self.sealer.open(data).and_then(|plain| parse_setup(&plain)) else {
            return;
        };
        match message {
            Setup::Hello { v, rn } => {
                let taken = (self.approved || self.holder.is_some()).then_some(Reason::InUse);
                if let Some(reason) = self.closed_for.or(taken) {
                    self.tell(from, &Setup::Refused { rn, reason });
                } else if !self.peers.contains_key(&from)
                    && v.contains(&1)
                    && self.peers.len() < MAX_HANDSHAKES
                {
                    // A failure here ends this attempt only.
                    let _ = self.offer(from, rn).await;
                }
            }
            Setup::Answer { sn, sdp } => {
                let Some(peer) = self.peers.get_mut(&from) else {
                    return;
                };
                if peer.sn != sn || peer.answered {
                    return;
                }
                peer.answered = true;
                let pc = peer.pc.clone();
                // A refused description ends that session only.
                let accepted = match RTCSessionDescription::answer(sdp) {
                    Ok(answer) => pc.set_remote_description(answer).await.is_ok(),
                    Err(_) => false,
                };
                if !accepted {
                    self.drop_peer(from, None).await;
                }
            }
            Setup::Candidate { sn, candidate } => {
                if let Some(peer) = self.peers.get(&from).filter(|peer| peer.sn == sn) {
                    let init = RTCIceCandidateInit {
                        candidate: candidate.candidate,
                        sdp_mid: candidate.sdp_mid,
                        sdp_mline_index: candidate.sdp_mline_index,
                        ..Default::default()
                    };
                    // One unusable candidate does not end the attempt.
                    let _ = peer.pc.add_ice_candidate(init).await;
                }
            }
            Setup::Offer { .. } | Setup::Refused { .. } => {}
        }
    }

    async fn offer(&mut self, id: u64, rn: String) -> webrtc::error::Result<()> {
        self.sessions += 1;
        let key = Key {
            id,
            session: self.sessions,
        };
        let servers = if self.options.stun.is_empty() {
            Vec::new()
        } else {
            vec![RTCIceServer {
                urls: self.options.stun.clone(),
                ..Default::default()
            }]
        };
        let configuration = RTCConfigurationBuilder::new()
            .with_ice_servers(servers)
            .build();
        let handler = Handler {
            key,
            inbox: self.inbox.clone(),
        };
        let pc: Arc<dyn PeerConnection> = Arc::new(
            PeerConnectionBuilder::new()
                .with_configuration(configuration)
                .with_handler(Arc::new(handler))
                .with_udp_addrs(vec![format!("{}:0", local_ip())])
                .build()
                .await?,
        );
        let channel = pc.create_data_channel("control", None).await?;
        let (events, inbox) = (channel.clone(), self.inbox.clone());
        tokio::spawn(async move {
            while let Some(event) = events.poll().await {
                let closed = matches!(event, DataChannelEvent::OnClose);
                if inbox.send(Input::Channel(key, event)).is_err() || closed {
                    break;
                }
            }
        });
        let offer = pc.create_offer(None).await?;
        let sdp = offer.sdp.clone();
        pc.set_local_description(offer).await?;
        let sn = to_base64(&random::<16>());
        self.peers.insert(
            id,
            Peer {
                session: key.session,
                sn: sn.clone(),
                pc,
                channel,
                open: false,
                answered: false,
                heard: Instant::now(),
                secret: None,
            },
        );
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            sleep(OPEN_WITHIN).await;
            let _ = inbox.send(Input::OpenTimeout(key));
        });
        // Candidates are queued behind this function, so the offer leaves first.
        self.tell(id, &Setup::Offer { v: 1, rn, sn, sdp });
        Ok(())
    }

    async fn opened(&mut self, id: u64) {
        let Some(peer) = self.peers.get_mut(&id) else {
            return;
        };
        peer.open = true;
        peer.heard = Instant::now();
        // One recipient only (D4): whoever comes second is told the link is taken.
        if self.holder.is_some() || self.approved || self.closed_for.is_some() {
            let reason = self.closed_for.unwrap_or(Reason::InUse);
            return self.drop_peer(id, Some(reason)).await;
        }
        self.holder = Some(id);
        if self.options.ask_first {
            let secret = random();
            peer.secret = Some(secret);
            let hash = commitment(&secret);
            self.say(id, &Control::Commit { hash }).await;
        } else {
            self.approve().await;
            self.emit(Event::RecipientConnected { code: None });
        }
    }

    async fn heard_peer(&mut self, id: u64, data: &[u8]) {
        let Some(message) = parse_control(data) else {
            return;
        };
        let Some(peer) = self.peers.get_mut(&id) else {
            return;
        };
        peer.heard = Instant::now();
        match message {
            Control::Bye { .. } => {
                let held = self.holder == Some(id);
                self.drop_peer(id, None).await;
                if held {
                    self.emit(Event::RecipientLeft);
                }
            }
            Control::Random { r } => {
                // Taking the secret means it is revealed once.
                let (Some(secret), Some(theirs)) = (peer.secret.take(), from_base64::<32>(&r))
                else {
                    return;
                };
                let pc = peer.pc.clone();
                let s = to_base64(&secret);
                self.say(id, &Control::Reveal { s }).await;
                let mine = pc.local_description().await;
                let other = pc.remote_description().await;
                let prints = mine
                    .and_then(|d| fingerprint_of(&d.sdp))
                    .zip(other.and_then(|d| fingerprint_of(&d.sdp)));
                let Some((mine, other)) = prints else {
                    return self.drop_peer(id, None).await;
                };
                if self.holder == Some(id) {
                    let code = short_code(&mine, &other, &secret, &theirs);
                    self.emit(Event::RecipientConnected { code: Some(code) });
                }
            }
            _ => {}
        }
    }
}

/// The address of the interface that would reach the internet. Nothing is sent.
fn local_ip() -> IpAddr {
    UdpSocket::bind("0.0.0.0:0")
        .and_then(|socket| {
            socket.connect("192.0.2.1:9")?;
            socket.local_addr()
        })
        .map_or(Ipv4Addr::LOCALHOST.into(), |address| address.ip())
}

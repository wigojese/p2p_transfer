//! The native recipient's side of one invitation, matching `apps/web/src/net/recipient.ts`:
//! join the room with the link's secret, connect, show the code to compare, wait for the
//! sender's approval, then show the list and save what the person accepts.
//!
//! One task owns all the state. Files are written by a thread of its own (`store.rs`).
//! After approval this side gives the sender a key, held in memory only. If the connection
//! drops it connects again by itself, proves it holds the key (and checks that the sender
//! does too), and carries on from the last block it wrote. If this program stops, the
//! transfer cannot be carried on: what was half written is removed. Nothing is logged.

use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::mpsc;
use std::time::Duration;

use bytes::BytesMut;
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::json;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use tokio::task::JoinSet;
use tokio::time::{Instant, interval, sleep, sleep_until, timeout};
use tokio_tungstenite::connect_async_with_config;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use webrtc::data_channel::{DataChannel, DataChannelEvent};
use webrtc::peer_connection::{
    PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCConfigurationBuilder,
    RTCIceCandidateInit, RTCIceServer, RTCPeerConnectionIceEvent, RTCSessionDescription,
};

use crate::files::MAX_FILES;
use crate::paths::{MAX_DEPTH, plan_paths};
use crate::protocol::{
    Candidate, Control, Direction, Reason, Role, Sealer, Setup, commitment, fingerprint_of,
    from_base64, parse_control, parse_link, parse_setup, proof, proof_matches, random, short_code,
    to_base64,
};
use crate::sender::{Route, local_ip, route_of};
pub use crate::store::Trouble;
use crate::store::{Out, Store};

const ANSWER_WITHIN: Duration = Duration::from_secs(15);
const CONNECT_WITHIN: Duration = Duration::from_secs(20);
const CONNECT_SERVER_WITHIN: Duration = Duration::from_secs(10);
const PING_EVERY: Duration = Duration::from_secs(3);
const LOST_AFTER: Duration = Duration::from_secs(10);
const GOODBYE_WITHIN: Duration = Duration::from_secs(15);
/// Closing never holds anything up for long.
const CLOSE_WITHIN: Duration = Duration::from_secs(3);
const PROGRESS_EVERY: Duration = Duration::from_millis(200);
const PAGE_LIMIT: usize = 60_000;
const SAFE: u64 = (1 << 53) - 1;
/// Between attempts to come back: soon at first, then no more often than this.
const FIRST_RETRY: Duration = Duration::from_millis(500);
const LONGEST_RETRY: Duration = Duration::from_secs(30);

pub struct Options {
    /// The link the sender gave, or at least the part from `#` on.
    pub link: String,
    pub signal_url: String,
    /// Address helpers; empty means none, which is all that is wanted on one network.
    pub stun: Vec<String>,
    /// The address to connect from, or the one that reaches the internet.
    pub bind: Option<IpAddr>,
    /// Refuse a sender that has not shown a code to compare first.
    pub require_code: bool,
}

/// How a transfer stopped, when it did not finish.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ending {
    Expired,
    Revoked,
    InUse,
    Refused,
    /// The sender cancelled or left.
    SenderLeft,
    Offline,
    NoDirect,
    Unreachable,
    Failed,
    ConnectionLost,
    /// This side stopped it.
    Cancelled,
    /// Writing stopped for a reason the person has to fix.
    Trouble(Trouble),
}

#[derive(Debug, PartialEq, Eq)]
pub enum Event {
    /// Six digits to compare with the sender's before it approves.
    Code(String),
    /// What is offered, with the safe paths it would be saved under.
    Offer {
        name: String,
        paths: Vec<Vec<String>>,
        sizes: Vec<u64>,
    },
    Approved,
    Route(Route),
    Progress {
        bytes: u64,
        saved: usize,
    },
    Paused(bool),
    /// The connection dropped; this side is trying to carry on by itself.
    Reconnecting,
    /// Connected again and carrying on from where it was.
    Restored,
    /// The last file is being finished.
    Finishing,
    Done {
        saved: usize,
        skipped: Vec<usize>,
    },
    Ended(Ending),
}

pub enum Command {
    /// Save into this folder.
    Accept(PathBuf),
    Pause(bool),
    /// Stop, telling the sender.
    Cancel,
    End,
}

/// Starts one receiving. Must be called inside a Tokio runtime. `None` if the link is not one.
pub fn start(options: Options) -> Option<(UnboundedSender<Command>, UnboundedReceiver<Event>)> {
    let (room, secret) = parse_link(&options.link)?;
    let (commands, from_user) = unbounded_channel();
    let (events, to_user) = unbounded_channel();
    tokio::spawn(run(options, room, secret, from_user, events));
    Some((commands, to_user))
}

/// What the thread that writes is asked to do.
enum Work {
    Frame(Vec<u8>),
    /// A new connection replaced the old one: say where to carry on.
    Rejoin,
}

/// Everything that belongs to one connection says which, so that a late word from one that
/// was given up is ignored.
enum Input {
    Server(u64, String),
    ServerClosed(u64),
    Candidate(u64, Candidate),
    /// The control channel arrived, already open.
    Control(u64, Arc<dyn DataChannel>),
    Message(u64, bool, BytesMut),
    Closed(u64),
    Retry(u64),
    Wrote(Vec<Out>),
}

struct Handler {
    session: u64,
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
        let _ = self.inbox.send(Input::Candidate(
            self.session,
            Candidate {
                candidate: found.candidate,
                sdp_mid: found.sdp_mid,
                sdp_mline_index: found.sdp_mline_index,
            },
        ));
    }

    async fn on_data_channel(&self, channel: Arc<dyn DataChannel>) {
        let control = channel.label().await.is_ok_and(|label| label == "control");
        if control {
            let _ = self
                .inbox
                .send(Input::Control(self.session, channel.clone()));
        }
        let (inbox, session) = (self.inbox.clone(), self.session);
        tokio::spawn(async move {
            while let Some(event) = channel.poll().await {
                match event {
                    DataChannelEvent::OnMessage(message) => {
                        if inbox
                            .send(Input::Message(session, control, message.data))
                            .is_err()
                        {
                            break;
                        }
                    }
                    DataChannelEvent::OnClose => {
                        if control {
                            let _ = inbox.send(Input::Closed(session));
                        }
                        break;
                    }
                    _ => {}
                }
            }
        });
    }
}

struct List {
    id: String,
    name: String,
    count: usize,
    files: Vec<(Vec<String>, u64)>,
}

/// One page of the list of files. It is the only long message, and parsed on its own.
#[derive(Deserialize)]
struct Page {
    t: String,
    id: String,
    name: String,
    count: usize,
    files: Vec<(Vec<String>, u64, i64)>,
}

fn parse_page(data: &[u8]) -> Option<Page> {
    if data.len() > PAGE_LIMIT {
        return None;
    }
    let page: Page = serde_json::from_slice(data).ok()?;
    let nonce = from_base64::<16>(&page.id).is_some();
    let units = |text: &str| text.encode_utf16().count();
    let ok = page.t == "manifest"
        && nonce
        && units(&page.name) <= 60
        && (1..=MAX_FILES).contains(&page.count)
        && !page.files.is_empty()
        && page.files.iter().all(|(segments, size, _)| {
            (1..=MAX_DEPTH).contains(&segments.len())
                && segments.iter().all(|part| units(part) <= 1000)
                && *size <= SAFE
        });
    ok.then_some(page)
}

struct Asked {
    n: [u8; 32],
    r: [u8; 32],
    sender: [u8; 32],
    own: [u8; 32],
}

struct Peer {
    pc: Arc<dyn PeerConnection>,
    channel: Option<Arc<dyn DataChannel>>,
}

struct Receiver {
    options: Options,
    sealer: Sealer,
    room: [u8; 16],
    /// Which connection this is; raised each time one is made.
    session: u64,
    inbox: UnboundedSender<Input>,
    events: UnboundedSender<Event>,
    server: Option<UnboundedSender<String>>,
    rn: String,
    sn: String,
    peer: Option<Peer>,
    /// What to end with if nothing has happened by then.
    deadline: Option<(Instant, Ending)>,
    heard: Instant,
    commit: Option<String>,
    random: [u8; 32],
    approved: bool,
    /// A valid code was revealed on this connection.
    revealed: bool,
    /// The key that makes this side recognisable when it comes back, and that the sender holds it.
    key: Option<[u8; 32]>,
    kept: bool,
    /// This connection's side of the proof, until the sender has answered it.
    asked: Option<Asked>,
    attempts: u32,
    away: bool,
    list: Option<List>,
    offered: bool,
    accepted: bool,
    complete: bool,
    paused: bool,
    store: Option<mpsc::Sender<Work>>,
    writer: Option<std::thread::JoinHandle<()>>,
    last_progress: Option<Instant>,
    over: bool,
    closing: JoinSet<()>,
}

async fn run(
    options: Options,
    room: [u8; 16],
    secret: [u8; 16],
    mut commands: UnboundedReceiver<Command>,
    events: UnboundedSender<Event>,
) {
    let (inbox, mut inputs) = unbounded_channel();
    let mut receiver = Receiver {
        options,
        sealer: Sealer::new(&room, &secret, Direction::ToSender),
        room,
        session: 0,
        inbox,
        events,
        server: None,
        rn: to_base64(&random::<16>()),
        sn: String::new(),
        peer: None,
        deadline: Some((Instant::now() + CONNECT_SERVER_WITHIN, Ending::Unreachable)),
        heard: Instant::now(),
        commit: None,
        random: random(),
        approved: false,
        revealed: false,
        key: None,
        kept: false,
        asked: None,
        attempts: 0,
        away: false,
        list: None,
        offered: false,
        accepted: false,
        complete: false,
        paused: false,
        store: None,
        writer: None,
        last_progress: None,
        over: false,
        closing: JoinSet::new(),
    };
    receiver.listen();
    let mut pings = interval(PING_EVERY);
    while !receiver.over {
        let due = receiver.deadline.map(|(at, _)| at);
        tokio::select! {
            command = commands.recv() => match command {
                Some(Command::Accept(folder)) => receiver.accept(folder).await,
                Some(Command::Pause(value)) => receiver.pause(value).await,
                Some(Command::Cancel) => {
                    receiver.say(&Control::Cancel).await;
                    receiver.end(Ending::Cancelled).await;
                }
                Some(Command::End) | None => receiver.end(Ending::Cancelled).await,
            },
            Some(input) = inputs.recv() => receiver.handle(input).await,
            _ = pings.tick() => receiver.ping().await,
            () = sleep_until(due.unwrap_or_else(Instant::now)), if due.is_some() => {
                let ending = receiver.deadline.take().map_or(Ending::Offline, |(_, e)| e);
                receiver.lose(ending).await;
            }
        }
    }
    // The goodbyes leave before the runtime may be shut down.
    while receiver.closing.join_next().await.is_some() {}
}

impl Receiver {
    fn emit(&self, event: Event) {
        let _ = self.events.send(event);
    }

    fn listen(&mut self) {
        self.session += 1;
        let session = self.session;
        let (outgoing, mut queued) = unbounded_channel::<String>();
        let join = json!({ "type": "join", "room": to_base64(&self.room) });
        let _ = outgoing.send(join.to_string());
        self.server = Some(outgoing);
        let url = self.options.signal_url.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            let limits = WebSocketConfig::default()
                .max_message_size(Some(64 * 1024))
                .max_frame_size(Some(64 * 1024));
            let connecting = connect_async_with_config(url, Some(limits), false);
            if let Ok(Ok((socket, _))) = timeout(CONNECT_SERVER_WITHIN, connecting).await {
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
                                let _ = inbox.send(Input::Server(session, text.to_string()));
                            }
                            Some(Ok(_)) => {}
                            _ => break,
                        },
                    }
                }
                let _ = write.close().await;
            }
            let _ = inbox.send(Input::ServerClosed(session));
        });
    }

    fn tell(&self, message: &Setup) {
        let (Some(server), Ok(plain)) = (&self.server, serde_json::to_vec(message)) else {
            return;
        };
        let frame = json!({ "type": "msg", "data": self.sealer.seal(&plain) });
        let _ = server.send(frame.to_string());
    }

    async fn say(&self, message: &Control) {
        let Some(channel) = self.peer.as_ref().and_then(|peer| peer.channel.as_ref()) else {
            return;
        };
        if let Ok(text) = serde_json::to_string(message) {
            let _ = channel.send_text(&text).await;
        }
    }

    /// Stops for good. Whatever was half written is removed; what was finished stays.
    async fn end(&mut self, ending: Ending) {
        if self.over {
            return;
        }
        self.over = true;
        self.deadline = None;
        self.store = None;
        if let Some(writer) = self.writer.take() {
            // What was half written is removed before the program may go on to stop.
            self.closing.spawn(async move {
                let _ = tokio::task::spawn_blocking(move || writer.join()).await;
            });
        }
        if !self.complete {
            self.emit(Event::Ended(ending));
        }
        self.say(&Control::Bye {
            reason: Reason::Ended,
        })
        .await;
        self.server = None;
        if let Some(peer) = self.peer.take() {
            self.closing.spawn(async move {
                // Unlike a browser, webrtc-rs drops what is still queued when a channel
                // closes, so wait until the goodbye has been received.
                if let Some(channel) = &peer.channel {
                    let _ = timeout(GOODBYE_WITHIN, async {
                        while channel.outstanding_bytes().await.is_ok_and(|n| n > 0) {
                            sleep(Duration::from_millis(50)).await;
                        }
                    })
                    .await;
                    let _ = timeout(CLOSE_WITHIN, channel.close()).await;
                }
                let _ = timeout(CLOSE_WITHIN, peer.pc.close()).await;
            });
        }
    }

    fn refusal(reason: Reason) -> Ending {
        match reason {
            Reason::Expired => Ending::Expired,
            Reason::Revoked => Ending::Revoked,
            Reason::InUse => Ending::InUse,
            Reason::Refused => Ending::Refused,
            Reason::Ended => Ending::SenderLeft,
        }
    }

    /// Back after a drop, which is only possible with the key and a transfer under way.
    fn returning(&self) -> bool {
        self.approved && self.accepted && self.kept && self.key.is_some() && !self.complete
    }

    /// The connection is gone: try again by itself, or end if there is no way back.
    async fn lose(&mut self, ending: Ending) {
        if self.over {
            return;
        }
        if !self.returning() {
            return self.end(ending).await;
        }
        if !self.away {
            self.away = true;
            self.emit(Event::Reconnecting);
        }
        self.deadline = None;
        self.asked = None;
        self.commit = None;
        self.server = None;
        // Later words from this connection are ignored: the next one has another number.
        self.session += 1;
        if let Some(peer) = self.peer.take() {
            self.closing.spawn(async move {
                let _ = timeout(CLOSE_WITHIN, peer.pc.close()).await;
            });
        }
        let wait = (FIRST_RETRY * 2u32.saturating_pow(self.attempts)).min(LONGEST_RETRY);
        self.attempts += 1;
        let (inbox, session) = (self.inbox.clone(), self.session);
        tokio::spawn(async move {
            sleep(wait).await;
            let _ = inbox.send(Input::Retry(session));
        });
    }

    async fn ping(&mut self) {
        let open = self
            .peer
            .as_ref()
            .is_some_and(|peer| peer.channel.is_some());
        if !open || self.complete {
            return;
        }
        if self.heard.elapsed() > LOST_AFTER {
            let ending = if self.approved {
                Ending::ConnectionLost
            } else {
                Ending::Offline
            };
            return self.lose(ending).await;
        }
        self.say(&Control::Ping).await;
    }

    async fn handle(&mut self, input: Input) {
        match input {
            Input::Server(session, text) if session == self.session => {
                self.heard_server(&text).await;
            }
            Input::ServerClosed(session) if session == self.session => {
                // Once the channel is open the server is no longer needed.
                if self.peer.as_ref().is_none_or(|peer| peer.channel.is_none()) && !self.over {
                    let joined = self.deadline.is_some_and(|(_, e)| e != Ending::Unreachable);
                    let ending = if joined {
                        Ending::Offline
                    } else {
                        Ending::Unreachable
                    };
                    self.lose(ending).await;
                }
            }
            Input::Candidate(session, candidate) if session == self.session => {
                let sn = self.sn.clone();
                self.tell(&Setup::Candidate { sn, candidate });
            }
            Input::Control(session, channel) if session == self.session => {
                if let Some(peer) = self.peer.as_mut() {
                    peer.channel = Some(channel);
                    self.deadline = None;
                    self.heard = Instant::now();
                }
            }
            Input::Message(session, true, data) if session == self.session => {
                self.heard = Instant::now();
                self.heard_peer(&data).await;
            }
            Input::Message(session, false, data) if session == self.session => {
                self.heard = Instant::now();
                // File data before Accept is never expected.
                match &self.store {
                    Some(store) if store.send(Work::Frame(data.to_vec())).is_ok() => {}
                    _ => {
                        self.say(&Control::Cancel).await;
                        self.end(Ending::Failed).await;
                    }
                }
            }
            Input::Closed(session) if session == self.session && !self.complete => {
                let ending = if self.approved {
                    Ending::ConnectionLost
                } else {
                    Ending::Offline
                };
                self.lose(ending).await;
            }
            Input::Retry(session) if session == self.session && !self.over => {
                self.rn = to_base64(&random::<16>());
                self.sn.clear();
                self.deadline = Some((Instant::now() + CONNECT_SERVER_WITHIN, Ending::Unreachable));
                self.listen();
            }
            Input::Wrote(outs) => {
                for out in outs {
                    self.wrote(out).await;
                }
            }
            _ => {}
        }
    }

    async fn wrote(&mut self, out: Out) {
        match out {
            Out::Send(message) => self.say(&message).await,
            Out::Progress { bytes, saved } => {
                let due = self
                    .last_progress
                    .is_none_or(|at| at.elapsed() >= PROGRESS_EVERY);
                if due {
                    self.last_progress = Some(Instant::now());
                    self.emit(Event::Progress { bytes, saved });
                }
            }
            Out::Rejoined {
                file,
                offset,
                epoch,
            } => {
                if let Some(list) = &self.list {
                    let id = list.id.clone();
                    self.say(&Control::Rejoin {
                        id,
                        file,
                        offset,
                        epoch,
                    })
                    .await;
                }
                // Paused here, still paused there.
                if self.paused {
                    self.say(&Control::Pause).await;
                }
                self.restored().await;
            }
            Out::Finishing => self.emit(Event::Finishing),
            Out::Trouble(kind) => {
                self.say(&Control::Cancel).await;
                self.end(Ending::Trouble(kind)).await;
            }
            Out::Done { saved, skipped } => {
                self.complete = true;
                self.emit(Event::Done { saved, skipped });
                self.end(Ending::Cancelled).await;
            }
            Out::Failed => {
                self.say(&Control::Cancel).await;
                self.end(Ending::Failed).await;
            }
        }
    }

    async fn heard_server(&mut self, text: &str) {
        let Ok(message) = serde_json::from_str::<serde_json::Value>(text) else {
            return;
        };
        match message["type"].as_str() {
            Some("joined") => {
                self.tell(&Setup::Hello {
                    v: vec![1],
                    rn: self.rn.clone(),
                });
                // A sender that cannot read our message stays silent.
                self.deadline = Some((Instant::now() + ANSWER_WITHIN, Ending::Offline));
            }
            Some("msg") => {
                if let Some(data) = message["data"].as_str() {
                    // A failure here ends the attempt, as an unreachable direct connection.
                    if self.setup(data).await.is_err() {
                        self.lose(Ending::NoDirect).await;
                    }
                }
            }
            Some("error") if self.peer.as_ref().is_none_or(|peer| peer.channel.is_none()) => {
                let ending = match message["code"].as_str() {
                    Some("offline") => Ending::Offline,
                    Some("full") => Ending::InUse,
                    _ => Ending::Unreachable,
                };
                self.lose(ending).await;
            }
            _ => {}
        }
    }

    async fn setup(&mut self, data: &str) -> webrtc::error::Result<()> {
        let Some(message) = self.sealer.open(data).and_then(|plain| parse_setup(&plain)) else {
            return Ok(());
        };
        match message {
            Setup::Refused { rn, reason } if rn == self.rn => {
                self.end(Self::refusal(reason)).await;
            }
            Setup::Offer { rn, sn, sdp, .. } if rn == self.rn && self.peer.is_none() => {
                self.sn = sn.clone();
                self.deadline = Some((Instant::now() + CONNECT_WITHIN, Ending::NoDirect));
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
                let address = self.options.bind.unwrap_or_else(local_ip);
                let pc: Arc<dyn PeerConnection> = Arc::new(
                    PeerConnectionBuilder::new()
                        .with_configuration(configuration)
                        .with_handler(Arc::new(Handler {
                            session: self.session,
                            inbox: self.inbox.clone(),
                        }))
                        .with_udp_addrs(vec![format!("{address}:0")])
                        .build()
                        .await?,
                );
                self.peer = Some(Peer {
                    pc: pc.clone(),
                    channel: None,
                });
                pc.set_remote_description(RTCSessionDescription::offer(sdp)?)
                    .await?;
                let answer = pc.create_answer(None).await?;
                let sdp = answer.sdp.clone();
                pc.set_local_description(answer).await?;
                self.tell(&Setup::Answer { sn, sdp });
            }
            Setup::Candidate { sn, candidate } if sn == self.sn => {
                if let Some(peer) = &self.peer {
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
            _ => {}
        }
        Ok(())
    }

    async fn heard_peer(&mut self, data: &[u8]) {
        let Some(message) = parse_control(data) else {
            if let Some(page) = parse_page(data).filter(|_| self.approved) {
                self.listed(page).await;
            }
            return;
        };
        match message {
            Control::Bye { reason } => {
                // A goodbye before the proof is finished is a refusal, not the sender leaving.
                let ending = if self.approved && self.asked.is_none() {
                    Ending::SenderLeft
                } else {
                    Self::refusal(reason)
                };
                self.end(ending).await;
            }
            Control::Cancel if self.approved => self.end(Ending::SenderLeft).await,
            Control::Pause | Control::Resume if self.approved => {
                self.emit(Event::Paused(matches!(message, Control::Pause)));
            }
            Control::Commit { hash } if !self.approved && self.commit.is_none() => {
                self.commit = Some(hash);
                let r = to_base64(&self.random);
                self.say(&Control::Random { r }).await;
            }
            Control::Reveal { s } if !self.approved => {
                let (Some(hash), Some(theirs)) = (self.commit.take(), from_base64::<32>(&s)) else {
                    return;
                };
                // The sender must reveal the value it committed to before seeing ours.
                if commitment(&theirs) != hash {
                    return self.end(Ending::Refused).await;
                }
                let Some(peer) = &self.peer else { return };
                let remote = peer.pc.remote_description().await;
                let local = peer.pc.local_description().await;
                let prints = remote
                    .and_then(|d| fingerprint_of(&d.sdp))
                    .zip(local.and_then(|d| fingerprint_of(&d.sdp)));
                let Some((sender, own)) = prints else {
                    return self.end(Ending::NoDirect).await;
                };
                self.revealed = true;
                self.emit(Event::Code(short_code(
                    &sender,
                    &own,
                    &theirs,
                    &self.random,
                )));
            }
            Control::Approved
                if !self.approved
                    && self.commit.is_none()
                    && (self.revealed || !self.options.require_code) =>
            {
                self.approved = true;
                // The key is given once, over this encrypted channel, and only kept in memory.
                let key: [u8; 32] = random();
                self.key = Some(key);
                self.say(&Control::Key { k: to_base64(&key) }).await;
                self.emit(Event::Approved);
                self.server = None;
                if let Some(pc) = self.peer.as_ref().map(|peer| peer.pc.clone())
                    && let Some(route) = route_of(&pc).await
                {
                    self.emit(Event::Route(route));
                }
            }
            // A sender that skips the code is not who the person meant to meet.
            Control::Approved if !self.approved && self.options.require_code => {
                self.end(Ending::Refused).await;
            }
            Control::Kept if self.approved => self.kept = true,
            Control::Challenge { n } if self.approved && self.asked.is_none() => {
                let (Some(key), Some(n)) = (self.key, from_base64::<32>(&n)) else {
                    return;
                };
                let Some((sender, own)) = self.fingerprints().await else {
                    return self.lose(Ending::NoDirect).await;
                };
                let r: [u8; 32] = random();
                let mac = to_base64(&proof(&key, Role::Recipient, &sender, &own, &n, &r));
                self.asked = Some(Asked { n, r, sender, own });
                self.say(&Control::Proof {
                    r: to_base64(&r),
                    mac,
                })
                .await;
            }
            Control::Verified { mac } if self.approved => {
                let (Some(key), Some(asked), Some(mac)) =
                    (self.key, self.asked.take(), from_base64::<32>(&mac))
                else {
                    return;
                };
                let Asked { n, r, sender, own } = asked;
                // The sender must hold the key as well: someone with only the link cannot.
                if !proof_matches(&key, Role::Sender, &sender, &own, &n, &r, &mac) {
                    return self.end(Ending::Refused).await;
                }
                self.carry_on().await;
            }
            _ => {}
        }
    }

    /// Both fingerprints of this connection: the sender's, then this side's.
    async fn fingerprints(&self) -> Option<([u8; 32], [u8; 32])> {
        let peer = self.peer.as_ref()?;
        let remote = peer.pc.remote_description().await;
        let local = peer.pc.local_description().await;
        remote
            .and_then(|d| fingerprint_of(&d.sdp))
            .zip(local.and_then(|d| fingerprint_of(&d.sdp)))
    }

    /// Once the sender has shown it holds the key too: say where to carry on.
    async fn carry_on(&mut self) {
        self.away = false;
        self.attempts = 0;
        if let Some(store) = &self.store {
            // The writer says where it is, and `wrote` sends it on.
            let _ = store.send(Work::Rejoin);
        } else {
            self.restored().await;
        }
    }

    async fn restored(&mut self) {
        self.emit(Event::Restored);
        if let Some(pc) = self.peer.as_ref().map(|peer| peer.pc.clone())
            && let Some(route) = route_of(&pc).await
        {
            self.emit(Event::Route(route));
        }
    }

    /// The list of files arrives page by page.
    async fn listed(&mut self, page: Page) {
        // The same list again: nothing to do.
        if self.offered && self.list.as_ref().is_some_and(|list| list.id == page.id) {
            return;
        }
        if self.offered {
            return self.fail().await;
        }
        let list = self.list.get_or_insert_with(|| List {
            id: page.id.clone(),
            name: page.name.clone(),
            count: page.count,
            files: Vec::new(),
        });
        if page.id != list.id || page.count != list.count {
            return self.fail().await;
        }
        list.files
            .extend(page.files.into_iter().map(|(path, size, _)| (path, size)));
        if list.files.len() < list.count {
            return;
        }
        let paths: Vec<Vec<String>> = list.files.iter().map(|(path, _)| path.clone()).collect();
        let sizes: Vec<u64> = list.files.iter().map(|(_, size)| *size).collect();
        let total = sizes
            .iter()
            .try_fold(0u64, |sum, size| sum.checked_add(*size));
        let planned = plan_paths(&paths)
            .filter(|_| list.files.len() == list.count && total.is_some_and(|total| total <= SAFE));
        let Some(planned) = planned else {
            return self.fail().await;
        };
        self.offered = true;
        let name = list.name.clone();
        self.emit(Event::Offer {
            name,
            paths: planned,
            sizes,
        });
    }

    async fn fail(&mut self) {
        self.say(&Control::Cancel).await;
        self.end(Ending::Failed).await;
    }

    async fn accept(&mut self, folder: PathBuf) {
        let Some(list) = self
            .list
            .as_ref()
            .filter(|_| self.offered && !self.accepted)
        else {
            return;
        };
        let paths: Vec<Vec<String>> = list.files.iter().map(|(path, _)| path.clone()).collect();
        let sizes: Vec<u64> = list.files.iter().map(|(_, size)| *size).collect();
        let Some(planned) = plan_paths(&paths) else {
            return self.fail().await;
        };
        self.accepted = true;
        let (to_thread, from_channel) = mpsc::channel::<Work>();
        let inbox = self.inbox.clone();
        let mut store = Store::new(folder, planned, sizes);
        self.writer = Some(std::thread::spawn(move || {
            // Ends when the sending side is dropped; what was half written is then removed.
            while let Ok(work) = from_channel.recv() {
                let outs = match work {
                    Work::Frame(frame) => store.take(&frame),
                    Work::Rejoin => store.rejoin(),
                };
                if !outs.is_empty() && inbox.send(Input::Wrote(outs)).is_err() {
                    break;
                }
            }
        }));
        self.store = Some(to_thread);
        self.say(&Control::Accept).await;
    }

    async fn pause(&mut self, value: bool) {
        if !self.accepted {
            return;
        }
        self.paused = value;
        self.say(&if value {
            Control::Pause
        } else {
            Control::Resume
        })
        .await;
    }
}

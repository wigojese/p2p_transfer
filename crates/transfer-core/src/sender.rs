//! The native sender's side of one invitation, matching `apps/web/src/net/sender.ts`:
//! register, answer whoever knows the secret, compare codes, approve one recipient,
//! then send the files. One task owns all the state; everything else only sends it
//! messages. Nothing is logged, and nothing about the files leaves before approval.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, UdpSocket};
use std::sync::Arc;
use std::time::Duration;

use bytes::BytesMut;
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, channel, unbounded_channel};
use tokio::task::{JoinHandle, JoinSet};
use tokio::time::{Instant, interval, sleep, timeout};
use tokio_tungstenite::connect_async_with_config;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use webrtc::data_channel::{DataChannel, DataChannelEvent, RTCDataChannelState};
use webrtc::peer_connection::{
    PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCConfigurationBuilder,
    RTCIceCandidateInit, RTCIceServer, RTCPeerConnectionIceEvent, RTCSessionDescription,
};

use crate::files::{BLOCK, Fault, Report, Source, Start, ToPump, manifest_pages, pump};
use crate::protocol::{
    Candidate, Control, Direction, Invitation, Reason, Role, Sealer, Setup, commitment,
    fingerprint_of, from_base64, parse_control, parse_setup, proof, proof_matches, random,
    short_code, to_base64,
};

/// A public address helper only. There is no relay (TURN) address, so none can be used.
pub const STUN: &str = "stun:stun.cloudflare.com:3478";

const OPEN_WITHIN: Duration = Duration::from_secs(30);
const CONNECT_WITHIN: Duration = Duration::from_secs(10);
const PING_EVERY: Duration = Duration::from_secs(3);
const LOST_AFTER: Duration = Duration::from_secs(10);
const MAX_HANDSHAKES: usize = 3;
const RETRIES: u32 = 5;
/// The most file data waiting to leave.
const MAX_QUEUED: usize = 8 * BLOCK as usize;
/// How long a goodbye may take, behind whatever the connection is already carrying.
const GOODBYE_WITHIN: Duration = Duration::from_secs(15);
/// A returning connection that has not proved itself by then is dropped.
const PROOF_WITHIN: Duration = Duration::from_secs(10);
/// A recipient away for this long without a word has given up (decision D6).
const AWAY_LAPSE: Duration = Duration::from_secs(7 * 24 * 3600);
/// The longest wait between attempts to reach the signaling server again.
const LONGEST_WAIT: u64 = 30;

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
    /// The name the sender typed, shown to the recipient as typed and not verified.
    pub name: String,
    /// What is offered. Nothing about it is sent before approval.
    pub files: Arc<[Source]>,
    /// Test conditions; `Fault::default()` is none.
    pub fault: Fault,
    /// A transfer that was under way when the program stopped: carries on with the same link
    /// and recipient key, and waits for the recipient to come back.
    pub restore: Option<Kept>,
    /// The network address to connect from, or the one that reaches the internet.
    pub bind: Option<IpAddr>,
}

/// What is needed to carry on with an approved transfer after the program was closed.
/// It holds secrets: keep it only where it is protected, and delete it when the transfer ends.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Kept {
    pub owner: [u8; 32],
    pub secret: [u8; 16],
    /// The recipient's key.
    pub key: [u8; 32],
    /// The identifier of the list of files, which the returning recipient repeats.
    pub list: String,
    pub paused: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Event {
    LinkReady(String),
    /// The transfer can now be carried on after a restart: keep this, protected, until it ends.
    Keep(Kept),
    /// With a code, the sender is waiting for [`Command::Approve`].
    RecipientConnected {
        code: Option<String>,
    },
    RecipientLeft,
    ConnectionLost,
    /// The connection ended, and the recipient may come back and prove itself.
    Away,
    /// A returning recipient proved itself; it is looking at the list or about to continue.
    Returned,
    /// The returning recipient said where it was, and sending carries on from there.
    Resumed,
    Expired,
    Unreachable,
    /// How the two are connected, from this side's own addresses.
    Route(Route),
    Accepted,
    Declined,
    /// What the recipient says it has checked and written.
    Progress {
        bytes: u64,
        saved: usize,
    },
    /// The recipient paused or resumed.
    Paused(bool),
    AllSent,
    /// The recipient asked for something again.
    Resending,
    /// A file that is gone, locked or changed since it was picked.
    Unreadable {
        file: usize,
    },
    /// The recipient has finished; the invitation is over.
    Saved {
        count: usize,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Route {
    Local,
    Direct,
}

pub enum Command {
    Approve,
    Reject,
    Revoke,
    Pause(bool),
    /// Stop for good, telling the recipient.
    Cancel,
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
    ProofTimeout(Key),
    /// The recipient has been away since this count of times it went away.
    AwayLapse(u64),
    Transfer(Key, Report),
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
    /// File data only, so that pause and cancel do not wait behind it.
    data: Arc<dyn DataChannel>,
    open: bool,
    answered: bool,
    heard: Instant,
    /// The random value behind the commitment, until it has been revealed.
    secret: Option<[u8; 32]>,
    /// Set while a returning recipient has been asked to prove itself.
    challenge: Option<[u8; 32]>,
    transfer: Option<Transfer>,
}

/// A running transfer: the task that reads the files and the one that sends them on.
struct Transfer {
    inbox: UnboundedSender<ToPump>,
    tasks: [JoinHandle<()>; 2],
}

impl Drop for Transfer {
    fn drop(&mut self) {
        for task in &self.tasks {
            task.abort();
        }
    }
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
    /// Names the list of files, the same on every connection of this invitation.
    list: String,
    /// The recipient's key, once it has sent it. From then on only it is let back in.
    key: Option<[u8; 32]>,
    /// The recipient accepted the list at least once.
    accepted: bool,
    /// This side paused it; a returning recipient finds it paused.
    paused: bool,
    /// The recipient said it has saved everything; its goodbye is then not a departure.
    finished: Option<usize>,
    /// Test only: bytes (in MiB) still to cut the connection at.
    drops: Vec<u64>,
    /// How many times the recipient has gone away; a lapse timer only counts for the latest.
    aways: u64,
    closed_for: Option<Reason>,
    registered: bool,
    retries: u32,
    over: bool,
    /// Connections saying goodbye.
    closing: JoinSet<()>,
}

async fn run(
    options: Options,
    mut commands: UnboundedReceiver<Command>,
    events: UnboundedSender<Event>,
) {
    let (inbox, mut inputs) = unbounded_channel();
    let restore = options.restore.clone();
    let invitation = restore.as_ref().map_or_else(Invitation::new, |kept| {
        Invitation::from_parts(kept.owner, kept.secret)
    });
    let sealer = Sealer::new(
        &invitation.room(),
        &invitation.secret,
        Direction::ToRecipient,
    );
    let drops = options.fault.drop_at.clone();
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
        approved: restore.is_some(),
        list: restore
            .as_ref()
            .map_or_else(|| to_base64(&random::<16>()), |kept| kept.list.clone()),
        key: restore.as_ref().map(|kept| kept.key),
        accepted: restore.is_some(),
        paused: restore.as_ref().is_some_and(|kept| kept.paused),
        drops,
        finished: None,
        aways: 0,
        closed_for: None,
        registered: false,
        retries: 0,
        over: false,
        closing: JoinSet::new(),
    };
    sender.listen();
    if restore.is_some() {
        // Nobody is connected yet: the recipient is expected to come back.
        sender.away().await;
    }

    while !sender.over {
        tokio::select! {
            command = commands.recv() => match command {
                Some(Command::Approve) => sender.approve().await,
                Some(Command::Reject) => sender.reject().await,
                Some(Command::Revoke) => sender.stop(Reason::Revoked).await,
                Some(Command::Pause(value)) => sender.pause(value).await,
                Some(Command::Cancel) => {
                    sender.cancel().await;
                    break;
                }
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
    // The goodbyes leave before the runtime may be shut down.
    while sender.closing.join_next().await.is_some() {}
}

impl Sender {
    fn emit(&self, event: Event) {
        let _ = self.events.send(event);
    }

    /// Tells whoever holds the transfer what to keep so it survives a restart.
    fn keep(&self) {
        if let Some(key) = self.key {
            self.emit(Event::Keep(Kept {
                owner: self.invitation.owner,
                secret: self.invitation.secret,
                key,
                list: self.list.clone(),
                paused: self.paused,
            }));
        }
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
        let Some(mut peer) = self.peers.remove(&id) else {
            return;
        };
        if self.holder == Some(id) {
            self.holder = None;
        }
        self.closing.spawn(async move {
            // Queued file data is not wanted any more, and goes with its channel.
            drop(peer.transfer.take());
            let _ = peer.data.close().await;
            // Unlike a browser, webrtc-rs drops what is still queued when a channel
            // closes, so wait until the goodbye has been received.
            let _ = timeout(GOODBYE_WITHIN, async {
                while peer.channel.outstanding_bytes().await.is_ok_and(|n| n > 0) {
                    sleep(Duration::from_millis(50)).await;
                }
            })
            .await;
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
        self.offer_list(id).await;
    }

    /// The list of files, and how the two are connected.
    async fn offer_list(&mut self, id: u64) {
        let Some(channel) = self.peers.get(&id).map(|peer| peer.channel.clone()) else {
            return;
        };
        // A recipient rejects an empty list; there is simply nothing to offer then.
        if !self.options.files.is_empty() {
            for page in manifest_pages(&self.list, &self.options.name, &self.options.files) {
                let _ = channel.send_text(&page).await;
            }
        }
        self.announce_route(id).await;
    }

    async fn announce_route(&mut self, id: u64) {
        let Some(pc) = self.peers.get(&id).map(|peer| peer.pc.clone()) else {
            return;
        };
        if let Some(route) = route_of(&pc).await {
            self.emit(Event::Route(route));
        }
    }

    /// Reads the files in one task and sends the frames on in another, which waits
    /// whenever enough is already queued.
    fn transfer(&mut self, id: u64, start: Start) {
        let inbox = self.inbox.clone();
        let files = self.options.files.clone();
        let fault = self.options.fault.clone();
        let Some(peer) = self.peers.get_mut(&id) else {
            return;
        };
        let key = Key {
            id,
            session: peer.session,
        };
        let (to_pump, messages) = unbounded_channel();
        let (frames, mut queued) = channel::<BytesMut>(4);
        let data = peer.data.clone();
        let reading = tokio::spawn(pump(
            files,
            messages,
            frames,
            move |report| {
                let _ = inbox.send(Input::Transfer(key, report));
            },
            start,
            fault,
        ));
        let sending = tokio::spawn(async move {
            while !matches!(data.ready_state().await, Ok(RTCDataChannelState::Open)) {
                sleep(Duration::from_millis(20)).await;
            }
            while let Some(frame) = queued.recv().await {
                // A closed channel is reported by the control channel's closing.
                if data.send(frame).await.is_err() {
                    break;
                }
            }
        });
        peer.transfer = Some(Transfer {
            inbox: to_pump,
            tasks: [reading, sending],
        });
    }

    fn to_pump(&self, message: ToPump) {
        let holder = self.holder.and_then(|id| self.peers.get(&id));
        if let Some(transfer) = holder.and_then(|peer| peer.transfer.as_ref()) {
            let _ = transfer.inbox.send(message);
        }
    }

    async fn pause(&mut self, value: bool) {
        let Some(id) = self.holder.filter(|_| self.approved) else {
            return;
        };
        self.paused = value;
        self.keep();
        self.to_pump(ToPump::Pause(value));
        let message = if value {
            Control::Pause
        } else {
            Control::Resume
        };
        self.say(id, &message).await;
    }

    async fn cancel(&mut self) {
        if let Some(id) = self.holder {
            self.say(id, &Control::Cancel).await;
        }
    }

    /// What the recipient says once approved.
    async fn after_approval(&mut self, id: u64, message: Control) {
        match message {
            Control::Accept => {
                if self.peers.get(&id).is_some_and(|p| p.transfer.is_none()) {
                    self.accepted = true;
                    self.emit(Event::Accepted);
                    self.transfer(id, Start::default());
                }
            }
            Control::Key { k } => {
                // Once only, and only from the one that was approved.
                if self.key.is_none() {
                    self.key = from_base64(&k);
                }
                if self.key.is_some() {
                    self.say(id, &Control::Kept).await;
                    self.keep();
                }
            }
            Control::Rejoin {
                id: list,
                file,
                offset,
                epoch,
            } => self.rejoin(id, &list, file, offset, epoch),
            Control::Cancel => {
                let started = self.peers.get(&id).is_some_and(|p| p.transfer.is_some());
                self.emit(if started {
                    Event::RecipientLeft
                } else {
                    Event::Declined
                });
                self.over = true;
            }
            Control::Pause | Control::Resume => {
                let paused = matches!(message, Control::Pause);
                self.to_pump(ToPump::Pause(paused));
                self.emit(Event::Paused(paused));
            }
            Control::Ack { at, epoch } => self.to_pump(ToPump::Ack { at, epoch }),
            Control::Saved { file } => self.to_pump(ToPump::Saved {
                file: file as usize,
            }),
            Control::From {
                file,
                offset,
                epoch,
            } => self.to_pump(ToPump::From {
                file: file as usize,
                offset,
                epoch,
            }),
            Control::Done { saved } => {
                self.finished = Some((saved as usize).min(self.options.files.len()));
                self.to_pump(ToPump::Done {
                    saved: saved as usize,
                });
            }
            _ => {}
        }
    }

    /// A returning recipient says where it has got to. Only a recipient that proved itself
    /// gets here, and only once per connection.
    fn rejoin(&mut self, id: u64, list: &str, file: u64, offset: u64, epoch: u64) {
        let files = &self.options.files;
        let count = files.len() as u64;
        let place = match usize::try_from(file).ok().and_then(|at| files.get(at)) {
            Some(source) => {
                offset <= source.size && (offset.is_multiple_of(BLOCK) || offset == source.size)
            }
            None => file == count && offset == 0,
        };
        let fresh = self
            .peers
            .get(&id)
            .is_some_and(|peer| peer.transfer.is_none());
        if list != self.list || !self.accepted || !place || !fresh {
            return;
        }
        self.emit(Event::Resumed);
        let start = Start {
            file: file as usize,
            offset,
            epoch,
        };
        self.transfer(id, start);
        if self.paused {
            self.to_pump(ToPump::Pause(true));
        }
    }

    /// A returning recipient's proof. Only a valid one replaces the connection in use.
    async fn proved(&mut self, id: u64, r: &str, mac: &str) {
        let (Some(key), Some(peer)) = (self.key, self.peers.get_mut(&id)) else {
            return;
        };
        let Some(n) = peer.challenge.take() else {
            return;
        };
        let pc = peer.pc.clone();
        let mine = pc
            .local_description()
            .await
            .and_then(|d| fingerprint_of(&d.sdp));
        let other = pc
            .remote_description()
            .await
            .and_then(|d| fingerprint_of(&d.sdp));
        let valid = match (mine, other, from_base64::<32>(r), from_base64::<32>(mac)) {
            (Some(mine), Some(other), Some(r), Some(mac))
                if proof_matches(&key, Role::Recipient, &mine, &other, &n, &r, &mac) =>
            {
                Some((mine, other, r))
            }
            _ => None,
        };
        let Some((mine, other, r)) = valid else {
            return self.drop_peer(id, Some(Reason::InUse)).await;
        };
        if let Some(old) = self.holder.filter(|old| *old != id) {
            self.drop_peer(old, None).await;
        }
        self.holder = Some(id);
        let mac = to_base64(&proof(&key, Role::Sender, &mine, &other, &n, &r));
        self.say(id, &Control::Verified { mac }).await;
        self.emit(Event::Returned);
        if self.accepted {
            self.announce_route(id).await;
        } else {
            self.offer_list(id).await;
        }
    }

    fn report(&mut self, report: Report) {
        let event = match report {
            Report::Progress { bytes, saved } => Event::Progress { bytes, saved },
            Report::AllSent => Event::AllSent,
            Report::Resending => Event::Resending,
            Report::Unreadable { file } => Event::Unreadable { file },
            Report::Done { saved } => {
                self.over = true;
                Event::Saved { count: saved }
            }
        };
        self.emit(event);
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
        if let Some(count) = self.finished.filter(|_| held) {
            self.emit(Event::Saved { count });
            self.over = true;
            return;
        }
        if held {
            self.emit(if !self.approved {
                Event::RecipientLeft
            } else if self.key.is_some() {
                return self.away().await;
            } else {
                Event::ConnectionLost
            });
        }
    }

    /// The recipient is gone but may come back: say so, and give up after a week.
    async fn away(&mut self) {
        self.emit(Event::Away);
        self.aways += 1;
        let (inbox, count) = (self.inbox.clone(), self.aways);
        tokio::spawn(async move {
            sleep(AWAY_LAPSE).await;
            let _ = inbox.send(Input::AwayLapse(count));
        });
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
            // A recipient that holds the key can come back, so the room is kept registered.
            Input::ServerClosed(generation)
                if generation == self.generation && (!self.approved || self.key.is_some()) =>
            {
                self.server = None;
                if self.registered && (self.retries < RETRIES || self.approved) {
                    self.retries += 1;
                    let inbox = self.inbox.clone();
                    let wait = Duration::from_secs(u64::from(self.retries).min(LONGEST_WAIT));
                    tokio::spawn(async move {
                        sleep(wait).await;
                        let _ = inbox.send(Input::Reconnect);
                    });
                } else {
                    self.emit(Event::Unreachable);
                    self.over = true;
                }
            }
            Input::Reconnect if !self.approved || self.key.is_some() => self.listen(),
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
            Input::Transfer(key, report) if self.current(key) => {
                let written = match &report {
                    Report::Progress { bytes, .. } => Some(*bytes),
                    _ => None,
                };
                self.report(report);
                // Test only: the connection is cut when the recipient has written enough.
                if written.is_some_and(|bytes| {
                    self.drops.first().is_some_and(|at| bytes >= at * (1 << 20))
                }) {
                    self.drops.remove(0);
                    self.lost(key.id).await;
                }
            }
            Input::OpenTimeout(key) if self.current(key) && !self.peers[&key.id].open => {
                self.drop_peer(key.id, None).await;
            }
            Input::ProofTimeout(key)
                if self.current(key) && self.peers[&key.id].challenge.is_some() =>
            {
                self.drop_peer(key.id, Some(Reason::InUse)).await;
            }
            Input::AwayLapse(count) if count == self.aways && self.holder.is_none() => {
                self.emit(Event::RecipientLeft);
                self.over = true;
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
                // Once the recipient has a key, a visitor is let in only to prove it has it.
                let taken = ((self.approved || self.holder.is_some()) && self.key.is_none())
                    .then_some(Reason::InUse);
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
                .with_data_channel_send_buffer_limit(MAX_QUEUED)
                .with_configuration(configuration)
                .with_handler(Arc::new(handler))
                .with_udp_addrs(vec![format!(
                    "{}:0",
                    self.options.bind.unwrap_or_else(local_ip)
                )])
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
        let data = pc.create_data_channel("data", None).await?;
        // The recipient sends nothing on it; its events only need to be taken.
        let events = data.clone();
        tokio::spawn(async move {
            while let Some(event) = events.poll().await {
                if matches!(event, DataChannelEvent::OnClose) {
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
                data,
                open: false,
                answered: false,
                heard: Instant::now(),
                secret: None,
                challenge: None,
                transfer: None,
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
        if let (Some(_), None) = (self.key, self.closed_for) {
            // Whoever comes, even with the right link, proves it is the recipient.
            let n = random();
            peer.challenge = Some(n);
            let key = Key {
                id,
                session: peer.session,
            };
            let inbox = self.inbox.clone();
            tokio::spawn(async move {
                sleep(PROOF_WITHIN).await;
                let _ = inbox.send(Input::ProofTimeout(key));
            });
            return self.say(id, &Control::Challenge { n: to_base64(&n) }).await;
        }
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
                // A goodbye is final. Only a connection that went quiet is waited for: a page
                // that is closed or reloaded cannot come back until it keeps what it needs to
                // (a later step), and waiting for it would never end.
                let done = held && self.approved;
                self.drop_peer(id, None).await;
                if let Some(count) = self.finished.filter(|_| held) {
                    // Its goodbye can overtake the transfer task's report of the same word.
                    self.emit(Event::Saved { count });
                    self.over = true;
                    return;
                }
                if held {
                    self.emit(Event::RecipientLeft);
                }
                // Like a cancel: the transfer is over, and the link is not kept waiting.
                if done {
                    self.over = true;
                }
            }
            Control::Later => {
                // The page is closing but keeps what it needs to come back (a goodbye without
                // `later` is final).
                let held = self.holder == Some(id);
                let returns = self.approved && self.key.is_some();
                self.drop_peer(id, None).await;
                if held {
                    if returns {
                        self.away().await;
                    } else {
                        self.emit(Event::RecipientLeft);
                    }
                }
            }
            Control::Proof { r, mac } => self.proved(id, &r, &mac).await,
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
            message if self.approved && self.holder == Some(id) => {
                self.after_approval(id, message).await;
            }
            _ => {}
        }
    }
}

/// From the pair this side's connection selected, never from what the other side claims.
pub(crate) async fn route_of(pc: &Arc<dyn PeerConnection>) -> Option<Route> {
    let ice = pc.sctp().await?.transport().ice_transport();
    let pair = ice.get_selected_candidate_pair().await.ok()??;
    Some(
        if is_near(&pair.local().address) && is_near(&pair.remote().address) {
            Route::Local
        } else {
            Route::Direct
        },
    )
}

/// Private, link-local, loopback or an mDNS name. Anything else counts as direct.
fn is_near(address: &str) -> bool {
    match address.parse::<IpAddr>() {
        Ok(IpAddr::V4(v4)) => v4.is_private() || v4.is_loopback() || v4.is_link_local(),
        Ok(IpAddr::V6(v6)) => {
            v6.is_loopback() || v6.is_unicast_link_local() || v6.is_unique_local()
        }
        Err(_) => address.ends_with(".local"),
    }
}

/// The address of the interface that would reach the internet. Nothing is sent.
pub(crate) fn local_ip() -> IpAddr {
    UdpSocket::bind("0.0.0.0:0")
        .and_then(|socket| {
            socket.connect("192.0.2.1:9")?;
            socket.local_addr()
        })
        .map_or(Ipv4Addr::LOCALHOST.into(), |address| address.ip())
}

//! The Passage Agent: owns every transfer, the history and the settings, and lives
//! apart from the window (BACKGROUND_AGENT.md). One task holds all the state.
//! An approved transfer that was under way when the agent stopped without being asked to
//! (crash, kill, sign-out) is carried on at the next start, once the recipient comes back.
//! What that needs, including secrets and file paths, is written only in a file that Windows
//! protects for this user (DPAPI), one per transfer, and deleted when the transfer ends.
//! The history file holds no link, code, secret or path.

use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use tokio::sync::watch;
use tokio::time::{Instant, interval};
use transfer_core::lan::{self, Advertisement, Browser, Hub, Nearby, Seen};
use transfer_core::protocol::{random, to_base64};
use transfer_core::receiver::{self, Ending, Trouble};
use transfer_core::{
    Collected, Command, Event, Fault, Kept, Options, Route, STUN, Source, collect, start,
};

use crate::ipc::{self, Item, Near, Reply, Request, Settings, Status, Transfer};
use crate::win;

const EXPIRES_AFTER: Duration = Duration::from_secs(24 * 60 * 60);
/// With no window and nothing to do, the agent ends itself after this long.
const IDLE_EXIT: Duration = Duration::from_secs(30);
const SAVE_EVERY: Duration = Duration::from_secs(5);
const HISTORY_LIMIT: usize = 200;
/// Devices shown as sending nearby. Anyone on the network can announce, so the list has a limit.
const NEARBY_LIMIT: usize = 20;

pub struct Config {
    pub data: PathBuf,
    /// Origin of the website; the signaling server is at `/signal` on it.
    pub site: String,
    pub pipe: String,
}

/// Something worth telling the person about. Holds no file names or links.
pub struct Notice {
    pub body: &'static str,
}

pub enum Input {
    /// From a window, with where to answer it.
    Request(Request, Option<UnboundedSender<Reply>>),
    Opened,
    Closed,
    /// `None` when that transfer's engine has ended.
    Engine(String, Option<Event>),
    /// The same, for a transfer this computer is receiving.
    Receive(String, Option<receiver::Event>),
    /// Something appeared or went away nearby.
    Seen(Seen),
    Collected {
        paths: Vec<PathBuf>,
        found: io::Result<Collected>,
        name: String,
        ask_first: bool,
        lan: bool,
        reply: Option<UnboundedSender<Reply>>,
    },
}

/// What a send on this network only needs besides the engine: the hub it runs, and the
/// announcement that lets nearby devices find it, for as long as it waits for someone.
struct Local {
    hub: Hub,
    link: String,
    announced: Option<Advertisement>,
}

struct Agent {
    config: Config,
    transfers: Vec<Transfer>,
    engines: HashMap<String, UnboundedSender<Command>>,
    receiving: HashMap<String, UnboundedSender<receiver::Command>>,
    local: HashMap<String, Local>,
    /// Looking for devices nearby, while a screen asks for it.
    browser: Option<Browser>,
    near: Vec<Nearby>,
    /// Nearby receives where the sender approved before the person said the code matches.
    early: std::collections::HashSet<String>,
    settings: Settings,
    paused_all: bool,
    windows: usize,
    /// What each running transfer offers, kept to write its state file.
    offers: HashMap<String, (String, Arc<[Source]>)>,
    inbox: UnboundedSender<Input>,
    notices: UnboundedSender<Notice>,
    state: watch::Sender<Vec<u8>>,
    changed: bool,
    unsaved: bool,
    quit: bool,
}

/// Listens on the pipe and runs until told to quit, or until idle. Fails at once if
/// another agent has the pipe.
pub async fn run(
    config: Config,
    inbox: UnboundedSender<Input>,
    mut inputs: UnboundedReceiver<Input>,
    notices: UnboundedSender<Notice>,
) -> io::Result<()> {
    let sid = win::logon_sid()?;
    let first = win::pipe_instance(&config.pipe, &sid, true)?;
    let (state, watching) = watch::channel(Vec::new());
    let mut agent = Agent {
        transfers: load(&config.data.join("history.json")),
        settings: fs::read(config.data.join("settings.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default(),
        config,
        engines: HashMap::new(),
        receiving: HashMap::new(),
        local: HashMap::new(),
        browser: None,
        near: Vec::new(),
        early: std::collections::HashSet::new(),
        offers: HashMap::new(),
        paused_all: false,
        windows: 0,
        inbox: inbox.clone(),
        notices,
        state,
        changed: true,
        unsaved: true,
        quit: false,
    };
    agent.restore();
    let listening = tokio::spawn(listen(
        agent.config.pipe.clone(),
        sid,
        first,
        inbox,
        watching,
    ));

    let mut tick = interval(Duration::from_millis(200));
    let mut busy_at = Instant::now();
    let mut saved_at = Instant::now();
    let mut awake = None;
    while !agent.quit {
        tokio::select! {
            Some(input) = inputs.recv() => agent.handle(input),
            _ = tick.tick() => {
                if agent.changed {
                    agent.publish();
                }
                if agent.unsaved && saved_at.elapsed() >= SAVE_EVERY {
                    agent.save();
                    saved_at = Instant::now();
                }
                let moving = agent.transfers.iter().any(|t| {
                    matches!(t.status, Status::Sending | Status::Finishing) && !t.paused
                });
                if moving && agent.settings.prevent_sleep {
                    awake = awake.take().or_else(win::StayAwake::new);
                } else {
                    awake = None;
                }
                let active = agent.transfers.iter().any(|t| t.status.active());
                if active || agent.windows > 0 || agent.settings.start_at_login {
                    busy_at = Instant::now();
                } else if busy_at.elapsed() >= IDLE_EXIT {
                    break;
                }
            }
        }
    }

    // Quit and stop: the recipients are told, and what was not finished is recorded.
    for engine in agent.engines.values() {
        let _ = engine.send(Command::Cancel);
    }
    for engine in agent.receiving.values() {
        let _ = engine.send(receiver::Command::Cancel);
    }
    for transfer in &mut agent.transfers {
        if transfer.status.active() {
            transfer.status = Status::Interrupted;
        }
    }
    // Asked to stop: those recipients were told, so nothing is kept to carry on with.
    for id in agent.engines.keys() {
        agent.forget_state(id);
    }
    agent.save();
    agent.publish();
    // Each engine's channel closes once its goodbye has left.
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut running = agent.engines.len() + agent.receiving.len();
    while running > 0 {
        match tokio::time::timeout_at(deadline, inputs.recv()).await {
            Ok(Some(Input::Engine(_, None) | Input::Receive(_, None))) => running -= 1,
            Ok(Some(_)) => {}
            _ => break,
        }
    }
    listening.abort();
    Ok(())
}

/// Accepts windows. Only this program, in this sign-in, is listened to.
async fn listen(
    pipe: String,
    sid: String,
    mut server: tokio::net::windows::named_pipe::NamedPipeServer,
    inbox: UnboundedSender<Input>,
    state: watch::Receiver<Vec<u8>>,
) {
    loop {
        if server.connect().await.is_err() {
            return;
        }
        let Ok(next) = win::pipe_instance(&pipe, &sid, false) else {
            return;
        };
        let client = std::mem::replace(&mut server, next);
        if !win::peer_is_this_program(&client, true) {
            continue;
        }
        tokio::spawn(serve(client, inbox.clone(), state.clone()));
    }
}

async fn serve(
    pipe: tokio::net::windows::named_pipe::NamedPipeServer,
    inbox: UnboundedSender<Input>,
    mut state: watch::Receiver<Vec<u8>>,
) {
    let (mut from, mut to) = tokio::io::split(pipe);
    let (replies, mut queued) = unbounded_channel();
    if inbox.send(Input::Opened).is_err() {
        return;
    }
    state.mark_changed();
    let writing = tokio::spawn(async move {
        loop {
            let sent = tokio::select! {
                reply = queued.recv() => match reply {
                    Some(reply) => ipc::write(&mut to, &reply).await,
                    None => break,
                },
                changed = state.changed() => {
                    if changed.is_err() {
                        break;
                    }
                    let body = state.borrow_and_update().clone();
                    // Empty until the agent has published once.
                    if body.is_empty() {
                        continue;
                    }
                    ipc::write_body(&mut to, &body).await
                }
            };
            if sent.is_err() {
                break;
            }
        }
    });
    while let Ok(request) = ipc::read::<Request>(&mut from).await {
        if inbox
            .send(Input::Request(request, Some(replies.clone())))
            .is_err()
        {
            break;
        }
    }
    writing.abort();
    let _ = inbox.send(Input::Closed);
}

/// What a restart needs of one transfer. Protected as a whole before it is written.
#[derive(Serialize, Deserialize)]
struct StateFile {
    name: String,
    owner: String,
    secret: String,
    key: String,
    list: String,
    paused: bool,
    files: Vec<StoredFile>,
}

#[derive(Serialize, Deserialize)]
struct StoredFile {
    segments: Vec<String>,
    path: PathBuf,
    size: u64,
    modified: i64,
}

impl StateFile {
    fn into_parts(self) -> Option<(String, Vec<Source>, Kept)> {
        use transfer_core::protocol::from_base64;
        let kept = Kept {
            owner: from_base64(&self.owner)?,
            secret: from_base64(&self.secret)?,
            key: from_base64(&self.key)?,
            list: self.list,
            paused: self.paused,
        };
        let files = self
            .files
            .into_iter()
            .map(|file| Source {
                segments: file.segments,
                path: file.path,
                size: file.size,
                modified: file.modified,
            })
            .collect();
        Some((self.name, files, kept))
    }
}

/// Adds or refreshes one announcement. False when nothing changed because the list is full.
fn remember(list: &mut Vec<Nearby>, found: Nearby) -> bool {
    let known = list.len();
    list.retain(|old| old.id != found.id);
    if list.len() == known && known >= NEARBY_LIMIT {
        return false;
    }
    list.push(found);
    true
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as u64)
}

/// Anything that was still going when the agent last stopped is marked, not dropped.
fn load(file: &Path) -> Vec<Transfer> {
    let mut transfers: Vec<Transfer> = fs::read(file)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    for transfer in &mut transfers {
        if transfer.status.active() {
            transfer.status = Status::Interrupted;
        }
    }
    transfers
}

/// Written beside and renamed over, so a crash leaves the old file whole.
fn keep(file: &Path, value: &impl serde::Serialize) -> io::Result<()> {
    let beside = file.with_extension("new");
    fs::write(&beside, serde_json::to_vec(value)?)?;
    fs::rename(beside, file)
}

fn items_of(found: &Collected, paths: &[PathBuf]) -> Vec<Item> {
    // `collect` keeps the order of what was picked, so each root's files are together.
    let mut items: Vec<Item> = Vec::new();
    for root in paths {
        let name = root
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let folder = root.is_dir();
        let mut item = Item {
            name,
            folder,
            files: 0,
            size: 0,
        };
        for file in found.files.iter().filter(|f| {
            if folder {
                f.path.starts_with(root)
            } else {
                &f.path == root
            }
        }) {
            item.files += 1;
            item.size += file.size;
        }
        items.push(item);
    }
    items
}

impl Agent {
    fn publish(&mut self) {
        self.changed = false;
        let reply = Reply::State {
            transfers: self.transfers.clone(),
            settings: self.settings,
            paused_all: self.paused_all,
            nearby: self
                .near
                .iter()
                .map(|found| Near {
                    id: found.id.clone(),
                    name: found.name.clone(),
                })
                .collect(),
        };
        if let Ok(body) = serde_json::to_vec(&reply) {
            self.state.send_replace(body);
        }
    }

    fn save(&mut self) {
        self.unsaved = false;
        let history: Vec<Transfer> = self
            .transfers
            .iter()
            .map(|transfer| Transfer {
                link: String::new(),
                code: String::new(),
                ..transfer.clone()
            })
            .collect();
        // A full or locked disk must not stop a transfer; the next change tries again.
        if fs::create_dir_all(&self.config.data).is_err()
            || keep(&self.config.data.join("history.json"), &history).is_err()
            || keep(&self.config.data.join("settings.json"), &self.settings).is_err()
        {
            self.unsaved = true;
        }
    }

    fn command(&self, id: &str, command: Command) {
        if let Some(engine) = self.engines.get(id) {
            let _ = engine.send(command);
        }
    }

    fn receive_command(&self, id: &str, command: receiver::Command) {
        if let Some(engine) = self.receiving.get(id) {
            let _ = engine.send(command);
        }
    }

    fn is_receiving(&self, id: &str) -> bool {
        self.receiving.contains_key(id)
    }

    /// Changes one transfer's status; important ones are written at once.
    fn set(&mut self, id: &str, status: Status) {
        if let Some(transfer) = self.transfers.iter_mut().find(|t| t.id == id) {
            transfer.status = status;
            if status != Status::Code {
                transfer.code.clear();
            }
            if !status.active() {
                transfer.link.clear();
                transfer.paused = false;
            }
        }
        if !status.active() {
            self.forget_state(id);
            self.local.remove(id);
            self.early.remove(id);
        } else if status != Status::Waiting
            && let Some(local) = self.local.get_mut(id)
        {
            // Someone is connected: nobody else needs to find it.
            local.announced = None;
        }
        self.changed = true;
        self.save();
    }

    fn status(&self, id: &str) -> Option<Status> {
        self.transfers.iter().find(|t| t.id == id).map(|t| t.status)
    }

    fn pause(&mut self, id: &str, value: bool) {
        let allowed = matches!(
            self.status(id),
            Some(Status::Connected | Status::Sending | Status::Finishing)
        );
        if allowed {
            if self.is_receiving(id) {
                self.receive_command(id, receiver::Command::Pause(value));
            } else {
                self.command(id, Command::Pause(value));
            }
            if let Some(transfer) = self.transfers.iter_mut().find(|t| t.id == id) {
                transfer.paused = value;
            }
            self.changed = true;
        }
    }

    fn handle(&mut self, input: Input) {
        match input {
            Input::Opened => self.windows += 1,
            Input::Closed => {
                self.windows = self.windows.saturating_sub(1);
                // Looking for devices is only for a screen that is open.
                if self.windows == 0 {
                    self.look(false);
                }
            }
            Input::Request(request, reply) => self.request(request, reply),
            Input::Collected {
                paths,
                found,
                name,
                ask_first,
                lan,
                reply,
            } => self.create(paths, found, name, ask_first, lan, reply),
            Input::Receive(id, Some(event)) => self.received(&id, event),
            Input::Receive(id, None) => {
                self.receiving.remove(&id);
                if self.status(&id).is_some_and(Status::active) {
                    self.set(&id, Status::Lost);
                }
            }
            Input::Seen(Seen::Found(found)) if self.browser.is_some() => {
                self.changed |= remember(&mut self.near, found);
            }
            Input::Seen(Seen::Gone(id)) => {
                self.near.retain(|old| old.id != id);
                self.changed = true;
            }
            Input::Seen(_) => {}
            Input::Engine(id, Some(event)) => self.event(&id, event),
            Input::Engine(id, None) => {
                self.engines.remove(&id);
                if self.status(&id).is_some_and(Status::active) {
                    self.set(&id, Status::Lost);
                }
            }
        }
    }

    fn request(&mut self, request: Request, reply: Option<UnboundedSender<Reply>>) {
        match request {
            Request::Create {
                paths,
                name,
                ask_first,
                lan,
            } => {
                // Reading a large folder takes a while; everything else carries on.
                let inbox = self.inbox.clone();
                tokio::task::spawn_blocking(move || {
                    let found = collect(&paths);
                    let _ = inbox.send(Input::Collected {
                        paths,
                        found,
                        name,
                        ask_first,
                        lan,
                        reply,
                    });
                });
            }
            Request::Receive { link } => self.receive_link(&link, reply),
            Request::Nearby { on } => self.look(on),
            Request::Join { nearby } => self.join(&nearby, reply),
            Request::Accept { id, folder } => {
                // Only a place that exists and is a folder; what is offered is saved nowhere else.
                let ready = self.is_receiving(&id)
                    && self.status(&id) == Some(Status::Connected)
                    && folder.is_dir()
                    && self
                        .transfers
                        .iter()
                        .any(|t| t.id == id && t.files > 0 && t.receiving);
                if ready {
                    self.receive_command(&id, receiver::Command::Accept(folder));
                    self.set(&id, Status::Sending);
                } else if let Some(reply) = reply {
                    let _ = reply.send(Reply::Failed {
                        what: "That place can’t be used to save files.".into(),
                    });
                }
            }
            // Receiving nearby: the person says the code matches. Nothing is saved before this.
            Request::Approve { id } if self.is_receiving(&id) => {
                let waiting = self.status(&id) == Some(Status::Code);
                let nearby = self.transfers.iter().any(|t| t.id == id && t.lan);
                if waiting && nearby {
                    if let Some(transfer) = self.transfers.iter_mut().find(|t| t.id == id) {
                        transfer.confirmed = true;
                    }
                    self.changed = true;
                    if self.early.remove(&id) {
                        self.set(&id, Status::Connected);
                    }
                }
            }
            Request::Approve { id } => {
                if self.status(&id) == Some(Status::Code) {
                    self.command(&id, Command::Approve);
                    self.set(&id, Status::Connected);
                }
            }
            Request::Reject { id } if self.is_receiving(&id) => {
                if self.status(&id) == Some(Status::Code) {
                    self.receive_command(&id, receiver::Command::End);
                    self.set(&id, Status::Mismatch);
                }
            }
            Request::Reject { id } => {
                if self.status(&id) == Some(Status::Code) {
                    self.command(&id, Command::Reject);
                    self.set(&id, Status::Mismatch);
                }
            }
            Request::Revoke { id } => {
                if matches!(self.status(&id), Some(Status::Waiting | Status::Code)) {
                    // The engine stays, to tell later visitors why.
                    self.command(&id, Command::Revoke);
                    self.set(&id, Status::Revoked);
                }
            }
            Request::Cancel { id } if self.is_receiving(&id) => {
                if self.status(&id).is_some_and(Status::active) {
                    self.receive_command(&id, receiver::Command::Cancel);
                    self.set(&id, Status::Cancelled);
                }
            }
            Request::Cancel { id } => {
                if self.status(&id).is_some_and(Status::active) {
                    self.command(&id, Command::Cancel);
                    self.set(&id, Status::Cancelled);
                }
            }
            Request::Pause { id, value } => self.pause(&id, value),
            Request::PauseAll { value } => {
                self.paused_all = value;
                let ids: Vec<String> = self.transfers.iter().map(|t| t.id.clone()).collect();
                for id in ids {
                    self.pause(&id, value);
                }
                self.changed = true;
            }
            Request::Remove { id } => {
                if !self.status(&id).is_some_and(Status::active) {
                    self.command(&id, Command::End);
                    self.receive_command(&id, receiver::Command::End);
                    self.transfers.retain(|t| t.id != id);
                    self.changed = true;
                    self.save();
                }
            }
            Request::ClearHistory => {
                for transfer in self.transfers.iter().filter(|t| !t.status.active()) {
                    self.command(&transfer.id, Command::End);
                    self.receive_command(&transfer.id, receiver::Command::End);
                }
                self.transfers.retain(|t| t.status.active());
                self.changed = true;
                self.save();
            }
            Request::Settings { settings } => {
                if settings.start_at_login != self.settings.start_at_login
                    && win::start_at_login(settings.start_at_login).is_err()
                {
                    // Windows publish the settings as they still are.
                    self.changed = true;
                    if let Some(reply) = reply {
                        let _ = reply.send(Reply::Failed {
                            what: "Windows would not change the start-at-sign-in setting.".into(),
                        });
                    }
                    return;
                }
                self.settings = settings;
                self.changed = true;
                self.save();
            }
            Request::Quit => self.quit = true,
        }
    }

    fn create(
        &mut self,
        paths: Vec<PathBuf>,
        found: io::Result<Collected>,
        name: String,
        ask_first: bool,
        lan: bool,
        reply: Option<UnboundedSender<Reply>>,
    ) {
        // On this network a code is always compared and approved first.
        let ask_first = ask_first || lan;
        let found = match found {
            Ok(found) if !found.files.is_empty() => found,
            other => {
                let what = match other {
                    Err(error) => format!("Those files couldn’t be read. {error}"),
                    Ok(_) => "There is no file to send in that choice.".into(),
                };
                if let Some(reply) = reply {
                    let _ = reply.send(Reply::Failed { what });
                }
                return;
            }
        };
        let name: String = name.trim().chars().take(30).collect();
        let items = items_of(&found, &paths);
        let id = to_base64(&random::<16>());
        if lan && !self.open_hub(&id) {
            if let Some(reply) = reply {
                let _ = reply.send(Reply::Failed {
                    what: "No local network was found to send on.".into(),
                });
            }
            return;
        }
        self.spawn(&id, &name, ask_first, found.files.clone().into(), None);
        self.transfers.insert(
            0,
            Transfer {
                id: id.clone(),
                created: now(),
                name,
                ask_first,
                items,
                files: found.files.len(),
                size: found.files.iter().map(|f| f.size).sum(),
                status: Status::Waiting,
                link: String::new(),
                code: String::new(),
                route: None,
                bytes: 0,
                saved: 0,
                paused: false,
                unreadable: 0,
                system: found.system,
                links: found.links,
                receiving: false,
                lan,
                confirmed: false,
                note: String::new(),
            },
        );
        while self.transfers.len() > HISTORY_LIMIT {
            let Some(old) = self.transfers.iter().rposition(|t| !t.status.active()) else {
                break;
            };
            self.transfers.remove(old);
        }
        if let Some(reply) = reply {
            let _ = reply.send(Reply::Created { id });
        }
        self.changed = true;
        self.save();
    }

    /// Starts the engine for one transfer: new, or restored from what it kept.
    fn spawn(
        &mut self,
        id: &str,
        name: &str,
        ask_first: bool,
        files: Arc<[Source]>,
        restore: Option<Kept>,
    ) {
        let local = self
            .local
            .get(id)
            .map(|local| (local.hub.url(), local.hub.address().ip()));
        let signal = local.as_ref().map_or_else(
            || format!("{}/signal", self.config.site.replacen("http", "ws", 1)),
            |(url, _)| url.clone(),
        );
        let (commands, mut events) = start(Options {
            signal_url: signal,
            site: self.config.site.clone(),
            ask_first,
            // On one network nothing outside it is asked for an address.
            stun: if local.is_some() {
                Vec::new()
            } else {
                vec![STUN.into()]
            },
            expires_after: EXPIRES_AFTER,
            name: name.to_string(),
            files: files.clone(),
            fault: crate::test_setting("PASSAGE_TEST_FAULT")
                .map(|text| Fault::parse(&text))
                .unwrap_or_default(),
            restore,
            bind: local.map(|(_, ip)| ip),
        });
        let inbox = self.inbox.clone();
        let of = id.to_string();
        tokio::spawn(async move {
            while let Some(event) = events.recv().await {
                let _ = inbox.send(Input::Engine(of.clone(), Some(event)));
            }
            let _ = inbox.send(Input::Engine(of, None));
        });
        self.engines.insert(id.to_string(), commands);
        self.offers
            .insert(id.to_string(), (name.to_string(), files));
    }

    fn state_file(&self, id: &str) -> PathBuf {
        // The id is base64url, so it is a safe file name.
        self.config
            .data
            .join("transfers")
            .join(format!("{id}.state"))
    }

    /// Writes what is needed to carry on after a restart, protected for this user and
    /// written beside and renamed, so a crash leaves the old file whole.
    fn write_state(&self, id: &str, kept: &Kept) {
        let Some((name, files)) = self.offers.get(id) else {
            return;
        };
        let state = StateFile {
            name: name.clone(),
            owner: to_base64(&kept.owner),
            secret: to_base64(&kept.secret),
            key: to_base64(&kept.key),
            list: kept.list.clone(),
            paused: kept.paused,
            files: files
                .iter()
                .map(|source| StoredFile {
                    segments: source.segments.clone(),
                    path: source.path.clone(),
                    size: source.size,
                    modified: source.modified,
                })
                .collect(),
        };
        let written = serde_json::to_vec(&state)
            .map_err(io::Error::from)
            .and_then(|bytes| win::protect(&bytes))
            .and_then(|bytes| {
                let file = self.state_file(id);
                if let Some(folder) = file.parent() {
                    fs::create_dir_all(folder)?;
                }
                let beside = file.with_extension("new");
                fs::write(&beside, bytes)?;
                fs::rename(beside, file)
            });
        if let Err(error) = written {
            eprintln!("could not keep transfer state: {error}");
        }
    }

    fn forget_state(&self, id: &str) {
        let _ = fs::remove_file(self.state_file(id));
    }

    /// Carries on with the transfers whose state was kept. Anything unreadable (another
    /// user, a damaged file, a transfer the history no longer knows) is deleted.
    fn restore(&mut self) {
        let Ok(entries) = fs::read_dir(self.config.data.join("transfers")) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(id) = path
                .file_name()
                .and_then(|name| name.to_str())
                .and_then(|name| name.strip_suffix(".state"))
                .map(str::to_string)
            else {
                let _ = fs::remove_file(&path);
                continue;
            };
            let restored = fs::read(&path)
                .ok()
                .and_then(|bytes| win::unprotect(&bytes).ok())
                .and_then(|bytes| serde_json::from_slice::<StateFile>(&bytes).ok())
                .and_then(|state| state.into_parts());
            let known = self
                .transfers
                .iter()
                .any(|t| t.id == id && t.status == Status::Interrupted);
            let (Some((name, files, kept)), true) = (restored, known) else {
                let _ = fs::remove_file(&path);
                continue;
            };
            if let Some(transfer) = self.transfers.iter_mut().find(|t| t.id == id) {
                transfer.status = Status::Away;
                transfer.paused = false;
            }
            self.spawn(&id, &name, false, files.into(), Some(kept));
        }
    }

    /// Starts the hub that a send on this network only runs. False if there is no network.
    fn open_hub(&mut self, id: &str) -> bool {
        let Some(ip) = lan::network_address() else {
            return false;
        };
        let Ok(hub) = Hub::start((ip, 0).into()) else {
            return false;
        };
        self.local.insert(
            id.to_string(),
            Local {
                hub,
                link: String::new(),
                announced: None,
            },
        );
        true
    }

    /// Starts or stops looking for devices nearby that are waiting to send.
    fn look(&mut self, on: bool) {
        if !on {
            self.browser = None;
            self.near.clear();
            self.changed = true;
            return;
        }
        if self.browser.is_some() {
            return;
        }
        let Ok((browser, mut seen)) = lan::browse() else {
            return;
        };
        self.browser = Some(browser);
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            while let Some(found) = seen.recv().await {
                if inbox.send(Input::Seen(found)).is_err() {
                    break;
                }
            }
        });
    }

    fn fail(reply: Option<UnboundedSender<Reply>>, what: &str) {
        if let Some(reply) = reply {
            let _ = reply.send(Reply::Failed { what: what.into() });
        }
    }

    /// Receiving with a link: the server is the one the link comes from.
    fn receive_link(&mut self, link: &str, reply: Option<UnboundedSender<Reply>>) {
        let link = link.trim();
        let signal = match link.split_once("/r#") {
            Some((origin, _))
                if origin.starts_with("http://") || origin.starts_with("https://") =>
            {
                format!("{}/signal", origin.replacen("http", "ws", 1))
            }
            Some(_) => return Self::fail(reply, "That isn’t a Passage link."),
            None => format!("{}/signal", self.config.site.replacen("http", "ws", 1)),
        };
        let options = receiver::Options {
            link: link.into(),
            signal_url: signal,
            stun: vec![STUN.into()],
            bind: None,
            require_code: false,
        };
        if !self.receive(options, false, reply.clone()) {
            Self::fail(reply, "That isn’t a Passage link.");
        }
    }

    /// Receiving from a device found nearby: no server, no address helper, and the code
    /// is always compared first.
    fn join(&mut self, nearby: &str, reply: Option<UnboundedSender<Reply>>) {
        let Some(found) = self.near.iter().find(|found| found.id == nearby).cloned() else {
            return Self::fail(reply, "That device isn’t nearby any more.");
        };
        let options = receiver::Options {
            link: found.link.clone(),
            signal_url: found.signal_url(),
            stun: Vec::new(),
            bind: lan::network_address(),
            require_code: true,
        };
        if !self.receive(options, true, reply.clone()) {
            Self::fail(reply, "That device isn’t nearby any more.");
        }
    }

    fn receive(
        &mut self,
        options: receiver::Options,
        lan: bool,
        reply: Option<UnboundedSender<Reply>>,
    ) -> bool {
        let Some((commands, mut events)) = receiver::start(options) else {
            return false;
        };
        let id = to_base64(&random::<16>());
        let inbox = self.inbox.clone();
        let of = id.clone();
        tokio::spawn(async move {
            while let Some(event) = events.recv().await {
                let _ = inbox.send(Input::Receive(of.clone(), Some(event)));
            }
            let _ = inbox.send(Input::Receive(of, None));
        });
        self.receiving.insert(id.clone(), commands);
        self.transfers.insert(
            0,
            Transfer {
                id: id.clone(),
                created: now(),
                name: String::new(),
                ask_first: true,
                items: Vec::new(),
                files: 0,
                size: 0,
                status: Status::Waiting,
                link: String::new(),
                code: String::new(),
                route: None,
                bytes: 0,
                saved: 0,
                paused: false,
                unreadable: 0,
                system: 0,
                links: 0,
                receiving: true,
                lan,
                confirmed: false,
                note: String::new(),
            },
        );
        while self.transfers.len() > HISTORY_LIMIT {
            let Some(old) = self.transfers.iter().rposition(|t| !t.status.active()) else {
                break;
            };
            self.transfers.remove(old);
        }
        if let Some(reply) = reply {
            let _ = reply.send(Reply::Created { id });
        }
        self.changed = true;
        self.save();
        true
    }

    /// How a receiving ended, in the words the list shows, and a note when they do not say it.
    fn ended(ending: Ending) -> (Status, &'static str) {
        match ending {
            Ending::Expired => (Status::Expired, ""),
            Ending::Revoked => (Status::Revoked, ""),
            Ending::InUse => (Status::Declined, "Someone else is already using that link."),
            Ending::Refused => (
                Status::Declined,
                "The sender turned this down, or did not show a code to compare.",
            ),
            Ending::SenderLeft => (Status::Left, ""),
            Ending::Offline => (Status::Unreachable, "The sender isn’t online."),
            Ending::Unreachable => (Status::Unreachable, ""),
            Ending::NoDirect => (Status::Lost, "A direct connection couldn’t be made."),
            Ending::Failed => (
                Status::Lost,
                "The sender sent something that wasn’t allowed.",
            ),
            Ending::ConnectionLost => (Status::Lost, ""),
            Ending::Cancelled => (Status::Cancelled, ""),
            Ending::Trouble(Trouble::Disk) => (Status::Lost, "There isn’t enough room to save it."),
            Ending::Trouble(Trouble::Folder) => {
                (Status::Lost, "The folder couldn’t be written to.")
            }
            Ending::Trouble(Trouble::Corrupt) => (
                Status::Lost,
                "A file kept arriving damaged, so it was stopped.",
            ),
        }
    }

    fn received(&mut self, id: &str, event: receiver::Event) {
        let Some(status) = self.status(id) else {
            return;
        };
        if !status.active() {
            return;
        }
        let paused_all = self.paused_all;
        let Some(transfer) = self.transfers.iter_mut().find(|t| t.id == id) else {
            return;
        };
        self.changed = true;
        match event {
            receiver::Event::Code(code) => {
                transfer.code = code;
                self.set(id, Status::Code);
                self.notice("Compare the code with the sender’s to continue.");
            }
            receiver::Event::Approved => {
                // Nearby, the sender may approve before the person has compared the code.
                if transfer.lan && !transfer.confirmed {
                    self.early.insert(id.to_string());
                } else {
                    self.set(id, Status::Connected);
                }
            }
            receiver::Event::Offer { name, paths, sizes } => {
                transfer.name = name.trim().chars().take(60).collect();
                let mut items: Vec<Item> = Vec::new();
                for (path, size) in paths.iter().zip(&sizes) {
                    let Some(top) = path.first() else { continue };
                    let folder = path.len() > 1;
                    match items
                        .iter_mut()
                        .find(|item| item.name == *top && item.folder == folder)
                    {
                        Some(item) => {
                            item.files += 1;
                            item.size += size;
                        }
                        None => items.push(Item {
                            name: top.clone(),
                            folder,
                            files: 1,
                            size: *size,
                        }),
                    }
                }
                transfer.files = paths.len();
                transfer.size = sizes.iter().sum();
                transfer.items = items;
                self.notice("Choose where to save what is being sent.");
            }
            receiver::Event::Route(route) => {
                transfer.route = Some(
                    match route {
                        Route::Local => "local",
                        Route::Direct => "direct",
                    }
                    .into(),
                );
            }
            receiver::Event::Progress { bytes, saved } => {
                transfer.bytes = bytes;
                transfer.saved = saved;
                self.unsaved = true;
            }
            receiver::Event::Paused(value) => transfer.paused = value,
            receiver::Event::Reconnecting => self.set(id, Status::Away),
            receiver::Event::Restored => {
                let paused = paused_all || transfer.paused;
                self.set(id, Status::Sending);
                if paused {
                    self.pause(id, true);
                }
            }
            receiver::Event::Finishing => self.set(id, Status::Finishing),
            receiver::Event::Done { saved, skipped } => {
                transfer.saved = saved;
                transfer.bytes = transfer.size;
                transfer.unreadable = skipped.len();
                let all = saved == transfer.files;
                self.set(id, Status::Done);
                self.notice(if all {
                    "Everything that was sent is saved."
                } else {
                    "A transfer finished, with some files missing."
                });
            }
            receiver::Event::Ended(ending) => {
                let (to, note) = Self::ended(ending);
                transfer.note = note.into();
                self.set(id, to);
                if matches!(to, Status::Left | Status::Lost | Status::Unreachable) {
                    self.notice("A transfer stopped before it finished.");
                }
            }
        }
    }

    fn notice(&self, body: &'static str) {
        let _ = self.notices.send(Notice { body });
    }

    fn event(&mut self, id: &str, event: Event) {
        let Some(status) = self.status(id) else {
            return;
        };
        // After revoking or cancelling, whatever the engine still reports is stale.
        if !status.active() {
            return;
        }
        if let Event::Keep(kept) = &event {
            // A hub's address changes when the program starts again, so a nearby send cannot
            // be carried on.
            if !self.local.contains_key(id) {
                self.write_state(id, kept);
            }
            return;
        }
        let paused_all = self.paused_all;
        let Some(transfer) = self.transfers.iter_mut().find(|t| t.id == id) else {
            return;
        };
        self.changed = true;
        match event {
            Event::Keep(_) => {}
            Event::LinkReady(link) => {
                if let Some(local) = self.local.get_mut(id) {
                    // Nearby devices get it announced; there is no link to hand out.
                    local.announced = lan::advertise(
                        local.hub.address().ip(),
                        local.hub.address().port(),
                        &link,
                        "",
                    )
                    .ok();
                    local.link = link;
                } else {
                    transfer.link = link;
                }
            }
            Event::RecipientConnected { code: Some(code) } => {
                transfer.code = code;
                self.set(id, Status::Code);
                self.notice("Someone opened your link. Compare the codes to approve.");
            }
            Event::RecipientConnected { code: None } => self.set(id, Status::Connected),
            Event::RecipientLeft => {
                if status == Status::Code || status == Status::Waiting {
                    self.set(id, Status::Waiting);
                    if let Some(local) = self.local.get_mut(id) {
                        local.announced = lan::advertise(
                            local.hub.address().ip(),
                            local.hub.address().port(),
                            &local.link,
                            "",
                        )
                        .ok();
                    }
                } else {
                    self.set(id, Status::Left);
                    self.command(id, Command::End);
                    self.notice("The other side disconnected before the transfer finished.");
                }
            }
            Event::ConnectionLost => {
                self.set(id, Status::Lost);
                self.command(id, Command::End);
                self.notice("A connection dropped and that transfer stopped.");
            }
            Event::Away => self.set(id, Status::Away),
            Event::Returned => self.set(id, Status::Connected),
            Event::Resumed => {
                let paused = paused_all || transfer.paused;
                self.set(id, Status::Sending);
                if paused {
                    self.pause(id, true);
                }
            }
            Event::Expired => self.set(id, Status::Expired),
            Event::Unreachable => {
                self.set(id, Status::Unreachable);
                self.notice("The connection server can’t be reached.");
            }
            Event::Route(route) => {
                transfer.route = Some(
                    match route {
                        Route::Local => "local",
                        Route::Direct => "direct",
                    }
                    .into(),
                );
            }
            Event::Accepted => {
                let paused = paused_all || transfer.paused;
                self.set(id, Status::Sending);
                if paused {
                    self.pause(id, true);
                }
            }
            Event::Declined => {
                self.set(id, Status::Declined);
                self.notice("The other side declined the files.");
            }
            Event::Progress { bytes, saved } => {
                transfer.bytes = bytes;
                transfer.saved = saved;
                self.unsaved = true;
            }
            Event::Paused(paused) => transfer.paused = paused,
            Event::AllSent => self.set(id, Status::Finishing),
            Event::Resending => self.set(id, Status::Sending),
            Event::Unreadable { .. } => transfer.unreadable += 1,
            Event::Saved { count } => {
                transfer.saved = count;
                transfer.bytes = transfer.size;
                let all = count == transfer.files;
                self.set(id, Status::Done);
                self.notice(if all {
                    "Your files are saved on their computer."
                } else {
                    "A transfer finished, with some files missing."
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_flood_of_announcements_cannot_grow_the_nearby_list() {
        let seen = |n: usize| Nearby {
            id: format!("device-{n}"),
            name: String::new(),
            address: "192.168.1.5".parse().unwrap(),
            port: 1,
            link: String::new(),
        };
        let mut list = Vec::new();
        for n in 0..1000 {
            remember(&mut list, seen(n));
        }
        assert_eq!(list.len(), NEARBY_LIMIT);
        // One that is already listed is still refreshed, not duplicated.
        assert!(remember(&mut list, seen(3)));
        assert_eq!(list.len(), NEARBY_LIMIT);
        assert!(!remember(&mut list, seen(5000)));
    }

    #[test]
    fn an_unfinished_transfer_is_kept_as_interrupted() {
        let file =
            std::env::temp_dir().join(format!("passage-history-{}.json", std::process::id()));
        let transfer = Transfer {
            id: "a".into(),
            created: 1,
            name: String::new(),
            ask_first: true,
            items: Vec::new(),
            files: 1,
            size: 1,
            status: Status::Sending,
            link: String::new(),
            code: String::new(),
            route: None,
            bytes: 0,
            saved: 0,
            paused: false,
            unreadable: 0,
            system: 0,
            links: 0,
            receiving: false,
            lan: false,
            confirmed: false,
            note: String::new(),
        };
        keep(&file, &vec![transfer]).unwrap();
        assert_eq!(load(&file)[0].status, Status::Interrupted);
        fs::remove_file(file).unwrap();
    }
}

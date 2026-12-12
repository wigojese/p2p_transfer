//! The window's side. The page names files only by the numbers this gives them: paths
//! stay in Rust, picked through Windows' own dialog or a drop.

use std::collections::HashMap;
use std::error::Error;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::ipc::Channel;
use tauri::{AppHandle, DragDropEvent, Manager, State, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient};
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};
use transfer_core::collect;

use crate::ipc::{self, Reply, Request};
use crate::win;

#[derive(Default)]
struct Shared {
    /// What was picked, by the number the page knows it by.
    picks: HashMap<u32, PathBuf>,
    next: u32,
    page: Option<Channel<Value>>,
    agent: Option<UnboundedSender<Request>>,
    /// Closing the window must stop the transfers, because the person chose so.
    closing_stops: bool,
}

type Session<'a> = State<'a, Mutex<Shared>>;

/// One picked thing, as the sending screens list it.
#[derive(Serialize)]
struct Picked {
    id: u32,
    name: String,
    folder: bool,
    size: u64,
    contents: Vec<Value>,
    #[serde(rename = "leftOut")]
    left_out: usize,
}

/// Reads names and sizes only.
fn describe(app: &AppHandle, paths: Vec<PathBuf>) -> Vec<Picked> {
    let mut picked = Vec::new();
    for path in paths {
        let Ok(found) = collect(std::slice::from_ref(&path)) else {
            continue;
        };
        let Some(name) = path.file_name() else {
            continue;
        };
        let name = name.to_string_lossy().into_owned();
        let folder = path.is_dir();
        let contents = found
            .files
            .iter()
            .map(|file| {
                let within = if folder {
                    file.segments[1..].join("/")
                } else {
                    name.clone()
                };
                json!({ "path": within, "size": file.size })
            })
            .collect();
        let shared = app.state::<Mutex<Shared>>();
        let mut shared = shared.lock().expect("not poisoned");
        shared.next += 1;
        let id = shared.next;
        shared.picks.insert(id, path);
        picked.push(Picked {
            id,
            name,
            folder,
            size: found.files.iter().map(|f| f.size).sum(),
            contents,
            left_out: found.system + found.links,
        });
    }
    picked
}

#[tauri::command]
async fn pick(app: AppHandle, folder: bool) -> Vec<Picked> {
    let chosen = match crate::test_setting("PASSAGE_TEST_PICK") {
        Some(list) => list.split(';').map(PathBuf::from).collect(),
        None => {
            let dialog = app.dialog().file();
            let chosen = if folder {
                dialog.blocking_pick_folders()
            } else {
                dialog.blocking_pick_files()
            };
            chosen
                .unwrap_or_default()
                .into_iter()
                .filter_map(|path| path.into_path().ok())
                .collect()
        }
    };
    tauri::async_runtime::spawn_blocking(move || describe(&app, chosen))
        .await
        .unwrap_or_default()
}

/// Asks where to save, through Windows' own dialog. The page gets a number, not a path.
#[tauri::command]
async fn pick_place(app: AppHandle) -> Option<u32> {
    let chosen = match crate::test_setting("PASSAGE_TEST_PLACE").filter(|path| !path.is_empty()) {
        Some(path) => Some(PathBuf::from(path)),
        None => app
            .dialog()
            .file()
            .blocking_pick_folder()
            .and_then(|path| path.into_path().ok()),
    }?;
    let shared = app.state::<Mutex<Shared>>();
    let mut shared = shared.lock().expect("not poisoned");
    shared.next += 1;
    let id = shared.next;
    shared.picks.insert(id, chosen);
    Some(id)
}

/// Connects to the running agent, starting one if there is none.
async fn open_pipe() -> Result<NamedPipeClient, String> {
    let config = crate::config().map_err(|error| error.to_string())?;
    let mut started = false;
    for _ in 0..100 {
        if let Ok(pipe) = ClientOptions::new().open(&config.pipe) {
            // Whatever holds the name must be this program before it is told anything.
            if !win::peer_is_this_program(&pipe, false) {
                return Err("Another program is using the app's connection name.".into());
            }
            return Ok(pipe);
        }
        if !started {
            crate::start_self(Some("--launch-agent")).map_err(|error| error.to_string())?;
            started = true;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Err("The background part of the app did not start.".into())
}

/// The page listens here for the agent's state, drops and a pending close.
#[tauri::command]
async fn connect(app: AppHandle, page: Channel<Value>) -> Result<(), String> {
    let pipe = open_pipe().await?;
    let (mut from, mut to) = tokio::io::split(pipe);
    let (requests, mut queued) = unbounded_channel::<Request>();
    {
        let shared = app.state::<Mutex<Shared>>();
        let mut shared = shared.lock().expect("not poisoned");
        shared.page = Some(page.clone());
        shared.agent = Some(requests);
    }
    tauri::async_runtime::spawn(async move {
        while let Some(request) = queued.recv().await {
            if ipc::write(&mut to, &request).await.is_err() {
                break;
            }
        }
    });
    tauri::async_runtime::spawn(async move {
        while let Ok(reply) = ipc::read::<Reply>(&mut from).await {
            if let Reply::State {
                transfers,
                settings,
                ..
            } = &reply
            {
                let sending = transfers.iter().any(|t| t.status.active());
                let shared = app.state::<Mutex<Shared>>();
                shared.lock().expect("not poisoned").closing_stops =
                    sending && !settings.continue_on_close;
            }
            if let Ok(value) = serde_json::to_value(&reply) {
                let _ = page.send(value);
            }
        }
        let _ = page.send(json!({ "msg": "gone" }));
    });
    Ok(())
}

#[derive(Deserialize)]
#[serde(untagged)]
enum FromPage {
    Create {
        picks: Vec<u32>,
        name: String,
        #[serde(rename = "askFirst")]
        ask_first: bool,
        #[serde(default)]
        lan: bool,
    },
    /// Save into the folder the person chose in the dialog, by the number it was given.
    Accept {
        id: String,
        place: u32,
    },
    Other(Request),
}

#[tauri::command]
fn request(session: Session, request: FromPage) -> Result<(), String> {
    let shared = session.lock().expect("not poisoned");
    let request = match request {
        FromPage::Create {
            picks,
            name,
            ask_first,
            lan,
        } => Request::Create {
            paths: picks
                .iter()
                .filter_map(|id| shared.picks.get(id).cloned())
                .collect(),
            name,
            ask_first,
            lan,
        },
        FromPage::Accept { id, place } => Request::Accept {
            id,
            folder: shared.picks.get(&place).cloned().ok_or("no such place")?,
        },
        // The page never names a path itself.
        FromPage::Other(Request::Create { .. } | Request::Accept { .. }) => {
            return Err("not allowed".into());
        }
        FromPage::Other(other) => other,
    };
    shared
        .agent
        .as_ref()
        .ok_or("not connected")?
        .send(request)
        .map_err(|_| "not connected".into())
}

/// Closes the window, stopping the agent first if asked.
#[tauri::command]
async fn leave(app: AppHandle, stop: bool) {
    if stop {
        let agent = {
            let shared = app.state::<Mutex<Shared>>();
            let mut shared = shared.lock().expect("not poisoned");
            shared.closing_stops = false;
            shared.agent.clone()
        };
        if let Some(agent) = agent {
            let _ = agent.send(Request::Quit);
            // Time for it to be written to the pipe.
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    }
    app.exit(0);
}

pub fn run() -> Result<(), Box<dyn Error>> {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Mutex::new(Shared::default()))
        .invoke_handler(tauri::generate_handler![
            pick, pick_place, connect, request, leave
        ])
        .on_window_event(|window, event| match event {
            WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
                let (app, paths) = (window.app_handle().clone(), paths.clone());
                tauri::async_runtime::spawn_blocking(move || {
                    let items = describe(&app, paths);
                    let shared = app.state::<Mutex<Shared>>();
                    let page = shared.lock().expect("not poisoned").page.clone();
                    if let Some(page) = page {
                        let _ = page.send(json!({ "msg": "dropped", "items": items }));
                    }
                });
            }
            WindowEvent::CloseRequested { api, .. } => {
                let shared = window.state::<Mutex<Shared>>();
                let shared = shared.lock().expect("not poisoned");
                if shared.closing_stops
                    && let Some(page) = &shared.page
                {
                    api.prevent_close();
                    let _ = page.send(json!({ "msg": "closing" }));
                }
            }
            _ => {}
        })
        .run(tauri::generate_context!())?;
    Ok(())
}

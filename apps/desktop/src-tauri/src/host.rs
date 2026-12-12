//! The agent's process: no window, a tray icon so that it never runs unnoticed, and
//! Windows notifications, around `agent::run`.

use std::error::Error;

use tauri::menu::{CheckMenuItem, Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tokio::sync::mpsc::unbounded_channel;

use crate::agent::{self, Input};
use crate::ipc::Request;

/// One Windows notification. An installed app is shown under its own name; a build run from
/// the project folder is not registered with Windows, so it borrows PowerShell's.
fn show(identifier: &str, body: &str) -> Result<(), notify_rust::error::Error> {
    let mut notification = notify_rust::Notification::new();
    notification.summary("Passage").body(body).auto_icon();
    let in_project = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.to_path_buf()))
        .is_some_and(|dir| dir.ends_with("target\\debug") || dir.ends_with("target\\release"));
    if !in_project {
        notification.app_id(identifier);
    }
    notification.show().map(|_| ())
}

pub fn run() -> Result<(), Box<dyn Error>> {
    let config = crate::config()?;
    let (inbox, inputs) = unbounded_channel();
    let (notices, mut noticed) = unbounded_channel::<agent::Notice>();

    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    let app = tauri::Builder::default()
        .setup(move |app| {
            let open = MenuItem::with_id(app, "open", "Open Passage", true, None::<&str>)?;
            let pause =
                CheckMenuItem::with_id(app, "pause", "Pause all", true, false, None::<&str>)?;
            let quit =
                MenuItem::with_id(app, "quit", "Quit and stop transfers", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &pause, &quit])?;
            let said = inbox.clone();
            let paused = pause.clone();
            let mut tray = TrayIconBuilder::new()
                .tooltip("Passage is running")
                .menu(&menu)
                .on_menu_event(move |_, event| match event.id().as_ref() {
                    "open" => {
                        let _ = crate::start_self(None);
                    }
                    "pause" => {
                        let value = paused.is_checked().unwrap_or(false);
                        let _ = said.send(Input::Request(Request::PauseAll { value }, None));
                    }
                    "quit" => {
                        let _ = said.send(Input::Request(Request::Quit, None));
                    }
                    _ => {}
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;

            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                // Another agent already holding the pipe ends this one at once.
                let ended = agent::run(config, inbox, inputs, notices).await;
                handle.exit(if ended.is_ok() { 0 } else { 1 });
            });
            // A thread of its own: the library talks to Windows from the thread it is called
            // on, and the plugin that wrapped it dropped every error.
            let identifier = app.config().identifier.clone();
            std::thread::spawn(move || {
                while let Some(notice) = noticed.blocking_recv() {
                    if let Err(error) = show(&identifier, notice.body) {
                        // Only the reason Windows gave; a notice never carries a link or code.
                        eprintln!("notification not shown: {error}");
                    }
                }
            });
            Ok(())
        })
        .build(context)?;
    app.run(|_, event| {
        // With no window, Tauri would otherwise close at once.
        if let tauri::RunEvent::ExitRequested {
            code: None, api, ..
        } = event
        {
            api.prevent_exit();
        }
    });
    Ok(())
}

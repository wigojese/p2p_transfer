//! The agent's process: no window, a tray icon so that it never runs unnoticed, and
//! Windows notifications, around `agent::run`.

use std::error::Error;

use tauri::menu::{CheckMenuItem, Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri_plugin_notification::NotificationExt;
use tokio::sync::mpsc::unbounded_channel;

use crate::agent::{self, Input};
use crate::ipc::Request;

pub fn run() -> Result<(), Box<dyn Error>> {
    let config = crate::config()?;
    let (inbox, inputs) = unbounded_channel();
    let (notices, mut noticed) = unbounded_channel::<agent::Notice>();

    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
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
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                while let Some(notice) = noticed.recv().await {
                    let _ = handle
                        .notification()
                        .builder()
                        .title("Passage")
                        .body(notice.body)
                        .show();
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

// No console window in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// Narrow commands only: they take IDs and simple values, never file paths.
#[tauri::command]
fn protocol_version() -> u8 {
    transfer_core::PROTOCOL_VERSION
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![protocol_version])
        .run(tauri::generate_context!())
        .expect("the app failed to start");
}

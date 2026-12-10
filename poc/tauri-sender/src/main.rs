//! Experiment: WebView2's own WebRTC sends, Rust supplies the file bytes.
use tauri::Manager;

const CHUNK: usize = 64 * 1024;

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

/// Returns raw bytes (not JSON), standing in for reading a file from disk.
#[tauri::command]
fn read_block(offset: u64, len: usize) -> tauri::ipc::Response {
    let mut chunk = base_pattern();
    let mut block = Vec::with_capacity(len);
    for at in (0..len).step_by(CHUNK) {
        chunk[..8].copy_from_slice(&(offset + at as u64).to_le_bytes());
        block.extend_from_slice(&chunk);
    }
    tauri::ipc::Response::new(block)
}

fn main() {
    let minimize = std::env::args().any(|a| a == "--minimize");
    tauri::Builder::default()
        .setup(move |app| {
            if minimize {
                if let Some(window) = app.get_webview_window("main") {
                    window.minimize()?;
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![read_block])
        .run(tauri::generate_context!())
        .expect("failed to run");
}

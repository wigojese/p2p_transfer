// No console window in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! One program, two lives: the window, and the Passage Agent that does the transfers
//! and outlives it. They talk over a named pipe (ipc.rs).

mod agent;
mod host;
mod ipc;
mod win;
mod window;

use std::hash::{DefaultHasher, Hash, Hasher};
use std::io;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Command, Stdio};

const DETACHED_PROCESS: u32 = 0x0000_0008;
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

/// For tests only: a release build never reads these.
fn test_setting(name: &str) -> Option<String> {
    if cfg!(debug_assertions) {
        std::env::var(name).ok()
    } else {
        None
    }
}

// A release build must know the real website: the links it makes would not work otherwise.
// Build with PASSAGE_SITE set, for example `PASSAGE_SITE=https://example.org`.
#[cfg(not(debug_assertions))]
const _: () = assert!(
    option_env!("PASSAGE_SITE").is_some(),
    "set PASSAGE_SITE to the website's address when building a release"
);

fn config() -> io::Result<agent::Config> {
    let own = test_setting("PASSAGE_DATA");
    let data = match &own {
        Some(folder) => PathBuf::from(folder),
        None => PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or(io::ErrorKind::NotFound)?)
            .join("Passage"),
    };
    let mut pipe = format!(r"\\.\pipe\passage-agent-{}", win::logon_sid()?);
    // A test with its own data gets its own agent, beside any real one.
    if let Some(folder) = own {
        let mut hash = DefaultHasher::new();
        folder.hash(&mut hash);
        pipe.push_str(&format!("-{:x}", hash.finish()));
    }
    // Nothing is hosted yet, so the default is the development server.
    let site = test_setting("PASSAGE_SITE").unwrap_or_else(|| {
        option_env!("PASSAGE_SITE")
            .unwrap_or("http://localhost:5173")
            .into()
    });
    Ok(agent::Config { data, site, pipe })
}

/// Starts this program again, detached from whoever is calling.
fn start_self(argument: Option<&str>) -> io::Result<()> {
    Command::new(std::env::current_exe()?)
        .args(argument)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP)
        .spawn()?;
    Ok(())
}

fn main() {
    let result = match std::env::args().nth(1).as_deref() {
        Some("--agent") => host::run(),
        // A middle step that exits at once, so that ending the window's process tree
        // does not take the agent with it.
        Some("--launch-agent") => start_self(Some("--agent")).map_err(Into::into),
        _ => window::run(),
    };
    if let Err(error) = result {
        eprintln!("{error}");
        std::process::exit(1);
    }
}

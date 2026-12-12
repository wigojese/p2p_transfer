//! The sender's transfer engine (ARCHITECTURE.md): it connects to a browser recipient
//! and sends it the picked files. Resume after a dropped connection is Stage 12.

mod files;
pub mod lan;
pub mod paths;
pub mod protocol;
pub mod receiver;
mod sender;
mod store;

pub use files::{Collected, Fault, MAX_FILES, Source, collect, fingerprint};
pub use sender::{Command, Event, Kept, Options, Route, STUN, start};

/// Version of the wire protocol between sender and recipient.
pub const PROTOCOL_VERSION: u8 = 1;

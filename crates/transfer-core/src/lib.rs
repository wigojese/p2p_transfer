//! The sender's transfer engine (ARCHITECTURE.md). It connects a native sender to a
//! browser recipient. Nothing about any file is sent yet: reading, hashing and
//! transfer state arrive in Stages 10 to 12.

pub mod protocol;
mod sender;

pub use sender::{Command, Event, Options, STUN, start};

/// Version of the wire protocol between sender and recipient.
pub const PROTOCOL_VERSION: u8 = 1;

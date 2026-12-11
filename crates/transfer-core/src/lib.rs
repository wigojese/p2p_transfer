//! The sender's transfer engine (ARCHITECTURE.md). Nothing is transferred yet:
//! connections, reading, hashing and state arrive in Stages 9 to 12.

/// Version of the wire protocol between sender and recipient.
pub const PROTOCOL_VERSION: u8 = 1;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protocol_starts_at_version_one() {
        assert_eq!(PROTOCOL_VERSION, 1);
    }
}

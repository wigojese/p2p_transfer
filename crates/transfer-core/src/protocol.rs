//! Protocol v1 as in `packages/protocol`. Both must agree with `test-vectors/`.

use std::collections::HashSet;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::rand::{SecureRandom, SystemRandom};
use ring::{aead, digest, hkdf};
use serde::{Deserialize, Serialize};

use crate::PROTOCOL_VERSION;

pub fn to_base64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn from_base64<const N: usize>(text: &str) -> Option<[u8; N]> {
    URL_SAFE_NO_PAD.decode(text).ok()?.try_into().ok()
}

pub fn random<const N: usize>() -> [u8; N] {
    let mut out = [0; N];
    // Without the system's random source there is no safe way to continue.
    SystemRandom::new().fill(&mut out).expect("system random");
    out
}

fn sha256(parts: &[&[u8]]) -> [u8; 32] {
    let mut context = digest::Context::new(&digest::SHA256);
    for part in parts {
        context.update(part);
    }
    let mut out = [0; 32];
    out.copy_from_slice(context.finish().as_ref());
    out
}

/// The sender keeps `owner`; the link carries the room derived from it, and `secret`.
pub struct Invitation {
    pub owner: [u8; 32],
    pub secret: [u8; 16],
}

impl Invitation {
    pub fn new() -> Self {
        Self {
            owner: random(),
            secret: random(),
        }
    }

    pub fn room(&self) -> [u8; 16] {
        let mut room = [0; 16];
        room.copy_from_slice(&sha256(&[&self.owner])[..16]);
        room
    }

    pub fn link(&self, site: &str) -> String {
        let (room, secret) = (to_base64(&self.room()), to_base64(&self.secret));
        format!("{site}/r#{PROTOCOL_VERSION}.{room}.{secret}")
    }
}

impl Default for Invitation {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Clone, Copy)]
pub enum Direction {
    ToRecipient,
    ToSender,
}

impl Direction {
    fn label(self) -> &'static str {
        match self {
            Self::ToRecipient => "s2r",
            Self::ToSender => "r2s",
        }
    }
}

struct Half {
    key: aead::LessSafeKey,
    bound: Vec<u8>,
}

impl Half {
    fn new(room: &[u8; 16], secret: &[u8; 16], direction: Direction) -> Self {
        let info = format!("passage/1 {}", direction.label());
        let info = [info.as_bytes()];
        let pseudo = hkdf::Salt::new(hkdf::HKDF_SHA256, room).extract(secret);
        let okm = pseudo
            .expand(&info, &aead::AES_256_GCM)
            .expect("32 bytes is a valid HKDF length");
        let mut bound = vec![PROTOCOL_VERSION];
        bound.extend_from_slice(room);
        bound.extend_from_slice(direction.label().as_bytes());
        Self {
            key: aead::LessSafeKey::new(aead::UnboundKey::from(okm)),
            bound,
        }
    }
}

/// Seals what one side sends and opens what the other side sends.
pub struct Sealer {
    out: Half,
    back: Half,
}

impl Sealer {
    pub fn new(room: &[u8; 16], secret: &[u8; 16], sends: Direction) -> Self {
        let receives = match sends {
            Direction::ToRecipient => Direction::ToSender,
            Direction::ToSender => Direction::ToRecipient,
        };
        Self {
            out: Half::new(room, secret, sends),
            back: Half::new(room, secret, receives),
        }
    }

    pub fn seal(&self, plain: &[u8]) -> String {
        self.seal_with(plain, random())
    }

    /// The nonce is a parameter only for the shared test vectors.
    pub fn seal_with(&self, plain: &[u8], nonce: [u8; 12]) -> String {
        let mut body = plain.to_vec();
        self.out
            .key
            .seal_in_place_append_tag(
                aead::Nonce::assume_unique_for_key(nonce),
                aead::Aad::from(&self.out.bound),
                &mut body,
            )
            .expect("setup messages are far below the AES-GCM limit");
        let mut out = vec![PROTOCOL_VERSION];
        out.extend_from_slice(&nonce);
        out.append(&mut body);
        to_base64(&out)
    }

    /// `None` when the data is not a message from the other side of this invitation.
    pub fn open(&self, data: &str) -> Option<Vec<u8>> {
        let bytes = URL_SAFE_NO_PAD.decode(data).ok()?;
        let (&version, rest) = bytes.split_first()?;
        if version != PROTOCOL_VERSION || rest.len() < 12 {
            return None;
        }
        let (nonce, body) = rest.split_at(12);
        let mut body = body.to_vec();
        let plain = self
            .back
            .key
            .open_in_place(
                aead::Nonce::try_assume_unique_for_key(nonce).ok()?,
                aead::Aad::from(&self.back.bound),
                &mut body,
            )
            .ok()?;
        Some(plain.to_vec())
    }
}

/// The certificate fingerprint a session description names. `None` unless it names exactly one.
pub fn fingerprint_of(sdp: &str) -> Option<[u8; 32]> {
    const PREFIX: &str = "a=fingerprint:sha-256 ";
    let found: HashSet<String> = sdp
        .lines()
        .filter_map(|line| {
            let (head, value) = line.split_at_checked(PREFIX.len())?;
            head.eq_ignore_ascii_case(PREFIX)
                .then(|| value.trim_end().replace(':', "").to_ascii_lowercase())
        })
        .collect();
    let mut found = found.into_iter();
    let hex = found.next()?;
    if found.next().is_some() || hex.len() != 64 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut out = [0; 32];
    for (i, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

pub fn commitment(sender_random: &[u8; 32]) -> String {
    to_base64(&sha256(&[sender_random]))
}

/// The six digits both people compare.
pub fn short_code(
    sender_fingerprint: &[u8; 32],
    recipient_fingerprint: &[u8; 32],
    sender_random: &[u8; 32],
    recipient_random: &[u8; 32],
) -> String {
    let digest = sha256(&[
        b"passage/1 code",
        sender_fingerprint,
        recipient_fingerprint,
        sender_random,
        recipient_random,
    ]);
    let number = u32::from_be_bytes([digest[0], digest[1], digest[2], digest[3]]) % 1_000_000;
    format!("{number:06}")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Reason {
    Expired,
    Revoked,
    InUse,
    Refused,
    Ended,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Candidate {
    pub candidate: String,
    #[serde(rename = "sdpMid")]
    pub sdp_mid: Option<String>,
    #[serde(rename = "sdpMLineIndex")]
    pub sdp_mline_index: Option<u16>,
}

/// Sealed, and passed on by the signaling server.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum Setup {
    Hello {
        v: Vec<i64>,
        rn: String,
    },
    Offer {
        v: u8,
        rn: String,
        sn: String,
        sdp: String,
    },
    Answer {
        sn: String,
        sdp: String,
    },
    Candidate {
        sn: String,
        candidate: Candidate,
    },
    Refused {
        rn: String,
        reason: Reason,
    },
}

/// Sent over the direct, encrypted channel once it is open.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum Control {
    Commit { hash: String },
    Random { r: String },
    Reveal { s: String },
    Approved,
    Ping,
    Bye { reason: Reason },
    // The list of files is the one long message; only the sender writes it (files.rs).
    Accept,
    Ack { at: u64, epoch: u64 },
    From { file: u64, offset: u64, epoch: u64 },
    Saved { file: u64 },
    Done { saved: u64 },
    Pause,
    Resume,
    Cancel,
}

const SDP_LIMIT: usize = 8000;

/// Everything from the other side is untrusted: shape first, then size.
pub fn parse_setup(bytes: &[u8]) -> Option<Setup> {
    let message: Setup = serde_json::from_slice(bytes).ok()?;
    let nonce = |value: &str| from_base64::<16>(value).is_some();
    let ok = match &message {
        Setup::Hello { v, rn } => v.len() <= 8 && nonce(rn),
        Setup::Offer { v, rn, sn, sdp } => {
            *v == 1 && nonce(rn) && nonce(sn) && sdp.len() <= SDP_LIMIT
        }
        Setup::Answer { sn, sdp } => nonce(sn) && sdp.len() <= SDP_LIMIT,
        Setup::Candidate { sn, candidate } => {
            nonce(sn)
                && candidate.candidate.len() <= 500
                && candidate.sdp_mid.as_ref().is_none_or(|mid| mid.len() <= 16)
        }
        Setup::Refused { rn, .. } => nonce(rn),
    };
    ok.then_some(message)
}

pub fn parse_control(data: &[u8]) -> Option<Control> {
    if data.len() > 1000 {
        return None;
    }
    let message: Control = serde_json::from_slice(data).ok()?;
    let value = |text: &str| from_base64::<32>(text).is_some();
    let ok = match &message {
        Control::Commit { hash } => value(hash),
        Control::Random { r } => value(r),
        Control::Reveal { s } => value(s),
        _ => true,
    };
    ok.then_some(message)
}

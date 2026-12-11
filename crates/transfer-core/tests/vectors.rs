//! The values in `test-vectors/` were made by neither implementation. The browser's
//! protocol package is tested against the same file.

use serde_json::Value;
use transfer_core::fingerprint;
use transfer_core::protocol::{
    Direction, Invitation, Sealer, commitment, fingerprint_of, from_base64, parse_control,
    parse_setup, short_code, to_base64,
};

fn vectors() -> Value {
    serde_json::from_str(include_str!("../../../test-vectors/signaling-v1.json")).unwrap()
}

fn bytes<const N: usize>(value: &Value) -> [u8; N] {
    from_base64(value.as_str().unwrap()).unwrap()
}

#[test]
fn room_and_link() {
    let v = vectors();
    let invitation = Invitation {
        owner: bytes(&v["owner"]),
        secret: bytes(&v["secret"]),
    };
    assert_eq!(to_base64(&invitation.room()), v["room"]);
    assert_eq!(invitation.link("https://example.invalid"), v["link"]);
}

#[test]
fn sealing_both_ways() {
    let v = vectors();
    let (room, secret) = (bytes(&v["room"]), bytes(&v["secret"]));
    let sender = Sealer::new(&room, &secret, Direction::ToRecipient);
    let recipient = Sealer::new(&room, &secret, Direction::ToSender);
    for sealed in v["sealed"].as_array().unwrap() {
        let (from, to) = match sealed["direction"].as_str().unwrap() {
            "s2r" => (&sender, &recipient),
            _ => (&recipient, &sender),
        };
        let plain = sealed["text"].as_str().unwrap().as_bytes();
        let data = sealed["data"].as_str().unwrap();
        assert_eq!(from.seal_with(plain, bytes(&sealed["nonce"])), data);
        assert_eq!(to.open(data).as_deref(), Some(plain));
        assert_eq!(from.open(data), None, "a message cannot be reflected");
    }
    assert_eq!(sender.open("AQ"), None);
    assert_eq!(sender.open("not base64!"), None);
}

#[test]
fn fingerprint_commitment_and_code() {
    let v = vectors();
    let sdp = v["sdpFingerprint"].as_str().unwrap();
    let sender: [u8; 32] = bytes(&v["senderFingerprint"]);
    assert_eq!(fingerprint_of(sdp), Some(sender));
    assert_eq!(fingerprint_of("v=0\r\n"), None);
    let other = format!("{sdp}a=fingerprint:sha-256 {}\r\n", ["00"; 32].join(":"));
    assert_eq!(fingerprint_of(&other), None, "two different values");

    let sn = bytes(&v["senderRandom"]);
    assert_eq!(commitment(&sn), v["commitment"]);
    let code = short_code(
        &sender,
        &bytes(&v["recipientFingerprint"]),
        &sn,
        &bytes(&v["recipientRandom"]),
    );
    assert_eq!(code, v["code"]);
}

#[test]
fn bad_messages_are_ignored() {
    let id = "A".repeat(22);
    let long = "x".repeat(8001);
    for bad in [
        "not json".to_string(),
        "[]".to_string(),
        r#"{"t":"nothing"}"#.to_string(),
        r#"{"t":"hello","v":[1],"rn":"short"}"#.to_string(),
        r#"{"t":"hello","v":[1.5],"rn":"AAAAAAAAAAAAAAAAAAAAAA"}"#.to_string(),
        format!(r#"{{"t":"answer","sn":"{id}","sdp":"{long}"}}"#),
        format!(r#"{{"t":"offer","v":2,"rn":"{id}","sn":"{id}","sdp":""}}"#),
        format!(r#"{{"t":"refused","rn":"{id}","reason":"other"}}"#),
    ] {
        assert!(parse_setup(bad.as_bytes()).is_none(), "{bad:.60}");
    }
    let padded = format!(r#"{{"t":"ping","x":"{}"}}"#, "x".repeat(1000));
    for bad in [
        r#"{"t":"commit","hash":"short"}"#,
        r#"{"t":"bye"}"#,
        &padded,
    ] {
        assert!(parse_control(bad.as_bytes()).is_none(), "{bad:.60}");
    }
    assert!(parse_control(br#"{"t":"ping"}"#).is_some());
}

#[test]
fn file_fingerprints_match_the_browser() {
    let v: Value =
        serde_json::from_str(include_str!("../../../test-vectors/transfer-v1.json")).unwrap();
    for case in v["files"].as_array().unwrap() {
        let size = case["size"].as_u64().unwrap();
        let seed = case["seed"].as_u64().unwrap();
        let data: Vec<u8> = (0..size).map(|i| (i * 31 + seed) as u8).collect();
        let blocks: Vec<[u8; 32]> = data
            .chunks(1 << 20)
            .map(|block| blake3::hash(block).into())
            .collect();
        let hex = |bytes: &[u8]| bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
        for (block, expected) in blocks.iter().zip(case["blocks"].as_array().unwrap()) {
            assert_eq!(&hex(block), expected.as_str().unwrap());
        }
        assert_eq!(hex(&fingerprint(size, &blocks)), case["fingerprint"]);
    }
}

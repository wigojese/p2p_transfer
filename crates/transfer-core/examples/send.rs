//! A test harness for `e2e/native.mjs`, not a product: it prints the private link.
//!
//!   cargo run --example send -- ws://localhost:4175/signal http://localhost:4175 [--no-ask]
//!
//! Events leave as JSON lines; `approve`, `reject`, `revoke` and `end` are read as lines.

use std::time::Duration;

use serde_json::json;
use tokio::io::{AsyncBufReadExt, BufReader};
use transfer_core::{Command, Event, Options, STUN, start};

#[tokio::main]
async fn main() {
    let mut args = std::env::args().skip(1);
    let (Some(signal_url), Some(site)) = (args.next(), args.next()) else {
        eprintln!("usage: send <signaling url> <site origin>");
        std::process::exit(2);
    };
    let (commands, mut events) = start(Options {
        signal_url,
        site,
        ask_first: args.next().as_deref() != Some("--no-ask"),
        stun: vec![STUN.into()],
        expires_after: Duration::from_secs(24 * 60 * 60),
    });
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let mut reading = true;
    loop {
        tokio::select! {
            event = events.recv() => {
                let line = match event {
                    Some(Event::LinkReady(link)) => json!({ "type": "link", "link": link }),
                    Some(Event::RecipientConnected { code }) => {
                        json!({ "type": "connected", "code": code })
                    }
                    Some(Event::RecipientLeft) => json!({ "type": "left" }),
                    Some(Event::ConnectionLost) => json!({ "type": "lost" }),
                    Some(Event::Expired) => json!({ "type": "expired" }),
                    Some(Event::Unreachable) => json!({ "type": "unreachable" }),
                    None => break,
                };
                println!("{line}");
            }
            line = lines.next_line(), if reading => {
                let command = match line.ok().flatten().as_deref() {
                    Some("approve") => Command::Approve,
                    Some("reject") => Command::Reject,
                    Some("revoke") => Command::Revoke,
                    Some("end") => Command::End,
                    Some(_) => continue,
                    None => {
                        reading = false;
                        Command::End
                    }
                };
                let _ = commands.send(command);
            }
        }
    }
    // Tokio's reader of stdin cannot be cancelled and would otherwise hold the process open.
    std::process::exit(0);
}

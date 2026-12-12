//! A test harness for `e2e/native.mjs`, not a product: it prints the private link.
//!
//!   cargo run --example send -- ws://localhost:4175/signal http://localhost:4175 [--no-ask] [paths]
//!
//! Events leave as JSON lines; `approve`, `reject`, `revoke`, `pause`, `resume`, `cancel`
//! and `end` are read as lines.

use std::time::Duration;

use serde_json::json;
use tokio::io::{AsyncBufReadExt, BufReader};
use transfer_core::protocol::{from_base64, to_base64};
use transfer_core::{Command, Event, Fault, Kept, Options, Route, STUN, collect, start};

#[tokio::main]
async fn main() {
    let mut args = std::env::args().skip(1);
    let (Some(signal_url), Some(site)) = (args.next(), args.next()) else {
        eprintln!("usage: send <signaling url> <site origin>");
        std::process::exit(2);
    };
    let mut paths: Vec<_> = args.collect();
    let ask_first = paths.first().is_none_or(|first| first != "--no-ask");
    if !ask_first {
        paths.remove(0);
    }
    // On one network, without a server: the hub runs here, and nothing asks for an address helper.
    let lan = paths.first().is_some_and(|first| first == "--lan");
    if lan {
        paths.remove(0);
    }
    let paths: Vec<_> = paths.into_iter().map(Into::into).collect();
    let collected = match collect(&paths) {
        Ok(collected) => collected,
        Err(error) => {
            eprintln!("{error}");
            std::process::exit(1);
        }
    };
    let hub = if lan {
        let ip = transfer_core::lan::network_address().expect("a network address");
        Some(transfer_core::lan::Hub::start((ip, 0).into()).expect("the hub"))
    } else {
        None
    };
    let signal_url = hub.as_ref().map_or(signal_url, |hub| hub.url());
    let shown = signal_url.clone();
    let (commands, mut events) = start(Options {
        signal_url,
        bind: hub.as_ref().map(|hub| hub.address().ip()),
        site,
        ask_first,
        name: String::new(),
        files: collected.files.into(),
        stun: if lan { Vec::new() } else { vec![STUN.into()] },
        expires_after: Duration::from_secs(24 * 60 * 60),
        // A developer tool: tests set conditions here, see `Fault`.
        fault: Fault::parse(&std::env::var("PASSAGE_FAULT").unwrap_or_default()),
        // Carries on with a transfer a former run reported with `keep` (the same four values).
        restore: std::env::var("PASSAGE_RESTORE")
            .ok()
            .and_then(|text| restored(&text)),
    });
    let mut announced = None;
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let mut reading = true;
    loop {
        tokio::select! {
            event = events.recv() => {
                let line = match event {
                    Some(Event::LinkReady(link)) => {
                        // On one network the invitation is announced to those nearby.
                        if let Some(hub) = &hub {
                            announced = transfer_core::lan::advertise(
                                hub.address().ip(),
                                hub.address().port(),
                                &link,
                                "",
                            )
                            .ok();
                        }
                        json!({ "type": "link", "link": link, "signal": shown, "announced": announced.is_some() })
                    }
                    Some(Event::Keep(kept)) => json!({
                        "type": "keep",
                        "owner": to_base64(&kept.owner),
                        "secret": to_base64(&kept.secret),
                        "key": to_base64(&kept.key),
                        "list": kept.list,
                        "paused": kept.paused,
                    }),
                    Some(Event::RecipientConnected { code }) => {
                        json!({ "type": "connected", "code": code })
                    }
                    Some(Event::RecipientLeft) => json!({ "type": "left" }),
                    Some(Event::ConnectionLost) => json!({ "type": "lost" }),
                    Some(Event::Away) => json!({ "type": "away" }),
                    Some(Event::Returned) => json!({ "type": "returned" }),
                    Some(Event::Resumed) => json!({ "type": "resumed" }),
                    Some(Event::Expired) => json!({ "type": "expired" }),
                    Some(Event::Unreachable) => json!({ "type": "unreachable" }),
                    Some(Event::Route(route)) => {
                        json!({ "type": "route", "local": route == Route::Local })
                    }
                    Some(Event::Accepted) => json!({ "type": "accepted" }),
                    Some(Event::Declined) => json!({ "type": "declined" }),
                    Some(Event::Progress { bytes, saved }) => {
                        json!({ "type": "progress", "bytes": bytes, "saved": saved })
                    }
                    Some(Event::Paused(paused)) => json!({ "type": "paused", "paused": paused }),
                    Some(Event::AllSent) => json!({ "type": "allSent" }),
                    Some(Event::Resending) => json!({ "type": "resending" }),
                    Some(Event::Unreadable { file }) => {
                        json!({ "type": "unreadable", "file": file })
                    }
                    Some(Event::Saved { count }) => json!({ "type": "saved", "count": count }),
                    None => break,
                };
                println!("{line}");
            }
            line = lines.next_line(), if reading => {
                let command = match line.ok().flatten().as_deref() {
                    Some("approve") => Command::Approve,
                    Some("reject") => Command::Reject,
                    Some("revoke") => Command::Revoke,
                    Some("pause") => Command::Pause(true),
                    Some("resume") => Command::Pause(false),
                    Some("cancel") => Command::Cancel,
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

/// `owner secret key list paused`, as printed by a `keep` event, separated by spaces.
fn restored(text: &str) -> Option<Kept> {
    let mut parts = text.split(' ');
    Some(Kept {
        owner: from_base64(parts.next()?)?,
        secret: from_base64(parts.next()?)?,
        key: from_base64(parts.next()?)?,
        list: parts.next()?.to_string(),
        paused: parts.next()? == "true",
    })
}

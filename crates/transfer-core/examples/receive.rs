//! A test harness for `e2e/native.mjs`, not a product: it receives into a folder.
//!
//!   cargo run --example receive -- <signaling url> <link> <folder>
//!
//! Events leave as JSON lines; `accept`, `pause`, `resume`, `cancel` and `end` are read as
//! lines. The link is printed nowhere.

use serde_json::json;
use tokio::io::{AsyncBufReadExt, BufReader};
use transfer_core::receiver::{Command, Ending, Event, Options, start};
use transfer_core::{Route, STUN};

fn reason(ending: Ending) -> String {
    format!("{ending:?}").to_lowercase()
}

#[tokio::main]
async fn main() {
    let mut args = std::env::args().skip(1);
    let (Some(signal_url), Some(link), Some(folder)) = (args.next(), args.next(), args.next())
    else {
        eprintln!("usage: receive <signaling url> <link> <folder>");
        std::process::exit(2);
    };
    // Test only: no address helper, as on one network.
    let stun = if std::env::var_os("PASSAGE_NO_STUN").is_some_and(|value| !value.is_empty()) {
        Vec::new()
    } else {
        vec![STUN.into()]
    };
    // `nearby` looks for a sender on this network instead of using a link.
    let (link, signal_url, _looking) = if link == "nearby" {
        let (browser, mut seen) = transfer_core::lan::browse().expect("browsing");
        let found = tokio::time::timeout(std::time::Duration::from_secs(20), async {
            while let Some(message) = seen.recv().await {
                if let transfer_core::lan::Seen::Found(found) = message {
                    return Some(found);
                }
            }
            None
        })
        .await;
        let Ok(Some(found)) = found else {
            println!("{}", json!({ "type": "nearby", "found": false }));
            std::process::exit(3);
        };
        println!(
            "{}",
            json!({ "type": "nearby", "found": true, "name": found.name })
        );
        (found.link.clone(), found.signal_url(), Some(browser))
    } else {
        (link, signal_url, None)
    };
    let Some((commands, mut events)) = start(Options {
        link,
        signal_url,
        stun,
        bind: std::env::var_os("PASSAGE_LAN")
            .is_some_and(|value| !value.is_empty())
            .then(transfer_core::lan::network_address)
            .flatten(),
        require_code: std::env::var_os("PASSAGE_REQUIRE_CODE")
            .is_some_and(|value| !value.is_empty()),
    }) else {
        eprintln!("not a link");
        std::process::exit(2);
    };
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let mut reading = true;
    loop {
        tokio::select! {
            event = events.recv() => {
                let line = match event {
                    Some(Event::Code(code)) => json!({ "type": "code", "code": code }),
                    Some(Event::Offer { name, paths, sizes }) => {
                        json!({ "type": "offer", "name": name, "paths": paths, "sizes": sizes })
                    }
                    Some(Event::Approved) => json!({ "type": "approved" }),
                    Some(Event::Route(route)) => json!({
                        "type": "route",
                        "via": if route == Route::Local { "local" } else { "direct" },
                    }),
                    Some(Event::Progress { bytes, saved }) => {
                        json!({ "type": "progress", "bytes": bytes, "saved": saved })
                    }
                    Some(Event::Paused(value)) => json!({ "type": "paused", "value": value }),
                    Some(Event::Reconnecting) => json!({ "type": "reconnecting" }),
                    Some(Event::Restored) => json!({ "type": "restored" }),
                    Some(Event::Finishing) => json!({ "type": "finishing" }),
                    Some(Event::Done { saved, skipped }) => {
                        json!({ "type": "done", "saved": saved, "skipped": skipped })
                    }
                    Some(Event::Ended(ending)) => json!({ "type": "ended", "reason": reason(ending) }),
                    None => break,
                };
                println!("{line}");
            }
            line = lines.next_line(), if reading => match line {
                Ok(Some(line)) => match line.trim() {
                    "accept" => { let _ = commands.send(Command::Accept(folder.clone().into())); }
                    "pause" => { let _ = commands.send(Command::Pause(true)); }
                    "resume" => { let _ = commands.send(Command::Pause(false)); }
                    "cancel" => { let _ = commands.send(Command::Cancel); }
                    "end" => { let _ = commands.send(Command::End); }
                    _ => {}
                },
                _ => reading = false,
            },
        }
    }
    // Waiting for the end of standard input would hold the program open.
    std::process::exit(0);
}

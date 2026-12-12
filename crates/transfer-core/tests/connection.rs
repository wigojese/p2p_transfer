//! A whole handshake against the native sender, with a stand-in server and recipient
//! in this process. No browser and no network service; `npm run test:native` covers those.

use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{WebSocketStream, accept_async};
use transfer_core::protocol::{
    Candidate, Control, Direction, Reason, Sealer, Setup, commitment, fingerprint_of, from_base64,
    parse_control, parse_setup, random, short_code, to_base64,
};
use transfer_core::{Command, Event, Fault, Options, start};
use webrtc::data_channel::{DataChannel, DataChannelEvent};
use webrtc::peer_connection::{
    PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCConfigurationBuilder,
    RTCIceCandidateInit, RTCPeerConnectionIceEvent, RTCSessionDescription,
};

const WAIT: Duration = Duration::from_secs(15);

/// The signaling server as the sender sees it. The test speaks for every visitor.
struct Server(WebSocketStream<TcpStream>);

impl Server {
    async fn next(&mut self) -> Value {
        loop {
            let message = timeout(WAIT, self.0.next()).await.expect("server hears");
            if let Message::Text(text) = message.expect("open").expect("frame") {
                return serde_json::from_str(&text).unwrap();
            }
        }
    }

    async fn send(&mut self, value: Value) {
        self.0.send(Message::text(value.to_string())).await.unwrap();
    }

    async fn from(&mut self, visitor: u64, sealer: &Sealer, message: &Setup) {
        let data = sealer.seal(&serde_json::to_vec(message).unwrap());
        self.send(json!({ "type": "msg", "from": visitor, "data": data }))
            .await;
    }

    /// The next message the sender addressed to this visitor.
    async fn to(&mut self, visitor: u64, sealer: &Sealer) -> Setup {
        loop {
            let frame = self.next().await;
            if frame["to"] == visitor {
                let plain = sealer.open(frame["data"].as_str().unwrap()).unwrap();
                return parse_setup(&plain).expect("a valid setup message");
            }
        }
    }
}

struct Handler {
    candidates: UnboundedSender<Candidate>,
    channels: UnboundedSender<Arc<dyn DataChannel>>,
}

#[async_trait::async_trait]
impl PeerConnectionEventHandler for Handler {
    async fn on_ice_candidate(&self, event: RTCPeerConnectionIceEvent) {
        if let Ok(found) = event.candidate.to_json() {
            let _ = self.candidates.send(Candidate {
                candidate: found.candidate,
                sdp_mid: found.sdp_mid,
                sdp_mline_index: found.sdp_mline_index,
            });
        }
    }

    async fn on_data_channel(&self, channel: Arc<dyn DataChannel>) {
        // The other channel carries file data only.
        if channel.label().await.is_ok_and(|label| label == "control") {
            let _ = self.channels.send(channel);
        }
    }
}

struct Recipient {
    pc: Box<dyn PeerConnection>,
    channels: UnboundedReceiver<Arc<dyn DataChannel>>,
}

fn local_ip() -> std::net::IpAddr {
    std::net::UdpSocket::bind("0.0.0.0:0")
        .and_then(|socket| {
            socket.connect("192.0.2.1:9")?;
            socket.local_addr()
        })
        .map_or(std::net::Ipv4Addr::LOCALHOST.into(), |a| a.ip())
}

/// Says hello, then answers the offer. `alter` changes the answer before it is sealed.
async fn visit(
    server: &mut Server,
    visitor: u64,
    sealer: &Sealer,
    alter: fn(String) -> String,
) -> Recipient {
    let rn = to_base64(&random::<16>());
    server
        .from(visitor, sealer, &Setup::Hello { v: vec![1], rn })
        .await;
    let Setup::Offer { sn, sdp, .. } = server.to(visitor, sealer).await else {
        panic!("expected an offer first");
    };

    let (candidates, mut found) = unbounded_channel();
    let (channels, opened) = unbounded_channel();
    let pc = PeerConnectionBuilder::new()
        .with_configuration(RTCConfigurationBuilder::new().build())
        .with_handler(Arc::new(Handler {
            candidates,
            channels,
        }))
        .with_udp_addrs(vec![format!("{}:0", local_ip())])
        .build()
        .await
        .unwrap();
    pc.set_remote_description(RTCSessionDescription::offer(sdp).unwrap())
        .await
        .unwrap();
    let answer = pc.create_answer(None).await.unwrap();
    let sdp = answer.sdp.clone();
    pc.set_local_description(answer).await.unwrap();
    let message = Setup::Answer {
        sn: sn.clone(),
        sdp: alter(sdp),
    };
    server.from(visitor, sealer, &message).await;
    // The first candidate is enough on one computer.
    if let Ok(Some(candidate)) = timeout(Duration::from_secs(2), found.recv()).await {
        let message = Setup::Candidate { sn, candidate };
        server.from(visitor, sealer, &message).await;
    }

    // The sender's candidates, so that this side can reach it too.
    while let Ok(frame) = timeout(Duration::from_millis(300), server.next()).await {
        let plain = sealer.open(frame["data"].as_str().unwrap()).unwrap();
        if let Some(Setup::Candidate { candidate, .. }) = parse_setup(&plain) {
            let init = RTCIceCandidateInit {
                candidate: candidate.candidate,
                sdp_mid: candidate.sdp_mid,
                sdp_mline_index: candidate.sdp_mline_index,
                ..Default::default()
            };
            pc.add_ice_candidate(init).await.unwrap();
        }
    }
    Recipient {
        pc: Box::new(pc),
        channels: opened,
    }
}

async fn control(channel: &Arc<dyn DataChannel>) -> Control {
    loop {
        let event = timeout(WAIT, channel.poll())
            .await
            .expect("recipient hears");
        match event.expect("open") {
            DataChannelEvent::OnMessage(message) => {
                match parse_control(&message.data).expect("a valid control message") {
                    Control::Ping => {}
                    other => return other,
                }
            }
            DataChannelEvent::OnClose => panic!("closed early"),
            _ => {}
        }
    }
}

async fn say(channel: &Arc<dyn DataChannel>, message: &Control) {
    let text = serde_json::to_string(message).unwrap();
    channel.send_text(&text).await.unwrap();
}

async fn event(events: &mut UnboundedReceiver<Event>) -> Event {
    timeout(WAIT, events.recv())
        .await
        .expect("sender reports")
        .expect("sender is running")
}

fn wrong_fingerprint(sdp: String) -> String {
    let start = sdp.find("a=fingerprint:sha-256 ").unwrap() + 22;
    let swapped = if &sdp[start..=start] == "0" { "1" } else { "0" };
    format!("{}{swapped}{}", &sdp[..start], &sdp[start + 1..])
}

fn no_fingerprint(sdp: String) -> String {
    sdp.lines()
        .filter(|line| !line.starts_with("a=fingerprint:"))
        .map(|line| format!("{line}\r\n"))
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn handshake_refusals_and_altered_certificates() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (commands, mut events) = start(Options {
        signal_url: format!("ws://{}/signal", listener.local_addr().unwrap()),
        site: "https://example.invalid".into(),
        ask_first: true,
        stun: Vec::new(),
        expires_after: Duration::from_secs(3600),
        name: String::new(),
        files: Vec::new().into(),
        fault: Fault::default(),
        restore: None,
        bind: None,
    });
    let (socket, _) = listener.accept().await.unwrap();
    let mut server = Server(accept_async(socket).await.unwrap());
    assert_eq!(server.next().await["type"], "register");
    server.send(json!({ "type": "registered" })).await;
    let Event::LinkReady(link) = event(&mut events).await else {
        panic!("expected the link");
    };
    let mut parts = link.split_once("/r#1.").unwrap().1.split('.');
    let room = from_base64(parts.next().unwrap()).unwrap();
    let secret = from_base64(parts.next().unwrap()).unwrap();
    let sealer = Sealer::new(&room, &secret, Direction::ToSender);

    // Without the secret from the link, nothing is answered.
    let stranger = Sealer::new(&room, &random(), Direction::ToSender);
    let rn = to_base64(&random::<16>());
    server
        .from(1, &stranger, &Setup::Hello { v: vec![1], rn })
        .await;
    let silence = timeout(Duration::from_secs(1), server.next()).await;
    assert!(silence.is_err(), "a stranger was answered");

    // An altered or missing certificate fingerprint: no channel, and the sender carries on.
    for (visitor, alter) in [
        (2, wrong_fingerprint as fn(String) -> String),
        (3, no_fingerprint),
    ] {
        let mut recipient = visit(&mut server, visitor, &sealer, alter).await;
        if let Ok(Some(channel)) = timeout(Duration::from_secs(5), recipient.channels.recv()).await
        {
            // The recipient's side may announce a channel, but nothing may cross it.
            while let Ok(Some(event)) = timeout(Duration::from_secs(1), channel.poll()).await {
                assert!(!matches!(event, DataChannelEvent::OnMessage(_)));
            }
        }
        assert!(events.try_recv().is_err(), "visitor {visitor} got through");
        recipient.pc.close().await.unwrap();
        server
            .send(json!({ "type": "left", "from": visitor }))
            .await;
    }

    // The same sender then connects an untouched recipient.
    let mut recipient = visit(&mut server, 4, &sealer, |sdp| sdp).await;
    let channel = timeout(WAIT, recipient.channels.recv())
        .await
        .expect("channel opens")
        .unwrap();
    let Control::Commit { hash } = control(&channel).await else {
        panic!("expected the commitment");
    };
    let mine: [u8; 32] = random();
    say(
        &channel,
        &Control::Random {
            r: to_base64(&mine),
        },
    )
    .await;
    let Control::Reveal { s } = control(&channel).await else {
        panic!("expected the reveal");
    };
    let theirs = from_base64(&s).unwrap();
    assert_eq!(commitment(&theirs), hash);
    let print = |sdp: Option<RTCSessionDescription>| fingerprint_of(&sdp.unwrap().sdp).unwrap();
    let code = short_code(
        &print(recipient.pc.remote_description().await),
        &print(recipient.pc.local_description().await),
        &theirs,
        &mine,
    );
    assert_eq!(
        event(&mut events).await,
        Event::RecipientConnected { code: Some(code) }
    );

    commands.send(Command::Approve).ok().unwrap();
    assert!(matches!(control(&channel).await, Control::Approved));
    assert!(matches!(event(&mut events).await, Event::Route(_)));

    // One recipient only.
    let rn = to_base64(&random::<16>());
    server
        .from(5, &sealer, &Setup::Hello { v: vec![1], rn })
        .await;
    assert!(matches!(
        server.to(5, &sealer).await,
        Setup::Refused {
            reason: Reason::InUse,
            ..
        }
    ));

    // Ending says goodbye, and the event channel closes.
    commands.send(Command::End).ok().unwrap();
    assert!(matches!(
        control(&channel).await,
        Control::Bye {
            reason: Reason::Ended
        }
    ));
    assert_eq!(timeout(WAIT, events.recv()).await.unwrap(), None);
}

#[tokio::test]
async fn expiry_and_an_unreachable_server() {
    let options = |signal_url, expires_after| Options {
        signal_url,
        site: "https://example.invalid".into(),
        ask_first: true,
        stun: Vec::new(),
        expires_after,
        name: String::new(),
        files: Vec::new().into(),
        fault: Fault::default(),
        restore: None,
        bind: None,
    };

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ws://{}/signal", listener.local_addr().unwrap());
    let (_commands, mut events) = start(options(url.clone(), Duration::from_secs(1)));
    let (socket, _) = listener.accept().await.unwrap();
    let _server = accept_async(socket).await.unwrap();
    assert_eq!(event(&mut events).await, Event::Expired);

    // Nothing listens there any more.
    drop(listener);
    let (_commands, mut events) = start(options(url, Duration::from_secs(3600)));
    assert_eq!(event(&mut events).await, Event::Unreachable);
}

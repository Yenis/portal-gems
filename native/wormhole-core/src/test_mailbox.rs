//! A mailbox server for tests, running in-process on a local port.
//!
//! The engine's network tests used to need the public server or the
//! PortalGems one, so they are `#[ignore]`d and run by hand. This speaks
//! enough of the rendezvous protocol for two engines to meet through it -
//! welcome, bind, list, allocate, claim, release, open, add, close, ping -
//! with nothing on the wire but the JSON the real server sends, so what
//! passes here is the engine's own behaviour, not a stand-in for it.
//!
//! It also lets a test do what a real server only does when something is
//! wrong: put an extra message in a mailbox (`on_add`), which is how a test
//! reaches the code paths a hostile or newer server would.
//!
//! And it can be slow (`set_delay`): every message it sends waits its turn
//! and then the delay, as from a server with too much to do. Or it can ping
//! idle connections (`ping_when_idle`), as a real one does now and then.
//! Or it can lose a client the moment it says goodbye (`lose_goodbyes`): to
//! the server, a client that crashed or lost its network. Or it can hang up
//! on every client itself (`hang_up_on_everyone`).
//!
//! What it leaves out: permissions (`submit-permission`), the `server_tx`
//! timestamps, nameplate and mailbox expiry, and moods. A claim nobody
//! releases stays until the server is dropped, as on the real server until
//! its timeout.

use std::collections::{HashMap, HashSet};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_tungstenite::tungstenite::Message;
use futures::StreamExt;
use serde_json::{json, Value};

use crate::ServerConfig;

/// Called with every message a side adds, before it is stored and relayed.
/// Returns the messages to put in the mailbox ahead of it - each a complete
/// `{"type":"message",...}` object - and the message itself goes in after.
pub(crate) type OnAdd = Box<dyn FnMut(&Value) -> Vec<Value> + Send>;

pub(crate) struct TestMailbox {
    pub(crate) server: ServerConfig,
    pace: Arc<Pace>,
}

/// How the server's sending is slowed or padded, for all its connections.
#[derive(Default)]
struct Pace {
    delay_ms: AtomicU64,
    pings: AtomicBool,
    lose_goodbyes: AtomicBool,
    /// How often everyone has been hung up on.
    hang_ups: AtomicUsize,
    connections: AtomicUsize,
}

#[derive(Default)]
struct Nameplate {
    mailbox: String,
    claims: HashSet<String>,
    /// Everyone who ever claimed it, released or not. The real server counts
    /// these when it calls a nameplate crowded.
    sides: HashSet<String>,
}

#[derive(Default)]
struct MailboxState {
    messages: Vec<Value>,
    listeners: Vec<(String, async_channel::Sender<String>)>,
}

#[derive(Default)]
struct State {
    nameplates: HashMap<String, Nameplate>,
    mailboxes: HashMap<String, MailboxState>,
    next_nameplate: u64,
    next_mailbox: u64,
    on_add: Option<OnAdd>,
}

impl TestMailbox {
    /// A server that relays faithfully.
    pub(crate) fn start() -> Self {
        Self::start_with(None)
    }

    /// A server that consults `on_add` for every message added to a mailbox.
    pub(crate) fn start_with(on_add: Option<OnAdd>) -> Self {
        Self::start_at("127.0.0.1:0", on_add).unwrap()
    }

    /// A server listening on `addr` (`127.0.0.1:0` for any free port). The
    /// dev server, `examples/dev_mailbox.rs`, names a fixed one.
    pub(crate) fn start_at(addr: &str, on_add: Option<OnAdd>) -> std::io::Result<Self> {
        let listener = TcpListener::bind(addr)?;
        let addr = listener.local_addr()?;
        let state = Arc::new(Mutex::new(State {
            on_add,
            next_nameplate: 1,
            next_mailbox: 1,
            ..State::default()
        }));
        let pace = Arc::new(Pace::default());
        let shared = pace.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else { break };
                let (state, pace) = (state.clone(), shared.clone());
                std::thread::spawn(move || serve(state, pace, stream));
            }
        });
        Ok(TestMailbox {
            server: ServerConfig {
                rendezvous_url: Some(format!("ws://{addr}/v1")),
                transit_url: None,
            },
            pace,
        })
    }

    /// From now on, wait this long before each message sent to a client.
    pub(crate) fn set_delay(&self, delay: Duration) {
        self.pace.delay_ms.store(delay.as_millis() as u64, Ordering::SeqCst);
    }

    /// From now on, send a WebSocket ping whenever a connection has had
    /// nothing else for 200 ms.
    pub(crate) fn ping_when_idle(&self) {
        self.pace.pings.store(true, Ordering::SeqCst);
    }

    /// While this is on, a client that releases or closes is cut off instead,
    /// so its claims stay behind as a crashed client's do.
    pub(crate) fn lose_goodbyes(&self, on: bool) {
        self.pace.lose_goodbyes.store(on, Ordering::SeqCst);
    }

    /// End every connection there is now, as a restarting server does.
    pub(crate) fn hang_up_on_everyone(&self) {
        self.pace.hang_ups.fetch_add(1, Ordering::SeqCst);
    }

    /// How many clients are connected.
    pub(crate) fn connections(&self) -> usize {
        self.pace.connections.load(Ordering::SeqCst)
    }
}

fn serve(state: Arc<Mutex<State>>, pace: Arc<Pace>, stream: TcpStream) {
    async_io::block_on(async move {
        let Ok(stream) = async_io::Async::new(stream) else { return };
        let Ok(ws) = async_tungstenite::accept_async(stream).await else { return };
        let (mut sink, mut source) = ws.split();
        let (tx, rx) = async_channel::unbounded::<String>();
        let _ = tx.send(json!({"type": "welcome", "welcome": {}}).to_string()).await;

        pace.connections.fetch_add(1, Ordering::SeqCst);
        let shared = pace.clone();
        let hung_up = async {
            let before = shared.hang_ups.load(Ordering::SeqCst);
            while shared.hang_ups.load(Ordering::SeqCst) == before {
                async_io::Timer::after(Duration::from_millis(20)).await;
            }
        };

        let lose_goodbyes = pace.clone();
        let writer = async move {
            loop {
                let next = futures_lite::future::or(async { Some(rx.recv().await) }, async {
                    async_io::Timer::after(Duration::from_millis(200)).await;
                    None
                })
                .await;
                let text = match next {
                    Some(Ok(text)) => text,
                    Some(Err(_)) => break,
                    None => {
                        let ping = Message::Ping(Vec::new().into());
                        if pace.pings.load(Ordering::SeqCst) && sink.send(ping).await.is_err() {
                            break;
                        }
                        continue;
                    }
                };
                let delay = pace.delay_ms.load(Ordering::SeqCst);
                if delay > 0 {
                    async_io::Timer::after(Duration::from_millis(delay)).await;
                }
                if sink.send(Message::text(text)).await.is_err() {
                    break;
                }
            }
        };
        let reader = async {
            let mut conn = Connection::default();
            while let Some(Ok(frame)) = source.next().await {
                let Message::Text(text) = frame else { continue };
                let Ok(msg) = serde_json::from_str::<Value>(&text) else { continue };
                let goodbye = matches!(msg["type"].as_str(), Some("release" | "close"));
                if goodbye && lose_goodbyes.lose_goodbyes.load(Ordering::SeqCst) {
                    break;
                }
                conn.handle(&state, &tx, &msg);
            }
            conn.hang_up(&state);
        };
        // The reader decides when the connection is over: the writer's
        // channel has senders in the mailbox's listener list, so it would
        // otherwise wait for ever.
        futures_lite::future::or(hung_up, futures_lite::future::or(reader, writer)).await;
        drop(source);
        shared.connections.fetch_sub(1, Ordering::SeqCst);
    });
}

/// What one websocket connection has bound, claimed and opened.
#[derive(Default)]
struct Connection {
    side: String,
    mailbox: Option<String>,
}

fn send(tx: &async_channel::Sender<String>, value: Value) {
    let _ = tx.try_send(value.to_string());
}

impl Connection {
    fn handle(&mut self, state: &Mutex<State>, tx: &async_channel::Sender<String>, msg: &Value) {
        let kind = msg["type"].as_str().unwrap_or("");
        // Every message is acknowledged before it is acted on, as the real
        // server does; the client waits for the ack before reading a reply.
        send(tx, json!({"type": "ack", "id": msg.get("id").cloned().unwrap_or(Value::Null)}));
        let mut st = state.lock().unwrap();
        match kind {
            "bind" => {
                self.side = msg["side"].as_str().unwrap_or("").to_owned();
            }
            "list" => {
                let ids: Vec<Value> =
                    st.nameplates.keys().map(|id| json!({ "id": id })).collect();
                send(tx, json!({"type": "nameplates", "nameplates": ids}));
            }
            "allocate" => {
                let id = loop {
                    let id = st.next_nameplate.to_string();
                    st.next_nameplate += 1;
                    if !st.nameplates.contains_key(&id) {
                        break id;
                    }
                };
                let mailbox = st.new_mailbox();
                st.nameplates.insert(id.clone(), Nameplate { mailbox, ..Nameplate::default() });
                send(tx, json!({"type": "allocated", "nameplate": id}));
            }
            "claim" => {
                let id = msg["nameplate"].as_str().unwrap_or("").to_owned();
                // Claiming a nameplate nobody has made makes it, as on the
                // real server - which is why a paired receiver lists first.
                if !st.nameplates.contains_key(&id) {
                    let mailbox = st.new_mailbox();
                    st.nameplates.insert(id.clone(), Nameplate { mailbox, ..Nameplate::default() });
                }
                let nameplate = st.nameplates.get_mut(&id).unwrap();
                nameplate.claims.insert(self.side.clone());
                nameplate.sides.insert(self.side.clone());
                if nameplate.sides.len() > 2 {
                    send(tx, json!({"type": "error", "error": "crowded", "orig": msg}));
                } else {
                    send(tx, json!({"type": "claimed", "mailbox": nameplate.mailbox}));
                }
            }
            "release" => {
                let id = msg["nameplate"].as_str().unwrap_or("").to_owned();
                if let Some(nameplate) = st.nameplates.get_mut(&id) {
                    nameplate.claims.remove(&self.side);
                    if nameplate.claims.is_empty() {
                        st.nameplates.remove(&id);
                    }
                }
                send(tx, json!({"type": "released"}));
            }
            "open" => {
                let id = msg["mailbox"].as_str().unwrap_or("").to_owned();
                let mailbox = st.mailboxes.entry(id.clone()).or_default();
                // Whatever is already there is replayed to a newcomer.
                for earlier in &mailbox.messages {
                    send(tx, earlier.clone());
                }
                mailbox.listeners.push((self.side.clone(), tx.clone()));
                self.mailbox = Some(id);
            }
            "add" => {
                let Some(id) = self.mailbox.clone() else { return };
                let message = json!({
                    "type": "message",
                    "side": self.side,
                    "phase": msg["phase"],
                    "body": msg["body"],
                    "id": msg.get("id").cloned().unwrap_or(Value::Null),
                });
                let mut all = match st.on_add.as_mut() {
                    Some(hook) => hook(&message),
                    None => Vec::new(),
                };
                all.push(message);
                let mailbox = st.mailboxes.entry(id).or_default();
                for m in all {
                    for (_, listener) in &mailbox.listeners {
                        send(listener, m.clone());
                    }
                    mailbox.messages.push(m);
                }
            }
            "close" => {
                self.leave(&mut st);
                send(tx, json!({"type": "closed"}));
            }
            "ping" => {
                send(tx, json!({"type": "pong", "pong": msg["ping"]}));
            }
            _ => {}
        }
    }

    fn leave(&mut self, st: &mut State) {
        if let Some(id) = self.mailbox.take() {
            if let Some(mailbox) = st.mailboxes.get_mut(&id) {
                let side = self.side.clone();
                mailbox.listeners.retain(|(s, _)| *s != side);
            }
        }
    }

    /// The connection dropped: it stops listening, but its claims stay, as
    /// on the real server - a client that vanishes does not release.
    fn hang_up(&mut self, state: &Mutex<State>) {
        let mut st = state.lock().unwrap();
        self.leave(&mut st);
    }
}

impl State {
    fn new_mailbox(&mut self) -> String {
        let id = format!("mb{}", self.next_mailbox);
        self.next_mailbox += 1;
        id
    }
}

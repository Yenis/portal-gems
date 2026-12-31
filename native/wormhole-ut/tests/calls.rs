//! The bridge as the app uses it: through its three C functions, against the
//! engine's own test server.

use std::collections::HashMap;
use std::ffi::{c_char, c_void, CStr, CString};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Mutex, Once};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
// The server's file names its config as `crate::ServerConfig`.
use wormhole_core::ServerConfig;
use wormhole_ut::{pg_call, pg_cancel, pg_init};

#[allow(dead_code)]
#[path = "../../wormhole-core/src/test_mailbox.rs"]
mod test_mailbox;
use test_mailbox::TestMailbox;

const CANCELLED: &str = "the transfer was cancelled";

static LISTENERS: Mutex<Option<HashMap<u32, Sender<Value>>>> = Mutex::new(None);

extern "C" fn on_event(_: *mut c_void, id: u32, text: *const c_char) {
    let event = serde_json::from_str(unsafe { CStr::from_ptr(text) }.to_str().unwrap()).unwrap();
    if let Some(to) = LISTENERS.lock().unwrap().as_ref().unwrap().get(&id) {
        let _ = to.send(event);
    }
}

/// A number, and what the engine says under it.
struct Line {
    id: u32,
    events: Receiver<Value>,
}

impl Line {
    fn new() -> Self {
        static STARTED: Once = Once::new();
        static LAST: AtomicU32 = AtomicU32::new(0);
        STARTED.call_once(|| {
            *LISTENERS.lock().unwrap() = Some(HashMap::new());
            unsafe { pg_init(on_event, std::ptr::null_mut()) };
        });
        let id = LAST.fetch_add(1, Ordering::Relaxed) + 1;
        let (to, events) = channel();
        LISTENERS.lock().unwrap().as_mut().unwrap().insert(id, to);
        Line { id, events }
    }

    fn start(&self, method: &str, args: Value) -> &Self {
        let (method, args) = (CString::new(method).unwrap(), CString::new(args.to_string()).unwrap());
        unsafe { pg_call(self.id, method.as_ptr(), args.as_ptr()) };
        self
    }

    fn event(&self) -> Value {
        self.events.recv_timeout(Duration::from_secs(30)).expect("the engine says nothing")
    }

    fn end(&self) -> Result<Value, String> {
        loop {
            let event = self.event();
            match event["event"].as_str().unwrap() {
                "done" => return Ok(event["result"].clone()),
                "failed" => return Err(event["message"].as_str().unwrap().into()),
                _ => {},
            }
        }
    }

    fn call(&self, method: &str, args: Value) -> Result<Value, String> {
        self.start(method, args).end()
    }

    fn cancel(&self) {
        pg_cancel(self.id);
    }
}

fn server_of(mailbox: &TestMailbox) -> Value {
    json!({ "rendezvousUrl": mailbox.server.rendezvous_url, "transitUrl": mailbox.server.transit_url })
}

#[track_caller]
fn soon(what: &str, is: impl Fn() -> bool) {
    let from = Instant::now();
    while !is() {
        assert!(from.elapsed() < Duration::from_secs(10), "still not: {what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn claimed(server: &Value) -> Vec<Value> {
    let listed = Line::new().call("listNameplates", json!({ "server": server })).unwrap();
    listed.as_array().unwrap().clone()
}

/// Two devices that have met on a code: the sender, and the receiver.
fn met(server: &Value) -> (Line, Line) {
    let (a, b) = (Line::new(), Line::new());
    let args = |base: &str| {
        json!({ "code": "12345678-aaaa-bbbb", "server": server, "hello": { "wants": true, "base": base } })
    };
    a.start("pairedConnectSend", args("0011223344556677"));
    soon("the code is claimed", || !claimed(server).is_empty());
    let seen_by_b = b.call("pairedConnectReceive", args("8899aabbccddeeff")).unwrap();
    let seen_by_a = a.end().unwrap();
    assert_eq!(seen_by_a["peer"], json!({ "wants": true, "base": "8899aabbccddeeff" }));
    assert_eq!(seen_by_b["peer"], json!({ "wants": true, "base": "0011223344556677" }));
    assert_eq!(seen_by_a["rotationValue"], seen_by_b["rotationValue"]);
    assert_eq!(seen_by_a["rotationValue"].as_str().unwrap().len(), 43);
    (a, b)
}

#[test]
fn a_message_waits_for_its_answer() {
    let mailbox = TestMailbox::start();
    let (a, b) = met(&server_of(&mailbox));
    a.start("pairedSendText", json!({ "text": "hello, \u{1f48e}" }));
    assert_eq!(b.call("pairedReadText", json!({})).unwrap(), "hello, \u{1f48e}");
    assert!(a.events.recv_timeout(Duration::from_millis(300)).is_err(), "sent without an answer");
    b.call("pairedAcknowledge", json!({})).unwrap();
    a.end().unwrap();
    assert!(b.call("pairedAcknowledge", json!({})).is_err(), "it can be answered once");
}

#[test]
fn the_other_side_hears_of_a_refusal_and_of_a_close() {
    let mailbox = TestMailbox::start();
    let server = server_of(&mailbox);
    let (a, b) = met(&server);
    a.start("pairedSendText", json!({ "text": "no" }));
    b.call("pairedReadText", json!({})).unwrap();
    b.call("pairedRefuse", json!({})).unwrap();
    assert!(a.end().unwrap_err().contains("the message was refused"));

    let (a, b) = met(&server);
    a.call("pairedClose", json!({})).unwrap();
    assert!(b.call("pairedRequest", json!({})).unwrap_err().contains("the paired connection was closed"));
    b.call("pairedClose", json!({})).unwrap();
}

#[test]
fn a_selection_arrives_and_its_archive_goes() {
    let mailbox = TestMailbox::start();
    let server = server_of(&mailbox);
    let folder = std::env::temp_dir().join(format!("pg-ut-{}", std::process::id()));
    let (from, to) = (folder.join("from"), folder.join("to"));
    std::fs::create_dir_all(from.join("Fotos/\u{e1}lbum")).unwrap();
    std::fs::create_dir_all(&to).unwrap();
    std::fs::write(from.join("one.txt"), "one").unwrap();
    std::fs::write(from.join("Fotos/\u{e1}lbum/two.txt"), "two").unwrap();

    let archive = Line::new();
    let packed = archive
        .call("prepareFiles", json!({ "paths": [from.join("one.txt"), from.join("Fotos")], "bundleName": "Things" }))
        .unwrap();
    assert_eq!((&packed["numFiles"], &packed["skippedLinks"]), (&json!(2), &json!(0)));

    let (a, b) = (Line::new(), Line::new());
    a.start("sendPrepared", json!({ "prepared": archive.id, "server": server }));
    let code = a.event();
    assert_eq!(code["event"], "code");
    let offer = b.call("requestReceive", json!({ "code": code["code"], "server": server })).unwrap();
    assert_eq!(offer["folder"]["loose"], json!({ "files": 1, "folders": 1 }));
    b.call("acceptReceive", json!({ "destDir": to })).unwrap();
    a.end().unwrap();
    // A loose bundle is unpacked in a folder of its own, for the app to move.
    let found = walk(&to);
    assert_eq!(found.len(), 2, "{found:?}");
    assert!(found.iter().any(|(path, text)| path.ends_with("Fotos/\u{e1}lbum/two.txt") && text == "two"));
    std::fs::remove_dir_all(folder).unwrap();

    let again = a.call("sendPrepared", json!({ "prepared": archive.id, "server": server }));
    assert!(again.unwrap_err().contains("nothing of the kind"));
}

fn walk(folder: &std::path::Path) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(folder).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            out.extend(walk(&path));
        } else {
            out.push((path.to_string_lossy().into(), std::fs::read_to_string(&path).unwrap()));
        }
    }
    out
}

#[test]
fn cancelling_gives_the_code_back() {
    let mailbox = TestMailbox::start();
    let server = server_of(&mailbox);
    let a = Line::new();
    a.start(
        "pairedConnectSend",
        json!({ "code": "7-crossover-clockwork", "server": server, "hello": { "wants": true, "base": "0011223344556677" } }),
    );
    soon("the code is claimed", || !claimed(&server).is_empty());
    a.cancel();
    assert_eq!(a.end().unwrap_err(), CANCELLED);
    soon("the code is given back", || claimed(&server).is_empty());
}

#[test]
fn cancelling_lets_go_of_what_is_kept() {
    let mailbox = TestMailbox::start();
    let (a, b) = met(&server_of(&mailbox));
    // Tests run beside each other, and all of them are in this.
    let open = Line::new().call("whatIsOpen", json!({})).unwrap();
    let kept = open["kept"].as_array().unwrap();
    assert!(kept.contains(&json!("sender")) && kept.contains(&json!("receiver")), "{open}");
    b.cancel();
    assert!(b.call("pairedRequest", json!({})).unwrap_err().contains("nothing of the kind"));
    a.cancel();
    soon("nobody is connected", || mailbox.connections() == 0);
}

#[test]
fn a_poll_is_kept_until_it_is_cancelled() {
    let mailbox = TestMailbox::start();
    let server = server_of(&mailbox);
    let poll = Line::new();
    poll.call("pollOpen", json!({ "server": server })).unwrap();
    assert_eq!(poll.call("pollList", json!({})).unwrap(), json!([]));
    let a = Line::new();
    a.start("sendText", json!({ "text": "hi", "code": "42-crossover-clockwork", "server": server }));
    soon("it is listed", || poll.call("pollList", json!({})).unwrap() == json!(["42"]));
    a.cancel();
    assert_eq!(a.end().unwrap_err(), CANCELLED);
    poll.cancel();
    assert!(poll.call("pollList", json!({})).is_err());
    soon("nobody is connected", || mailbox.connections() == 0);
}

/// However soon or late the cancel comes, nothing stays open behind it.
#[test]
fn a_cancel_at_any_moment_leaves_nothing_open() {
    let mailbox = TestMailbox::start();
    let server = server_of(&mailbox);
    let mut finished = 0;
    for wait in 0..60 {
        let poll = Line::new();
        poll.start("pollOpen", json!({ "server": server }));
        std::thread::sleep(Duration::from_micros(wait * 100));
        poll.cancel();
        match poll.end() {
            Ok(_) => finished += 1,
            Err(message) => assert_eq!(message, CANCELLED),
        }
        assert!(poll.call("pollList", json!({})).is_err(), "a cancelled poll was kept");
    }
    println!("{finished} of 60 were open before the cancel came");
    soon("nobody is connected", || mailbox.connections() == 0);
}

#[test]
fn what_makes_no_sense_fails() {
    let a = Line::new();
    assert!(a.call("dance", json!({})).unwrap_err().contains("no call dance"));
    assert!(a.call("sendFile", json!({})).unwrap_err().contains("no path given"));
    assert!(a.call("pairedConnectSend", json!({ "code": "1-a-b" })).unwrap_err().contains("no hello given"));
    assert!(a.call("sendPrepared", json!({ "prepared": 4_000_000 })).is_err());
}

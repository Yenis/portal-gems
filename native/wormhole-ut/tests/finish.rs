//! The end of the app, in a program of its own: it ends every call there is.

use std::ffi::{c_char, c_void, CString};
use std::time::{Duration, Instant};

use serde_json::json;
// The server's file names its config as `crate::ServerConfig`.
use wormhole_core::ServerConfig;
use wormhole_ut::{pg_call, pg_finish, pg_init};

#[allow(dead_code)]
#[path = "../../wormhole-core/src/test_mailbox.rs"]
mod test_mailbox;
use test_mailbox::TestMailbox;

extern "C" fn on_event(_: *mut c_void, _: u32, _: *const c_char) {}

fn claimed(server: &ServerConfig) -> Vec<String> {
    futures_lite::future::block_on(wormhole_core::list_nameplates(server)).unwrap()
}

#[test]
fn the_codes_are_given_back_before_it_returns() {
    let mailbox = TestMailbox::start();
    let server = &mailbox.server;
    unsafe { pg_init(on_event, std::ptr::null_mut()) };
    for (id, code) in [(1, "7-crossover-clockwork"), (2, "42-crossover-clockwork")] {
        let method = CString::new("sendText").unwrap();
        let url = server.rendezvous_url.clone();
        let args = json!({ "text": "hi", "code": code, "server": { "rendezvousUrl": url } });
        let args = CString::new(args.to_string()).unwrap();
        unsafe { pg_call(id, method.as_ptr(), args.as_ptr()) };
    }
    let end = Instant::now() + Duration::from_secs(20);
    while claimed(server).len() < 2 {
        assert!(Instant::now() < end, "the codes were not claimed");
        std::thread::sleep(Duration::from_millis(20));
    }
    let started = Instant::now();
    pg_finish(3000);
    assert!(started.elapsed() < Duration::from_millis(2500), "it waited for nothing");
    assert_eq!(claimed(server), Vec::<String>::new());
    // With nothing open there is nothing to wait for.
    let started = Instant::now();
    pg_finish(3000);
    assert!(started.elapsed() < Duration::from_millis(500));
}

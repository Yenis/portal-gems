//! A mailbox server for trying the apps against each other on one machine,
//! with no network: the engine's in-process test server
//! (`src/test_mailbox.rs`), run on its own.
//!
//! Usage: dev_mailbox [address]     (default 127.0.0.1:4000)
//!
//!     cargo run --example dev_mailbox
//!
//! It prints the rendezvous URL to give the apps, as a custom server or as
//! PG_SMOKE_RENDEZVOUS for the desktop's smoke runs. There is no transit
//! relay: two apps on the same machine connect directly.
//!
//! It keeps everything in memory and forgets it when stopped. Claims are
//! never expired, so a send that never finished holds its code until the
//! server is restarted - as on a real server until its timeout, only longer.
//! For development only: it checks nothing a real server would.

// Built here from the same file the engine's tests use, so the server the
// apps are tried against is the one the engine is tested against. It names
// the config type as `crate::ServerConfig`.
use wormhole_core::ServerConfig;

#[allow(dead_code)]
#[path = "../src/test_mailbox.rs"]
mod test_mailbox;

fn main() {
    let addr = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "127.0.0.1:4000".to_string());
    let mailbox = match test_mailbox::TestMailbox::start_at(&addr, None) {
        Ok(mailbox) => mailbox,
        Err(e) => {
            eprintln!("cannot listen on {addr}: {e}");
            std::process::exit(1);
        }
    };
    let ServerConfig { rendezvous_url, .. } = &mailbox.server;
    println!("RENDEZVOUS:{}", rendezvous_url.as_deref().unwrap_or(""));
    println!("Serving until stopped (Ctrl-C).");
    loop {
        std::thread::park();
    }
}

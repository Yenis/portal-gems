//! Test harness: one end of a chat between two paired devices, printing
//! machine-readable lines.
//!
//! Usage: chat <first|second> <secret>
//!
//! The secret is a pairing's, 32 bytes as base64url. Give it to both ends,
//! one as `first` and the other as `second`, and type: every line is a
//! message. Two more words are understood:
//!
//!     /retry    send the last message that failed again, as the same one
//!     /quit     leave, once everything typed before it was sent or failed
//!
//! The end of the input is no reason to leave, so an end that only listens
//! can be started with nothing to read.
//!
//! Env: PG_RENDEZVOUS_URL is required - a chat does not belong on the public
//! server. PG_CHAT_POLL is the pause between polls and PG_CHAT_WAIT how long
//! a message waits for the other end, in seconds (default 10 and 120).
//!
//! What it prints, a line break inside a text as `\n`:
//!
//!     READY                     it is looking for messages
//!     SENDING:<id>:<code>       waiting for the other end
//!     SENT:<id>                 acknowledged
//!     FAILED:<id>:<why>         not delivered
//!     RECEIVED:<id>:<text>
//!     REPEATED:<id>             received before; acknowledged again
//!     REFUSED:<why>             something arrived that is not a message
//!     MISSED:<why>              a slot was joined and nothing came of it
//!     POLL-LOST:<why>           asking the server failed; it asks again
//!
//! For development only. It keeps no pairing and so never rotates the
//! secret: it says that it cannot, and sends every message marked so. The
//! rules are packages/core's (`chatcodes.ts`, `chat.ts`), in their shortest
//! form; what is not here - the queue, easing off, what may be typed - is
//! tested there.

use std::cell::{Cell, RefCell};
use std::collections::HashSet;
use std::future::pending;
use std::io::Write;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use hmac::{Hmac, Mac};
use sha2::Sha256;
use wormhole_core::{NameplatePoll, RotationHello, ServerConfig};

/// As in packages/core: how far apart the two clocks may be, how much text
/// this end takes, and how many digits a chat's slot has.
const CLOCK_TOLERANCE_S: u64 = 5 * 60;
const MAX_TEXT_BYTES: usize = 2000;
const SLOT_DIGITS: usize = 16;

fn out(line: String) {
    let mut stdout = std::io::stdout();
    writeln!(stdout, "{}", line.replace('\n', "\\n")).unwrap();
    stdout.flush().unwrap();
}

fn mac(secret: &[u8], label: &str) -> [u8; 32] {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret).expect("a key of any length");
    mac.update(label.as_bytes());
    mac.finalize().into_bytes().into()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The code of the message `sender` sends in `second`: slot and password.
/// `deriveChatCode` in packages/core.
fn chat_code(secret: &[u8], sender: &str, second: u64) -> (String, String) {
    let mac = mac(secret, &format!("portalgems-chat-v1:{sender}:{second}"));
    let word = |at: usize| u32::from_be_bytes(mac[at..at + 4].try_into().unwrap());
    let high = 10_000_000 + word(0) % 90_000_000;
    let low = word(4) % 100_000_000;
    let password = format!("{}-{}", hex(&mac[8..13]), hex(&mac[13..18]));
    (format!("{high}{low:08}"), password)
}

/// `PGCHAT1:<id>:<r|n>:<text>`: the identity, whether it rotates, the text.
fn parse(raw: &str) -> Result<(&str, bool, &str), &'static str> {
    if raw.len() > MAX_TEXT_BYTES {
        return Err("too long");
    }
    let mut parts = raw.splitn(4, ':');
    let (Some("PGCHAT1"), Some(id), Some(mark), Some(text)) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err("not a chat message");
    };
    let is_id = id.len() == 16 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    if !is_id || !matches!(mark, "r" | "n") || text.trim().is_empty() {
        return Err("not a chat message");
    }
    Ok((id, mark == "r", text))
}

fn now_s() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs()
}

/// Unique enough for a test: nothing here has to be hard to guess.
fn new_id(secret: &[u8], count: u64) -> String {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    hex(&mac(secret, &format!("id:{}:{nanos}:{count}", std::process::id()))[..8])
}

fn seconds_from_env(name: &str, default: u64) -> Duration {
    let set = std::env::var(name).ok();
    Duration::from_secs(set.map_or(default, |s| s.parse().expect("a number of seconds")))
}

struct Chat {
    secret: Vec<u8>,
    role: String,
    other: String,
    server: ServerConfig,
    poll_pause: Duration,
    wait: Duration,
    /// Something was just received, so there may be more.
    again: Cell<bool>,
    seen: RefCell<HashSet<String>>,
    tried: RefCell<HashSet<String>>,
}

impl Chat {
    /// It never rotates: the hello of an end that cannot.
    fn hello(&self) -> RotationHello {
        RotationHello {
            wants: false,
            base: hex(&mac(&self.secret, "portalgems-base-v1")[..8]),
        }
    }

    /// Whether the other end is on the same secret. Two devices that rotate
    /// may be one apart; this one never moves.
    fn check(&self, peer: &Option<RotationHello>) -> anyhow::Result<()> {
        let same = peer.as_ref().is_some_and(|p| p.base == self.hello().base);
        anyhow::ensure!(same, "the other end is on another secret");
        Ok(())
    }

    async fn send(&self, code: &str, id: &str, text: &str) -> anyhow::Result<()> {
        let sender =
            wormhole_core::paired_connect_send(code, &self.server, &self.hello(), pending::<()>())
                .await?;
        if let Err(e) = self.check(&sender.handshake().peer) {
            sender.close().await?;
            return Err(e);
        }
        sender.send_text(&format!("PGCHAT1:{id}:n:{text}"), pending::<()>()).await?;
        Ok(())
    }

    /// Send what is typed, one message at a time and one a second: that is
    /// what makes every code a new one.
    async fn send_all(&self, lines: async_channel::Receiver<String>) {
        let mut last = 0;
        let mut count = 0;
        let mut failed: Option<(String, String)> = None;
        while let Ok(line) = lines.recv().await {
            count += 1;
            let (id, text) = match line.as_str() {
                "/quit" => return,
                "/retry" => match failed.take() {
                    Some(message) => message,
                    None => continue,
                },
                _ if line.trim().is_empty() => continue,
                _ => (new_id(&self.secret, count), line),
            };
            while now_s() <= last {
                async_io::Timer::after(Duration::from_millis(50)).await;
            }
            last = now_s();
            let (slot, password) = chat_code(&self.secret, &self.role, last);
            let code = format!("{slot}-{password}");
            out(format!("SENDING:{id}:{code}"));
            // Giving up drops the connection, which gives the slot back.
            let sent = futures_lite::future::or(self.send(&code, &id, &text), async {
                async_io::Timer::after(self.wait).await;
                Err(anyhow::anyhow!("nobody came for it"))
            })
            .await;
            match sent {
                Ok(()) => out(format!("SENT:{id}")),
                Err(e) => {
                    out(format!("FAILED:{id}:{e}"));
                    failed = Some((id, text));
                }
            }
        }
        // The input has ended; go on receiving.
        pending::<()>().await
    }

    /// The newest message the other end could have waiting, of the slots
    /// listed. Older ones are what a crash left behind.
    fn newest(&self, listed: &[String]) -> Option<String> {
        if !listed.iter().any(|slot| slot.len() == SLOT_DIGITS) {
            return None;
        }
        let now = now_s();
        let oldest = now - self.wait.as_secs() - CLOCK_TOLERANCE_S;
        let mut codes = (oldest..=now + CLOCK_TOLERANCE_S)
            .rev()
            .map(|second| chat_code(&self.secret, &self.other, second));
        let tried = self.tried.borrow();
        let (slot, password) =
            codes.find(|(slot, _)| listed.contains(slot) && !tried.contains(slot))?;
        Some(format!("{slot}-{password}"))
    }

    async fn receive(&self, code: &str) -> anyhow::Result<()> {
        let receiver = wormhole_core::paired_connect_receive(
            code,
            &self.server,
            &self.hello(),
            pending::<()>(),
        )
        .await?;
        if let Err(e) = self.check(&receiver.handshake().peer) {
            receiver.close().await?;
            return Err(e);
        }
        let message = receiver.read_text(pending::<()>()).await?;
        let raw = message.text().to_owned();
        let refused = match parse(&raw) {
            // It said that it cannot rotate, so nobody may ask it to.
            Ok((_, true, _)) => "it rotates the secret",
            Ok((id, false, text)) => {
                // It has arrived, whatever becomes of the acknowledgement.
                let acknowledged = message.acknowledge(pending::<()>()).await;
                if self.seen.borrow_mut().insert(id.to_owned()) {
                    out(format!("RECEIVED:{id}:{text}"));
                } else {
                    out(format!("REPEATED:{id}"));
                }
                return Ok(acknowledged?);
            }
            Err(why) => why,
        };
        message.refuse().await?;
        out(format!("REFUSED:{refused}"));
        Ok(())
    }

    /// Ask on one connection for as long as it lasts.
    async fn look(&self) -> anyhow::Result<()> {
        let poll = NameplatePoll::new();
        poll.open(&self.server).await?;
        loop {
            let listed = poll.list().await?;
            if let Some(code) = self.newest(&listed) {
                let slot = code.split('-').next().unwrap().to_owned();
                self.tried.borrow_mut().insert(slot);
                match self.receive(&code).await {
                    Ok(()) => self.again.set(true),
                    Err(e) => out(format!("MISSED:{e}")),
                }
            }
            if !self.again.replace(false) {
                async_io::Timer::after(self.poll_pause).await;
            }
        }
    }

    async fn receive_all(&self) {
        out("READY".into());
        loop {
            if let Err(e) = self.look().await {
                out(format!("POLL-LOST:{e}"));
            }
            async_io::Timer::after(self.poll_pause).await;
        }
    }
}

fn main() -> anyhow::Result<()> {
    let usage = "usage: chat <first|second> <secret>";
    let mut args = std::env::args().skip(1);
    let role = args.next().expect(usage);
    let other = match role.as_str() {
        "first" => "second",
        "second" => "first",
        _ => panic!("{usage}"),
    };
    let secret = URL_SAFE_NO_PAD.decode(args.next().expect(usage))?;
    anyhow::ensure!(secret.len() == 32, "a pairing's secret is 32 bytes");
    let url = std::env::var("PG_RENDEZVOUS_URL").unwrap_or_default();
    anyhow::ensure!(!url.is_empty(), "set PG_RENDEZVOUS_URL: a chat needs a server of its own");
    let chat = Chat {
        secret,
        other: other.into(),
        role,
        server: ServerConfig { rendezvous_url: Some(url), transit_url: None },
        poll_pause: seconds_from_env("PG_CHAT_POLL", 10),
        wait: seconds_from_env("PG_CHAT_WAIT", 120),
        again: Cell::new(false),
        seen: RefCell::default(),
        tried: RefCell::default(),
    };

    let (typed, lines) = async_channel::unbounded();
    std::thread::spawn(move || {
        for line in std::io::stdin().lines().map_while(Result::ok) {
            if typed.send_blocking(line).is_err() {
                return;
            }
        }
    });
    async_io::block_on(async {
        let (sending, receiving) = (chat.send_all(lines), chat.receive_all());
        futures::pin_mut!(sending, receiving);
        // Only `/quit` ends either of them.
        futures::future::select(sending, receiving).await;
        // A slot is given back in the background, which a process that ends at
        // once would cut off.
        async_io::Timer::after(Duration::from_secs(1)).await;
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The vectors of `__tests__/chatcodes.test.ts` in packages/core.
    #[test]
    fn codes_are_the_ones_core_derives() {
        let secret: Vec<u8> = (0..32).collect();
        for (sender, second, code) in [
            ("first", 1_800_000_000, "1166660715702068-fb228cc070-1973f168bd"),
            ("second", 1_800_000_000, "1084644124127661-5f8524cc3b-9b9a785e63"),
            ("first", 1_800_000_001, "5680909848373048-ea9991ff29-b0c23026c9"),
            ("first", 1_800_000_002, "3141550705866330-d59ca141ad-ff3437fd21"),
        ] {
            let (slot, password) = chat_code(&secret, sender, second);
            assert_eq!(format!("{slot}-{password}"), code);
        }
    }

    #[test]
    fn only_a_message_is_taken_for_one() {
        let id = "0123456789abcdef";
        assert_eq!(parse(&format!("PGCHAT1:{id}:n:a:b")), Ok((id, false, "a:b")));
        assert_eq!(parse(&format!("PGCHAT1:{id}:r:hi")), Ok((id, true, "hi")));
        for bad in [
            "hello".to_string(),
            format!("PGCHAT2:{id}:n:hi"),
            format!("PGCHAT1:{id}:x:hi"),
            format!("PGCHAT1:{id}:n: "),
            format!("PGCHAT1:{}:n:hi", id.to_uppercase()),
            format!("PGCHAT1:{id}:n:{}", "a".repeat(MAX_TEXT_BYTES)),
        ] {
            assert!(parse(&bad).is_err(), "{bad}");
        }
    }
}

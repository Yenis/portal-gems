//! The poll of an open chat (docs/MESSAGING-DESIGN-REVISION-3.md, section 3):
//! one connection to the server, asked again and again which nameplates are
//! claimed.
//!
//! `list_nameplates` (paired.rs) opens a connection for every question, which
//! is right for a receive that looks for half a minute. A chat asks for as
//! long as it is on screen, on a phone, and there most of the work would be
//! connecting.
//!
//! When to ask, when to ease off, and what to look for in the list is decided
//! in packages/core. So is opening a new one: once a question has failed,
//! this connection is over.

use std::sync::Mutex;

use magic_wormhole::NameplateLister;

use crate::{ensure_crypto_provider, Error, ServerConfig, CONNECT_TIMEOUT};

enum State {
    /// Not opened yet, being opened, or being asked: whoever is at it holds
    /// the connection and puts it back.
    Out,
    Open(NameplateLister),
    /// Closed, or lost.
    Over,
}

/// See the module's description.
///
/// `close` may be called at any time, from anywhere: it ends an `open` or a
/// `list` that is still running. Dropping one closes it too.
#[derive(uniffi::Object)]
pub struct NameplatePoll {
    state: Mutex<State>,
    /// Closed by `close`, which wakes whoever holds the connection.
    closing: (async_channel::Sender<()>, async_channel::Receiver<()>),
}

/// Marks the poll as over when dropped, unless the connection was put back:
/// a call that failed or was dropped halfway must not leave it to the next
/// one, which would read the answer to this one's question as its own.
struct Taken<'a> {
    poll: &'a NameplatePoll,
    returned: bool,
}

impl Taken<'_> {
    /// Put the connection back, unless `close` came first.
    fn give_back(mut self, lister: NameplateLister) -> Result<(), Error> {
        let mut state = self.poll.state.lock().unwrap();
        self.returned = true;
        match *state {
            State::Over => Err(Error::PollNotOpen),
            _ => {
                *state = State::Open(lister);
                Ok(())
            }
        }
    }
}

impl Drop for Taken<'_> {
    fn drop(&mut self) {
        if !self.returned {
            *self.poll.state.lock().unwrap() = State::Over;
        }
    }
}

impl Default for NameplatePoll {
    fn default() -> Self {
        Self::new()
    }
}

impl NameplatePoll {
    /// One that is not open yet, for a caller that has to be able to close it
    /// while it is opening. `open` comes next, once.
    pub fn new() -> Self {
        Self {
            state: Mutex::new(State::Out),
            closing: async_channel::bounded(1),
        }
    }

    /// Connect to the server, within `CONNECT_TIMEOUT`.
    pub async fn open(&self, server: &ServerConfig) -> Result<(), Error> {
        ensure_crypto_provider();
        let taken = Taken { poll: self, returned: false };
        let config = crate::app_config(server);
        let connect = async { Ok(NameplateLister::connect(&config).await?) };
        let timeout = async {
            async_io::Timer::after(CONNECT_TIMEOUT).await;
            Err(Error::ConnectTimeout)
        };
        let mut lister = self
            .unless_closed(futures_lite::future::or(connect, timeout))
            .await?;
        // A server with too much to do is slow rather than silent, and to
        // hang up on it and connect again would only give it more.
        lister.limit_silence(Some(CONNECT_TIMEOUT));
        taken.give_back(lister)
    }

    /// The nameplates claimed right now. One question at a time; a second one
    /// meanwhile is refused with `PollNotOpen`, as is any after one that
    /// failed.
    pub async fn list(&self) -> Result<Vec<String>, Error> {
        let mut lister = {
            let mut state = self.state.lock().unwrap();
            match std::mem::replace(&mut *state, State::Out) {
                State::Open(lister) => lister,
                other => {
                    *state = other;
                    return Err(Error::PollNotOpen);
                }
            }
        };
        let taken = Taken { poll: self, returned: false };
        let listed = self
            .unless_closed(async { Ok(lister.list().await?) })
            .await?;
        taken.give_back(lister)?;
        Ok(listed.into_iter().map(|n| n.to_string()).collect())
    }

    /// Close the connection. Nothing is claimed on it, so there is nothing to
    /// give back and nobody to wait for.
    pub fn close(&self) {
        self.closing.0.close();
        *self.state.lock().unwrap() = State::Over;
    }

    async fn unless_closed<T>(
        &self,
        work: impl std::future::Future<Output = Result<T, Error>>,
    ) -> Result<T, Error> {
        futures_lite::future::or(
            async {
                // Only ever ends by being closed.
                let _ = self.closing.1.recv().await;
                Err(Error::PollNotOpen)
            },
            work,
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_mailbox::TestMailbox;
    use crate::{paired_connect_send, RotationHello};
    use futures_lite::future::{or, pending, zip};
    use std::time::{Duration, Instant};

    /// Run `work`, failing the test if it takes longer than `secs`.
    fn within<T>(secs: u64, work: impl std::future::Future<Output = T>) -> T {
        async_io::block_on(or(work, async {
            async_io::Timer::after(Duration::from_secs(secs)).await;
            panic!("still going after {secs} s")
        }))
    }

    async fn wait(ms: u64) {
        async_io::Timer::after(Duration::from_millis(ms)).await;
    }

    async fn opened(server: &ServerConfig) -> NameplatePoll {
        let poll = NameplatePoll::new();
        poll.open(server).await.unwrap();
        poll
    }

    /// Wait until the server has `n` connections.
    async fn connections(mailbox: &TestMailbox, n: usize) {
        while mailbox.connections() != n {
            wait(10).await;
        }
    }

    /// A sender waiting on `code`, for as long as `during` runs.
    async fn while_claimed<T>(
        server: &ServerConfig,
        code: &str,
        during: impl std::future::Future<Output = T>,
    ) -> T {
        let hello = RotationHello { wants: false, base: "00112233445566aa".into() };
        or(
            async {
                let _ = paired_connect_send(code, server, &hello, pending::<()>()).await;
                unreachable!("nobody joins this code")
            },
            during,
        )
        .await
    }

    #[test]
    fn one_connection_sees_codes_come_and_go() {
        let mailbox = TestMailbox::start();
        let server = &mailbox.server;
        within(30, async {
            let poll = opened(server).await;
            assert!(poll.list().await.unwrap().is_empty());
            // A chat's slot numbers have 16 digits.
            let seen = while_claimed(server, "1234567890123456-aa-bb", async {
                wait(300).await;
                poll.list().await.unwrap()
            })
            .await;
            assert_eq!(seen, vec!["1234567890123456".to_string()]);
            // The sender above was dropped, and gives its code back.
            while !poll.list().await.unwrap().is_empty() {
                wait(20).await;
            }
            // Only the poll's own connection is left, and it is the first.
            connections(&mailbox, 1).await;
            poll.close();
            connections(&mailbox, 0).await;
        });
    }

    #[test]
    fn pings_that_came_between_two_questions_are_passed_over() {
        let mailbox = TestMailbox::start();
        mailbox.ping_when_idle();
        within(30, async {
            let poll = opened(&mailbox.server).await;
            for _ in 0..3 {
                wait(900).await;
                assert!(poll.list().await.unwrap().is_empty());
            }
        });
    }

    #[test]
    fn a_slow_server_is_waited_for() {
        let mailbox = TestMailbox::start();
        within(30, async {
            let poll = opened(&mailbox.server).await;
            mailbox.set_delay(Duration::from_millis(1500));
            let started = Instant::now();
            assert!(poll.list().await.unwrap().is_empty());
            assert!(started.elapsed() > Duration::from_secs(2));
            assert!(poll.list().await.is_ok());
        });
    }

    #[test]
    fn a_question_dropped_halfway_ends_the_connection() {
        let mailbox = TestMailbox::start();
        within(30, async {
            let poll = opened(&mailbox.server).await;
            mailbox.set_delay(Duration::from_millis(500));
            // As the Android app cancels.
            or(async { drop(poll.list().await) }, wait(200)).await;
            mailbox.set_delay(Duration::ZERO);
            // Its answer is still to come, so this one must not be asked.
            assert!(matches!(poll.list().await, Err(Error::PollNotOpen)));
            connections(&mailbox, 0).await;
        });
    }

    #[test]
    fn a_second_question_meanwhile_is_refused_and_does_no_harm() {
        let mailbox = TestMailbox::start();
        within(30, async {
            let poll = opened(&mailbox.server).await;
            mailbox.set_delay(Duration::from_millis(300));
            let (first, second) = zip(poll.list(), async {
                wait(100).await;
                poll.list().await
            })
            .await;
            assert!(first.is_ok());
            assert!(matches!(second, Err(Error::PollNotOpen)));
            assert!(poll.list().await.is_ok());
        });
    }

    #[test]
    fn closing_ends_a_question_that_is_still_waiting() {
        let mailbox = TestMailbox::start();
        within(30, async {
            let poll = opened(&mailbox.server).await;
            mailbox.set_delay(Duration::from_secs(5));
            let started = Instant::now();
            let (listed, ()) = zip(poll.list(), async {
                wait(200).await;
                poll.close();
            })
            .await;
            assert!(matches!(listed, Err(Error::PollNotOpen)));
            assert!(started.elapsed() < Duration::from_secs(2));
            assert!(matches!(poll.list().await, Err(Error::PollNotOpen)));
            poll.close(); // again changes nothing
        });
    }

    #[test]
    fn closing_ends_an_open_that_is_still_connecting() {
        let mailbox = TestMailbox::start();
        mailbox.set_delay(Duration::from_secs(5));
        within(30, async {
            let poll = NameplatePoll::new();
            let started = Instant::now();
            let (open, ()) = zip(poll.open(&mailbox.server), async {
                wait(200).await;
                poll.close();
            })
            .await;
            assert!(matches!(open, Err(Error::PollNotOpen)));
            assert!(started.elapsed() < Duration::from_secs(2));

            // Closed before it was even opened: it stays closed.
            let poll = NameplatePoll::new();
            poll.close();
            assert!(matches!(poll.open(&mailbox.server).await, Err(Error::PollNotOpen)));
        });
    }

    #[test]
    fn a_lost_connection_fails_the_question_and_every_one_after() {
        let mailbox = TestMailbox::start();
        within(30, async {
            let poll = opened(&mailbox.server).await;
            mailbox.hang_up_on_everyone();
            connections(&mailbox, 0).await;
            assert!(matches!(poll.list().await, Err(Error::Wormhole(_))));
            assert!(matches!(poll.list().await, Err(Error::PollNotOpen)));
            // A new one is all it takes.
            assert!(opened(&mailbox.server).await.list().await.is_ok());
        });
    }

    #[test]
    fn a_server_that_is_not_there_is_an_error() {
        // A port that was free a moment ago.
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let server = ServerConfig {
            rendezvous_url: Some(format!("ws://127.0.0.1:{port}/v1")),
            transit_url: None,
        };
        within(30, async {
            let poll = NameplatePoll::new();
            assert!(matches!(poll.open(&server).await, Err(Error::Wormhole(_))));
            assert!(matches!(poll.list().await, Err(Error::PollNotOpen)));
        });
    }
}

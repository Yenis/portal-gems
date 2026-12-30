//! Paired connections, opened in two steps so the app can store between
//! them (docs/PAIRING-ROTATION-DESIGN.md, section 16).
//!
//! A one-shot call (`send_file`, `request_receive`, ...) runs from the code
//! to the end of the transfer. Rotating the pairing secret needs a stop in
//! the middle: once the key exchange is done and both version records have
//! crossed, the app works out the next secret and stores it, and only then
//! does the payload move. So a paired connection is opened first -
//! `paired_connect_send` / `paired_connect_receive`, which stop right after
//! the version records - and the transfer is a second call on what they
//! return.
//!
//! The connection carries rotation in the version record, as a field the
//! transfer protocol does not know and every client ignores:
//!
//! ```json
//! "app_versions": { "abilities": ["transfer-v1"],
//!                   "portalgems-rotation": { "v": 1, "wants": true, "base": "b0e7b947de041978" } }
//! ```
//!
//! `base` is the fingerprint of the secret the device sends on
//! (`baseFingerprint` in packages/core), `wants` whether it asks for a
//! rotation in this exchange. The engine only carries these: whether to
//! rotate, and what to store, is decided in packages/core.

use std::future::Future;
use std::path::Path;
use std::time::Duration;

use futures_lite::future::pending;
use magic_wormhole::{
    transfer::{self, AppVersion, LooseBundle},
    transit::RelayHint,
    AppConfig, Key, KeyPurpose, Wormhole, WormholeKey,
};
use serde::{Deserialize, Serialize};

use crate::{
    ensure_crypto_provider, file_name_of, open_mailbox_as, relay_hints, request_on, send_file_on,
    send_zip_on, Error, Offer, PendingReceive, ServerConfig, StagedArchive, CONNECT_TIMEOUT,
};

/// The version record's key for rotation.
pub(crate) const ROTATION_FIELD: &str = "portalgems-rotation";

/// The HKDF label the rotation value is derived from the session key under.
pub const ROTATION_VALUE_LABEL: &str = "portalgems-rotate-value-v1";

/// How long a paired receiver on a code waits for the handshake without
/// hearing anything from the server before it gives the code up.
///
/// A nameplate stays claimed when its sender dies while waiting - killed,
/// crashed, out of battery. A receiver joins it and then waits for a
/// handshake that never comes.
///
/// It limits the silence and not the exchange. Until 1.4.8 the apps gave the
/// whole exchange 10 s, the connection included, and a slow server uses that
/// up in round trips alone: the receiver left a live sender in the middle of
/// the handshake, its claim stayed behind, and the code was `Crowded` for
/// every try after that. `WH_PAIRED_ATTEMPT_TIMEOUT_MS` in
/// native/wormhole-mini is the same limit.
pub const SILENCE_LIMIT: Duration = Duration::from_secs(10);

/// The same for the wait for the offer, once the two have met: a sender that
/// dies right after the handshake would leave the receiver waiting for ever.
///
/// Longer, because a live sender may be quiet for longer here. It stores the
/// handshake, and before it offers a file it asks a STUN server for its
/// public address, which alone may take 4 s (`transit::init` in
/// native/magic-wormhole). It costs little: a sender rarely dies just there.
pub const OFFER_SILENCE_LIMIT: Duration = Duration::from_secs(20);

/// The two limits a paired receiver runs under.
#[derive(Clone, Copy)]
struct Silence {
    handshake: Duration,
    offer: Duration,
}

/// What a device says about rotation in a paired connection.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct RotationHello {
    /// Whether it asks for a rotation in this exchange. Transfers always do;
    /// a chat only when it starts.
    pub wants: bool,
    /// The fingerprint of the secret it sends on: 16 lower-case hex digits.
    pub base: String,
}

/// What both sides learn once the key exchange and the version records are
/// done.
#[derive(Debug, Clone)]
pub struct PairedHandshake {
    /// The other device's hello; `None` when it does not know rotation (an
    /// older version, or anything else that left the field out or got it
    /// wrong).
    pub peer: Option<RotationHello>,
    /// 32 bytes both sides derive from this exchange's session key, and
    /// nobody else can: the input to the next secret.
    pub rotation_value: [u8; 32],
}

impl PairedHandshake {
    /// `rotation_value` as unpadded base64url, the encoding packages/core
    /// keeps secrets in: how both bindings hand it to the apps.
    pub fn rotation_value_base64url(&self) -> String {
        base64url(&self.rotation_value)
    }
}

/// Unpadded base64url (RFC 4648, section 5).
pub(crate) fn base64url(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | (*b as u32) << (16 - 8 * i));
        for i in 0..=chunk.len() {
            out.push(ALPHABET[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    out
}

#[derive(Serialize, Deserialize)]
struct RotationField {
    v: u32,
    wants: bool,
    base: String,
}

/// The version record of a paired connection: the transfer protocol's own,
/// with the rotation field beside it.
#[derive(Serialize)]
pub(crate) struct PairedVersion {
    #[serde(flatten)]
    app: AppVersion,
    #[serde(rename = "portalgems-rotation")]
    rotation: RotationField,
}

impl PairedVersion {
    pub(crate) fn new(hello: &RotationHello) -> Self {
        Self {
            app: AppVersion::default(),
            rotation: RotationField {
                v: 1,
                wants: hello.wants,
                base: hello.base.clone(),
            },
        }
    }
}

fn is_fingerprint(s: &str) -> bool {
    s.len() == 16 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The peer's hello, if its version record carries one this engine
/// understands. Anything else - missing, another version, malformed - is
/// read as a peer that does not rotate.
pub(crate) fn peer_hello(peer_version: &serde_json::Value) -> Option<RotationHello> {
    let field: RotationField =
        serde_json::from_value(peer_version.get(ROTATION_FIELD)?.clone()).ok()?;
    (field.v == 1 && is_fingerprint(&field.base)).then_some(RotationHello {
        wants: field.wants,
        base: field.base,
    })
}

#[derive(Debug)]
struct RotationValue;
impl KeyPurpose for RotationValue {}

/// HKDF-SHA256 of the session key, no salt, `ROTATION_VALUE_LABEL` as the
/// info, 32 bytes out.
pub(crate) fn rotation_value(session_key: &Key<WormholeKey>) -> [u8; 32] {
    let key = session_key.derive_subkey_from_purpose::<RotationValue>(ROTATION_VALUE_LABEL);
    let bytes: &[u8] = key.as_ref();
    bytes.try_into().expect("a secretbox key is 32 bytes")
}

fn paired_config(server: &ServerConfig, hello: &RotationHello) -> AppConfig<PairedVersion> {
    let base = crate::app_config(server);
    AppConfig {
        id: base.id,
        rendezvous_url: base.rendezvous_url,
        app_version: PairedVersion::new(hello),
    }
}

async fn or_cancel<T>(
    work: impl Future<Output = Result<T, Error>>,
    cancel: impl Future<Output = ()>,
) -> Result<T, Error> {
    futures_lite::future::or(work, async {
        cancel.await;
        Err(Error::Cancelled)
    })
    .await
}

/// Claim (`allocate`) or join `code`, run the key exchange and swap version
/// records. Stops there. With a `silence_limit`, a wait in which nothing is
/// heard for that long ends it, and the wormhole keeps the limit. Reaching
/// the server and taking the code has `CONNECT_TIMEOUT` instead.
async fn connect(
    code: &str,
    server: &ServerConfig,
    hello: &RotationHello,
    allocate: bool,
    silence_limit: Option<Duration>,
) -> Result<(Wormhole, Vec<RelayHint>, PairedHandshake), Error> {
    ensure_crypto_provider();
    if !is_fingerprint(&hello.base) {
        return Err(Error::InvalidFingerprint(hello.base.clone()));
    }
    let hints = relay_hints(server)?;
    let parsed = code.parse().map_err(|_| Error::InvalidCode(code.into()))?;
    let mut mailbox = open_mailbox_as(
        paired_config(server, hello),
        Some(parsed),
        allocate,
        CONNECT_TIMEOUT,
    )
    .await?;
    mailbox.limit_silence(silence_limit);
    let wormhole = Wormhole::connect(mailbox).await?;
    let handshake = PairedHandshake {
        peer: peer_hello(wormhole.peer_version()),
        rotation_value: rotation_value(wormhole.key()),
    };
    Ok((wormhole, hints, handshake))
}

/// The sending side of a paired connection, between the handshake and the
/// payload. Exactly one of its `send_*` methods, or `close`, ends it.
pub struct PairedSender {
    wormhole: Wormhole,
    relay_hints: Vec<RelayHint>,
    handshake: PairedHandshake,
}

/// The receiving side of a paired connection, between the handshake and the
/// offer. `request`, `read_text` or `close` ends it.
pub struct PairedReceiver {
    wormhole: Wormhole,
    relay_hints: Vec<RelayHint>,
    handshake: PairedHandshake,
}

/// Claim `code` as the sender and wait for the receiver, through the key
/// exchange and the version records. Nothing is offered yet.
pub async fn paired_connect_send(
    code: &str,
    server: &ServerConfig,
    hello: &RotationHello,
    cancel: impl Future<Output = ()>,
) -> Result<PairedSender, Error> {
    let (wormhole, relay_hints, handshake) =
        or_cancel(connect(code, server, hello, true, None), cancel).await?;
    Ok(PairedSender {
        wormhole,
        relay_hints,
        handshake,
    })
}

/// Join `code` as the receiver, through the key exchange and the version
/// records. The sender's offer has not been read, so nothing has been
/// acknowledged - a text included. Fails with `ConnectTimeout` once nothing
/// has been heard for `SILENCE_LIMIT`.
pub async fn paired_connect_receive(
    code: &str,
    server: &ServerConfig,
    hello: &RotationHello,
    cancel: impl Future<Output = ()>,
) -> Result<PairedReceiver, Error> {
    let limits = Silence {
        handshake: SILENCE_LIMIT,
        offer: OFFER_SILENCE_LIMIT,
    };
    connect_receive(code, server, hello, limits, cancel).await
}

/// [`paired_connect_receive`] with the limits as a parameter, for the tests.
async fn connect_receive(
    code: &str,
    server: &ServerConfig,
    hello: &RotationHello,
    limits: Silence,
    cancel: impl Future<Output = ()>,
) -> Result<PairedReceiver, Error> {
    let (mut wormhole, relay_hints, handshake) = or_cancel(
        connect(code, server, hello, false, Some(limits.handshake)),
        cancel,
    )
    .await?;
    wormhole.limit_silence(Some(limits.offer));
    Ok(PairedReceiver {
        wormhole,
        relay_hints,
        handshake,
    })
}

impl PairedSender {
    /// What the handshake told this side.
    pub fn handshake(&self) -> &PairedHandshake {
        &self.handshake
    }

    /// Offer one file and send it; returns once the receiver has
    /// acknowledged it.
    pub async fn send_file<G, H>(
        self,
        path: impl AsRef<Path>,
        on_transit: G,
        progress: H,
        cancel: impl Future<Output = ()>,
    ) -> Result<(), Error>
    where
        G: FnOnce(String),
        H: FnMut(u64, u64) + 'static,
    {
        let path = path.as_ref();
        let file_name = file_name_of(path)?;
        or_cancel(
            send_file_on(
                self.wormhole,
                self.relay_hints,
                path,
                file_name,
                on_transit,
                progress,
            ),
            cancel,
        )
        .await
    }

    /// Send a packed folder or selection (see [`crate::send_staged`]).
    pub async fn send_staged<G, H>(
        self,
        staged: StagedArchive,
        on_transit: G,
        progress: H,
        cancel: impl Future<Output = ()>,
    ) -> Result<(), Error>
    where
        G: FnOnce(String),
        H: FnMut(u64, u64) + 'static,
    {
        let work = send_zip_on(
            self.wormhole,
            self.relay_hints,
            &staged.zip_path,
            &staged.dir_name,
            staged.stats.num_files,
            staged.stats.num_bytes,
            staged.loose,
            on_transit,
            progress,
        );
        or_cancel(work, cancel).await
    }

    /// Send an already-zipped folder (see [`crate::send_zip_as_folder`]).
    #[allow(clippy::too_many_arguments)]
    pub async fn send_zip_as_folder<G, H>(
        self,
        zip_path: impl AsRef<Path>,
        dir_name: &str,
        num_files: u64,
        num_bytes: u64,
        loose: Option<LooseBundle>,
        on_transit: G,
        progress: H,
        cancel: impl Future<Output = ()>,
    ) -> Result<(), Error>
    where
        G: FnOnce(String),
        H: FnMut(u64, u64) + 'static,
    {
        let work = send_zip_on(
            self.wormhole,
            self.relay_hints,
            zip_path.as_ref(),
            dir_name,
            num_files,
            num_bytes,
            loose,
            on_transit,
            progress,
        );
        or_cancel(work, cancel).await
    }

    /// Send a text; returns once the receiver has acknowledged it.
    pub async fn send_text(
        self,
        text: &str,
        cancel: impl Future<Output = ()>,
    ) -> Result<(), Error> {
        let work = async {
            transfer::send_message(self.wormhole, text.to_owned(), pending::<()>()).await?;
            Ok(())
        };
        or_cancel(work, cancel).await
    }

    /// End the connection without offering anything: the receiver's
    /// `request` fails with this side's reason.
    pub async fn close(self) -> Result<(), Error> {
        close_with_reason(self.wormhole).await
    }
}

impl PairedReceiver {
    /// What the handshake told this side.
    pub fn handshake(&self) -> &PairedHandshake {
        &self.handshake
    }

    /// Read the sender's offer, as [`crate::request_receive`] does. A text
    /// offer is acknowledged here and arrives complete; a file offer waits
    /// for `accept` or `reject`. Fails with `ConnectTimeout` once nothing has
    /// been heard for `OFFER_SILENCE_LIMIT`. The limit ends with the offer:
    /// the transfer has none.
    pub async fn request(self, cancel: impl Future<Output = ()>) -> Result<PendingReceive, Error> {
        let mut pending = or_cancel(request_on(self.wormhole, self.relay_hints), cancel).await?;
        if let Offer::File(request) = &mut pending.offer {
            request.limit_silence(None);
        }
        Ok(pending)
    }

    /// Read a chat message, which `request` would acknowledge at once. The
    /// sender goes on waiting until the text that is returned is acknowledged
    /// or refused, so the app can look at it first, and store. A file or a
    /// folder is refused here. Fails with `ConnectTimeout` once nothing has
    /// been heard for `SILENCE_LIMIT`: before a text there is nothing that
    /// keeps a live sender quiet for longer.
    pub async fn read_text(self, cancel: impl Future<Output = ()>) -> Result<PendingText, Error> {
        self.read_text_within(SILENCE_LIMIT, cancel).await
    }

    /// [`Self::read_text`] with the limit as a parameter, for the tests.
    async fn read_text_within(
        mut self,
        limit: Duration,
        cancel: impl Future<Output = ()>,
    ) -> Result<PendingText, Error> {
        self.wormhole.limit_silence(Some(limit));
        let work = async {
            let request = transfer::request_message(self.wormhole, pending::<()>()).await?;
            Ok(PendingText { request: request.ok_or(Error::Cancelled)? })
        };
        or_cancel(work, cancel).await
    }

    /// End the connection without reading the offer: the sender's `send_*`
    /// fails with this side's reason.
    pub async fn close(self) -> Result<(), Error> {
        close_with_reason(self.wormhole).await
    }
}

/// What a sender is told when its text was refused: a message the app does
/// not take, or one it could not store the rotation of. Not `CLOSED_REASON`,
/// which the apps read as "pair the devices again".
pub const REFUSED_REASON: &str = "the message was refused";

/// A text that has arrived and not been answered. Dropping it leaves the
/// sender waiting, so end it with `acknowledge` or `refuse`.
#[must_use]
pub struct PendingText {
    request: transfer::MessageRequest,
}

impl PendingText {
    /// The text as it was sent, unchecked.
    pub fn text(&self) -> &str {
        self.request.message()
    }

    /// Tell the sender that it was delivered; returns once the server has
    /// taken that. After an error or a cancel nobody knows whether it went
    /// out. The message has arrived all the same, so the app keeps it: a
    /// sender that was not told sends it again under the same identity.
    pub async fn acknowledge(self, cancel: impl Future<Output = ()>) -> Result<(), Error> {
        Ok(self.request.acknowledge(cancel).await?)
    }

    /// Tell the sender that it was not taken: its `send_text` fails with
    /// `REFUSED_REASON`.
    pub async fn refuse(self) -> Result<(), Error> {
        Ok(self.request.refuse(REFUSED_REASON).await?)
    }
}

/// What a side that stops a paired connection tells the other.
pub const CLOSED_REASON: &str = "the paired connection was closed";

/// Closing a mailbox tells the other side nothing - it would wait until its
/// own timeout - so first send the transfer protocol's error message, which
/// ends the other side's wait with `CLOSED_REASON`, as a declined offer does.
async fn close_with_reason(mut wormhole: Wormhole) -> Result<(), Error> {
    wormhole
        .send_json(&serde_json::json!({ "error": CLOSED_REASON }))
        .await?;
    wormhole.close().await?;
    Ok(())
}

/// The nameplates currently claimed on the server: one connection, one
/// question. A receiver looking for any of many codes asks this once and
/// joins only the codes whose nameplate is listed, where joining each in
/// turn would cost a connection apiece.
pub async fn list_nameplates(server: &ServerConfig) -> Result<Vec<String>, Error> {
    ensure_crypto_provider();
    let config = crate::app_config(server);
    let work = async {
        let listed = magic_wormhole::list_nameplates(&config).await?;
        Ok(listed.into_iter().map(|n| n.to_string()).collect())
    };
    futures_lite::future::or(work, async {
        async_io::Timer::after(CONNECT_TIMEOUT).await;
        Err(Error::ConnectTimeout)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_mailbox::TestMailbox;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::Instant;

    const A: &str = "00112233445566aa";
    const B: &str = "ffeeddccbbaa9988";

    fn hello(base: &str) -> RotationHello {
        RotationHello {
            wants: true,
            base: base.into(),
        }
    }

    /// The words a sender sees when its receiver closes the connection.
    /// `errors.ts` in packages/core reads them as "out of step, pair again",
    /// so they must not drift.
    #[test]
    fn closed_reason_is_pinned() {
        assert_eq!(CLOSED_REASON, "the paired connection was closed");
    }

    /// And these must never read as those: a refused message is one that
    /// failed, on two devices that are in step.
    #[test]
    fn refused_reason_is_pinned() {
        assert_eq!(REFUSED_REASON, "the message was refused");
        assert!(!REFUSED_REASON.contains(CLOSED_REASON));
    }

    /// Run `fut`, failing the test rather than hanging it if it never ends.
    fn within<T>(secs: u64, fut: impl Future<Output = T>) -> T {
        futures_lite::future::block_on(futures_lite::future::or(fut, async move {
            async_io::Timer::after(Duration::from_secs(secs)).await;
            panic!("did not finish within {secs} s");
        }))
    }

    /// `fut`, started `ms` later. A receiver only joins a nameplate that is
    /// already claimed, so it goes second.
    async fn later<T>(ms: u64, fut: impl Future<Output = T>) -> T {
        async_io::Timer::after(Duration::from_millis(ms)).await;
        fut.await
    }

    /// Both sides of a paired connection on `code`, A sending to B.
    async fn open(server: &ServerConfig, code: &str) -> (PairedSender, PairedReceiver) {
        open_with(server, code, OFFER_SILENCE_LIMIT).await
    }

    fn both(limit: Duration) -> Silence {
        Silence {
            handshake: limit,
            offer: limit,
        }
    }

    /// [`open`], the receiver with limits of the test's choosing.
    async fn open_with(
        server: &ServerConfig,
        code: &str,
        limit: Duration,
    ) -> (PairedSender, PairedReceiver) {
        let (a, b) = (hello(A), hello(B));
        let (s, r) = futures_lite::future::zip(
            paired_connect_send(code, server, &a, pending::<()>()),
            later(
                300,
                connect_receive(code, server, &b, both(limit), pending::<()>()),
            ),
        )
        .await;
        (s.unwrap(), r.unwrap())
    }

    async fn text_across(s: PairedSender, r: PairedReceiver, text: &str) -> String {
        let (sent, got) = futures_lite::future::zip(
            s.send_text(text, pending::<()>()),
            r.request(pending::<()>()),
        )
        .await;
        sent.unwrap();
        got.unwrap().text.unwrap()
    }

    #[test]
    fn the_hellos_cross_and_both_sides_derive_the_same_value() {
        let mailbox = TestMailbox::start();
        within(30, async {
            let (s, r) = open(&mailbox.server, "4-purple-sausages").await;
            assert_eq!(s.handshake().peer, Some(hello(B)));
            assert_eq!(r.handshake().peer, Some(hello(A)));
            let first = s.handshake().rotation_value;
            assert_eq!(first, r.handshake().rotation_value);
            assert_eq!(text_across(s, r, "one").await, "one");

            // The next exchange, on the same code, has a value of its own.
            let (s, r) = open(&mailbox.server, "4-purple-sausages").await;
            assert_eq!(s.handshake().rotation_value, r.handshake().rotation_value);
            assert_ne!(s.handshake().rotation_value, first);
            assert_eq!(text_across(s, r, "two").await, "two");
        });
    }

    #[test]
    fn a_peer_without_rotation_reads_as_none_and_still_gets_through() {
        let mailbox = TestMailbox::start();
        let server = &mailbox.server;
        within(30, async {
            // An older sender: a one-shot send, no hello.
            let (sent, got) = futures_lite::future::zip(
                crate::send_text(
                    "from old",
                    Some("5-crossover-clockwork"),
                    server,
                    |_| {},
                    pending::<()>(),
                ),
                later(300, async {
                    let r = paired_connect_receive(
                        "5-crossover-clockwork",
                        server,
                        &hello(B),
                        pending::<()>(),
                    )
                    .await?;
                    assert_eq!(r.handshake().peer, None);
                    r.request(pending::<()>()).await
                }),
            )
            .await;
            sent.unwrap();
            assert_eq!(got.unwrap().text.as_deref(), Some("from old"));

            // An older receiver: it reads past the field it does not know.
            let (sent, got) = futures_lite::future::zip(
                async {
                    let s = paired_connect_send(
                        "6-crossover-clockwork",
                        server,
                        &hello(A),
                        pending::<()>(),
                    )
                    .await?;
                    assert_eq!(s.handshake().peer, None);
                    s.send_text("to old", pending::<()>()).await
                },
                later(
                    300,
                    crate::request_receive("6-crossover-clockwork", server, pending::<()>()),
                ),
            )
            .await;
            sent.unwrap();
            assert_eq!(got.unwrap().text.as_deref(), Some("to old"));
        });
    }

    #[test]
    fn a_paired_text_is_not_acknowledged_before_the_receiver_asks() {
        // The receiver stores the handshake between connecting and
        // `request`; the sender must still be waiting then, or it could
        // move on before the receiver has stored anything.
        let mailbox = TestMailbox::start();
        let asked = Arc::new(AtomicBool::new(false));
        within(30, async {
            let (s, r) = open(&mailbox.server, "7-purple-sausages").await;
            let asked_r = asked.clone();
            let (sent, got) = futures_lite::future::zip(
                async {
                    s.send_text("wait for it", pending::<()>()).await?;
                    Ok::<bool, Error>(asked.load(Ordering::SeqCst))
                },
                async move {
                    async_io::Timer::after(Duration::from_millis(1000)).await;
                    asked_r.store(true, Ordering::SeqCst);
                    r.request(pending::<()>()).await
                },
            )
            .await;
            assert!(
                sent.unwrap(),
                "the sender finished before the receiver asked"
            );
            assert_eq!(got.unwrap().text.as_deref(), Some("wait for it"));
        });
    }

    /// The words of an exchange that must have failed.
    fn failure<T>(result: Result<T, Error>) -> String {
        match result {
            Ok(_) => panic!("must fail"),
            Err(e) => e.to_string(),
        }
    }

    #[test]
    fn a_message_is_acknowledged_when_the_app_says_so_and_not_before() {
        let mailbox = TestMailbox::start();
        let stored = Arc::new(AtomicBool::new(false));
        within(30, async {
            let (s, r) = open(&mailbox.server, "31-purple-sausages").await;
            let ((), text) = futures_lite::future::zip(
                async {
                    s.send_text("store me first", pending::<()>()).await.unwrap();
                    assert!(stored.load(Ordering::SeqCst), "delivered too early");
                },
                async {
                    let got = r.read_text(pending::<()>()).await.unwrap();
                    let text = got.text().to_owned();
                    // The app stores here, for longer than an
                    // acknowledgement sent too early needs to arrive.
                    async_io::Timer::after(Duration::from_millis(1000)).await;
                    stored.store(true, Ordering::SeqCst);
                    got.acknowledge(pending::<()>()).await.unwrap();
                    text
                },
            )
            .await;
            assert_eq!(text, "store me first");
            nothing_claimed_within(&mailbox.server, 5).await;
        });
    }

    #[test]
    fn a_refused_message_fails_at_the_sender_with_the_reason() {
        let mailbox = TestMailbox::start();
        within(30, async {
            let (s, r) = open(&mailbox.server, "32-purple-sausages").await;
            let (sent, refused) = futures_lite::future::zip(
                s.send_text("not a chat message", pending::<()>()),
                async { r.read_text(pending::<()>()).await?.refuse().await },
            )
            .await;
            refused.unwrap();
            let err = failure(sent);
            assert!(err.contains(REFUSED_REASON), "{err}");
            nothing_claimed_within(&mailbox.server, 5).await;
        });
    }

    #[test]
    fn a_file_or_a_folder_is_refused_where_a_message_is_expected() {
        let mailbox = TestMailbox::start();
        let server = ServerConfig {
            transit_url: Some("tcp://127.0.0.1:9".into()),
            ..mailbox.server.clone()
        };
        let dir = std::env::temp_dir().join(format!("pg-paired-refuse-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // The engine does not look into an archive it is told is one.
        let path = dir.join("note.zip");
        std::fs::write(&path, [7u8; 5000]).unwrap();
        within(30, async {
            // Boxed: unoptimised, two whole connections overflow the stack.
            let file = Box::pin(async {
                let (s, r) = open(&server, "33-purple-sausages").await;
                futures_lite::future::zip(
                    s.send_file(&path, |_| {}, |_, _| {}, pending::<()>()),
                    r.read_text(pending::<()>()),
                )
                .await
            });
            let folder = Box::pin(async {
                let (s, r) = open(&server, "34-purple-sausages").await;
                futures_lite::future::zip(
                    s.send_zip_as_folder(
                        &path, "notes", 1, 5000, None, |_| {}, |_, _| {}, pending::<()>(),
                    ),
                    r.read_text(pending::<()>()),
                )
                .await
            });
            let (file, folder) = futures_lite::future::zip(file, folder).await;
            for (sent, got) in [file, folder] {
                let unsupported = transfer::TransferError::UnsupportedOffer.to_string();
                assert_eq!(failure(got), unsupported);
                let err = failure(sent);
                assert!(err.contains(&unsupported), "{err}");
            }
            nothing_claimed_within(&server, 5).await;
        });
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_sender_that_closes_is_heard_where_a_message_is_expected() {
        let mailbox = TestMailbox::start();
        within(30, async {
            let (s, r) = open(&mailbox.server, "35-purple-sausages").await;
            let (closed, got) =
                futures_lite::future::zip(s.close(), r.read_text(pending::<()>())).await;
            closed.unwrap();
            let err = failure(got);
            assert!(err.contains(CLOSED_REASON), "{err}");
        });
    }

    #[test]
    fn a_message_that_never_comes_is_given_up_on() {
        // The connection still has the longer limit of a file's offer, so
        // this also shows that a message has its own.
        let limit = Duration::from_millis(1000);
        let mailbox = TestMailbox::start();
        mailbox.ping_when_idle();
        within(30, async {
            let (s, r) = open(&mailbox.server, "36-purple-sausages").await;
            drop(s);
            let started = Instant::now();
            let got = r.read_text_within(limit, pending::<()>()).await;
            assert!(matches!(got, Err(Error::ConnectTimeout)));
            let took = started.elapsed();
            assert!(took >= limit && took < 3 * limit, "{took:?}");
        });
    }

    #[test]
    fn an_acknowledgement_cancelled_at_once_does_not_go_out() {
        let mailbox = TestMailbox::start();
        within(30, async {
            let (s, r) = open(&mailbox.server, "37-purple-sausages").await;
            let sending = async {
                s.send_text("cancelled", pending::<()>()).await.unwrap();
                panic!("nobody acknowledged this");
            };
            let receiving = async {
                let got = r.read_text(pending::<()>()).await.unwrap();
                let answered = got.acknowledge(std::future::ready(())).await;
                assert!(matches!(answered, Err(Error::Cancelled)));
                async_io::Timer::after(Duration::from_millis(1000)).await;
            };
            futures_lite::future::or(receiving, sending).await;
        });
    }

    #[test]
    fn a_cancel_after_the_acknowledgement_only_cuts_the_goodbye_short() {
        let mailbox = TestMailbox::start();
        within(30, async {
            let (s, r) = open(&mailbox.server, "38-purple-sausages").await;
            let (sent, ()) = futures_lite::future::zip(
                s.send_text("delivered", pending::<()>()),
                async {
                    let got = r.read_text(pending::<()>()).await.unwrap();
                    // The server confirms the acknowledgement after 2 s, and
                    // would take until 4 s for the goodbye.
                    mailbox.set_delay(Duration::from_secs(2));
                    let started = Instant::now();
                    got.acknowledge(later(3000, async {})).await.unwrap();
                    let took = started.elapsed().as_millis();
                    assert!((3000..3900).contains(&took), "{took} ms");
                    mailbox.set_delay(Duration::ZERO);
                },
            )
            .await;
            sent.unwrap();
        });
    }

    #[test]
    fn a_message_whose_receiver_left_goes_out_again_on_a_new_code() {
        let mailbox = TestMailbox::start();
        within(30, async {
            // It arrives, but the app is gone before it has answered.
            let (s, r) = open(&mailbox.server, "39-purple-sausages").await;
            let waiting = async {
                s.send_text("same words", pending::<()>()).await.unwrap();
                panic!("nobody acknowledged this");
            };
            let leaving = async {
                drop(r.read_text(pending::<()>()).await.unwrap());
                async_io::Timer::after(Duration::from_millis(500)).await;
            };
            futures_lite::future::or(leaving, waiting).await;

            let (s, r) = open(&mailbox.server, "40-purple-sausages").await;
            let (sent, text) = message_across(s, r, "same words").await;
            sent.unwrap();
            assert_eq!(text, "same words");
            nothing_claimed_within(&mailbox.server, 5).await;
        });
    }

    async fn message_across(
        s: PairedSender,
        r: PairedReceiver,
        text: &str,
    ) -> (Result<(), Error>, String) {
        futures_lite::future::zip(s.send_text(text, pending::<()>()), async {
            let got = r.read_text(pending::<()>()).await.unwrap();
            let text = got.text().to_owned();
            got.acknowledge(pending::<()>()).await.unwrap();
            text
        })
        .await
    }

    #[test]
    fn two_devices_send_to_each_other_at_once() {
        let mailbox = TestMailbox::start();
        within(30, async {
            // Boxed: unoptimised, two whole connections overflow the stack.
            let one_way = |code: &'static str, text: &'static str| {
                let server = &mailbox.server;
                Box::pin(async move {
                    let (s, r) = open(server, code).await;
                    message_across(s, r, text).await
                })
            };
            let ((sent_a, got_a), (sent_b, got_b)) = futures_lite::future::zip(
                one_way("1166660715702068-fb228cc070-1973f168bd", "from the first"),
                one_way("1084644124127661-5f8524cc3b-9b9a785e63", "from the second"),
            )
            .await;
            sent_a.unwrap();
            sent_b.unwrap();
            assert_eq!((got_a.as_str(), got_b.as_str()), ("from the first", "from the second"));
        });
    }

    #[test]
    fn a_paired_file_arrives() {
        let mailbox = TestMailbox::start();
        // No relay: the two sides meet directly on this machine.
        let server = ServerConfig {
            transit_url: Some("tcp://127.0.0.1:9".into()),
            ..mailbox.server.clone()
        };
        let dir = std::env::temp_dir().join(format!("pg-paired-file-{}", std::process::id()));
        let (out, inbox) = (dir.join("out"), dir.join("in"));
        std::fs::create_dir_all(&out).unwrap();
        std::fs::create_dir_all(&inbox).unwrap();
        let body: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(out.join("photo.bin"), &body).unwrap();
        within(60, async {
            let (s, r) = open(&server, "8-purple-sausages").await;
            let (sent, saved) = futures_lite::future::zip(
                s.send_file(out.join("photo.bin"), |_| {}, |_, _| {}, pending::<()>()),
                async {
                    let offer = r.request(pending::<()>()).await?;
                    assert_eq!(offer.file_name, "photo.bin");
                    offer
                        .accept(&inbox, |_| {}, |_, _| {}, pending::<()>())
                        .await
                },
            )
            .await;
            sent.unwrap();
            assert_eq!(std::fs::read(saved.unwrap()).unwrap(), body);
        });
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Cancelled by the signal, as the desktop does it. The engine used to
    /// report success and leave the part that had arrived, which the desktop
    /// then saved as the file - over an existing one, if asked to replace it.
    #[test]
    fn a_receive_cancelled_by_signal_is_an_error_and_leaves_nothing() {
        let mailbox = TestMailbox::start();
        let server = ServerConfig {
            transit_url: Some("tcp://127.0.0.1:9".into()),
            ..mailbox.server.clone()
        };
        let dir = std::env::temp_dir().join(format!("pg-paired-cut-{}", std::process::id()));
        let (out, inbox) = (dir.join("out"), dir.join("in"));
        std::fs::create_dir_all(&out).unwrap();
        std::fs::create_dir_all(&inbox).unwrap();
        // Too much to cross before the cancel is noticed.
        std::fs::write(out.join("big.bin"), vec![7u8; 64_000_000]).unwrap();
        within(60, async {
            let (s, r) = open(&server, "15-purple-sausages").await;
            let (cut, cancel) = async_channel::bounded::<()>(1);
            let (sent, saved) = futures_lite::future::zip(
                s.send_file(out.join("big.bin"), |_| {}, |_, _| {}, pending::<()>()),
                async {
                    let offer = r.request(pending::<()>()).await?;
                    let on_bytes = move |done: u64, _: u64| {
                        if done > 0 {
                            let _ = cut.try_send(());
                        }
                    };
                    offer
                        .accept(&inbox, |_| {}, on_bytes, async move {
                            let _ = cancel.recv().await;
                        })
                        .await
                },
            )
            .await;
            assert!(matches!(saved, Err(Error::Cancelled)), "{saved:?}");
            // The sender hears about it, and does not think it was delivered.
            assert!(sent.is_err());
            let left: Vec<_> = std::fs::read_dir(&inbox).unwrap().collect();
            assert!(left.is_empty(), "left behind: {left:?}");
        });
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn closing_after_the_handshake_ends_the_other_side_with_the_reason() {
        let mailbox = TestMailbox::start();
        within(30, async {
            let (s, r) = open(&mailbox.server, "9-purple-sausages").await;
            let (closed, got) =
                futures_lite::future::zip(s.close(), r.request(pending::<()>())).await;
            closed.unwrap();
            let Err(err) = got else {
                panic!("the receiver must fail")
            };
            let err = err.to_string();
            assert!(err.contains(CLOSED_REASON), "{err}");

            let (s, r) = open(&mailbox.server, "9-purple-sausages").await;
            let (sent, closed) =
                futures_lite::future::zip(s.send_text("never read", pending::<()>()), r.close())
                    .await;
            closed.unwrap();
            let Err(err) = sent else {
                panic!("the sender must fail")
            };
            let err = err.to_string();
            assert!(err.contains(CLOSED_REASON), "{err}");
        });
    }

    #[test]
    fn a_bad_fingerprint_is_refused_before_connecting() {
        let mailbox = TestMailbox::start();
        for bad in ["", "00112233445566", "00112233445566AA", "00112233445566zz"] {
            let opened = within(
                5,
                paired_connect_send(
                    "3-purple-sausages",
                    &mailbox.server,
                    &hello(bad),
                    pending::<()>(),
                ),
            );
            assert!(matches!(opened, Err(Error::InvalidFingerprint(_))), "{bad}");
        }
    }

    #[test]
    fn a_hello_this_engine_does_not_understand_reads_as_none() {
        let with = |field: serde_json::Value| serde_json::json!({ "abilities": [], ROTATION_FIELD: field });
        assert_eq!(
            peer_hello(&with(
                serde_json::json!({ "v": 1, "wants": false, "base": A })
            )),
            Some(RotationHello {
                wants: false,
                base: A.into()
            })
        );
        assert_eq!(peer_hello(&serde_json::json!({ "abilities": [] })), None);
        assert_eq!(
            peer_hello(&with(
                serde_json::json!({ "v": 2, "wants": true, "base": A })
            )),
            None
        );
        assert_eq!(
            peer_hello(&with(
                serde_json::json!({ "v": 1, "wants": true, "base": "short" })
            )),
            None
        );
        assert_eq!(
            peer_hello(&with(serde_json::json!({ "v": 1, "base": A }))),
            None
        );
        assert_eq!(peer_hello(&with(serde_json::json!("nonsense"))), None);
    }

    #[test]
    fn the_version_record_is_as_documented_and_fits_symbian() {
        // The record as it goes on the wire, inside the versions message.
        let record = serde_json::to_value(PairedVersion::new(&hello(A))).unwrap();
        assert_eq!(
            record,
            serde_json::json!({
                "abilities": ["transfer-v1"],
                "portalgems-rotation": { "v": 1, "wants": true, "base": A },
            })
        );
        // The Symbian client decrypts the peer's versions message into 512
        // bytes (native/wormhole-mini/src/mailbox.c, wh_mailbox_version).
        let message = serde_json::json!({ "abilities": [], "app_versions": record });
        let size = serde_json::to_vec(&message).unwrap().len();
        assert!(size < 256, "{size} bytes");
    }

    #[test]
    fn the_rotation_value_matches_the_frozen_v1_vector() {
        // Cross-checked against an independent Python HKDF (hmac/hashlib):
        // HKDF-SHA256(ikm = bytes 0..32, no salt, info = the label), 32 bytes.
        let bytes: [u8; 32] = std::array::from_fn(|i| i as u8);
        let key: Key<WormholeKey> = Key::new(Box::new(bytes.into()));
        let value: String = rotation_value(&key)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        assert_eq!(
            value,
            "2362ec6a7f208ca9cecd46b7a9060c52e8155953df05436a92cde7541a4fd141"
        );
    }

    #[test]
    fn base64url_matches_the_encoding_core_reads() {
        // packages/core: toBase64Url(bytes 0..32) in pairing.test.ts.
        let bytes: Vec<u8> = (0u8..32).collect();
        assert_eq!(base64url(&bytes), "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8");
        assert_eq!(base64url(b""), "");
        assert_eq!(base64url(b"f"), "Zg");
        assert_eq!(base64url(b"fo"), "Zm8");
        assert_eq!(base64url(b"foo"), "Zm9v");
        assert_eq!(base64url(&[0xfb, 0xff]), "-_8");
    }

    #[test]
    fn list_nameplates_sees_a_claimed_code_and_no_other() {
        let mailbox = TestMailbox::start();
        let server = &mailbox.server;
        within(30, async {
            assert!(list_nameplates(server).await.unwrap().is_empty());
            // A sender waits on its code; list while it does.
            let listed = futures_lite::future::or(
                async {
                    let _ = paired_connect_send(
                        "42-purple-sausages",
                        server,
                        &hello(A),
                        pending::<()>(),
                    )
                    .await;
                    unreachable!("nobody joins this code");
                },
                later(300, list_nameplates(server)),
            )
            .await
            .unwrap();
            assert_eq!(listed, vec!["42".to_string()]);
        });
    }

    /// A send on `code` abandoned after `ms` by dropping its future, as the
    /// Android app cancels.
    async fn sender_dropped(server: &ServerConfig, code: &str, ms: u64) {
        futures_lite::future::or(
            async {
                let _ = paired_connect_send(code, server, &hello(A), pending::<()>()).await;
                unreachable!("nobody joins this code in time");
            },
            async {
                async_io::Timer::after(Duration::from_millis(ms)).await;
            },
        )
        .await;
    }

    /// A sender that claims `code` and dies after `ms`, its claim left behind:
    /// the server never hears the goodbye, as from a crash or a lost network.
    async fn sender_that_dies(mailbox: &TestMailbox, code: &str, ms: u64) {
        mailbox.lose_goodbyes(true);
        sender_dropped(&mailbox.server, code, ms).await;
        async_io::Timer::after(Duration::from_millis(300)).await;
        mailbox.lose_goodbyes(false);
    }

    /// Wait for the server to have no nameplates, for at most `secs`.
    async fn nothing_claimed_within(server: &ServerConfig, secs: u64) {
        let deadline = Instant::now() + Duration::from_secs(secs);
        loop {
            let left = list_nameplates(server).await.unwrap();
            if left.is_empty() {
                return;
            }
            assert!(Instant::now() < deadline, "still claimed: {left:?}");
            async_io::Timer::after(Duration::from_millis(50)).await;
        }
    }

    #[test]
    fn a_cancelled_send_gives_its_code_back() {
        let mailbox = TestMailbox::start();
        let server = &mailbox.server;
        within(30, async {
            // Cancelled by the signal, as on the desktop.
            let cancelled = paired_connect_send(
                "21-purple-sausages",
                server,
                &hello(A),
                later(300, std::future::ready(())),
            )
            .await;
            assert!(matches!(cancelled, Err(Error::Cancelled)));
            nothing_claimed_within(server, 5).await;

            // Cancelled by dropping the future, as on Android.
            sender_dropped(server, "21-purple-sausages", 300).await;
            nothing_claimed_within(server, 5).await;

            // A receiver hears at once that nobody is there, where it used to
            // sit out the silence limit on the dead code.
            let started = Instant::now();
            let joined = paired_connect_receive(
                "21-purple-sausages",
                server,
                &hello(B),
                pending::<()>(),
            )
            .await;
            assert!(joined.is_err());
            assert!(started.elapsed() < Duration::from_secs(2));

            // And the same code still works for the next send.
            let (s, r) = open(server, "21-purple-sausages").await;
            assert_eq!(text_across(s, r, "again").await, "again");
        });
    }

    #[test]
    fn a_cancelled_one_time_code_is_given_back() {
        let mailbox = TestMailbox::start();
        let server = &mailbox.server;
        within(30, async {
            for code in [None, Some("22-purple-sausages")] {
                let sent = crate::send_text(
                    "nobody comes",
                    code,
                    server,
                    |_| {},
                    later(300, std::future::ready(())),
                )
                .await;
                assert!(matches!(sent, Err(Error::Cancelled)));
                nothing_claimed_within(server, 5).await;
            }
        });
    }

    #[test]
    fn a_send_cancelled_while_it_is_still_claiming_leaves_nothing() {
        // Every message from the server takes 100 ms, and the send is cut at
        // each point on the way: before the claim, while it is unanswered,
        // while the mailbox opens, and waiting. A nameplate taken by a claim
        // whose answer nobody read must come back as well.
        let mailbox = TestMailbox::start();
        let server = &mailbox.server;
        within(60, async {
            mailbox.set_delay(Duration::from_millis(100));
            for ms in (30..=1000).step_by(60) {
                let code = format!("{}-purple-sausages", 3000 + ms);
                sender_dropped(server, &code, ms).await;
                // The same with the server choosing the nameplate.
                let sent = crate::send_text(
                    "nobody comes",
                    None,
                    server,
                    |_| {},
                    later(ms, std::future::ready(())),
                )
                .await;
                assert!(matches!(sent, Err(Error::Cancelled)));
            }
            mailbox.set_delay(Duration::ZERO);
            // A claim cut before it reached the server may still arrive.
            async_io::Timer::after(Duration::from_millis(500)).await;
            nothing_claimed_within(server, 5).await;
        });
    }

    #[test]
    fn a_receiver_that_leaves_takes_only_its_own_claim() {
        // The sender is still there, so the code must still be listed - and
        // its wait must not end because a receiver came and went.
        let mailbox = TestMailbox::start();
        let server = &mailbox.server;
        within(30, async {
            mailbox.set_delay(Duration::from_millis(100));
            let sender = async {
                let waited =
                    crate::send_text("hi", Some("23-purple-sausages"), server, |_| {}, pending::<()>())
                        .await;
                panic!("the sender must still be waiting, got {waited:?}");
            };
            let receiver = async {
                async_io::Timer::after(Duration::from_millis(1200)).await;
                // Cut after its claim and before it has said anything: a
                // paired receive joins with list, claim, open, then speaks.
                let joined = paired_connect_receive(
                    "23-purple-sausages",
                    server,
                    &hello(B),
                    later(650, std::future::ready(())),
                )
                .await;
                assert!(matches!(joined, Err(Error::Cancelled)));
                mailbox.set_delay(Duration::ZERO);
                async_io::Timer::after(Duration::from_millis(700)).await;
                let listed = list_nameplates(server).await.unwrap();
                // Proof that it had claimed: the server has seen two devices
                // on this code and refuses a third.
                let third = paired_connect_receive(
                    "23-purple-sausages",
                    server,
                    &hello(B),
                    pending::<()>(),
                )
                .await;
                assert!(matches!(third, Err(Error::Crowded)));
                listed
            };
            let listed = futures_lite::future::or(sender, receiver).await;
            assert_eq!(listed, vec!["23".to_string()]);
        });
    }

    #[test]
    fn a_slow_server_does_not_end_a_live_exchange() {
        // The limit is shorter than the exchange and longer than any one
        // silence in it. A limit on the exchange as a whole fails here: that
        // was the fault in 1.4.8, with 10 s and round trips of 3 s.
        let limit = Duration::from_millis(1500);
        let mailbox = TestMailbox::start();
        let server = &mailbox.server;
        within(60, async {
            let a = hello(A);
            let (s, (r, took)) = futures_lite::future::zip(
                paired_connect_send("11-purple-sausages", server, &a, pending::<()>()),
                later(300, async {
                    mailbox.set_delay(Duration::from_millis(300));
                    let started = Instant::now();
                    let r = connect_receive(
                        "11-purple-sausages",
                        server,
                        &hello(B),
                        both(limit),
                        pending::<()>(),
                    )
                    .await
                    .unwrap();
                    (r, started.elapsed())
                }),
            )
            .await;
            assert!(took > 2 * limit, "too quick to prove anything: {took:?}");
            assert_eq!(text_across(s.unwrap(), r, "slowly").await, "slowly");
        });
    }

    #[test]
    fn a_code_left_by_a_dead_sender_is_given_up_on() {
        let limit = Duration::from_millis(1000);
        let mailbox = TestMailbox::start();
        // Pings say the server is there, not that anyone is on the code.
        mailbox.ping_when_idle();
        let server = &mailbox.server;
        within(30, async {
            sender_that_dies(&mailbox, "12-purple-sausages", 300).await;
            let b = hello(B);
            let join = || {
                connect_receive(
                    "12-purple-sausages",
                    server,
                    &b,
                    both(limit),
                    pending::<()>(),
                )
            };
            let started = Instant::now();
            let first = join().await;
            assert!(matches!(first, Err(Error::ConnectTimeout)));
            let took = started.elapsed();
            assert!(took >= limit && took < 3 * limit, "{took:?}");
            // The server counts it as the second device on the code, so
            // another look costs nothing.
            assert!(matches!(join().await, Err(Error::Crowded)));
        });
    }

    #[test]
    fn a_sender_gone_after_the_handshake_is_given_up_on() {
        let limit = Duration::from_millis(1000);
        let mailbox = TestMailbox::start();
        mailbox.ping_when_idle();
        within(30, async {
            let (s, r) = open_with(&mailbox.server, "13-purple-sausages", limit).await;
            drop(s);
            let started = Instant::now();
            let got = r.request(pending::<()>()).await;
            assert!(matches!(got, Err(Error::ConnectTimeout)));
            let took = started.elapsed();
            assert!(took >= limit && took < 3 * limit, "{took:?}");
        });
    }

    #[test]
    fn the_limit_ends_with_the_offer() {
        // Longer than the sender's STUN lookup before the offer can take.
        let limit = Duration::from_secs(6);
        let mailbox = TestMailbox::start();
        let server = ServerConfig {
            transit_url: Some("tcp://127.0.0.1:9".into()),
            ..mailbox.server.clone()
        };
        let dir = std::env::temp_dir().join(format!("pg-paired-limit-{}", std::process::id()));
        let (out, inbox) = (dir.join("out"), dir.join("in"));
        std::fs::create_dir_all(&out).unwrap();
        std::fs::create_dir_all(&inbox).unwrap();
        std::fs::write(out.join("note.bin"), [7u8; 5000]).unwrap();
        within(60, async {
            let (s, r) = open_with(&server, "14-purple-sausages", limit).await;
            let (sent, saved) = futures_lite::future::zip(
                s.send_file(out.join("note.bin"), |_| {}, |_, _| {}, pending::<()>()),
                async {
                    let offer = r.request(pending::<()>()).await?;
                    // The server goes quiet once for longer than the limit:
                    // its next message on each connection, and no other.
                    mailbox.set_delay(limit + Duration::from_secs(1));
                    let quick_again = later(500, async {
                        mailbox.set_delay(Duration::ZERO);
                    });
                    let accept = offer.accept(&inbox, |_| {}, |_, _| {}, pending::<()>());
                    let started = Instant::now();
                    let (saved, ()) = futures_lite::future::zip(accept, quick_again).await;
                    assert!(started.elapsed() > limit, "the server was never quiet");
                    saved
                },
            )
            .await;
            sent.unwrap();
            assert_eq!(std::fs::read(saved.unwrap()).unwrap(), [7u8; 5000]);
        });
        std::fs::remove_dir_all(&dir).ok();
    }
}

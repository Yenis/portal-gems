//! Implementation of the Client-to-Server part
//!
//! Wormhole builds upon this, so you usually don't need to bother.

#[cfg(not(target_family = "wasm"))]
use async_tungstenite::tungstenite as ws2;
use futures::prelude::*;
use std::collections::VecDeque;

use crate::core::{
    AppID, EncryptedMessage, Mailbox, Mood, MySide, Nameplate, Phase,
    server_messages::{InboundMessage, OutboundMessage, PermissionRequired, SubmitPermission},
};

/// Some rendezvous server you might use.
///
/// Two applications that want to communicate with each other *must* use the same rendezvous server.
pub const DEFAULT_RENDEZVOUS_SERVER: &str = "ws://relay.magic-wormhole.io:4000/v1";

/// An error occurred when connecting to the rendezvous server
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum RendezvousError {
    /// Some deserialization went wrong, we probably got some garbage
    #[error("Corrupt message received")]
    ProtocolJson(
        #[from]
        #[source]
        serde_json::Error,
    ),
    /// A generic string message for "something went wrong", i.e.
    /// the server sent some bullshit message order
    #[error("Protocol error: {}", _0)]
    Protocol(Box<str>),
    /// The server sent us an error message
    #[error("Received error message from server: {}", _0)]
    Server(Box<str>),
    /// Server wants a login permission, but we don't suppport any of these
    #[error(
        "Server wants one of {:?} for permissions, but we don't suppport any of these",
        _0
    )]
    Login(Vec<String>),
    #[cfg(not(target_family = "wasm"))]
    /// Websocket I/O error
    #[error("Websocket I/O error")]
    IO(#[source] Box<ws2::Error>),
    /// Websocket I/O error
    #[cfg(target_family = "wasm")]
    #[error("Websocket IO error")]
    IO(#[source] Box<ws_stream_wasm::WsErr>),
    /// Nothing was heard from the server for as long as
    /// [`Wormhole::limit_silence`](crate::Wormhole::limit_silence) allows
    #[error("Nothing heard from the server for {:?}", _0)]
    Silent(std::time::Duration),
}

impl RendezvousError {
    pub(self) fn protocol(error: impl Into<Box<str>>) -> Self {
        Self::Protocol(error.into())
    }

    pub(self) fn invalid_message(expected: &str, got: impl std::fmt::Debug) -> Self {
        Self::protocol(format!(
            "Unexpected message (protocol error): Expected '{expected}', but got: {got:?}"
        ))
    }

    pub(self) fn server(error: impl Into<Box<str>>) -> Self {
        Self::Server(error.into())
    }
}

#[cfg(not(target_family = "wasm"))]
impl From<ws2::Error> for RendezvousError {
    fn from(value: ws2::Error) -> Self {
        Self::IO(Box::new(value))
    }
}

#[cfg(target_family = "wasm")]
impl From<ws_stream_wasm::WsErr> for RendezvousError {
    fn from(value: ws_stream_wasm::WsErr) -> Self {
        Self::IO(Box::new(value))
    }
}

type MessageQueue = VecDeque<EncryptedMessage>;

#[derive(Clone, Debug, derive_more::Display)]
#[display("{:?}", _0)]
struct NameplateList(Vec<Nameplate>);

#[cfg(not(target_family = "wasm"))]
struct WsConnection {
    connection: async_tungstenite::WebSocketStream<async_tungstenite::smol::ConnectStream>,
    silence_limit: Option<std::time::Duration>,
}

#[cfg(target_family = "wasm")]
struct WsConnection {
    connection: ws_stream_wasm::WsStream,
    meta: ws_stream_wasm::WsMeta,
    silence_limit: Option<std::time::Duration>,
}

impl WsConnection {
    #[cfg(not(target_family = "wasm"))]
    async fn send_message(
        &mut self,
        message: &OutboundMessage,
        queue: Option<&mut MessageQueue>,
    ) -> Result<(), RendezvousError> {
        tracing::debug!("Sending {}", message);
        self.connection
            .send(ws2::Message::text(serde_json::to_string(message).unwrap()))
            .await?;
        self.receive_ack(queue).await?;
        Ok(())
    }

    #[cfg(target_family = "wasm")]
    async fn send_message(
        &mut self,
        message: &OutboundMessage,
        queue: Option<&mut MessageQueue>,
    ) -> Result<(), RendezvousError> {
        tracing::debug!("Sending {:?}", message);
        self.connection
            .send(ws_stream_wasm::WsMessage::Text(
                serde_json::to_string(message).unwrap(),
            ))
            .await?;
        self.receive_ack(queue).await?;
        Ok(())
    }

    async fn receive_ack(
        &mut self,
        mut queue: Option<&mut MessageQueue>,
    ) -> Result<(), RendezvousError> {
        loop {
            let message = self.receive_message().await?;
            match message {
                Some(InboundMessage::Ack) => break,
                Some(InboundMessage::Message(message)) => match &mut queue {
                    Some(queue) => {
                        queue.push_back(message);
                    },
                    None => {
                        return Err(RendezvousError::protocol(
                            "Received peer message, but haven't opened the mailbox yet",
                        ));
                    },
                },
                Some(other) => {
                    return Err(RendezvousError::protocol(format!(
                        "Got unexpected message type from server '{other}'"
                    )));
                },
                None => continue,
            }
        }
        Ok(())
    }

    async fn receive_reply(
        &mut self,
        mut queue: Option<&mut MessageQueue>,
    ) -> Result<RendezvousReply, RendezvousError> {
        loop {
            let message = self.receive_message().await?;
            match message {
                Some(InboundMessage::Allocated { nameplate }) => {
                    break Ok(RendezvousReply::Allocated(nameplate));
                },
                Some(InboundMessage::Released) => break Ok(RendezvousReply::Released),
                Some(InboundMessage::Claimed { mailbox }) => {
                    break Ok(RendezvousReply::Claimed(mailbox));
                },
                Some(InboundMessage::Closed) => break Ok(RendezvousReply::Closed),
                Some(InboundMessage::Message(message)) => match &mut queue {
                    Some(queue) => {
                        queue.push_back(message);
                    },
                    None => {
                        break Err(RendezvousError::protocol(
                            "Received peer message, but haven't opened the mailbox yet",
                        ));
                    },
                },
                Some(InboundMessage::Error { error, orig: _ }) => {
                    break Err(RendezvousError::Server(error.into()));
                },
                Some(InboundMessage::Nameplates { nameplates }) => {
                    break Ok(RendezvousReply::Nameplates(NameplateList(nameplates)));
                },
                Some(other) => {
                    break Err(RendezvousError::protocol(format!(
                        "Got unexpected message type from server '{other}'"
                    )));
                },
                None => (/*continue*/),
            }
        }
    }

    async fn receive_message_some(&mut self) -> Result<InboundMessage, RendezvousError> {
        loop {
            if let Some(message) = self.receive_message().await? {
                break Ok(message);
            }
        }
    }

    /// The next message, waiting no longer than `silence_limit` for it when
    /// there is one. (PortalGems patch.) Each wait has the whole limit, so a
    /// slow server is never cut off while it keeps answering. Pings and
    /// messages of an unknown type are not an answer: they are skipped
    /// inside the wait, or a server that pings would keep it open for ever.
    async fn receive_message(&mut self) -> Result<Option<InboundMessage>, RendezvousError> {
        let Some(limit) = self.silence_limit else {
            return self.read_message().await;
        };
        crate::util::timeout(limit, async {
            loop {
                if let Some(message) = self.read_message().await? {
                    break Ok(Some(message));
                }
            }
        })
        .await
        .unwrap_or(Err(RendezvousError::Silent(limit)))
    }

    #[cfg(not(target_family = "wasm"))]
    async fn read_message(&mut self) -> Result<Option<InboundMessage>, RendezvousError> {
        let message = self
            .connection
            .next()
            .await
            // PortalGems patch: this was an `expect`. The stream does end, when
            // it is read again after the connection is gone.
            .ok_or(ws2::Error::ConnectionClosed)??;
        match message {
            ws2::Message::Text(message_plain) => {
                let message = serde_json::from_str(&message_plain)?;
                tracing::debug!("Received {}", message);
                match message {
                    InboundMessage::Unknown => {
                        tracing::warn!("Got unknown message, ignoring: '{}'", message_plain);
                        Ok(None)
                    },
                    InboundMessage::Error { error, orig: _ } => Err(RendezvousError::server(error)),
                    message => Ok(Some(message)),
                }
            },
            ws2::Message::Binary(_) => Err(RendezvousError::protocol(
                "WebSocket messages must be UTF-8 encoded text",
            )),
            /* Ignore ping pong for now */
            ws2::Message::Ping(_) => Ok(None),
            ws2::Message::Pong(_) => Ok(None),
            ws2::Message::Close(_) => {
                tracing::debug!("Received connection close");
                Err(ws2::Error::ConnectionClosed.into())
            },
            ws2::Message::Frame(_) => {
                tracing::warn!(
                    "Received a WebSocket 'Frame' message and don't know what to do with it, please open a bug report"
                );
                Ok(None)
            },
        }
    }

    #[cfg(target_family = "wasm")]
    async fn read_message(&mut self) -> Result<Option<InboundMessage>, RendezvousError> {
        let message = self
            .connection
            .next()
            .await
            .expect("TODO this should always be Some");
        match message {
            ws_stream_wasm::WsMessage::Text(message_plain) => {
                let message = serde_json::from_str(&message_plain)?;
                tracing::debug!("Received {:?}", message);
                match message {
                    InboundMessage::Unknown => {
                        tracing::warn!("Got unknown message, ignoring: '{}'", message_plain);
                        Ok(None)
                    },
                    InboundMessage::Error { error, orig: _ } => Err(RendezvousError::server(error)),
                    message => Ok(Some(message)),
                }
            },
            ws_stream_wasm::WsMessage::Binary(_) => Err(RendezvousError::protocol(
                "WebSocket messages must be UTF-8 encoded text",
            )),
        }
    }

    #[cfg(not(target_family = "wasm"))]
    async fn close(&mut self) -> Result<(), ws2::Error> {
        self.connection.close(None).await
    }

    #[cfg(target_family = "wasm")]
    async fn close(&mut self) -> Result<ws_stream_wasm::CloseEvent, ws_stream_wasm::WsErr> {
        self.meta.close().await
    }
}

#[derive(Clone, Debug, derive_more::Display)]
enum RendezvousReply {
    Allocated(Nameplate),
    Released,
    Claimed(Mailbox),
    Closed,
    Nameplates(NameplateList),
}

#[derive(Clone, Debug, derive_more::Display)]
#[display(
    "MailboxMachine {{ mailbox: {}, processed: [{}] }}",
    mailbox,
    "processed.iter().map(|p| format!(\"{}\", p)).collect::<Vec<String>>().join(\", \")"
)]
struct MailboxMachine {
    nameplate: Option<Nameplate>,
    mailbox: Mailbox,
    queue: MessageQueue,
    processed: std::collections::HashSet<Phase>,
}

impl MailboxMachine {
    fn receive_message(&mut self, message: &EncryptedMessage, side: &MySide) -> bool {
        if *message.side != **side {
            // Got a message from them. Check if duplicate
            if !self.processed.contains(&message.phase) {
                self.processed.insert(message.phase.clone());
                true
            } else {
                false
            }
        } else {
            // Echo of ours. Ignore
            false
        }
    }
}

/// What was asked of the server and not answered yet. Either may already have
/// taken a nameplate that [`MailboxMachine`] does not know of. (PortalGems
/// patch, for [`RendezvousServer`]'s `Drop`.)
#[cfg_attr(target_family = "wasm", allow(dead_code))]
enum Asked {
    Nothing,
    Allocation,
    Claim(Nameplate),
}

/// The rendezvous server is a central server used for connection establishment
///
/// Dropping one that still holds a nameplate or a mailbox gives them back in
/// the background; see its `Drop`.
pub(crate) struct RendezvousServer {
    /// Always there, until `Drop` takes it.
    connection: Option<Box<WsConnection>>,
    state: Option<MailboxMachine>,
    asked: Asked,
    side: MySide,
}

/// The connection of a [`RendezvousServer`] that has not been dropped. Not a
/// method, so that its other fields can be borrowed at the same time.
fn live(connection: &mut Option<Box<WsConnection>>) -> &mut WsConnection {
    connection.as_mut().expect("only Drop takes the connection")
}

impl std::fmt::Debug for RendezvousServer {
    fn fmt(&self, fmt: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        fmt.debug_struct("RendezvousServer")
            .field("state", &self.state)
            .field("side", &self.side)
            .finish()
    }
}

impl RendezvousServer {
    /**
     * Connect to the rendezvous server
     *
     * This does the permission negotiation part if required and binds the
     * connection to the given `appid`.
     */
    pub async fn connect(
        appid: &AppID,
        relay_url: &str,
    ) -> Result<(Self, Option<String>), RendezvousError> {
        let side = MySide::generate();
        let mut connection;

        #[cfg(not(target_arch = "wasm32"))]
        {
            let (stream, _) = async_tungstenite::smol::connect_async(relay_url).await?;
            connection = WsConnection {
                connection: stream,
                silence_limit: None,
            };
        }

        #[cfg(target_arch = "wasm32")]
        {
            let (meta, stream) = ws_stream_wasm::WsMeta::connect(relay_url, None).await?;
            connection = WsConnection {
                meta,
                connection: stream,
                silence_limit: None,
            };
        }

        let welcome = match connection.receive_message_some().await? {
            InboundMessage::Welcome { welcome } => welcome,
            other => {
                return Err(RendezvousError::protocol(format!(
                    "First message server sends must be 'welcome', but was '{other}'"
                )));
            },
        };

        match welcome.permission_required {
            Some(PermissionRequired {
                hashcash: Some(hashcash),
                ..
            }) => {
                let token = crate::util::hashcash(hashcash.resource, hashcash.bits);
                connection
                    .send_message(
                        &OutboundMessage::SubmitPermission(SubmitPermission::Hashcash {
                            stamp: token.to_string(),
                        }),
                        None,
                    )
                    .await?;
            },
            Some(PermissionRequired { none: true, .. }) => (),
            Some(PermissionRequired { other, .. }) => {
                /* We can't actually log in :/ */
                return Err(RendezvousError::Login(
                    // TODO use `into_keys` once stable and remove the `cloned`
                    other.keys().cloned().collect(),
                ));
            },
            None => (),
        }

        connection
            .send_message(&OutboundMessage::bind(appid.clone(), side.clone()), None)
            .await?;

        tracing::info!("Connected to rendezvous server.");

        Ok((
            Self {
                connection: Some(Box::new(connection)),
                state: None,
                asked: Asked::Nothing,
                side,
            },
            welcome.motd,
        ))
    }

    /** A random unique string for this session */
    pub(crate) fn side(&self) -> &MySide {
        &self.side
    }

    /// See [`Wormhole::limit_silence`](crate::Wormhole::limit_silence).
    pub(crate) fn limit_silence(&mut self, limit: Option<std::time::Duration>) {
        live(&mut self.connection).silence_limit = limit;
    }

    async fn send_message(&mut self, message: &OutboundMessage) -> Result<(), RendezvousError> {
        live(&mut self.connection)
            .send_message(message, self.state.as_mut().map(|state| &mut state.queue))
            .await
    }

    async fn receive_reply(&mut self) -> Result<RendezvousReply, RendezvousError> {
        live(&mut self.connection)
            .receive_reply(self.state.as_mut().map(|state| &mut state.queue))
            .await
    }

    pub(crate) async fn send_peer_message(
        &mut self,
        phase: Phase,
        body: Vec<u8>,
    ) -> Result<(), RendezvousError> {
        self.send_message(&OutboundMessage::Add { body, phase })
            .await
    }

    pub(crate) async fn next_peer_message_some(
        &mut self,
    ) -> Result<EncryptedMessage, RendezvousError> {
        loop {
            if let Some(message) = self.next_peer_message().await? {
                return Ok(message);
            }
        }
    }

    pub(crate) async fn next_peer_message(
        &mut self,
    ) -> Result<Option<EncryptedMessage>, RendezvousError> {
        let machine = &mut self
            .state
            .as_mut()
            .expect("Can only receive messages when having a claimed+open mailbox");
        if let Some(message) = machine.queue.pop_front() {
            if machine.receive_message(&message, &self.side) {
                return Ok(Some(message));
            } else {
                return Ok(None);
            }
        }
        match live(&mut self.connection).receive_message().await? {
            Some(InboundMessage::Message(message)) => {
                if machine.receive_message(&message, &self.side) {
                    Ok(Some(message))
                } else {
                    Ok(None)
                }
            },
            Some(other) => Err(RendezvousError::protocol(format!(
                "Expected message from peer, got '{other}' instead"
            ))),
            None => Ok(None),
        }
    }

    /** Allocate a nameplate, claim the mailbox and open it */
    pub async fn allocate_claim_open(&mut self) -> Result<(Nameplate, Mailbox), RendezvousError> {
        assert!(
            self.state.is_none(),
            "Can only call in initial state, and only once"
        );

        self.asked = Asked::Allocation;
        self.send_message(&OutboundMessage::Allocate).await?;
        let nameplate = match self.receive_reply().await? {
            RendezvousReply::Allocated(nameplate) => nameplate,
            other => return Err(RendezvousError::invalid_message("allocated", other)),
        };

        // Allocating has claimed it already.
        self.asked = Asked::Claim(nameplate.clone());
        self.send_message(&OutboundMessage::claim(nameplate.to_string()))
            .await?;
        let mailbox = match self.receive_reply().await? {
            RendezvousReply::Claimed(mailbox) => mailbox,
            other => return Err(RendezvousError::invalid_message("claimed", other)),
        };

        self.state = Some(MailboxMachine {
            nameplate: Some(nameplate.clone()),
            mailbox: mailbox.clone(),
            queue: Default::default(),
            processed: Default::default(),
        });
        self.asked = Asked::Nothing;

        self.send_message(&OutboundMessage::open(mailbox.clone()))
            .await?;

        Ok((nameplate, mailbox))
    }

    /** Claim a nameplate+mailbox and open it */
    pub async fn claim_open(&mut self, nameplate: Nameplate) -> Result<Mailbox, RendezvousError> {
        assert!(
            self.state.is_none(),
            "Can only call in initial state, and only once"
        );

        self.asked = Asked::Claim(nameplate.clone());
        self.send_message(&OutboundMessage::claim(nameplate.to_string()))
            .await?;
        let mailbox = match self.receive_reply().await? {
            RendezvousReply::Claimed(mailbox) => mailbox,
            other => return Err(RendezvousError::invalid_message("claimed", other)),
        };

        self.state = Some(MailboxMachine {
            nameplate: Some(nameplate.clone()),
            mailbox: mailbox.clone(),
            queue: Default::default(),
            processed: Default::default(),
        });
        self.asked = Asked::Nothing;

        self.send_message(&OutboundMessage::open(mailbox.clone()))
            .await?;

        Ok(mailbox)
    }

    pub fn needs_nameplate_release(&self) -> bool {
        self.state
            .as_ref()
            .and_then(|state| state.nameplate.as_ref())
            .is_some()
    }

    /**
     * Gets the list of currently claimed nameplates.
     * This can be called at any time.
     */
    pub async fn list_nameplates(&mut self) -> Result<Vec<Nameplate>, RendezvousError> {
        self.send_message(&OutboundMessage::List).await?;
        let nameplate_reply = self.receive_reply().await?;
        match nameplate_reply {
            RendezvousReply::Nameplates(x) => Ok(x.0),
            other => Err(RendezvousError::invalid_message("nameplates", other)),
        }
    }

    pub async fn release_nameplate(&mut self) -> Result<(), RendezvousError> {
        let nameplate = &mut self
            .state
            .as_mut()
            .and_then(|state| state.nameplate.clone())
            .expect("Can only release an allocated nameplate, and only once");

        self.send_message(&OutboundMessage::release(nameplate.to_string()))
            .await?;
        match self.receive_reply().await? {
            RendezvousReply::Released => (),
            other => return Err(RendezvousError::invalid_message("released", other)),
        };
        self.state.as_mut().unwrap().nameplate = None;
        Ok(())
    }

    /**
     * Open a mailbox while skipping the nameplate part.
     *
     * This is the base functionality for seeds.
     */
    #[expect(dead_code)]
    pub async fn open_directly(&mut self, mailbox: Mailbox) -> Result<(), RendezvousError> {
        assert!(
            self.state.is_none(),
            "Can only call in initial state, and only once"
        );
        self.send_message(&OutboundMessage::open(mailbox.clone()))
            .await?;
        self.state = Some(MailboxMachine {
            nameplate: None,
            mailbox,
            queue: Default::default(),
            processed: Default::default(),
        });
        Ok(())
    }

    pub async fn shutdown(mut self, mood: Mood) -> Result<(), RendezvousError> {
        // What has been given back is forgotten one by one, so that `Drop`
        // sees to the rest if this is itself cut short.
        if self.needs_nameplate_release() {
            self.release_nameplate().await?;
        }
        if let Some(mailbox) = self.state.as_ref().map(|state| state.mailbox.clone()) {
            self.send_message(&OutboundMessage::close(mailbox, mood))
                .await?;
            match self.receive_reply().await? {
                RendezvousReply::Closed => (),
                other => return Err(RendezvousError::invalid_message("closed", other)),
            };
            self.state = None;
        }

        live(&mut self.connection).close().await?;
        Ok(())
    }
}

/// How long giving a nameplate and a mailbox back in the background may take.
#[cfg(not(target_family = "wasm"))]
const GOODBYE_LIMIT: std::time::Duration = std::time::Duration::from_secs(10);

/// PortalGems patch: a connection dropped while it holds a nameplate or a
/// mailbox gives them back, in the background.
///
/// Only [`shutdown`](RendezvousServer::shutdown) used to, and an exchange that
/// is cancelled never gets there: cancelling means dropping the future, and
/// the connection inside it. An error or a timeout drops it too. The server
/// then kept the nameplate claimed until it expired. See PORTALGEMS-PATCH.md,
/// "The eighth patch".
#[cfg(not(target_family = "wasm"))]
impl Drop for RendezvousServer {
    fn drop(&mut self) {
        let state = self.state.take();
        let asked = std::mem::replace(&mut self.asked, Asked::Nothing);
        if state.is_none() && matches!(asked, Asked::Nothing) {
            return;
        }
        let Some(connection) = self.connection.take() else {
            return;
        };
        // `drop` cannot wait and there is no runtime to hand this to: the
        // caller's may be about to stop. A thread that cannot be started
        // leaves the nameplate to expire, as it always did.
        let _ = std::thread::Builder::new()
            .name("wormhole-goodbye".into())
            .spawn(move || {
                let goodbye = connection.goodbye(state, asked);
                match async_io::block_on(crate::util::timeout(GOODBYE_LIMIT, goodbye)) {
                    Ok(Ok(())) => tracing::debug!("Gave the nameplate and mailbox back"),
                    Ok(Err(error)) => tracing::debug!("Could not say goodbye: {error}"),
                    Err(_) => tracing::debug!("The server did not answer the goodbye"),
                }
            });
    }
}

#[cfg(not(target_family = "wasm"))]
impl WsConnection {
    async fn say(&mut self, message: OutboundMessage) -> Result<(), RendezvousError> {
        tracing::debug!("Sending {}", message);
        self.connection
            .send(ws2::Message::text(
                serde_json::to_string(&message).unwrap(),
            ))
            .await?;
        Ok(())
    }

    /// Release and close whatever this connection holds.
    ///
    /// The exchange may have been cut anywhere, so this assumes nothing about
    /// what the server still has to say: acknowledgements, peer messages and
    /// errors are read past, and an answer to an unanswered `allocate` or
    /// `claim` is acted on. The server answers in order, so once the last
    /// thing asked for here is confirmed there is nothing left to wait for.
    async fn goodbye(
        mut self: Box<Self>,
        state: Option<MailboxMachine>,
        asked: Asked,
    ) -> Result<(), RendezvousError> {
        self.silence_limit = None;
        let (mut nameplate, mut mailbox, mut mood) = (None, None, Mood::Lonely);
        if let Some(state) = state {
            if !state.processed.is_empty() {
                mood = Mood::Errory;
            }
            nameplate = state.nameplate;
            mailbox = Some(state.mailbox);
        }
        let mut allocating = false;
        match asked {
            Asked::Nothing => (),
            Asked::Allocation => allocating = true,
            Asked::Claim(claimed) => nameplate = Some(claimed),
        }

        let (mut releasing, mut closing) = (false, false);
        loop {
            if let Some(nameplate) = nameplate.take() {
                self.say(OutboundMessage::release(nameplate.to_string()))
                    .await?;
                releasing = true;
            }
            if let Some(mailbox) = mailbox.take() {
                self.say(OutboundMessage::close(mailbox, mood)).await?;
                closing = true;
            }
            if !(allocating || releasing || closing) {
                break;
            }
            match self.read_message().await {
                Ok(Some(InboundMessage::Allocated { nameplate: given })) => {
                    allocating = false;
                    nameplate = Some(given);
                },
                Ok(Some(InboundMessage::Claimed { mailbox: opened })) => mailbox = Some(opened),
                Ok(Some(InboundMessage::Released)) => releasing = false,
                Ok(Some(InboundMessage::Closed)) => closing = false,
                Ok(_) => (),
                Err(RendezvousError::Server(error)) => {
                    tracing::debug!("The server objected during the goodbye: {error}");
                },
                Err(error) => return Err(error),
            }
        }
        self.close().await?;
        Ok(())
    }
}

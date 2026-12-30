use futures::{
    StreamExt, TryFutureExt,
    io::{AsyncReadExt, AsyncWriteExt},
};
use sha2::{Digest, Sha256, digest::FixedOutput};

use crate::transit::TransitRole;

use super::{offer::*, *};

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "kebab-case")]
pub enum OfferMessage {
    Message(String),
    File {
        filename: String,
        filesize: u64,
    },
    Directory {
        dirname: String,
        mode: String,
        zipsize: u64,
        numbytes: u64,
        numfiles: u64,
        /// PortalGems extension, absent from the standard offer. Kept as a
        /// raw value on purpose: an offer whose extension is malformed, or
        /// from a later version, is still an ordinary directory offer and
        /// must not fail to parse. Read it through [`directory_loose`].
        #[serde(default, skip_serializing_if = "Option::is_none")]
        portalgems: Option<serde_json::Value>,
    },
    #[serde(other)]
    Unknown,
}

/// What a loose bundle puts into the receive folder: how many files and how
/// many folders sit at its top level. A file inside one of those folders is
/// not counted here - `numfiles` counts those - because this is what the
/// receiver will see arrive: "7 files and 2 folders".
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LooseBundle {
    /// Top-level files, as claimed by the sender
    pub files: u64,
    /// Top-level folders, as claimed by the sender
    pub folders: u64,
}

/// The `portalgems` member of a directory offer that marks its contents as
/// loose items: unpack them into the receive folder itself, not into a
/// folder named after the offer.
pub(crate) fn loose_marker(bundle: LooseBundle) -> serde_json::Value {
    serde_json::json!({
        "loose": true,
        "files": bundle.files,
        "folders": bundle.folders,
    })
}

/// The loose marker of a directory offer's `portalgems` member, if it has
/// one. Anything other than an object with `"loose": true` is not one.
///
/// The counts only word the receiver's prompt, so a marker without usable
/// ones is still a marker: `numfiles` stands in for the files and the
/// folders are taken to be none, which is at worst an imprecise sentence.
pub(crate) fn directory_loose(
    portalgems: Option<&serde_json::Value>,
    numfiles: u64,
) -> Option<LooseBundle> {
    let ext = portalgems?;
    if ext.get("loose").and_then(serde_json::Value::as_bool) != Some(true) {
        return None;
    }
    let count = |key: &str| ext.get(key).and_then(serde_json::Value::as_u64);
    Some(match (count("files"), count("folders")) {
        (Some(files), Some(folders)) => LooseBundle { files, folders },
        _ => LooseBundle {
            files: numfiles,
            folders: 0,
        },
    })
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum AnswerMessage {
    MessageAck(String),
    FileAck(String),
}

/**
 * A set of hints for both sides to find each other
 */
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "kebab-case")]
pub struct TransitV1 {
    pub abilities_v1: TransitAbilities,
    pub hints_v1: transit::Hints,
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "kebab-case")]
struct TransitAck {
    pub ack: String,
    pub sha256: String,
}

impl TransitAck {
    pub(crate) fn new(msg: impl Into<String>, sha256: impl Into<String>) -> Self {
        TransitAck {
            ack: msg.into(),
            sha256: sha256.into(),
        }
    }

    #[cfg(test)]
    pub(crate) fn serialize(&self) -> String {
        json!(self).to_string()
    }

    pub(crate) fn serialize_vec(&self) -> Vec<u8> {
        serde_json::to_vec(self).unwrap()
    }
}

pub(crate) async fn send(
    wormhole: Wormhole,
    relay_hints: Vec<transit::RelayHint>,
    transit_abilities: transit::Abilities,
    offer: OfferSend,
    progress_handler: impl FnMut(u64, u64) + 'static,
    transit_handler: impl FnOnce(transit::TransitInfo),
    _peer_version: AppVersion,
    cancel: impl Future<Output = ()>,
) -> Result<(), TransferError> {
    if offer.is_multiple() {
        let folder = OfferSendEntry::Directory {
            content: offer.content,
        };
        send_folder(
            wormhole,
            relay_hints,
            "<unnamed folder>".into(),
            folder,
            transit_abilities,
            transit_handler,
            progress_handler,
            cancel,
        )
        .await
    } else if offer.is_directory() {
        let (folder_name, folder) = offer.content.into_iter().next().unwrap();
        send_folder(
            wormhole,
            relay_hints,
            folder_name,
            folder,
            transit_abilities,
            transit_handler,
            progress_handler,
            cancel,
        )
        .await
    } else {
        let (file_name, file) = offer.content.into_iter().next().unwrap();
        let (mut file, file_size) = match file {
            OfferSendEntry::RegularFile { content, size } => {
                /* This must be split into two statements to appease the borrow checker (unfortunate side effect of borrow-through) */
                let content = content();
                let content = content.await?;
                (content, size)
            },
            _ => unreachable!(),
        };
        send_file(
            wormhole,
            relay_hints,
            &mut file,
            file_name,
            file_size,
            transit_abilities,
            transit_handler,
            progress_handler,
            cancel,
        )
        .await
    }
}

pub(crate) async fn send_file<F, G, H>(
    wormhole: Wormhole,
    relay_hints: Vec<transit::RelayHint>,
    file: &mut F,
    file_name: impl Into<String>,
    file_size: u64,
    transit_abilities: transit::Abilities,
    transit_handler: G,
    progress_handler: H,
    cancel: impl Future<Output = ()>,
) -> Result<(), TransferError>
where
    F: AsyncRead + Unpin + Send,
    G: FnOnce(transit::TransitInfo),
    H: FnMut(u64, u64) + 'static,
{
    let offer = PeerMessage::offer_file_v1(file_name, file_size);
    send_blob(
        wormhole,
        relay_hints,
        file,
        offer,
        file_size,
        transit_abilities,
        transit_handler,
        progress_handler,
        cancel,
    )
    .await
}

/// Send an already-zipped directory as a protocol-v1 `directory` offer
/// (`mode: "zipfile/deflated"`), the same wire format the Python reference
/// client uses for `wormhole send <dir>`. The receiver learns the folder name,
/// file count and unpacked size from the offer, and receives `zip_size` bytes
/// of zip data.
pub(crate) async fn send_zipped_directory<F, G, H>(
    wormhole: Wormhole,
    relay_hints: Vec<transit::RelayHint>,
    zip: &mut F,
    dir_name: impl Into<String>,
    zip_size: u64,
    num_bytes: u64,
    num_files: u64,
    loose: Option<LooseBundle>,
    transit_abilities: transit::Abilities,
    transit_handler: G,
    progress_handler: H,
    cancel: impl Future<Output = ()>,
) -> Result<(), TransferError>
where
    F: AsyncRead + Unpin + Send,
    G: FnOnce(transit::TransitInfo),
    H: FnMut(u64, u64) + 'static,
{
    // "zipfile/deflated" is the only mode the reference implementation emits
    // or accepts (its receiver hard-rejects everything else).
    let offer = PeerMessage::offer_directory_v1(
        dir_name,
        "zipfile/deflated",
        zip_size,
        num_bytes,
        num_files,
        loose,
    );
    send_blob(
        wormhole,
        relay_hints,
        zip,
        offer,
        zip_size,
        transit_abilities,
        transit_handler,
        progress_handler,
        cancel,
    )
    .await
}

/// The shared body of [`send_file`] and [`send_zipped_directory`]: send one
/// offer message and then `file_size` bytes over transit.
async fn send_blob<F, G, H>(
    mut wormhole: Wormhole,
    relay_hints: Vec<transit::RelayHint>,
    file: &mut F,
    offer: PeerMessage,
    file_size: u64,
    transit_abilities: transit::Abilities,
    transit_handler: G,
    progress_handler: H,
    cancel: impl Future<Output = ()>,
) -> Result<(), TransferError>
where
    F: AsyncRead + Unpin + Send,
    G: FnOnce(transit::TransitInfo),
    H: FnMut(u64, u64) + 'static,
{
    let run = Box::pin(async {
        let connector = transit::init(transit_abilities, None, relay_hints).await?;

        // We want to do some transit
        tracing::debug!("Sending transit message '{:?}", connector.our_hints());
        wormhole
            .send_json(&PeerMessage::transit_v1(
                *connector.our_abilities(),
                (**connector.our_hints()).clone(),
            ))
            .await?;

        // Send the offer message (file or zipped directory).
        tracing::debug!("Sending offer");
        wormhole.send_json(&offer).await?;

        // Wait for their transit response
        let (their_abilities, their_hints): (transit::Abilities, transit::Hints) =
            match wormhole.receive_json::<PeerMessage>().await??.check_err()? {
                PeerMessage::Transit(transit) => {
                    tracing::debug!("Received transit message: {:?}", transit);
                    (transit.abilities_v1, transit.hints_v1)
                },
                other => {
                    bail!(TransferError::unexpected_message("transit", other))
                },
            };

        {
            // Wait for file_ack
            let fileack_msg = wormhole.receive_json::<PeerMessage>().await??;
            tracing::debug!("Received file ack message: {:?}", fileack_msg);

            match fileack_msg.check_err()? {
                PeerMessage::Answer(AnswerMessage::FileAck(msg)) => {
                    ensure!(msg == "ok", TransferError::AckError);
                },
                _ => {
                    bail!(TransferError::unexpected_message(
                        "answer/file_ack",
                        fileack_msg
                    ));
                },
            }
        }

        let (mut transit, info) = connector
            .connect(
                TransitRole::Leader,
                wormhole.key().derive_transit_key(wormhole.appid()),
                their_abilities,
                Arc::new(their_hints),
            )
            .await?;
        transit_handler(info);

        tracing::debug!("Beginning file transfer");

        // 11. send the file as encrypted records.
        let file = futures::stream::once(futures::future::ready(std::io::Result::Ok(
            Box::new(file) as Box<dyn AsyncRead + Unpin + Send>,
        )));
        let checksum = v1::send_records(&mut transit, file, file_size, progress_handler).await?;

        // 13. wait for the transit ack with sha256 sum from the peer.
        tracing::debug!("sent file. Waiting for ack");
        let transit_ack = transit.receive_record().await?;
        let transit_ack_msg = serde_json::from_slice::<TransitAck>(&transit_ack)?;
        ensure!(
            transit_ack_msg.sha256 == hex::encode(checksum),
            TransferError::Checksum
        );
        tracing::debug!("Transfer complete!");

        Ok(())
    });

    futures::pin_mut!(cancel);
    let result = cancel::cancellable_2(run, cancel).await;
    cancel::handle_run_result(wormhole, result).await
}

/// Send a protocol-v1 `message` offer - the payload is the text itself, and it
/// travels through the mailbox rather than over transit.
///
/// This is deliberately not a degenerate file transfer. The reference client
/// negotiates no transit at all for `wormhole send --text`: it sends the offer
/// and waits for `{"answer":{"message_ack":"ok"}}`. Sending a transit message
/// here would reach a reference receiver that has no transit sender built and
/// crash it, so the sequence is kept exactly as narrow as the protocol.
pub(crate) async fn send_message(
    mut wormhole: Wormhole,
    message: String,
    cancel: impl Future<Output = ()>,
) -> Result<(), TransferError> {
    let run = Box::pin(async {
        tracing::debug!("Sending message offer");
        wormhole
            .send_json(&PeerMessage::offer_message_v1(message))
            .await?;

        /* A conforming peer answers with message_ack and nothing else, but the
         * reference implementation's own loop tolerates messages arriving in
         * any order, so a stray transit message from a stricter client is
         * skipped rather than treated as a protocol violation. */
        loop {
            let reply = wormhole.receive_json::<PeerMessage>().await??;
            match reply.check_err()? {
                PeerMessage::Answer(AnswerMessage::MessageAck(msg)) => {
                    ensure!(msg == "ok", TransferError::AckError);
                    break;
                },
                PeerMessage::Transit(_) => continue,
                other => {
                    bail!(TransferError::unexpected_message("answer/message_ack", other));
                },
            }
        }

        tracing::debug!("Message delivered");
        Ok(())
    });

    futures::pin_mut!(cancel);
    let result = cancel::cancellable_2(run, cancel).await;
    cancel::handle_run_result(wormhole, result).await
}

pub(crate) async fn send_folder(
    mut wormhole: Wormhole,
    relay_hints: Vec<transit::RelayHint>,
    mut folder_name: String,
    folder: OfferSendEntry,
    transit_abilities: transit::Abilities,
    transit_handler: impl FnOnce(transit::TransitInfo),
    progress_handler: impl FnMut(u64, u64) + 'static,
    cancel: impl Future<Output = ()>,
) -> Result<(), TransferError> {
    let run = Box::pin(async {
        let connector = transit::init(transit_abilities, None, relay_hints).await?;

        // We want to do some transit
        tracing::debug!("Sending transit message '{:?}", connector.our_hints());
        wormhole
            .send_json(&PeerMessage::transit_v1(
                *connector.our_abilities(),
                (**connector.our_hints()).clone(),
            ))
            .await?;

        /* We need to know the length of what we are going to send in advance. So we already build
         * all the headers of our file now but without the contents. We know that a file is
         * header + contents + padding
         */
        tracing::debug!("Estimating the file size");

        // TODO try again but without pinning
        use futures::{
            future::{BoxFuture, ready},
            io::Cursor,
        };
        use std::io::Result as IoResult;

        type WrappedDataFut = BoxFuture<'static, IoResult<Box<dyn AsyncRead + Unpin + Send>>>;

        /* Type tetris :) */
        fn wrap(buffer: impl AsRef<[u8]> + Unpin + Send + 'static) -> WrappedDataFut {
            Box::pin(ready(IoResult::Ok(
                Box::new(Cursor::new(buffer)) as Box<dyn AsyncRead + Unpin + Send>
            ))) as _
        }

        /* Walk our offer recursively, concatenate all our readers into a stream that will build the tar file */
        fn create_offer(
            mut total_content: Vec<WrappedDataFut>,
            total_size: &mut u64,
            offer: OfferSendEntry,
            path: &mut Vec<String>,
        ) -> IoResult<Vec<WrappedDataFut>> {
            match offer {
                OfferSendEntry::Directory { content } => {
                    tracing::debug!("Adding directory {path:?}");
                    let header = tar_helper::create_header_directory(path)?;
                    *total_size += header.len() as u64;
                    total_content.push(wrap(header));

                    for (name, file) in content {
                        path.push(name);
                        total_content = create_offer(total_content, total_size, file, path)?;
                        path.pop();
                    }
                },
                OfferSendEntry::RegularFile { size, content } => {
                    tracing::debug!("Adding file {path:?}; {size} bytes");
                    let header = tar_helper::create_header_file(path, size)?;
                    let padding = tar_helper::padding(size);
                    *total_size += header.len() as u64;
                    *total_size += padding.len() as u64;
                    *total_size += size;

                    total_content.push(wrap(header));
                    let content = content().map_ok(
                        /* Re-box because we can't upcast trait objects */
                        |read| Box::new(read) as Box<dyn AsyncRead + Unpin + Send>,
                    );
                    total_content.push(Box::pin(content) as _);
                    total_content.push(wrap(padding));
                },
                // OfferSendEntry::Symlink { .. } => todo!(),
            }
            Ok(total_content)
        }

        let mut total_size = 0;
        let mut content = create_offer(
            Vec::new(),
            &mut total_size,
            folder,
            &mut vec![folder_name.clone()],
        )?;

        /* Finish tar file */
        total_size += 1024;
        content.push(wrap([0; 1024]));

        let content = futures::stream::iter(content).then(|content| content);

        /* Convert to stream */

        // Send file offer message.
        tracing::debug!("Sending file offer ({total_size} bytes)");
        folder_name.push_str(".tar");
        wormhole
            .send_json(&PeerMessage::offer_file_v1(folder_name, total_size))
            .await?;

        // Wait for their transit response
        let (their_abilities, their_hints): (transit::Abilities, transit::Hints) =
            match wormhole.receive_json::<PeerMessage>().await??.check_err()? {
                PeerMessage::Transit(transit) => {
                    tracing::debug!("received transit message: {:?}", transit);
                    (transit.abilities_v1, transit.hints_v1)
                },
                other => {
                    bail!(TransferError::unexpected_message("transit", other));
                },
            };

        // Wait for file_ack
        match wormhole.receive_json::<PeerMessage>().await??.check_err()? {
            PeerMessage::Answer(AnswerMessage::FileAck(msg)) => {
                ensure!(msg == "ok", TransferError::AckError);
            },
            other => {
                bail!(TransferError::unexpected_message("answer/file_ack", other));
            },
        }

        let (mut transit, info) = connector
            .connect(
                TransitRole::Leader,
                wormhole.key().derive_transit_key(wormhole.appid()),
                their_abilities,
                Arc::new(their_hints),
            )
            .await?;
        transit_handler(info);

        tracing::debug!("Beginning file transfer");

        // 11. send the file as encrypted records.
        let checksum =
            v1::send_records(&mut transit, content, total_size, progress_handler).await?;

        // 13. wait for the transit ack with sha256 sum from the peer.
        tracing::debug!("sent file. Waiting for ack");
        let transit_ack = transit.receive_record().await?;
        let transit_ack_msg = serde_json::from_slice::<TransitAck>(&transit_ack)?;
        ensure!(
            transit_ack_msg.sha256 == hex::encode(checksum),
            TransferError::Checksum
        );
        tracing::debug!("Transfer complete!");

        Ok(())
    });

    futures::pin_mut!(cancel);
    let result = cancel::cancellable_2(run, cancel).await;
    cancel::handle_run_result(wormhole, result).await
}

/**
 * Wait for a file offer from the other side
 *
 * This method waits for an offer message and builds up a [`ReceiveRequest`](ReceiveRequest).
 * It will also start building a TCP connection to the other side using the transit protocol.
 *
 * Returns `None` if the task got cancelled.
 */
/// Metadata carried by a protocol-v1 `directory` offer
/// (`mode: "zipfile/deflated"`).
///
/// The transferred payload is a zip archive of `zip size == file_size()`
/// bytes; `num_files`/`num_bytes` describe the unpacked contents. All values
/// are untrusted and unverified input.
#[derive(Debug, Clone)]
pub struct DirectoryOfferInfo {
    /// The offered folder name (untrusted input, no sanitization applied)
    pub dir_name: String,
    /// Number of files inside the folder, as claimed by the sender
    pub num_files: u64,
    /// Total unpacked size in bytes, as claimed by the sender
    pub num_bytes: u64,
    /// Set when the sender marked the contents as loose items (the
    /// PortalGems extension): they belong directly in the receive folder,
    /// and `dir_name` is only what a receiver without the extension would
    /// call the folder.
    pub loose: Option<LooseBundle>,
}

/// What the peer offered.
///
/// A `message` offer is already complete when it is returned: there is nothing
/// for the user to accept, no transit to build, and the acknowledgement has
/// been sent. A file or folder offer still has to be accepted or rejected.
#[must_use]
pub enum IncomingOffer {
    /// A file or zipped-folder offer, awaiting a decision
    File(ReceiveRequest),
    /// A text message, already acknowledged
    Text(String),
}

/// Wait for the peer's offer, which may be a file, a folder, or a text message.
///
/// The peer's first message is read *before* ours is sent, which is what makes
/// receiving text possible at all. A text sender negotiates no transit, so a
/// receiver that announces its own transit up front is talking past a peer that
/// will never answer - and worse, the reference sender would then dereference a
/// transit sender it never built. Reading first also matches what the reference
/// receiver does: it only sends transit in reply to transit.
pub async fn request(
    mut wormhole: Wormhole,
    relay_hints: Vec<transit::RelayHint>,
    transit_abilities: transit::Abilities,
    cancel: impl Future<Output = ()>,
) -> Result<Option<IncomingOffer>, TransferError> {
    enum Outcome {
        Text(String),
        File(
            String,
            u64,
            Option<DirectoryOfferInfo>,
            TransitConnector,
            transit::Abilities,
            transit::Hints,
        ),
    }

    let run = Box::pin(async {
        // What comes first tells us which protocol we are in: a transit
        // message means a file or folder is coming, an offer on its own means
        // the whole payload is in that message.
        let first = wormhole.receive_json::<PeerMessage>().await??.check_err()?;

        let (their_abilities, their_hints) = match first {
            PeerMessage::Offer(v1::OfferMessage::Message(text)) => {
                tracing::debug!("Received message offer");
                wormhole
                    .send_json(&PeerMessage::message_ack_v1("ok"))
                    .await?;
                return Ok(Outcome::Text(text));
            },
            PeerMessage::Transit(transit) => {
                tracing::debug!("received transit message: {:?}", transit);
                (transit.abilities_v1, transit.hints_v1)
            },
            other => {
                bail!(TransferError::unexpected_message("transit or offer", other));
            },
        };

        // Only now is a transit connector worth building - and only now do we
        // answer with our own hints.
        let connector = transit::init(transit_abilities, None, relay_hints).await?;
        tracing::debug!("Sending transit message '{:?}", connector.our_hints());
        wormhole
            .send_json(&PeerMessage::transit_v1(
                *connector.our_abilities(),
                (**connector.our_hints()).clone(),
            ))
            .await?;

        // Then the offer itself.
        let (filename, filesize, directory) =
            match wormhole.receive_json::<PeerMessage>().await??.check_err()? {
                PeerMessage::Offer(offer_type) => match offer_type {
                    v1::OfferMessage::File { filename, filesize } => (filename, filesize, None),
                    v1::OfferMessage::Directory {
                        dirname,
                        mode,
                        zipsize,
                        numbytes,
                        numfiles,
                        portalgems,
                    } => {
                        ensure!(mode == "zipfile/deflated", TransferError::UnsupportedOffer);
                        /* Keep the historic `<dirname>.zip` name so callers that
                         * ignore the directory metadata still save a usable file */
                        let filename = format!("{dirname}.zip");
                        let directory = DirectoryOfferInfo {
                            dir_name: dirname,
                            num_files: numfiles,
                            num_bytes: numbytes,
                            loose: v1::directory_loose(portalgems.as_ref(), numfiles),
                        };
                        (filename, zipsize, Some(directory))
                    },
                    _ => bail!(TransferError::UnsupportedOffer),
                },
                other => {
                    bail!(TransferError::unexpected_message("offer", other));
                },
            };

        Ok(Outcome::File(
            filename,
            filesize,
            directory,
            connector,
            their_abilities,
            their_hints,
        ))
    });

    futures::pin_mut!(cancel);
    let result = cancel::cancellable_2(run, cancel).await;
    match cancel::handle_run_result_noclose(wormhole, result).await? {
        None => Ok(None),
        Some((Outcome::Text(text), wormhole, _cancel)) => {
            // Nothing else will happen on this wormhole; the sender has its
            // acknowledgement and is already finishing.
            cancel::debug_err(wormhole.close().await, "close Wormhole");
            Ok(Some(IncomingOffer::Text(text)))
        },
        Some((
            Outcome::File(filename, filesize, directory, connector, their_abilities, their_hints),
            wormhole,
            _cancel,
        )) => Ok(Some(IncomingOffer::File(ReceiveRequest::new(
            filename,
            filesize,
            directory,
            connector,
            their_abilities,
            their_hints,
            wormhole,
        )))),
    }
}

/// A text message that has arrived and has not been answered yet. The sender
/// goes on waiting until it is. (PortalGems patch.)
///
/// Dropping it answers nothing: the sender then waits for as long as it cares
/// to.
#[must_use]
pub struct MessageRequest {
    wormhole: Wormhole,
    message: String,
}

impl MessageRequest {
    /// The text, as the sender offered it.
    pub fn message(&self) -> &str {
        &self.message
    }

    /// Tell the sender that the text was delivered, and close the wormhole.
    ///
    /// `Ok` once the server has confirmed it; after that, a cancel or a server
    /// that does not answer only cuts the goodbye short. Cancelled before, it
    /// fails with [`TransferError::Cancelled`], and as after any error the
    /// sender may have been told or not.
    pub async fn acknowledge(
        mut self,
        cancel: impl Future<Output = ()>,
    ) -> Result<(), TransferError> {
        let run = Box::pin(async {
            self.wormhole
                .send_json(&PeerMessage::message_ack_v1("ok"))
                .await?;
            Ok(())
        });
        futures::pin_mut!(cancel);
        let result = cancel::cancellable_2(run, cancel).await;
        if result.is_err() {
            return Err(TransferError::Cancelled);
        }
        cancel::handle_run_result(self.wormhole, result).await
    }

    /// Tell the sender that the text was not taken, and close the wormhole.
    /// It fails there with `reason` as the peer's error.
    pub async fn refuse(mut self, reason: &str) -> Result<(), TransferError> {
        self.wormhole
            .send_json(&PeerMessage::error_message(reason))
            .await?;
        cancel::debug_err(self.wormhole.close().await, "close Wormhole");
        Ok(())
    }
}

/// Wait for the peer's offer and take it only if it is a text message, which
/// is handed over without having been acknowledged. (PortalGems patch.)
///
/// [`request`] acknowledges a text as soon as it has read it, so its caller
/// can neither refuse one nor store anything first. Anything else than a text
/// is refused here, at the peer's first message: `UnsupportedOffer`, on both
/// sides. No transit is built for it.
///
/// Returns `None` if the task got cancelled.
pub async fn request_message(
    mut wormhole: Wormhole,
    cancel: impl Future<Output = ()>,
) -> Result<Option<MessageRequest>, TransferError> {
    let run = Box::pin(async {
        match wormhole.receive_json::<PeerMessage>().await??.check_err()? {
            PeerMessage::Offer(v1::OfferMessage::Message(text)) => {
                tracing::debug!("Received message offer");
                Ok(text)
            },
            // A transit message is how a file or a folder begins.
            PeerMessage::Transit(_) | PeerMessage::Offer(_) => {
                bail!(TransferError::UnsupportedOffer)
            },
            other => bail!(TransferError::unexpected_message("message offer", other)),
        }
    });

    futures::pin_mut!(cancel);
    let result = cancel::cancellable_2(run, cancel).await;
    Ok(cancel::handle_run_result_noclose(wormhole, result)
        .await?
        .map(|(message, wormhole, _cancel)| MessageRequest { wormhole, message }))
}

/// The file-or-folder half of [`request`], for callers that cannot act on a
/// text offer. A text message arrives as `UnsupportedOffer`.
pub async fn request_file_only(
    wormhole: Wormhole,
    relay_hints: Vec<transit::RelayHint>,
    transit_abilities: transit::Abilities,
    cancel: impl Future<Output = ()>,
) -> Result<Option<ReceiveRequest>, TransferError> {
    match request(wormhole, relay_hints, transit_abilities, cancel).await? {
        None => Ok(None),
        Some(IncomingOffer::File(request)) => Ok(Some(request)),
        Some(IncomingOffer::Text(_)) => Err(TransferError::UnsupportedOffer),
    }
}

/**
 * A pending files send offer from the other side
 *
 * You *should* consume this object, either by calling [`accept`](ReceiveRequest::accept) or [`reject`](ReceiveRequest::reject).
 */
#[must_use]
pub struct ReceiveRequest {
    wormhole: Wormhole,
    connector: TransitConnector,

    file_name: String,

    /// The expected size of the file
    filesize: u64,

    /// Present when the offer was a zipped directory rather than a file
    directory: Option<DirectoryOfferInfo>,

    #[allow(dead_code)]
    offer: Arc<Offer>,
    their_abilities: transit::Abilities,
    their_hints: Arc<transit::Hints>,
}

impl ReceiveRequest {
    fn new(
        file_name: String,
        filesize: u64,
        directory: Option<DirectoryOfferInfo>,
        connector: TransitConnector,
        their_abilities: transit::Abilities,
        their_hints: transit::Hints,
        wormhole: Wormhole,
    ) -> Self {
        let their_hints = Arc::new(their_hints);
        let mut content = BTreeMap::new();

        // Synthesize an offer to make transfer v1 more similar to transfer v2
        content.insert(
            file_name.clone(),
            OfferEntry::RegularFile {
                size: filesize,
                content: (),
            },
        );

        let offer = Arc::new(Offer { content });

        Self {
            wormhole,
            connector,
            file_name,
            filesize,
            directory,
            offer,
            their_abilities,
            their_hints,
        }
    }

    /// [`Wormhole::limit_silence`] for the rest of this transfer.
    /// (PortalGems patch.)
    pub fn limit_silence(&mut self, limit: Option<std::time::Duration>) {
        self.wormhole.limit_silence(limit);
    }

    /**
     * Accept the file offer
     *
     * This will transfer the file and save it on disk.
     */
    pub async fn accept<F, G, W>(
        mut self,
        transit_handler: G,
        progress_handler: F,
        content_handler: &mut W,
        cancel: impl Future<Output = ()>,
    ) -> Result<(), TransferError>
    where
        F: FnMut(u64, u64) + 'static,
        G: FnOnce(transit::TransitInfo),
        W: AsyncWrite + Unpin,
    {
        let run = Box::pin(async {
            // send file ack.
            tracing::debug!("Sending ack");
            self.wormhole
                .send_json(&PeerMessage::file_ack_v1("ok"))
                .await?;

            let (mut transit, info) = self
                .connector
                .connect(
                    TransitRole::Follower,
                    self.wormhole
                        .key()
                        .derive_transit_key(self.wormhole.appid()),
                    self.their_abilities,
                    self.their_hints.clone(),
                )
                .await?;
            transit_handler(info);

            tracing::debug!("Beginning file transfer");
            tcp_file_receive(
                &mut transit,
                self.filesize,
                progress_handler,
                content_handler,
            )
            .await?;
            Ok(())
        });

        futures::pin_mut!(cancel);
        let result = cancel::cancellable_2(run, cancel).await;
        // PortalGems patch: this returned `Ok` for a cancelled transfer, so a
        // file cut short looked like one that had arrived. A cancel that comes
        // after the last byte only shortens the goodbye, and is not one.
        let cancelled = result.is_err();
        cancel::handle_run_result(self.wormhole, result).await?;
        if cancelled {
            return Err(TransferError::Cancelled);
        }
        Ok(())
    }

    /**
     * Reject the file offer
     *
     * This will send an error message to the other side so that it knows the transfer failed.
     */
    pub async fn reject(mut self) -> Result<(), TransferError> {
        self.wormhole
            .send_json(&PeerMessage::error_message("transfer rejected"))
            .await?;
        self.wormhole.close().await?;

        Ok(())
    }

    #[cfg(feature = "experimental-transfer-v2")]
    #[allow(missing_docs)]
    pub fn offer(&self) -> Arc<Offer> {
        self.offer.clone()
    }

    /// The name of the offered file.
    ///
    /// This is untrusted and unverified input.
    pub fn file_name(&self) -> String {
        self.file_name.clone()
    }

    /// The expected file size
    pub fn file_size(&self) -> u64 {
        self.filesize
    }

    /// Directory-offer metadata, when the peer offered a zipped folder
    /// instead of a single file.
    ///
    /// When this is `Some`, the payload written by
    /// [`accept`](ReceiveRequest::accept) is a zip archive of the offered
    /// folder ([`file_name`](ReceiveRequest::file_name) is synthesized as
    /// `<dirname>.zip` for backwards compatibility).
    pub fn directory_offer(&self) -> Option<&DirectoryOfferInfo> {
        self.directory.as_ref()
    }
}

// encrypt and send the file to tcp stream and return the sha256 sum
// of the file before encryption.
pub(crate) async fn send_records<'a>(
    transit: &mut Transit,
    files: impl futures::Stream<Item = std::io::Result<Box<dyn AsyncRead + Unpin + Send + 'a>>>,
    file_size: u64,
    mut progress_handler: impl FnMut(u64, u64) + 'static,
) -> Result<Vec<u8>, TransferError> {
    // rough plan:
    // 1. Open the file
    // 2. read a block of N bytes
    // 3. calculate a rolling sha256sum.
    // 4. AEAD with skey and with nonce as a counter from 0.
    // 5. send the encrypted buffer to the socket.
    // 6. go to step #2 till eof.
    // 7. if eof, return sha256 sum.

    // Report at 0 to allow clients to configure as necessary.
    progress_handler(0, file_size);

    let mut hasher = Sha256::default();

    let mut plaintext = vec![0u8; 16 * 1024].into_boxed_slice();
    let mut sent_size = 0;
    futures::pin_mut!(files);
    while let Some(mut file) = files.next().await.transpose()? {
        loop {
            // read a block of up to 4096 bytes
            let n = file.read(&mut plaintext[..]).await?;

            if n == 0 {
                // EOF
                break;
            }

            // send the encrypted record
            transit.send_record(&plaintext[0..n]).await?;
            sent_size += n as u64;
            progress_handler(sent_size, file_size);

            // sha256 of the input
            hasher.update(&plaintext[..n]);

            /* Don't do this. The EOF check above is sufficient */
            // if n < 4096 {
            //     break;
            // }
        }
    }
    transit.flush().await?;

    ensure!(
        sent_size == file_size,
        TransferError::FileSize {
            sent_size,
            file_size
        }
    );

    Ok(hasher.finalize_fixed().to_vec())
}

pub(crate) async fn receive_records<F, W>(
    filesize: u64,
    transit: &mut Transit,
    mut progress_handler: F,
    mut content_handler: W,
) -> Result<Vec<u8>, TransferError>
where
    F: FnMut(u64, u64) + 'static,
    W: AsyncWrite + Unpin,
{
    let mut hasher = Sha256::default();
    let total = filesize;

    let mut remaining_size = filesize as usize;

    // Might not need to do this here, since `accept()` is where they'd know the filesize
    // already...
    progress_handler(0, total);

    while remaining_size > 0 {
        // 3. decrypt the vector 'enc_packet' with the key.
        let plaintext = transit.receive_record().await?;

        content_handler.write_all(&plaintext).await?;

        // 4. calculate a rolling sha256 sum of the decrypted output.
        hasher.update(&plaintext);

        remaining_size -= plaintext.len();

        let remaining = remaining_size as u64;
        progress_handler(total - remaining, total);
    }
    content_handler.close().await?;

    tracing::debug!("done");
    // TODO: 5. write the buffer into a file.
    Ok(hasher.finalize_fixed().to_vec())
}

pub(crate) async fn tcp_file_receive<F, W>(
    transit: &mut Transit,
    filesize: u64,
    progress_handler: F,
    content_handler: &mut W,
) -> Result<(), TransferError>
where
    F: FnMut(u64, u64) + 'static,
    W: AsyncWrite + Unpin,
{
    // 5. receive encrypted records
    // now skey and rkey can be used. skey is used by the tx side, rkey is used
    // by the rx side for symmetric encryption.
    let checksum = receive_records(filesize, transit, progress_handler, content_handler).await?;

    let sha256sum = hex::encode(checksum.as_slice());
    tracing::debug!("sha256 sum: {:?}", sha256sum);

    // 6. verify sha256 sum by sending an ack message to peer along with checksum.
    transit
        .send_record(&TransitAck::new("ok", &sha256sum).serialize_vec())
        .await?;

    // 7. close socket.
    // well, no need, it gets dropped when it goes out of scope.
    tracing::debug!("Transfer complete");
    Ok(())
}

/// Custom functions from the `tar` crate to access internals
mod tar_helper {
    /* Imports may depend on target platform */
    use std::{
        borrow::Cow,
        io::{self, Read, Write},
        str,
    };

    pub(crate) fn create_header_file(path: &[String], size: u64) -> std::io::Result<Vec<u8>> {
        let mut header = tar::Header::new_gnu();
        header.set_size(size);
        let mut data = Vec::with_capacity(1024);
        prepare_header_path(&mut data, &mut header, path.join("/").as_ref())?;
        header.set_mode(0o644);
        header.set_cksum();
        data.write_all(header.as_bytes())?;
        Ok(data)
    }

    pub(crate) fn create_header_directory(path: &[String]) -> std::io::Result<Vec<u8>> {
        let mut header = tar::Header::new_gnu();
        header.set_entry_type(tar::EntryType::Directory);
        let mut data = Vec::with_capacity(1024);
        prepare_header_path(&mut data, &mut header, path.join("/").as_ref())?;
        header.set_mode(0o755);
        header.set_cksum();
        data.write_all(header.as_bytes())?;
        // append(&mut data, header, data)?;
        Ok(data)
    }

    pub(crate) fn padding(size: u64) -> &'static [u8] {
        const BLOCK: [u8; 512] = [0; 512];
        if !size.is_multiple_of(512) {
            &BLOCK[size as usize % 512..]
        } else {
            &[]
        }
    }

    fn append(
        mut dst: &mut dyn std::io::Write,
        header: &tar::Header,
        mut data: &mut dyn std::io::Read,
    ) -> std::io::Result<()> {
        dst.write_all(header.as_bytes())?;
        let len = std::io::copy(&mut data, &mut dst)?;
        dst.write_all(padding(len))?;
        Ok(())
    }

    fn prepare_header(size: u64, entry_type: u8) -> tar::Header {
        let mut header = tar::Header::new_gnu();
        let name = b"././@LongLink";
        header.as_gnu_mut().unwrap().name[..name.len()].clone_from_slice(&name[..]);
        header.set_mode(0o644);
        header.set_uid(0);
        header.set_gid(0);
        header.set_mtime(0);
        // + 1 to be compliant with GNU tar
        header.set_size(size + 1);
        header.set_entry_type(tar::EntryType::new(entry_type));
        header.set_cksum();
        header
    }

    fn prepare_header_path(
        dst: &mut dyn std::io::Write,
        header: &mut tar::Header,
        path: &str,
    ) -> std::io::Result<()> {
        // Try to encode the path directly in the header, but if it ends up not
        // working (probably because it's too long) then try to use the GNU-specific
        // long name extension by emitting an entry which indicates that it's the
        // filename.
        if let Err(e) = header.set_path(path) {
            let data = path2bytes(path);
            let max = header.as_old().name.len();
            // Since `e` isn't specific enough to let us know the path is indeed too
            // long, verify it first before using the extension.
            if data.len() < max {
                return Err(e);
            }
            let header2 = prepare_header(data.len() as u64, b'L');
            // null-terminated string
            let mut data2 = data.chain(io::repeat(0).take(1));
            append(dst, &header2, &mut data2)?;

            // Truncate the path to store in the header we're about to emit to
            // ensure we've got something at least mentioned. Note that we use
            // `str`-encoding to be compatible with Windows, but in general the
            // entry in the header itself shouldn't matter too much since extraction
            // doesn't look at it.
            let truncated = match std::str::from_utf8(&data[..max]) {
                Ok(s) => s,
                Err(e) => std::str::from_utf8(&data[..e.valid_up_to()]).unwrap(),
            };
            header.set_path(truncated)?;
        }
        Ok(())
    }

    #[cfg(any(windows, target_arch = "wasm32"))]
    pub(crate) fn path2bytes(p: &str) -> Cow<'_, [u8]> {
        let bytes = p.as_bytes();
        if bytes.contains(&b'\\') {
            // Normalize to Unix-style path separators
            let mut bytes = bytes.to_owned();
            for b in &mut bytes {
                if *b == b'\\' {
                    *b = b'/';
                }
            }
            Cow::Owned(bytes)
        } else {
            Cow::Borrowed(bytes)
        }
    }

    #[cfg(unix)]
    pub(crate) fn path2bytes(p: &str) -> Cow<'_, [u8]> {
        Cow::Borrowed(p.as_bytes())
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    #[cfg_attr(target_arch = "wasm32", wasm_bindgen_test::wasm_bindgen_test)]
    fn test_transit_ack() {
        let f1 = TransitAck::new("ok", "deadbeaf");
        assert_eq!(f1.serialize(), "{\"ack\":\"ok\",\"sha256\":\"deadbeaf\"}");
    }
}

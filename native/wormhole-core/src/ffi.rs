//! The UniFFI surface: what Kotlin (Android) and, via
//! uniffi-bindgen-react-native, TypeScript see of this crate.
//!
//! Thin wrappers over the generic functions in `lib.rs` - UniFFI cannot export
//! generics, so callbacks are funneled through the `TransferListener` trait,
//! which foreign code implements.

use std::sync::{Arc, Mutex};

use futures_lite::future::pending;

use crate::{Error, NameplatePoll, PendingReceive, ServerConfig};

/// Implemented by the app (Kotlin/TypeScript) to observe a running transfer.
#[uniffi::export(with_foreign)]
pub trait TransferListener: Send + Sync {
    /// The wormhole code the receiver must use (fires once, senders only).
    fn on_code(&self, code: String);
    /// How the transit connection was established (direct vs relay).
    fn on_transit(&self, info: String);
    /// Bytes done / bytes total.
    fn on_progress(&self, done: u64, total: u64);
}

/// Send a file or folder. `code: None` generates a fresh code (reported via
/// `listener.on_code`); `code: Some(..)` opens the wormhole on that exact code
/// (paired-device flow).
#[uniffi::export]
pub async fn send_file(
    path: String,
    code: Option<String>,
    server: ServerConfig,
    listener: Arc<dyn TransferListener>,
) -> Result<(), Error> {
    let code_listener = listener.clone();
    let transit_listener = listener.clone();
    crate::send_file(
        &path,
        code.as_deref(),
        &server,
        move |code| code_listener.on_code(code),
        move |info| transit_listener.on_transit(info),
        move |done, total| listener.on_progress(done, total),
        pending::<()>(),
    )
    .await
}

/// Send a folder as a protocol-v1 directory offer: the tree at `path` is
/// zipped into a temp archive and the receiver unpacks it back into a folder.
/// Only usable where the folder is a real filesystem path (not Android SAF).
#[uniffi::export]
pub async fn send_folder(
    path: String,
    code: Option<String>,
    server: ServerConfig,
    listener: Arc<dyn TransferListener>,
) -> Result<(), Error> {
    let code_listener = listener.clone();
    let transit_listener = listener.clone();
    crate::send_folder(
        &path,
        code.as_deref(),
        &server,
        move |code| code_listener.on_code(code),
        move |info| transit_listener.on_transit(info),
        move |done, total| listener.on_progress(done, total),
        pending::<()>(),
    )
    .await
}

/// Send an already-zipped folder as a protocol-v1 directory offer. This is
/// the Android path: the app zips the SAF tree into `zip_path` (cache dir)
/// first and passes the file count and unpacked byte total it counted while
/// zipping. The zip must hold paths relative to the folder root.
///
/// `loose` turns it into a multi-file send: the archive is a selection of
/// items rather than one folder, a receiver that knows the marker unpacks
/// them into its receive folder itself, and `dir_name` is only what other
/// clients will call the folder they save instead.
#[uniffi::export]
pub async fn send_zip_as_folder(
    zip_path: String,
    dir_name: String,
    num_files: u64,
    num_bytes: u64,
    loose: Option<LooseBundleInfo>,
    code: Option<String>,
    server: ServerConfig,
    listener: Arc<dyn TransferListener>,
) -> Result<(), Error> {
    let code_listener = listener.clone();
    let transit_listener = listener.clone();
    crate::send_zip_as_folder(
        &zip_path,
        &dir_name,
        num_files,
        num_bytes,
        loose.map(|b| crate::LooseBundle {
            files: b.files,
            folders: b.folders,
        }),
        code.as_deref(),
        &server,
        move |code| code_listener.on_code(code),
        move |info| transit_listener.on_transit(info),
        move |done, total| listener.on_progress(done, total),
        pending::<()>(),
    )
    .await
}

/// Send a text message. `code: None` generates a fresh code (reported via
/// `listener.on_code`); `code: Some(..)` opens the wormhole on that exact code
/// (paired-device flow).
///
/// Text travels inside the offer itself, so `on_transit` and `on_progress`
/// never fire - there is no transit connection and nothing to measure.
#[uniffi::export]
pub async fn send_text(
    text: String,
    code: Option<String>,
    server: ServerConfig,
    listener: Arc<dyn TransferListener>,
) -> Result<(), Error> {
    crate::send_text(
        &text,
        code.as_deref(),
        &server,
        move |code| listener.on_code(code),
        pending::<()>(),
    )
    .await
}

/// Phase 0 test helper: write a `size_kb` KiB file into `dir` and return its
/// path, so the spike app has something to send without a filesystem library.
#[uniffi::export]
pub fn create_test_file(dir: String, size_kb: u32) -> Result<String, Error> {
    use std::io::Write;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let path = std::path::Path::new(&dir).join(format!("portalgems-test-{stamp}.bin"));
    let mut file = std::fs::File::create(&path)?;
    let mut block = [0u8; 1024];
    for (i, b) in block.iter_mut().enumerate() {
        *b = (i % 251) as u8;
    }
    for _ in 0..size_kb {
        file.write_all(&block)?;
    }
    file.sync_all()?;
    Ok(path.to_string_lossy().into_owned())
}

/// Folder metadata of a directory offer, for the receive confirmation UI.
/// All values are sender-claimed; the engine enforces `num_bytes` (plus
/// slack) as an unpack cap.
#[derive(uniffi::Record)]
pub struct FolderOfferInfo {
    /// Sanitized folder name
    pub dir_name: String,
    /// Number of files inside the folder
    pub num_files: u64,
    /// Total unpacked size in bytes
    pub num_bytes: u64,
    /// Set when the sender offered a selection of loose items rather than
    /// one folder: `accept` still returns the unpacked directory, but its
    /// contents belong directly in the receive folder and `dir_name` is not
    /// a name to show.
    pub loose: Option<LooseBundleInfo>,
}

/// How many files and folders a loose bundle puts at the top level of the
/// receive folder. Sender-claimed on receive; it words the prompt ("7 files
/// and 2 folders") and nothing is enforced against it.
#[derive(uniffi::Record)]
pub struct LooseBundleInfo {
    pub files: u64,
    pub folders: u64,
}

/// A pending file (or folder) offer. Inspect `file_name`/`file_size` and
/// `folder_offer`, then `accept` into a destination directory or `reject` to
/// tell the sender you declined.
#[derive(uniffi::Object)]
pub struct IncomingFile {
    name: String,
    size: u64,
    folder: Option<crate::FolderOffer>,
    text: Option<String>,
    request: Mutex<Option<PendingReceive>>,
}

/// Connect to the wormhole under `code` and wait for the sender's file offer,
/// without accepting it yet. This is what allows a confirmation UI.
#[uniffi::export]
pub async fn request_receive(
    code: String,
    server: ServerConfig,
) -> Result<Arc<IncomingFile>, Error> {
    let pending_receive = crate::request_receive(&code, &server, pending::<()>()).await?;
    Ok(incoming(pending_receive))
}

fn incoming(pending_receive: PendingReceive) -> Arc<IncomingFile> {
    Arc::new(IncomingFile {
        name: pending_receive.file_name.clone(),
        size: pending_receive.file_size,
        folder: pending_receive.folder.clone(),
        text: pending_receive.text.clone(),
        request: Mutex::new(Some(pending_receive)),
    })
}

#[uniffi::export]
impl IncomingFile {
    pub fn file_name(&self) -> String {
        self.name.clone()
    }

    pub fn file_size(&self) -> u64 {
        self.size
    }

    /// The message when the sender offered text; `None` for files and folders.
    ///
    /// A text offer arrives complete - it is acknowledged by the engine, so the
    /// sender is already finished and there is nothing to accept or reject.
    /// `file_name` and `file_size` carry nothing meaningful in this case.
    pub fn text(&self) -> Option<String> {
        self.text.clone()
    }

    /// Folder metadata when this is a directory offer; `None` for plain files.
    /// When present, `accept` unpacks the folder and returns its path, and
    /// `file_name`/`file_size` describe the underlying zip transfer instead.
    pub fn folder_offer(&self) -> Option<FolderOfferInfo> {
        self.folder.as_ref().map(|f| FolderOfferInfo {
            dir_name: f.dir_name.clone(),
            num_files: f.num_files,
            num_bytes: f.num_bytes,
            loose: f.loose.map(|b| LooseBundleInfo {
                files: b.files,
                folders: b.folders,
            }),
        })
    }

    /// Accept the offer, writing into `dest_dir`; returns the saved path
    /// (a file path, or the unpacked folder path for directory offers).
    pub async fn accept(
        &self,
        dest_dir: String,
        listener: Arc<dyn TransferListener>,
    ) -> Result<String, Error> {
        let request = self
            .request
            .lock()
            .unwrap()
            .take()
            .ok_or(Error::AlreadyConsumed)?;
        let transit_listener = listener.clone();
        let dest = request
            .accept(
                &dest_dir,
                move |info| transit_listener.on_transit(info),
                move |done, total| listener.on_progress(done, total),
                pending::<()>(),
            )
            .await?;
        Ok(dest.to_string_lossy().into_owned())
    }

    /// Decline the offer; the sender sees the transfer fail cleanly.
    pub async fn reject(&self) -> Result<(), Error> {
        let request = self
            .request
            .lock()
            .unwrap()
            .take()
            .ok_or(Error::AlreadyConsumed)?;
        request.reject().await?;
        Ok(())
    }
}

/// Receive the file offered under `code` into `dest_dir`; returns the saved path.
#[uniffi::export]
pub async fn receive_file(
    code: String,
    dest_dir: String,
    server: ServerConfig,
    listener: Arc<dyn TransferListener>,
) -> Result<String, Error> {
    let transit_listener = listener.clone();
    let path = crate::receive_file(
        &code,
        &dest_dir,
        &server,
        move |info| transit_listener.on_transit(info),
        move |done, total| listener.on_progress(done, total),
        pending::<()>(),
    )
    .await?;
    Ok(path.to_string_lossy().into_owned())
}

// ---- Paired connections (src/paired.rs) ----
//
// Opened in two steps so the app can store the next pairing secret between
// the handshake and the payload: `paired_connect_send` / `_receive` return
// once the version records have crossed, and one call on the object they
// return finishes it. Each object is used once: a second call fails with
// `AlreadyConsumed`. An object dropped without being finished leaves the
// other side waiting until its own timeout; `close` tells it at once.

/// What the handshake of a paired connection told this side.
#[derive(Clone, uniffi::Record)]
pub struct PairedHandshakeInfo {
    /// The other device's hello; `None` when it does not know rotation.
    pub peer: Option<crate::RotationHello>,
    /// 32 bytes both sides derive from the session key, as unpadded
    /// base64url: the input to the next secret.
    pub rotation_value: String,
}

fn handshake_info(h: &crate::PairedHandshake) -> PairedHandshakeInfo {
    PairedHandshakeInfo {
        peer: h.peer.clone(),
        rotation_value: h.rotation_value_base64url(),
    }
}

/// Claim `code` as the sender of a paired transfer and wait for the
/// receiver, up to the end of the handshake. Nothing is offered yet.
#[uniffi::export]
pub async fn paired_connect_send(
    code: String,
    server: ServerConfig,
    hello: crate::RotationHello,
) -> Result<Arc<PairedSendConnection>, Error> {
    let sender = crate::paired_connect_send(&code, &server, &hello, pending::<()>()).await?;
    Ok(Arc::new(PairedSendConnection {
        handshake: handshake_info(sender.handshake()),
        inner: Mutex::new(Some(sender)),
    }))
}

/// Join `code` as the receiver of a paired transfer, up to the end of the
/// handshake. Nothing has been read or acknowledged yet, a text included.
#[uniffi::export]
pub async fn paired_connect_receive(
    code: String,
    server: ServerConfig,
    hello: crate::RotationHello,
) -> Result<Arc<PairedReceiveConnection>, Error> {
    let receiver = crate::paired_connect_receive(&code, &server, &hello, pending::<()>()).await?;
    Ok(Arc::new(PairedReceiveConnection {
        handshake: handshake_info(receiver.handshake()),
        inner: Mutex::new(Some(receiver)),
    }))
}

/// The nameplates claimed on the server, asked once on one connection.
#[uniffi::export]
pub async fn list_nameplates(server: ServerConfig) -> Result<Vec<String>, Error> {
    crate::list_nameplates(&server).await
}

// ---- The poll of an open chat (src/poll.rs) ----

/// Connect to the server for a poll: `list` as often as wanted, then `close`.
/// Aborting this call closes it as well.
#[uniffi::export]
pub async fn open_nameplate_poll(
    server: ServerConfig,
) -> Result<Arc<NameplatePoll>, Error> {
    let poll = NameplatePoll::new();
    poll.open(&server).await?;
    Ok(Arc::new(poll))
}

#[uniffi::export]
impl NameplatePoll {
    /// The nameplates claimed right now. Once this has failed, or was
    /// aborted, the poll is over: open a new one.
    #[uniffi::method(name = "list")]
    pub async fn ffi_list(&self) -> Result<Vec<String>, Error> {
        self.list().await
    }

    /// Close the connection. Safe at any time; ends a `list` still waiting.
    #[uniffi::method(name = "close")]
    pub fn ffi_close(&self) {
        self.close()
    }
}

/// The sending side of a paired connection, between handshake and payload.
#[derive(uniffi::Object)]
pub struct PairedSendConnection {
    handshake: PairedHandshakeInfo,
    inner: Mutex<Option<crate::PairedSender>>,
}

impl PairedSendConnection {
    fn take(&self) -> Result<crate::PairedSender, Error> {
        self.inner.lock().unwrap().take().ok_or(Error::AlreadyConsumed)
    }
}

#[uniffi::export]
impl PairedSendConnection {
    pub fn handshake(&self) -> PairedHandshakeInfo {
        self.handshake.clone()
    }

    /// Offer one file and send it; returns once the receiver acknowledged it.
    pub async fn send_file(
        &self,
        path: String,
        listener: Arc<dyn TransferListener>,
    ) -> Result<(), Error> {
        let sender = self.take()?;
        let transit_listener = listener.clone();
        sender
            .send_file(
                &path,
                move |info| transit_listener.on_transit(info),
                move |done, total| listener.on_progress(done, total),
                pending::<()>(),
            )
            .await
    }

    /// Send an app-zipped folder or selection (see `send_zip_as_folder`).
    pub async fn send_zip_as_folder(
        &self,
        zip_path: String,
        dir_name: String,
        num_files: u64,
        num_bytes: u64,
        loose: Option<LooseBundleInfo>,
        listener: Arc<dyn TransferListener>,
    ) -> Result<(), Error> {
        let sender = self.take()?;
        let transit_listener = listener.clone();
        sender
            .send_zip_as_folder(
                &zip_path,
                &dir_name,
                num_files,
                num_bytes,
                loose.map(|b| crate::LooseBundle {
                    files: b.files,
                    folders: b.folders,
                }),
                move |info| transit_listener.on_transit(info),
                move |done, total| listener.on_progress(done, total),
                pending::<()>(),
            )
            .await
    }

    /// Send a text; returns once the receiver acknowledged it.
    pub async fn send_text(&self, text: String) -> Result<(), Error> {
        self.take()?.send_text(&text, pending::<()>()).await
    }

    /// End the connection without offering anything; the receiver fails.
    pub async fn close(&self) -> Result<(), Error> {
        self.take()?.close().await
    }
}

/// The receiving side of a paired connection, between handshake and offer.
#[derive(uniffi::Object)]
pub struct PairedReceiveConnection {
    handshake: PairedHandshakeInfo,
    inner: Mutex<Option<crate::PairedReceiver>>,
}

impl PairedReceiveConnection {
    fn take(&self) -> Result<crate::PairedReceiver, Error> {
        self.inner.lock().unwrap().take().ok_or(Error::AlreadyConsumed)
    }
}

#[uniffi::export]
impl PairedReceiveConnection {
    pub fn handshake(&self) -> PairedHandshakeInfo {
        self.handshake.clone()
    }

    /// Read the sender's offer, as `request_receive` does: a text arrives
    /// complete (and is acknowledged here), a file waits for `accept`.
    pub async fn request(&self) -> Result<Arc<IncomingFile>, Error> {
        let pending_receive = self.take()?.request(pending::<()>()).await?;
        Ok(incoming(pending_receive))
    }

    /// Read a chat message without acknowledging it; the sender waits until
    /// the text that is returned is answered. A file or folder is refused.
    pub async fn read_text(&self) -> Result<Arc<IncomingText>, Error> {
        let text = self.take()?.read_text(pending::<()>()).await?;
        Ok(Arc::new(IncomingText {
            text: text.text().to_owned(),
            inner: Mutex::new(Some(text)),
        }))
    }

    /// End the connection without reading the offer; the sender fails.
    pub async fn close(&self) -> Result<(), Error> {
        self.take()?.close().await
    }
}

/// A chat message that has arrived and not been answered. `acknowledge` or
/// `refuse` ends it; left alone, the sender goes on waiting.
#[derive(uniffi::Object)]
pub struct IncomingText {
    text: String,
    inner: Mutex<Option<crate::PendingText>>,
}

impl IncomingText {
    fn take(&self) -> Result<crate::PendingText, Error> {
        self.inner.lock().unwrap().take().ok_or(Error::AlreadyConsumed)
    }
}

#[uniffi::export]
impl IncomingText {
    /// The text as it was sent, unchecked.
    pub fn text(&self) -> String {
        self.text.clone()
    }

    /// Tell the sender that it was delivered. If this fails or is aborted,
    /// the sender may have been told or not: keep the message, since a repeat
    /// comes under the same identity.
    pub async fn acknowledge(&self) -> Result<(), Error> {
        self.take()?.acknowledge(pending::<()>()).await
    }

    /// Tell the sender that it was not taken.
    pub async fn refuse(&self) -> Result<(), Error> {
        self.take()?.refuse().await
    }
}

//! PortalGems desktop engine: napi-rs addon over `wormhole-core`.
//!
//! Electron's V8 memory cage forbids external ArrayBuffers, which rules out
//! the libffi-based `@ubjs/node` runtime inside Electron. This addon avoids
//! the problem entirely: only strings and f64 numbers cross the FFI boundary.
//!
//! Transfers and pending receives are tracked in id-keyed registries instead
//! of napi classes: the JS side allocates an id, passes it to the async
//! functions, and can call `cancel_transfer(id)` / `accept_receive(id, ..)` /
//! `reject_receive(id)` against it. A paired transfer uses one id throughout:
//! `paired_connect_*`, then the `paired_*` call that finishes it. This sidesteps napi lifetime rules for
//! async methods on class instances.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use napi::bindgen_prelude::*;
use napi::threadsafe_function::{ErrorStrategy, ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi_derive::napi;
use once_cell::sync::Lazy;
use tokio::sync::oneshot;

use wormhole_core::{
    NameplatePoll, PairedReceiver, PairedSender, PendingReceive, PendingText, StagedArchive,
};

static CANCELS: Lazy<Mutex<HashMap<u32, oneshot::Sender<()>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
static RECEIVES: Lazy<Mutex<HashMap<u32, PendingReceive>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
/// Archives packed by `prepare_folder` / `prepare_files`, waiting for
/// `send_prepared` under the same id. Dropping one removes its workspace.
static STAGED: Lazy<Mutex<HashMap<u32, StagedArchive>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
/// Paired connections between handshake and payload, parked by
/// `paired_connect_send` / `paired_connect_receive` under the transfer's id
/// until one `paired_*` call finishes them.
static PAIRED_SENDERS: Lazy<Mutex<HashMap<u32, PairedSender>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
static PAIRED_RECEIVERS: Lazy<Mutex<HashMap<u32, PairedReceiver>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

/// Chat messages that arrived and were not answered yet, parked by
/// `paired_read_text` under the same id.
static PENDING_TEXTS: Lazy<Mutex<HashMap<u32, PendingText>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

/// The polls of open chats, by an id of their own, from `poll_open` to
/// `poll_close`. They are apart from the transfers' ids.
static POLLS: Lazy<Mutex<HashMap<u32, Arc<NameplatePoll>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

/// One transfer event; `event` is "code" | "transit" | "progress" |
/// "packing" (bytes packed of the total, while a folder or a selection is
/// being prepared).
#[napi(object)]
#[derive(Clone)]
pub struct TransferEvent {
    pub event: String,
    pub code: Option<String>,
    pub info: Option<String>,
    pub done: Option<f64>,
    pub total: Option<f64>,
}

/// The offer produced by `request_receive`. For folder (directory) offers
/// `folder` is set and `file_name`/`file_size` describe the underlying zip
/// transfer (`<dirname>.zip`); the UI should present the folder fields.
#[napi(object)]
#[derive(Clone)]
pub struct FileOffer {
    pub file_name: String,
    pub file_size: f64,
    pub folder: Option<FolderOffer>,
    /// Set when the sender offered text instead of a file. The message has
    /// already been acknowledged, so there is nothing to accept or reject and
    /// `file_name`/`file_size` are meaningless.
    pub text: Option<String>,
}

/// Folder metadata of a directory offer (sender-claimed; the engine caps the
/// unpack at `num_bytes` plus slack).
#[napi(object)]
#[derive(Clone)]
pub struct FolderOffer {
    pub dir_name: String,
    pub num_files: f64,
    pub num_bytes: f64,
    /// Set when the sender offered a selection of loose items rather than
    /// one folder: what `accept_receive` unpacks belongs directly in the
    /// download folder, and `dir_name` is not shown.
    pub loose: Option<LooseBundle>,
}

/// How many files and folders a loose bundle puts at the top level of the
/// download folder (sender-claimed; it words the prompt, nothing more).
#[napi(object)]
#[derive(Clone)]
pub struct LooseBundle {
    pub files: f64,
    pub folders: f64,
}

/// Which servers a transfer should use; empty/missing fields fall back to the
/// public magic-wormhole defaults. Mirrors `wormhole_core::ServerConfig`.
#[napi(object)]
#[derive(Clone, Default)]
pub struct ServerConfig {
    pub rendezvous_url: Option<String>,
    pub transit_url: Option<String>,
}

impl From<ServerConfig> for wormhole_core::ServerConfig {
    fn from(s: ServerConfig) -> Self {
        wormhole_core::ServerConfig {
            rendezvous_url: s.rendezvous_url,
            transit_url: s.transit_url,
        }
    }
}

type Callback = ThreadsafeFunction<TransferEvent, ErrorStrategy::Fatal>;

fn emit(cb: &Callback, event: TransferEvent) {
    cb.call(event, ThreadsafeFunctionCallMode::NonBlocking);
}

fn code_event(code: String) -> TransferEvent {
    TransferEvent { event: "code".into(), code: Some(code), info: None, done: None, total: None }
}

fn transit_event(info: String) -> TransferEvent {
    TransferEvent { event: "transit".into(), code: None, info: Some(info), done: None, total: None }
}

fn progress_event(done: u64, total: u64) -> TransferEvent {
    TransferEvent {
        event: "progress".into(),
        code: None,
        info: None,
        done: Some(done as f64),
        total: Some(total as f64),
    }
}

fn packing_event(done: u64, total: u64) -> TransferEvent {
    TransferEvent {
        event: "packing".into(),
        code: None,
        info: None,
        done: Some(done as f64),
        total: Some(total as f64),
    }
}

/// What a prepared archive will be offered as, and the symbolic links
/// packing left out - which the sender should be told about.
#[napi(object)]
pub struct PreparedArchive {
    pub num_files: f64,
    pub num_bytes: f64,
    pub skipped_links: f64,
}

fn to_napi_err(e: wormhole_core::Error) -> Error {
    Error::from_reason(e.to_string())
}

/// Register a cancel channel under `id` and return the receiving future.
fn cancel_future(id: u32) -> impl std::future::Future<Output = ()> {
    let (tx, rx) = oneshot::channel();
    CANCELS.lock().unwrap().insert(id, tx);
    async move {
        // Err (sender dropped without send) must NOT cancel: never resolve.
        if rx.await.is_ok() {
            return;
        }
        futures_lite::future::pending::<()>().await
    }
}

fn clear_cancel(id: u32) {
    CANCELS.lock().unwrap().remove(&id);
}

/// Cancel the transfer registered under `id` (prepare, send, request or
/// accept phase). An archive prepared and not yet sent is discarded, and so
/// is a paired connection waiting between handshake and payload, or a chat
/// message not answered yet - which leaves the other side to time out;
/// `paired_close` and `paired_refuse` tell it at once.
#[napi]
pub fn cancel_transfer(id: u32) {
    if let Some(tx) = CANCELS.lock().unwrap().remove(&id) {
        let _ = tx.send(());
    }
    STAGED.lock().unwrap().remove(&id);
    PAIRED_SENDERS.lock().unwrap().remove(&id);
    PAIRED_RECEIVERS.lock().unwrap().remove(&id);
    PENDING_TEXTS.lock().unwrap().remove(&id);
}

#[napi]
pub async fn send_file(
    id: u32,
    path: String,
    code: Option<String>,
    server: ServerConfig,
    callback: Callback,
) -> Result<()> {
    let on_code = callback.clone();
    let on_transit = callback.clone();
    let on_progress = callback;
    let cancel = cancel_future(id);
    let result = wormhole_core::send_file(
        &path,
        code.as_deref(),
        &server.into(),
        move |c| emit(&on_code, code_event(c)),
        move |i| emit(&on_transit, transit_event(i)),
        move |d, t| emit(&on_progress, progress_event(d, t)),
        cancel,
    )
    .await;
    clear_cancel(id);
    result.map_err(to_napi_err)
}

/// Send a text message. Only the "code" event fires: text rides inside the
/// offer, so there is no transit connection and no progress to report.
#[napi]
pub async fn send_text(
    id: u32,
    text: String,
    code: Option<String>,
    server: ServerConfig,
    callback: Callback,
) -> Result<()> {
    let cancel = cancel_future(id);
    let result = wormhole_core::send_text(
        &text,
        code.as_deref(),
        &server.into(),
        move |c| emit(&callback, code_event(c)),
        cancel,
    )
    .await;
    clear_cancel(id);
    result.map_err(to_napi_err)
}

/// Send several files and folders as one transfer: zipped, each path a
/// top-level entry, under a directory offer marked loose. A receiver that
/// knows the marker puts them straight into its receive folder; any other
/// client saves a folder called `bundle_name`. For two or more items - one
/// file or one folder goes through `send_file` / `send_folder`.
#[napi]
pub async fn send_files(
    id: u32,
    paths: Vec<String>,
    bundle_name: String,
    code: Option<String>,
    server: ServerConfig,
    callback: Callback,
) -> Result<()> {
    let on_code = callback.clone();
    let on_transit = callback.clone();
    let on_progress = callback;
    let cancel = cancel_future(id);
    let paths: Vec<std::path::PathBuf> = paths.into_iter().map(Into::into).collect();
    let result = wormhole_core::send_files(
        &paths,
        &bundle_name,
        code.as_deref(),
        &server.into(),
        move |c| emit(&on_code, code_event(c)),
        move |i| emit(&on_transit, transit_event(i)),
        move |d, t| emit(&on_progress, progress_event(d, t)),
        cancel,
    )
    .await;
    clear_cancel(id);
    result.map_err(to_napi_err)
}

/// Send the folder at `path` as a protocol-v1 directory offer (zipped into a
/// temp archive; the receiver unpacks it back into a folder).
#[napi]
pub async fn send_folder(
    id: u32,
    path: String,
    code: Option<String>,
    server: ServerConfig,
    callback: Callback,
) -> Result<()> {
    let on_code = callback.clone();
    let on_transit = callback.clone();
    let on_progress = callback;
    let cancel = cancel_future(id);
    let result = wormhole_core::send_folder(
        &path,
        code.as_deref(),
        &server.into(),
        move |c| emit(&on_code, code_event(c)),
        move |i| emit(&on_transit, transit_event(i)),
        move |d, t| emit(&on_progress, progress_event(d, t)),
        cancel,
    )
    .await;
    clear_cancel(id);
    result.map_err(to_napi_err)
}

fn park_staged(
    id: u32,
    result: std::result::Result<StagedArchive, wormhole_core::Error>,
) -> Result<PreparedArchive> {
    let staged = result.map_err(to_napi_err)?;
    let stats = staged.stats();
    STAGED.lock().unwrap().insert(id, staged);
    Ok(PreparedArchive {
        num_files: stats.num_files as f64,
        num_bytes: stats.num_bytes as f64,
        skipped_links: stats.skipped_links as f64,
    })
}

/// Pack the folder at `path` and park the archive under `id` for
/// `send_prepared`. "packing" events say how far it has got. Nothing is
/// offered, and no code claimed, until `send_prepared` - so the app can show
/// the packing and choose the code only once it is done.
#[napi]
pub async fn prepare_folder(id: u32, path: String, callback: Callback) -> Result<PreparedArchive> {
    let cancel = cancel_future(id);
    let result = wormhole_core::stage_folder(
        &path,
        move |d, t| emit(&callback, packing_event(d, t)),
        cancel,
    )
    .await;
    clear_cancel(id);
    park_staged(id, result)
}

/// Pack several files and folders as one loose bundle (see `send_files`)
/// and park the archive under `id` for `send_prepared`.
#[napi]
pub async fn prepare_files(
    id: u32,
    paths: Vec<String>,
    bundle_name: String,
    callback: Callback,
) -> Result<PreparedArchive> {
    let cancel = cancel_future(id);
    let paths: Vec<std::path::PathBuf> = paths.into_iter().map(Into::into).collect();
    let result = wormhole_core::stage_files(
        &paths,
        &bundle_name,
        move |d, t| emit(&callback, packing_event(d, t)),
        cancel,
    )
    .await;
    clear_cancel(id);
    park_staged(id, result)
}

/// Send the archive parked under `id` by `prepare_folder` / `prepare_files`.
/// Its workspace is removed when this returns, whatever the outcome.
#[napi]
pub async fn send_prepared(
    id: u32,
    code: Option<String>,
    server: ServerConfig,
    callback: Callback,
) -> Result<()> {
    let staged = STAGED
        .lock()
        .unwrap()
        .remove(&id)
        .ok_or_else(|| to_napi_err(wormhole_core::Error::Cancelled))?;
    let on_code = callback.clone();
    let on_transit = callback.clone();
    let on_progress = callback;
    let cancel = cancel_future(id);
    let result = wormhole_core::send_staged(
        staged,
        code.as_deref(),
        &server.into(),
        move |c| emit(&on_code, code_event(c)),
        move |i| emit(&on_transit, transit_event(i)),
        move |d, t| emit(&on_progress, progress_event(d, t)),
        cancel,
    )
    .await;
    clear_cancel(id);
    result.map_err(to_napi_err)
}

/// Wait for the offer under `code`; park it under `id` for accept/reject.
#[napi]
pub async fn request_receive(id: u32, code: String, server: ServerConfig) -> Result<FileOffer> {
    let cancel = cancel_future(id);
    let result = wormhole_core::request_receive(&code, &server.into(), cancel).await;
    clear_cancel(id);
    park_offer(id, result.map_err(to_napi_err)?)
}

/// What the app sees of `pending`, which is parked under `id` for
/// `accept_receive` / `reject_receive`.
fn park_offer(id: u32, pending: PendingReceive) -> Result<FileOffer> {
    let offer = FileOffer {
        file_name: pending.file_name.clone(),
        file_size: pending.file_size as f64,
        folder: pending.folder.as_ref().map(|f| FolderOffer {
            dir_name: f.dir_name.clone(),
            num_files: f.num_files as f64,
            num_bytes: f.num_bytes as f64,
            loose: f.loose.map(|b| LooseBundle {
                files: b.files as f64,
                folders: b.folders as f64,
            }),
        }),
        text: pending.text.clone(),
    };
    RECEIVES.lock().unwrap().insert(id, pending);
    Ok(offer)
}

/// Accept the offer parked under `id`, writing into `dest_dir`.
#[napi]
pub async fn accept_receive(id: u32, dest_dir: String, callback: Callback) -> Result<String> {
    let pending = RECEIVES
        .lock()
        .unwrap()
        .remove(&id)
        .ok_or_else(|| Error::from_reason("no pending receive under this id"))?;
    let on_transit = callback.clone();
    let on_progress = callback;
    let cancel = cancel_future(id);
    let result = pending
        .accept(
            &dest_dir,
            move |i| emit(&on_transit, transit_event(i)),
            move |d, t| emit(&on_progress, progress_event(d, t)),
            cancel,
        )
        .await;
    clear_cancel(id);
    let path = result.map_err(to_napi_err)?;
    Ok(path.to_string_lossy().into_owned())
}

/// Reject the offer parked under `id`.
#[napi]
pub async fn reject_receive(id: u32) -> Result<()> {
    let pending = RECEIVES
        .lock()
        .unwrap()
        .remove(&id)
        .ok_or_else(|| Error::from_reason("no pending receive under this id"))?;
    pending.reject().await.map_err(to_napi_err)
}

// ---- Paired connections (wormhole-core src/paired.rs) ----

/// What a device says about rotation: whether it asks for one in this
/// exchange, and the fingerprint of the secret it sends on.
#[napi(object)]
#[derive(Clone)]
pub struct RotationHello {
    pub wants: bool,
    pub base: String,
}

/// What the handshake of a paired connection told this side.
#[napi(object)]
pub struct PairedHandshake {
    /// The other device's hello; absent when it does not know rotation.
    pub peer: Option<RotationHello>,
    /// 32 bytes both sides derive from the session key, unpadded base64url.
    pub rotation_value: String,
}

fn to_core_hello(h: RotationHello) -> wormhole_core::RotationHello {
    wormhole_core::RotationHello { wants: h.wants, base: h.base }
}

fn handshake_out(h: &wormhole_core::PairedHandshake) -> PairedHandshake {
    PairedHandshake {
        peer: h.peer.clone().map(|p| RotationHello { wants: p.wants, base: p.base }),
        rotation_value: h.rotation_value_base64url(),
    }
}

fn no_paired(side: &str) -> Error {
    Error::from_reason(format!("no paired {side} connection under this id"))
}

/// Claim `code` as the sender of a paired transfer and wait for the
/// receiver, up to the end of the handshake; park the connection under
/// `id`. Nothing is offered until a `paired_send_*` call.
#[napi]
pub async fn paired_connect_send(
    id: u32,
    code: String,
    server: ServerConfig,
    hello: RotationHello,
) -> Result<PairedHandshake> {
    let cancel = cancel_future(id);
    let result =
        wormhole_core::paired_connect_send(&code, &server.into(), &to_core_hello(hello), cancel)
            .await;
    clear_cancel(id);
    let sender = result.map_err(to_napi_err)?;
    let out = handshake_out(sender.handshake());
    PAIRED_SENDERS.lock().unwrap().insert(id, sender);
    Ok(out)
}

/// Join `code` as the receiver of a paired transfer, up to the end of the
/// handshake; park the connection under `id`. Nothing is read or
/// acknowledged until `paired_request`.
#[napi]
pub async fn paired_connect_receive(
    id: u32,
    code: String,
    server: ServerConfig,
    hello: RotationHello,
) -> Result<PairedHandshake> {
    let cancel = cancel_future(id);
    let result =
        wormhole_core::paired_connect_receive(&code, &server.into(), &to_core_hello(hello), cancel)
            .await;
    clear_cancel(id);
    let receiver = result.map_err(to_napi_err)?;
    let out = handshake_out(receiver.handshake());
    PAIRED_RECEIVERS.lock().unwrap().insert(id, receiver);
    Ok(out)
}

fn take_sender(id: u32) -> Result<PairedSender> {
    PAIRED_SENDERS.lock().unwrap().remove(&id).ok_or_else(|| no_paired("send"))
}

/// Send one file on the paired connection parked under `id`.
#[napi]
pub async fn paired_send_file(id: u32, path: String, callback: Callback) -> Result<()> {
    let sender = take_sender(id)?;
    let on_transit = callback.clone();
    let on_progress = callback;
    let cancel = cancel_future(id);
    let result = sender
        .send_file(
            &path,
            move |i| emit(&on_transit, transit_event(i)),
            move |d, t| emit(&on_progress, progress_event(d, t)),
            cancel,
        )
        .await;
    clear_cancel(id);
    result.map_err(to_napi_err)
}

/// Send the archive `prepare_folder` / `prepare_files` parked under `id` on
/// the paired connection parked under the same id.
#[napi]
pub async fn paired_send_prepared(id: u32, callback: Callback) -> Result<()> {
    let sender = take_sender(id)?;
    let staged = STAGED
        .lock()
        .unwrap()
        .remove(&id)
        .ok_or_else(|| to_napi_err(wormhole_core::Error::Cancelled))?;
    let on_transit = callback.clone();
    let on_progress = callback;
    let cancel = cancel_future(id);
    let result = sender
        .send_staged(
            staged,
            move |i| emit(&on_transit, transit_event(i)),
            move |d, t| emit(&on_progress, progress_event(d, t)),
            cancel,
        )
        .await;
    clear_cancel(id);
    result.map_err(to_napi_err)
}

/// Send a text on the paired connection parked under `id`.
#[napi]
pub async fn paired_send_text(id: u32, text: String) -> Result<()> {
    let sender = take_sender(id)?;
    let cancel = cancel_future(id);
    let result = sender.send_text(&text, cancel).await;
    clear_cancel(id);
    result.map_err(to_napi_err)
}

/// Read the sender's offer on the paired connection parked under `id` and
/// park it under the same id for `accept_receive` / `reject_receive`. A text
/// arrives complete, acknowledged here.
#[napi]
pub async fn paired_request(id: u32) -> Result<FileOffer> {
    let receiver = PAIRED_RECEIVERS
        .lock()
        .unwrap()
        .remove(&id)
        .ok_or_else(|| no_paired("receive"))?;
    let cancel = cancel_future(id);
    let result = receiver.request(cancel).await;
    clear_cancel(id);
    park_offer(id, result.map_err(to_napi_err)?)
}

/// Read a chat message on the paired connection parked under `id` without
/// acknowledging it, and park it under the same id until `paired_acknowledge`
/// or `paired_refuse`. A file or a folder is refused here, and nothing parked.
#[napi]
pub async fn paired_read_text(id: u32) -> Result<String> {
    let receiver = PAIRED_RECEIVERS
        .lock()
        .unwrap()
        .remove(&id)
        .ok_or_else(|| no_paired("receive"))?;
    let cancel = cancel_future(id);
    let result = receiver.read_text(cancel).await;
    clear_cancel(id);
    let pending = result.map_err(to_napi_err)?;
    let text = pending.text().to_owned();
    PENDING_TEXTS.lock().unwrap().insert(id, pending);
    Ok(text)
}

fn take_text(id: u32) -> Result<PendingText> {
    let text = PENDING_TEXTS.lock().unwrap().remove(&id);
    text.ok_or_else(|| Error::from_reason("no unanswered message under this id"))
}

/// Tell the sender of the message parked under `id` that it was delivered.
#[napi]
pub async fn paired_acknowledge(id: u32) -> Result<()> {
    let text = take_text(id)?;
    let cancel = cancel_future(id);
    let result = text.acknowledge(cancel).await;
    clear_cancel(id);
    result.map_err(to_napi_err)
}

/// Tell the sender of the message parked under `id` that it was not taken.
#[napi]
pub async fn paired_refuse(id: u32) -> Result<()> {
    take_text(id)?.refuse().await.map_err(to_napi_err)
}

/// End the paired connection parked under `id` without a transfer, telling
/// the other side. Nothing parked there is not an error.
#[napi]
pub async fn paired_close(id: u32) -> Result<()> {
    let sender = PAIRED_SENDERS.lock().unwrap().remove(&id);
    if let Some(sender) = sender {
        return sender.close().await.map_err(to_napi_err);
    }
    let receiver = PAIRED_RECEIVERS.lock().unwrap().remove(&id);
    if let Some(receiver) = receiver {
        return receiver.close().await.map_err(to_napi_err);
    }
    Ok(())
}

/// The nameplates claimed on the server, asked once on one connection.
#[napi]
pub async fn list_nameplates(server: ServerConfig) -> Result<Vec<String>> {
    wormhole_core::list_nameplates(&server.into()).await.map_err(to_napi_err)
}

/// Forget the poll under `id`, if it is still this one: a caller may have
/// closed it and opened another under the same id meanwhile.
fn forget_poll(id: u32, poll: &Arc<NameplatePoll>) {
    let mut polls = POLLS.lock().unwrap();
    if polls.get(&id).is_some_and(|p| Arc::ptr_eq(p, poll)) {
        polls.remove(&id);
    }
}

/// Connect to the server for a poll and keep it under `id`: `poll_list` as
/// often as wanted, then `poll_close`, which also ends this call while it is
/// still connecting. A poll already under `id` is closed.
///
/// Not an `async fn`: the body of one starts on another thread, some time
/// after the call has returned, and a `poll_close` right behind it would find
/// nothing to close and leave the connection open.
#[napi(ts_return_type = "Promise<void>")]
pub fn poll_open(env: Env, id: u32, server: ServerConfig) -> Result<Object> {
    let poll = Arc::new(NameplatePoll::new());
    if let Some(earlier) = POLLS.lock().unwrap().insert(id, poll.clone()) {
        earlier.close();
    }
    env.spawn_future(async move {
        let result = poll.open(&server.into()).await;
        if result.is_err() {
            forget_poll(id, &poll);
        }
        result.map_err(to_napi_err)
    })
}

/// The nameplates claimed right now. Once this has failed the poll is over:
/// open a new one.
#[napi]
pub async fn poll_list(id: u32) -> Result<Vec<String>> {
    let poll = POLLS.lock().unwrap().get(&id).cloned();
    let poll = poll.ok_or_else(|| to_napi_err(wormhole_core::Error::PollNotOpen))?;
    poll.list().await.map_err(to_napi_err)
}

/// Close the poll under `id`, whatever it is doing. None there is not an
/// error.
#[napi]
pub fn poll_close(id: u32) {
    if let Some(poll) = POLLS.lock().unwrap().remove(&id) {
        poll.close();
    }
}

#[napi]
pub fn create_test_file(dir: String, size_kb: u32) -> Result<String> {
    wormhole_core::create_test_file(dir, size_kb).map_err(to_napi_err)
}

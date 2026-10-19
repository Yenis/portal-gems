//! PortalGems desktop engine: napi-rs addon over `wormhole-core`.
//!
//! Electron's V8 memory cage forbids external ArrayBuffers, which rules out
//! the libffi-based `@ubjs/node` runtime inside Electron. This addon avoids
//! the problem entirely: only strings and f64 numbers cross the FFI boundary.
//!
//! Transfers and pending receives are tracked in id-keyed registries instead
//! of napi classes: the JS side allocates an id, passes it to the async
//! functions, and can call `cancel_transfer(id)` / `accept_receive(id, ..)` /
//! `reject_receive(id)` against it. This sidesteps napi lifetime rules for
//! async methods on class instances.

use std::collections::HashMap;
use std::sync::Mutex;

use napi::bindgen_prelude::*;
use napi::threadsafe_function::{ErrorStrategy, ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi_derive::napi;
use once_cell::sync::Lazy;
use tokio::sync::oneshot;

use wormhole_core::{PendingReceive, StagedArchive};

static CANCELS: Lazy<Mutex<HashMap<u32, oneshot::Sender<()>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
static RECEIVES: Lazy<Mutex<HashMap<u32, PendingReceive>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
/// Archives packed by `prepare_folder` / `prepare_files`, waiting for
/// `send_prepared` under the same id. Dropping one removes its workspace.
static STAGED: Lazy<Mutex<HashMap<u32, StagedArchive>>> =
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
/// accept phase). An archive prepared and not yet sent is discarded.
#[napi]
pub fn cancel_transfer(id: u32) {
    if let Some(tx) = CANCELS.lock().unwrap().remove(&id) {
        let _ = tx.send(());
    }
    STAGED.lock().unwrap().remove(&id);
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
    let pending = result.map_err(to_napi_err)?;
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

#[napi]
pub fn create_test_file(dir: String, size_kb: u32) -> Result<String> {
    wormhole_core::create_test_file(dir, size_kb).map_err(to_napi_err)
}

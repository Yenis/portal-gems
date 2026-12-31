//! PortalGems Ubuntu Touch engine: `wormhole-core` behind three C functions,
//! for the Qt app in `packages/app-ubuntu-touch`.
//!
//! The shape is that of the desktop addon (`native/wormhole-node`): the app
//! numbers its calls, and what a call reports comes back under its number. A
//! call is a name and a JSON object, and so is every event, so that a new
//! call of the engine changes neither the C header nor the C++ behind it:
//!
//! - `{"event":"code","code":"7-crossover-clockwork"}`
//! - `{"event":"transit","info":"..."}`
//! - `{"event":"progress","done":1,"total":2}`, and `"packing"` alike
//! - `{"event":"done","result":...}` or `{"event":"failed","message":"..."}`,
//!   one of them, last
//!
//! What has to stay open between two calls - an offer nobody answered yet, a
//! paired connection after its handshake, a packed archive - is kept here
//! under the number of the call that made it, and the next call for it uses
//! that number again. One call at a time under a number. `pg_cancel` ends the
//! call and lets go of what is kept, whichever of the two there is.
//!
//! | Call | Needs | Result, and what is kept |
//! |---|---|---|
//! | `sendFile` | path, code?, server | |
//! | `sendText` | text, code?, server | |
//! | `prepareFolder` | path | `{numFiles, numBytes, skippedLinks}`, the archive |
//! | `prepareFiles` | paths, bundleName | the same |
//! | `sendPrepared` | prepared, code?, server | |
//! | `requestReceive` | code, server | the offer; kept unless it is a text |
//! | `acceptReceive` | destDir | the path it was saved under |
//! | `rejectReceive` | | |
//! | `pairedConnectSend` | code, server, hello | `{peer, rotationValue}`, the connection |
//! | `pairedConnectReceive` | code, server, hello | the same |
//! | `pairedSendFile` | path | |
//! | `pairedSendPrepared` | prepared | |
//! | `pairedSendText` | text | |
//! | `pairedRequest` | | as `requestReceive` |
//! | `pairedReadText` | | the text, unanswered |
//! | `pairedAcknowledge`, `pairedRefuse` | | |
//! | `pairedClose` | | tells the other side; none kept is no error |
//! | `listNameplates` | server | the slots claimed |
//! | `pollOpen` | server | the poll |
//! | `pollList` | | the slots claimed; the poll, unless it failed |
//! | `whatIsOpen` | | `{running, kept}`: calls besides this one, and names; for tests |
//!
//! `server` is `{rendezvousUrl?, transitUrl?}`, `hello` is `{wants, base}`,
//! and `prepared` the number an archive is kept under.
//!
//! Every call runs on a thread of its own: there are never more than a few,
//! and they spend their time waiting.

use std::collections::HashMap;
use std::ffi::{c_char, c_void, CStr, CString};
use std::future::Future;
use std::path::PathBuf;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use wormhole_core::{
    Error, NameplatePoll, PairedHandshake, PairedReceiver, PairedSender, PendingReceive,
    PendingText, RotationHello, ServerConfig, StagedArchive,
};

pub type EventFn = extern "C" fn(*mut c_void, u32, *const c_char);

struct Listener {
    on_event: EventFn,
    context: *mut c_void,
}
// The app promises in `pg_init` that both may be used from any thread.
unsafe impl Send for Listener {}
unsafe impl Sync for Listener {}

static LISTENER: OnceLock<Listener> = OnceLock::new();

/// What waits for the app's next call. Dropping any of them closes it.
enum Kept {
    Archive(StagedArchive),
    Offer(PendingReceive),
    Sender(PairedSender),
    Receiver(PairedReceiver),
    Text(PendingText),
    Poll(NameplatePoll),
}

impl Kept {
    fn name(&self) -> &'static str {
        match self {
            Kept::Archive(_) => "archive",
            Kept::Offer(_) => "offer",
            Kept::Sender(_) => "sender",
            Kept::Receiver(_) => "receiver",
            Kept::Text(_) => "text",
            Kept::Poll(_) => "poll",
        }
    }
}

/// What is going on, and what is kept, by its number.
#[derive(Default)]
struct Calls {
    cancels: HashMap<u32, async_channel::Sender<()>>,
    kept: HashMap<u32, Kept>,
}

fn calls() -> MutexGuard<'static, Calls> {
    static CALLS: OnceLock<Mutex<Calls>> = OnceLock::new();
    // A call that panicked is reported as failed; the maps are whole.
    CALLS.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

/// Keep `it` for the next call under `id`, unless this one was cancelled just
/// as it finished: then nobody would come for it.
fn keep(id: u32, it: Kept) -> Result<(), String> {
    let mut calls = calls();
    if calls.cancels.contains_key(&id) {
        calls.kept.insert(id, it);
        return Ok(());
    }
    // Outside the lock: closing a connection takes a moment.
    drop(calls);
    drop(it);
    Err(Error::Cancelled.to_string())
}

/// Take back what `keep` kept.
macro_rules! take {
    ($id:expr, $kind:ident) => {{
        let kept = calls().kept.remove(&$id);
        match kept {
            Some(Kept::$kind(it)) => Ok(it),
            _ => Err(format!("nothing of the kind is kept under {}", $id)),
        }
    }};
}

fn emit(id: u32, event: Value) {
    let Some(listener) = LISTENER.get() else { return };
    // JSON writes a NUL as \u0000, so there is none in it.
    let Ok(text) = CString::new(event.to_string()) else { return };
    (listener.on_event)(listener.context, id, text.as_ptr());
}

/// Between two reports of progress. The engine reports every few kilobytes,
/// and each report is an event in the app's own queue.
const PROGRESS_EVERY: Duration = Duration::from_millis(100);

fn progress(id: u32, event: &'static str) -> impl FnMut(u64, u64) + Send + 'static {
    let mut last: Option<Instant> = None;
    move |done, total| {
        if done < total && last.is_some_and(|at| at.elapsed() < PROGRESS_EVERY) {
            return;
        }
        last = Some(Instant::now());
        emit(id, json!({ "event": event, "done": done, "total": total }));
    }
}

type Outcome = Result<Value, String>;

fn text(args: &Value, name: &str) -> Result<String, String> {
    args[name].as_str().map(str::to_owned).ok_or_else(|| format!("no {name} given"))
}

fn server(args: &Value) -> ServerConfig {
    let field = |name: &str| args["server"][name].as_str().map(str::to_owned);
    ServerConfig { rendezvous_url: field("rendezvousUrl"), transit_url: field("transitUrl") }
}

fn hello(args: &Value) -> Result<RotationHello, String> {
    let hello = &args["hello"];
    Ok(RotationHello {
        wants: hello["wants"].as_bool().ok_or("no hello given")?,
        base: text(hello, "base")?,
    })
}

fn archive(args: &Value) -> Result<StagedArchive, String> {
    let id = args["prepared"].as_u64().and_then(|n| u32::try_from(n).ok());
    take!(id.ok_or("no prepared given")?, Archive)
}

fn keep_archive(id: u32, archive: StagedArchive) -> Outcome {
    let stats = archive.stats();
    keep(id, Kept::Archive(archive))?;
    Ok(json!({
        "numFiles": stats.num_files,
        "numBytes": stats.num_bytes,
        "skippedLinks": stats.skipped_links,
    }))
}

fn keep_offer(id: u32, pending: PendingReceive) -> Outcome {
    let offer = json!({
        "fileName": pending.file_name,
        "fileSize": pending.file_size,
        "text": pending.text,
        "folder": pending.folder.as_ref().map(|f| json!({
            "dirName": f.dir_name,
            "numFiles": f.num_files,
            "numBytes": f.num_bytes,
            "loose": f.loose.as_ref().map(|l| json!({ "files": l.files, "folders": l.folders })),
        })),
    });
    // A text is complete, and acknowledged already.
    if pending.text.is_none() {
        keep(id, Kept::Offer(pending))?;
    }
    Ok(offer)
}

fn handshake(met: &PairedHandshake) -> Value {
    json!({
        "peer": met.peer.as_ref().map(|p| json!({ "wants": p.wants, "base": p.base })),
        "rotationValue": met.rotation_value_base64url(),
    })
}

/// `work`, for the calls of the engine that cannot be cancelled themselves.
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

async fn run(id: u32, method: &str, args: Value, cancel: impl Future<Output = ()>) -> Outcome {
    let on_code = move |code: String| emit(id, json!({ "event": "code", "code": code }));
    let on_transit = move |info: String| emit(id, json!({ "event": "transit", "info": info }));
    let moved = progress(id, "progress");
    let packed = progress(id, "packing");
    let fail = |e: Error| e.to_string();
    let code = args["code"].as_str();
    let server = server(&args);
    match method {
        "sendFile" => {
            let path = text(&args, "path")?;
            wormhole_core::send_file(path, code, &server, on_code, on_transit, moved, cancel)
                .await
                .map_err(fail)?;
        },
        "sendText" => {
            wormhole_core::send_text(&text(&args, "text")?, code, &server, on_code, cancel)
                .await
                .map_err(fail)?;
        },
        "prepareFolder" => {
            let archive = wormhole_core::stage_folder(text(&args, "path")?, packed, cancel)
                .await
                .map_err(fail)?;
            return keep_archive(id, archive);
        },
        "prepareFiles" => {
            let paths: Vec<PathBuf> =
                serde_json::from_value(args["paths"].clone()).map_err(|e| e.to_string())?;
            let name = text(&args, "bundleName")?;
            let archive =
                wormhole_core::stage_files(&paths, &name, packed, cancel).await.map_err(fail)?;
            return keep_archive(id, archive);
        },
        "sendPrepared" => {
            let archive = archive(&args)?;
            wormhole_core::send_staged(archive, code, &server, on_code, on_transit, moved, cancel)
                .await
                .map_err(fail)?;
        },
        "requestReceive" => {
            let pending = wormhole_core::request_receive(&text(&args, "code")?, &server, cancel)
                .await
                .map_err(fail)?;
            return keep_offer(id, pending);
        },
        "acceptReceive" => {
            let saved = take!(id, Offer)?
                .accept(text(&args, "destDir")?, on_transit, moved, cancel)
                .await
                .map_err(fail)?;
            return Ok(json!(saved.to_string_lossy()));
        },
        "rejectReceive" => take!(id, Offer)?.reject().await.map_err(fail)?,
        "pairedConnectSend" => {
            let (code, hello) = (text(&args, "code")?, hello(&args)?);
            let sender = wormhole_core::paired_connect_send(&code, &server, &hello, cancel)
                .await
                .map_err(fail)?;
            let met = handshake(sender.handshake());
            keep(id, Kept::Sender(sender))?;
            return Ok(met);
        },
        "pairedConnectReceive" => {
            let (code, hello) = (text(&args, "code")?, hello(&args)?);
            let receiver = wormhole_core::paired_connect_receive(&code, &server, &hello, cancel)
                .await
                .map_err(fail)?;
            let met = handshake(receiver.handshake());
            keep(id, Kept::Receiver(receiver))?;
            return Ok(met);
        },
        "pairedSendFile" => {
            take!(id, Sender)?
                .send_file(text(&args, "path")?, on_transit, moved, cancel)
                .await
                .map_err(fail)?;
        },
        "pairedSendPrepared" => {
            take!(id, Sender)?
                .send_staged(archive(&args)?, on_transit, moved, cancel)
                .await
                .map_err(fail)?;
        },
        "pairedSendText" => {
            take!(id, Sender)?.send_text(&text(&args, "text")?, cancel).await.map_err(fail)?;
        },
        "pairedRequest" => {
            let pending = take!(id, Receiver)?.request(cancel).await.map_err(fail)?;
            return keep_offer(id, pending);
        },
        "pairedReadText" => {
            let arrived = take!(id, Receiver)?.read_text(cancel).await.map_err(fail)?;
            let said = json!(arrived.text());
            keep(id, Kept::Text(arrived))?;
            return Ok(said);
        },
        "pairedAcknowledge" => take!(id, Text)?.acknowledge(cancel).await.map_err(fail)?,
        "pairedRefuse" => take!(id, Text)?.refuse().await.map_err(fail)?,
        "pairedClose" => {
            let kept = calls().kept.remove(&id);
            match kept {
                Some(Kept::Sender(sender)) => sender.close().await.map_err(fail)?,
                Some(Kept::Receiver(receiver)) => receiver.close().await.map_err(fail)?,
                _ => {},
            }
        },
        "listNameplates" => {
            let listed = or_cancel(wormhole_core::list_nameplates(&server), cancel)
                .await
                .map_err(fail)?;
            return Ok(json!(listed));
        },
        "pollOpen" => {
            let poll = NameplatePoll::new();
            or_cancel(poll.open(&server), cancel).await.map_err(fail)?;
            keep(id, Kept::Poll(poll))?;
        },
        "pollList" => {
            let poll = take!(id, Poll)?;
            let listed = or_cancel(poll.list(), cancel).await.map_err(fail)?;
            keep(id, Kept::Poll(poll))?;
            return Ok(json!(listed));
        },
        "whatIsOpen" => {
            let calls = calls();
            let kept: Vec<_> = calls.kept.values().map(Kept::name).collect();
            return Ok(json!({ "running": calls.cancels.len() - 1, "kept": kept }));
        },
        _ => return Err(format!("the engine has no call {method}")),
    }
    Ok(Value::Null)
}

fn start(id: u32, method: String, args: String) {
    let (stop, stopped) = async_channel::bounded(1);
    // Before the thread starts: a cancel may come right behind the call.
    calls().cancels.insert(id, stop);
    let work = move || {
        let outcome = catch_unwind(AssertUnwindSafe(|| -> Outcome {
            let args: Value = serde_json::from_str(&args).map_err(|e| e.to_string())?;
            let cancel = async move {
                // An error is the sender being dropped, which cancels nothing.
                if stopped.recv().await.is_err() {
                    std::future::pending::<()>().await;
                }
            };
            futures_lite::future::block_on(run(id, &method, args, cancel))
        }))
        .unwrap_or_else(|_| Err("the engine stopped unexpectedly".into()));
        calls().cancels.remove(&id);
        emit(id, match outcome {
            Ok(result) => json!({ "event": "done", "result": result }),
            Err(message) => json!({ "event": "failed", "message": message }),
        });
    };
    if let Err(e) = std::thread::Builder::new().name(format!("pg-{id}")).spawn(work) {
        calls().cancels.remove(&id);
        emit(id, json!({ "event": "failed", "message": e.to_string() }));
    }
}

/// # Safety
/// `on_event` and `context` must stay good for as long as the process runs,
/// from any thread.
#[no_mangle]
pub unsafe extern "C" fn pg_init(on_event: EventFn, context: *mut c_void) {
    let _ = LISTENER.set(Listener { on_event, context });
}

/// # Safety
/// `method` and `args` must be NUL-terminated strings.
#[no_mangle]
pub unsafe extern "C" fn pg_call(id: u32, method: *const c_char, args: *const c_char) {
    let owned = |s: *const c_char| unsafe { CStr::from_ptr(s) }.to_string_lossy().into_owned();
    start(id, owned(method), owned(args));
}

#[no_mangle]
pub extern "C" fn pg_cancel(id: u32) {
    let (stop, kept) = {
        let mut calls = calls();
        (calls.cancels.remove(&id), calls.kept.remove(&id))
    };
    if let Some(stop) = stop {
        let _ = stop.try_send(());
    }
    // Outside the lock: dropping a connection closes it.
    drop(kept);
}

/// Before the app ends: ends every call and closes what is kept, and returns
/// once the other side and the server have been told, or after `limit_ms`. A
/// code that is not given back stays taken until the server lets it expire.
#[no_mangle]
pub extern "C" fn pg_finish(limit_ms: u32) {
    let ids: Vec<u32> = {
        let calls = calls();
        calls.cancels.keys().chain(calls.kept.keys()).copied().collect()
    };
    for id in ids {
        pg_cancel(id);
    }
    let end = Instant::now() + Duration::from_millis(limit_ms.into());
    while still_talking() && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Whether a thread of a call is left, or one that closes a connection in the
/// background (`Drop for RendezvousServer` in magic-wormhole, which nobody
/// can wait for). The system knows them by the first 15 letters of the name.
fn still_talking() -> bool {
    let Ok(threads) = std::fs::read_dir("/proc/self/task") else { return false };
    threads.flatten().any(|thread| {
        let name = std::fs::read_to_string(thread.path().join("comm")).unwrap_or_default();
        name.starts_with("pg-") || name.starts_with("wormhole-goodby")
    })
}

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
//! Every call runs on a thread of its own: there are never more than a few,
//! and they spend their time waiting.

use std::collections::HashMap;
use std::ffi::{c_char, c_void, CStr, CString};
use std::future::Future;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use wormhole_core::{PendingReceive, ServerConfig};

pub type EventFn = extern "C" fn(*mut c_void, u32, *const c_char);

struct Listener {
    on_event: EventFn,
    context: *mut c_void,
}
// The app promises in `pg_init` that both may be used from any thread.
unsafe impl Send for Listener {}
unsafe impl Sync for Listener {}

static LISTENER: OnceLock<Listener> = OnceLock::new();

/// What is going on, or waiting for the app's next call, by its number.
#[derive(Default)]
struct Calls {
    cancels: HashMap<u32, async_channel::Sender<()>>,
    /// Offers waiting for `acceptReceive` or `rejectReceive`.
    receives: HashMap<u32, PendingReceive>,
}

fn calls() -> MutexGuard<'static, Calls> {
    static CALLS: OnceLock<Mutex<Calls>> = OnceLock::new();
    // A call that panicked is reported as failed; the maps are whole.
    CALLS.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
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

fn offer(pending: &PendingReceive) -> Value {
    json!({
        "fileName": pending.file_name,
        "fileSize": pending.file_size,
        "text": pending.text,
        "folder": pending.folder.as_ref().map(|f| json!({
            "dirName": f.dir_name,
            "numFiles": f.num_files,
            "numBytes": f.num_bytes,
            "loose": f.loose.as_ref().map(|l| json!({ "files": l.files, "folders": l.folders })),
        })),
    })
}

async fn run(
    id: u32,
    method: &str,
    args: Value,
    cancel: impl Future<Output = ()>,
) -> Outcome {
    let on_code = move |code: String| emit(id, json!({ "event": "code", "code": code }));
    let on_transit = move |info: String| emit(id, json!({ "event": "transit", "info": info }));
    let fail = |e: wormhole_core::Error| e.to_string();
    match method {
        "sendFile" | "sendFolder" => {
            let (path, code, server) = (text(&args, "path")?, args["code"].as_str(), server(&args));
            let moved = progress(id, "progress");
            if method == "sendFile" {
                wormhole_core::send_file(&path, code, &server, on_code, on_transit, moved, cancel)
                    .await
            } else {
                wormhole_core::send_folder(&path, code, &server, on_code, on_transit, moved, cancel)
                    .await
            }
            .map_err(fail)?;
            Ok(Value::Null)
        },
        "requestReceive" => {
            let pending = wormhole_core::request_receive(&text(&args, "code")?, &server(&args), cancel)
                .await
                .map_err(fail)?;
            let offered = offer(&pending);
            if pending.text.is_none() {
                calls().receives.insert(id, pending);
            }
            Ok(offered)
        },
        "acceptReceive" => {
            let pending = calls().receives.remove(&id).ok_or("there is no offer to accept")?;
            let saved = pending
                .accept(text(&args, "destDir")?, on_transit, progress(id, "progress"), cancel)
                .await
                .map_err(fail)?;
            Ok(json!(saved.to_string_lossy()))
        },
        "rejectReceive" => {
            let pending = calls().receives.remove(&id).ok_or("there is no offer to decline")?;
            pending.reject().await.map_err(fail)?;
            Ok(Value::Null)
        },
        _ => Err(format!("the engine has no call {method}")),
    }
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
    let (stop, parked) = {
        let mut calls = calls();
        (calls.cancels.remove(&id), calls.receives.remove(&id))
    };
    if let Some(stop) = stop {
        let _ = stop.try_send(());
    }
    // Outside the lock: dropping a connection closes it.
    drop(parked);
}

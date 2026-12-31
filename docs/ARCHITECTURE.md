# PortalGems - Architecture Reference

The single document to read before building new features. Deferred work with
its reasoning lives in `docs/BACKLOG.md`; the Symbian client has its own map
in `docs/SYMBIAN.md`. This describes the
released 1.6.0 (2026-12-31), with the Ubuntu Touch app 1.0.0; what was
verified, and how, is in section 8.
Per-phase discovery notes live in the other `docs/*.md` files; this is the
consolidated map.

```
                    ┌───────────────────────────────────────────┐
                    │            packages/core (TS)             │
                    │ tokens · i18n(6 langs) · pairing · errors │
                    └────────┬──────────────────────┬───────────┘
                             │                      │
              packages/app-mobile            packages/app-desktop
              (React Native 0.85)            (Electron, React DOM)
                             │                      │
              packages/wormhole-rn           src/engine.ts (IPC in main)
              (ubrn turbo-module, JSI)              │
                             │               native/wormhole-node
                             │               (napi-rs, id registry)
                             └──────────┬───────────┘
                                        │
                          native/wormhole-core (Rust)
                        app-shaped API over magic-wormhole.rs
                                        │
                        mailbox server + transit relay
              (PortalGems, public or your own; direct TCP when possible)
```

The Ubuntu Touch app (`packages/app-ubuntu-touch`, C++ and QML) stands beside
these two: `packages/core` bundled for Qt's JavaScript engine above, and
`native/wormhole-ut`, a C interface over `native/wormhole-core`, below. See
"The Ubuntu Touch app" in section 4.

## 1. The engine - `native/wormhole-core`

Rust crate over `magic-wormhole` 0.8.1 (EUPL-1.2; app is GPL-3.0-or-later via
the compatibility clause). The dependency is a **vendored copy** at
`native/magic-wormhole` (path dep) carrying a small local patch that exposes
protocol-v1 `directory` offers - the standard wormhole folder transfer the
released crate supports on the wire but hides. See
`native/magic-wormhole/PORTALGEMS-PATCH.md` for the exact diff and the
upgrade recipe; the patch is upstreamable. Wire format: the offer message is
`{"offer":{"directory":{dirname, mode:"zipfile/deflated", zipsize, numbytes,
numfiles}}}` followed by zip bytes - `mode` MUST be `"zipfile/deflated"` (the
only mode the Python reference accepts; upstream's own test fixture saying
"zipped" is wrong).

Public API (all take a `cancel` future that races
the ENTIRE pipeline - a waiting sender blocks inside `Wormhole::connect`, so
cancel must cover more than the transfer phase):

- `send_file(path, code: Option<&str>, on_code, on_transit, progress, cancel)`
  - `code: None` allocates a fresh 2-word code; `Some(code)` claims that exact
  code (`MailboxConnection::connect(..., allocate=true)`) - the pairing
  primitive.
- `send_folder(path, ...)` - zips the tree into a temp workspace (deflate,
  entries relative to the folder root, empty dirs kept, symlinks skipped,
  each file's Unix mode recorded, cancellable via an abort flag) and sends
  it as a directory offer.
- `send_files(paths, bundle_name, ...)` - several files and folders in one
  transfer. Zips the selection (each path a top-level entry, a folder as a
  tree, same-name items told apart as `name (1).ext`, compared without
  regard to case) and sends it as a directory offer carrying the loose
  marker `"portalgems":{"loose":true,"files":7,"folders":2}` - the counts
  are the top-level entries, what the receiver will see arrive, while
  `numfiles` still counts every file. For two or more items only: one file
  or one folder goes through `send_file`/`send_folder` so it reaches other
  clients as exactly that. Design: `docs/MULTI-FILE-DESIGN.md`.
- `stage_folder(path, progress, cancel)` / `stage_files(paths, bundle_name,
  progress, cancel) -> StagedArchive`, then `send_staged(staged, code, ...)` -
  the same two sends in two steps: pack, then offer. `progress(done, total)`
  reports bytes packed against a total measured by a size-only walk first
  (`tree_bytes`), every half percent, so a large folder shows a percentage
  instead of a long silence. Nothing is offered and no code claimed before
  `send_staged`, which is what lets an app choose the code once packing is
  over. Dropping a `StagedArchive` removes its workspace. Its `stats()`
  include `skipped_links`, the symbolic links packing left out, which the
  desktop shows the sender for the rest of the send: a tree that arrives
  without its links looks complete and may not work, and nothing at the
  receiving end can say why. (Android's SAF tree has no symlinks to skip,
  nor has Symbian.) `send_folder` and
  `send_files` are the two steps run back to back.
- `send_zip_as_folder(zip_path, dir_name, num_files, num_bytes, loose, ...)`
  - sends an app-staged zip as a directory offer; the Android path (Kotlin
  zips the SAF tree, Rust can't read `content://`). `loose:
  Option<LooseBundle{files, folders}>` adds the marker.
- `request_receive(code, cancel) -> PendingReceive { file_name, file_size,
  folder: Option<FolderOffer{dir_name, num_files, num_bytes, loose}> }`
  - `loose` is set when the sender offered a selection, not one folder, and
  carries its top-level file and folder counts for the prompt.
  `accept` does the same either way and returns the unpacked directory; the
  app moves its children into the receive folder instead of the directory.
  - connects and waits for the offer WITHOUT accepting: powers confirmation
  UIs. For directory offers `file_name`/`file_size` describe the zip transfer
  (`<dirname>.zip`) and `folder` carries what the UI should show.
  `PendingReceive::accept(dest_dir, ...) -> PathBuf` (never clobbers:
  `name (1).ext` for files, `name (1)` for folders - folder names are never
  extension-split). For a folder offer, accept stages the zip inside
  `dest_dir`, unpacks it into a folder named after the offer, deletes the
  zip, and returns the folder path. Unpacking is zip-slip-safe
  (`enclosed_name`), capped at `unpack_cap(num_bytes)` (claim + 25% +
  16 MiB) against zip bombs, and at `entry_cap(num_files)` entries (twice
  the claim + 10,000) against an archive of empty files, which the byte
  cap cannot see and which is refused before anything is created.
  Of an entry's Unix mode only the executable bit is applied, as git does:
  the file keeps the mode this system gives a new file and gains execute
  where it is readable (`mark_executable`, best effort). A sender's
  world-writable or unreadable mode never arrives, and neither can setuid.
  Before 1.4.6 no mode travelled in either direction, so a toolchain sent as
  a folder arrived with nothing executable.
  `wh_unpack_cap` and `wh_entry_cap` in `native/wormhole-mini` are the same
  two rules, with the same test tables. A transfer that does not complete leaves nothing
  staged: the partial file, and a half-unpacked folder, are removed by a
  `Drop` guard rather than on an error path, because cancellation arrives as
  a dropped future (the apps abort the UniFFI future) and never unwinds. That
  matters beyond tidiness - a leftover partial would push the next transfer
  of that name to `name (1).ext`. `::reject()` unchanged.
- `receive_file(...)` = request + auto-accept (the apps do not use it).
- **Paired connections** (`src/paired.rs`), for rotating the pairing secret
  (`docs/PAIRING-ROTATION-DESIGN.md`, section 16).
  `paired_connect_send(code, server, hello, cancel) -> PairedSender`
  claims the code, `paired_connect_receive(...) -> PairedReceiver` joins
  it; both stop once the key exchange is done and the version records have
  crossed, before anything is offered or acknowledged, so the app can store
  between the handshake and the payload. `handshake()` then gives
  `PairedHandshake { peer: Option<RotationHello>, rotation_value }`: the
  other device's hello (`None` for a device without rotation) and 32 bytes
  both sides derive from the session key (HKDF-SHA256, info
  `portalgems-rotate-value-v1`). The transfer is a second call on the
  connection: `send_file` / `send_staged` / `send_zip_as_folder` /
  `send_text` for the sender, `request() -> PendingReceive` for the
  receiver (a text is acknowledged there, not before), or `close()` on
  either side, which sends the transfer protocol's error message first so
  the other side fails at once instead of waiting out its timeout. The
  hello `{ wants, base }` travels in the version record as
  `"portalgems-rotation": {"v":1,"wants":true,"base":"<16 hex>"}` beside
  `abilities`; other clients and older PortalGems ignore it, and one-shot
  calls never send it. The record is under 256 bytes, well within the
  512 the Symbian client reads it into.
- `PairedReceiver::read_text(cancel) -> PendingText` - the receive of a
  chat, in place of `request()` (the eleventh patch): the text is handed over
  and the sender goes on waiting until `acknowledge(cancel)` or `refuse()`
  (it then fails with `REFUSED_REASON`). In between the app checks the text
  and stores a rotation (`takeChatMessage` in `packages/core`). A file or a
  folder is refused by the engine. It gives up after 10 s of silence
  (`SILENCE_LIMIT`), where `request()` allows a file's sender 20. When
  `acknowledge` fails, nobody knows whether the sender was told: the message
  has arrived all the same, and a repeat has the same identity. No app uses
  it yet.
- `list_nameplates(server) -> Vec<String>` - the nameplates claimed on the
  server, on one connection (the sixth patch in
  `native/magic-wormhole/PORTALGEMS-PATCH.md`). Joining a code already
  lists the nameplates first and fails at once if the code's is missing,
  but on a fresh connection per code; a receiver with many codes to look
  for asks once and joins only those listed.
- `NameplatePoll` (`src/poll.rs`) - the same question on one connection,
  for a chat on screen: `new()`, `open(server)`, `list()` as often as
  wanted, `close()` (the tenth patch). When to ask and what to look for is
  for `packages/core` to decide. A `list` that failed or was dropped halfway
  ends the poll, because its answer may still come and would pass for the
  next one's: every call after it gives `PollNotOpen`, and the caller opens
  a new one. `close()` works at any time and ends an `open` or a `list` that
  is still waiting. Each wait for the server is limited to
  `CONNECT_TIMEOUT` (20 s) of silence. No app uses it yet.
- **A dropped connection gives its code back** (the eighth patch in
  `native/magic-wormhole/PORTALGEMS-PATCH.md`). Whatever ends an exchange
  early - the `cancel` future, an app aborting the call, an error, a timeout
  - drops the server connection, and a short background thread then releases
  the nameplate and closes the mailbox. The call returns without waiting for
  it. A crash or a lost network still leaves the claim until the server
  expires it, so the attempt codes below stay.
- `create_test_file(dir, size_kb)` - dev/test helper.
- File names from the network are sanitized (`sanitize_file_name` strips path
  components; empty/dot names → `received.bin`; folder names via
  `sanitize_dir_name` → `received`).
- Zip via the `zip` crate (deflate only, pure Rust through miniz_oxide - keeps
  the Android/F-Droid "no C deps" posture); blocking zip/unzip work runs on
  the `blocking` crate's thread pool.
- Reaching the mailbox server is bounded by `CONNECT_TIMEOUT` (20 s):
  `open_mailbox` is the one place a send or a receive connects and claims,
  allocates or joins its code, and it fails with `Error::ConnectTimeout` if
  the server has not answered by then. The bound stops there on purpose.
  Everything after it - `Wormhole::connect`, where a sender waits for its
  receiver - can take as long as the other person does. The engine cannot
  tell an offline device from a silent server, so `errors.connectTimeout`
  names both, and `isServerUnreachableError` is true for it.
- A code holds two devices, and the server turns a third away with the
  error `crowded`. magic-wormhole reports that as "Error with the rendezvous
  server connection" - its words for a server it cannot reach - and keeps
  the server's own word in the error's source, which no binding carries. So
  `From<WormholeError>` picks that one case out as `Error::Crowded`, which
  `errors.ts` maps to `errors.codeUnusable` with no "Change server" shortcut.
  The string says only that the code can no longer be used: the usual third
  arrival is the user's own crashed or cancelled attempt, and naming "two
  devices" reads as a file that went to someone else.
- Errors: one flat `Error` enum (`InvalidCode`, `Cancelled`, `AlreadyConsumed`,
  `ConnectTimeout`, `Crowded`, wrapped wormhole/transfer/IO). Foreign sides receive the Display string;
  `packages/core/src/errors.ts::friendlyError` pattern-matches it to
  localized messages. If you add error cases, extend BOTH - and regenerate
  the Android binding, which decodes the enum by position: a variant it does
  not know arrives as `UnexpectedEnumCase`, and one added in the middle
  shifts the rest. For the TypeScript alone no cross-compile is needed: build
  the crate for the host, then from `native/wormhole-core` run `ubrn generate
  jsi bindings --library --ts-dir <tmp> --cpp-dir <tmp>
  target/debug/libwormhole_core.so`, format with wormhole-rn's prettier and
  copy `wormhole_core.ts` over. The C++ does not change for an error case.
- Wire-compatible with every magic-wormhole client (CLI, Warp, Destiny…) on the
  SAME servers. Every entry point takes a `ServerConfig { rendezvous_url,
  transit_url }` (uniffi Record / napi object); empty fields fall back to the
  community defaults. `app_config()` clones `APP_CONFIG` and overrides only the
  rendezvous URL - the app id stays fixed, so interop is preserved. Bad URLs
  surface as `Error::InvalidServerUrl` (mapped in `errors.ts`). The picker model
  + resolver live in `packages/core/src/servers.ts`; each app persists the
  choice (mobile `setSetting('pg-server')`, desktop localStorage `pg-server`)
  and passes the resolved config on every send/receive/pair call.
- **`wss://` (TLS) support is NOT default.** magic-wormhole's own `tls` feature
  maps to `async-tungstenite/async-tls`, which has no smol-runtime integration in
  0.34 and fails to compile; `native-tls` would drag in OpenSSL (painful for
  Android). So `Cargo.toml` instead enables rustls on the shared async-tungstenite
  (`async-tungstenite` with `futures-rustls-webpki-roots`) plus `rustls` with the
  `ring` provider, and `lib.rs::ensure_crypto_provider()` installs ring once at
  each entry point (rustls 0.23 panics without a provider). rustls+ring
  cross-compiles cleanly to all Android ABIs and trusts Let's Encrypt via bundled
  webpki roots. Without this, only cleartext `ws://` works and TLS servers fail
  with "rendezvous server connection". Verified E2E against a real `wss://` server
  (desktop + mobile, incl. transit-relay fallback).

Tests: `cargo test` (unit, plus exchanges through `src/test_mailbox.rs`, an
in-process mailbox server that needs no network) · `cargo test -- --ignored`
(network round-trip against a real server). The in-process server can also
put messages in a mailbox that a real one would only send when something is
wrong, which is how the fifth patch in `native/magic-wormhole/PORTALGEMS-PATCH.md`
is tested.

**The dev mailbox** - `cargo run --example dev_mailbox [address]` (default
`127.0.0.1:4000`) runs that same in-process server on its own and prints
`RENDEZVOUS:ws://.../v1`, so two apps on one machine can be tried against each
other with no network: give the URL as a custom server, or as
`PG_SMOKE_RENDEZVOUS` to the desktop's smoke runs. No transit relay; two apps on
one machine connect directly. Everything is in memory, and claims never expire,
so restart it if a send that never finished holds a code.

CI runs every suite that needs neither a network nor a device on each push
to master and each pull request (`.github/workflows/test.yml`): core, the
desktop's typecheck and tests, this crate's unit tests, and wormhole-mini on
the host and under qemu-arm. The `--ignored` round trips stay manual.

## 2. Binding layers

### Android - `packages/wormhole-rn` (uniffi-bindgen-react-native 0.31)

- `native/wormhole-core/src/ffi.rs` holds the UniFFI surface: async
  `send_file`/`send_folder`/`send_zip_as_folder`/`receive_file`/
  `request_receive`, object `IncomingFile` (`fileName()/fileSize()/
  folderOffer()/accept()/reject()`; `folderOffer()` returns the
  `FolderOfferInfo` record - `undefined` for plain files), callback trait
  `TransferListener { on_code, on_transit, on_progress }`.
- Paired connections: `pairedConnectSend(code,
  server, hello)` / `pairedConnectReceive(...)` return a
  `PairedSendConnection` / `PairedReceiveConnection` once the handshake is
  done; `handshake()` gives `{ peer?: RotationHello, rotationValue }` (the
  value as base64url). The sender finishes with `sendFile` /
  `sendZipAsFolder` / `sendText`, the receiver with `request()`, which
  returns an `IncomingFile`; either can `close()`. Each object is used
  once (a second call fails with `AlreadyConsumed`). `listNameplates(server)`.
- A chat's receive: `readText()` on the `PairedReceiveConnection` returns an
  `IncomingText` with `text()`, `acknowledge()` and `refuse()`.
- The poll of a chat: `openNameplatePoll(server)` returns a `NameplatePoll`
  with `list()` and `close()`. Aborting `list` ends the poll.
- TS signatures generated in `src/generated/wormhole_core.ts`: u64 → `bigint`,
  async fns take `{ signal: AbortSignal }` (abort = drop the Rust future =
  cancellation; this is how mobile cancel works).
- **Pure C++ turbo-module** (RN ≥ 0.77 style): no Kotlin/Gradle in the library;
  the app builds `android/CMakeLists.txt` directly. ubrn re-emits its old
  Kotlin flavor on every `--and-generate` - `scripts/ubrn-postgen.sh` (chained
  in `yarn ubrn:android[:release]`) deletes it and restores our CMakeLists.
- After regenerating: `yarn prepare` (bob rebuilds `lib/`, which is what apps
  resolve) and restart Metro with `--reset-cache`.
- jniLibs (`.a` per ABI) are build outputs (gitignored); `android/generated`
  (RN codegen) IS committed (`codegenConfig.includesGeneratedCode: true`).

### Desktop - `native/wormhole-node` (napi-rs 2)

- Electron's V8 memory cage forbids external ArrayBuffers → ubrn's `@ubjs/node`
  is unusable here; this addon crosses the FFI with strings/f64 only.
- **Id-registry model** (avoids napi async-method-on-class lifetime issues):
  renderer allocates an id; `sendFile(id, …)`, `sendFolder(id, …)`,
  `prepareFolder(id, path)` / `prepareFiles(id, paths, bundleName)` →
  `{numFiles, numBytes, skippedLinks}` with `"packing"` events (`done`, `total`), then
  `sendPrepared(id, code, server)` - the archive waits in a `STAGED`
  registry in between, and `cancelTransfer(id)` discards it,
  `requestReceive(id, code) → {fileName, fileSize, folder?: {dirName,
  numFiles, numBytes}}`, `acceptReceive(id, destDir)` (returns a folder path
  for directory offers), `rejectReceive(id)`, `cancelTransfer(id)` (tokio
  oneshot → engine cancel future).
- Paired connections, one id throughout:
  `pairedConnectSend(id, code, server, hello)` /
  `pairedConnectReceive(...)` → `{ peer?, rotationValue }` and park the
  connection; then `pairedSendFile(id, path)`, `pairedSendPrepared(id)`
  (the archive `prepareFolder`/`prepareFiles` parked under the same id),
  `pairedSendText(id, text)` or `pairedRequest(id)` → the offer, parked
  for `acceptReceive`/`rejectReceive` like `requestReceive`'s;
  `pairedClose(id)` ends it and tells the other side. `cancelTransfer(id)`
  drops a parked connection silently. `listNameplates(server)`.
- A chat's receive: `pairedReadText(id)` → the text, parked unanswered under
  the same id until `pairedAcknowledge(id)` or `pairedRefuse(id)`;
  `cancelTransfer(id)` drops it silently.
- The poll of a chat: `pollOpen(id, server)`, `pollList(id)`,
  `pollClose(id)`, with ids of their own. `pollClose` also ends a `pollOpen`
  that is still connecting.
- Loaded in the Electron **main** process (`src/engine.ts`); renderer talks
  via IPC (`pg:*` handlers in `src/main.ts`, exposed by `src/preload.ts`,
  events streamed on `pg:event {id, event, ...}`).

### Ubuntu Touch - `native/wormhole-ut` (a C interface)

A static library over `wormhole-core` with four functions, in
`include/wormhole_ut.h`: requests go in and events come back as JSON.
`src/engine.cpp` hands them to QML, and `js/wormhole.ts` gives them the names
of `packages/wormhole-rn`, so that Android's `pairing.ts` and `server.ts` run
there unchanged. A new engine capability needs a method in `src/lib.rs` and
its counterpart in `js/wormhole.ts`; `native/wormhole-ut` has its own
`cargo test`.

## 3. Shared logic - `packages/core`

Consumed by both apps as **npm `file:` symlinks** (see §5 build gotchas).

- `tokens.ts` - 5 gem themes (`THEME_NAMES`) × light/dark `Palette`, spacing/
  radius/fontSize scales. UI components take colors from the active palette
  only - never hardcode.
- `i18n/` - en/de/bs/ru/fr/es JSON + `initI18n(locale)`, `setLanguage`,
  `SUPPORTED_LANGUAGES`. **Every user-visible string goes in en.json first,
  then ALL five translations** - `vitest` fails if key sets or `{{placeholders}}`
  diverge (i18n.test.ts).
- `pairing.ts` - THE protocol-critical file. Payload
  `PGPAIR2:<b64url(json{v,name,secret,mt?})>` (32-byte secret); code derivation
  `HMAC-SHA256(secret, "portalgems-code-v2:"+bucket+":"+attempt)` → 8-digit
  nameplate + 2×10 hex; bucket = unixSeconds/300, receiver tries
  `[b, b−1, b+1]`.
  Each bucket holds `PAIRED_CODE_ATTEMPTS` (3) codes, one per attempt. A
  sender only
  moves past attempt 0 after one of its own sends failed to finish, because
  that send may still hold its claim on the nameplate, and a second claim on
  it makes the receiver a third, which the server rejects (`crowded`). A
  send that is cancelled gives its claim back ("A dropped connection gives
  its code back", section 2); one that crashed or lost its network cannot,
  and the sender does not know which it was. Which attempt to use comes from an in-flight marker
  (`SEND_ATTEMPTS_KEY`, `nextSendAttempt`/`withSendStarted`/
  `withSendFinished`) written before a paired send and cleared only when one
  completes - so a crash, a cancel and a timeout all step the next send on.
  A sender chooses its code, and writes the marker, only when it is about
  to claim it: after packing, for a folder or a bundle. Before 1.4.6 the
  code came from the moment Send was pressed, and since a receiver looks
  one bucket back at most, a folder that took more than five to ten minutes
  to pack went out on a code nobody looked for. Symbian always chose after
  building the archive.
  `candidateCodes()` is the receiver's side of that: every bucket × attempt,
  likeliest first.
  `native/wormhole-mini` has the same three codes (`wh_pair_derive_attempt`,
  `wh_pair_next_attempt`); the phone keeps its marker in memory only - see
  "Pairing" in `docs/SYMBIAN.md`.
  - **The handshake is a message, not a file** (since 1.4.0). A file offer
    needs transit - a connection the two devices open to each other - and on
    first contact that is the step most likely to fail: a laptop and a phone
    typically cannot reach each other until something has opened the way, and
    `transit.rs` waits a full 60 s before saying so, which is also the whole
    pairing window. Both sides sat waiting, and only the user's second attempt
    worked, on the mappings the first one opened. `send_text` builds no relay
    hints and negotiates no transit, so the handshake is now one mailbox round
    trip and typically lands in under a second.
  - **There is no other form.** Up to 1.4 a device could ask for the
    handshake as a message and got a file otherwise, for the sake of
    versions before 1.4.0. The new codes ended that: such a version cannot
    meet a newer one anyway. A file offered while pairing is turned down.
  - **An invitation names its generation.** `PGPAIR1:` was used up to 1.4
    and `PGPAIR2:` goes with the codes above, because two devices of
    different generations would otherwise exchange the invitation and then
    wait for each other until the timeout. `isOldPairingPayload` (in C
    `WH_PAIR_OLD_INVITATION` from `wh_pair_decode`) recognises the old one
    and the app says that the other device needs the update
    (`pair.oldPayload`). An older app turns the new one down as not an
    invitation. Whoever changes the codes again counts the prefix up too.
    Parsers look up the keys they know and ignore the rest, so a field can
    be added without that.
  - **Each side announces the longest text it can receive** as `mt` -
    in the payload (the displayer's) and in the handshake (the joiner's),
    `MAX_TEXT_BYTES` (2,000) here and 1,000 on Symbian (`WH_TEXT_MAX`) -
    for chat. Written only when known, and read back with `readMaxText` (a positive whole number or nothing); in C
    `wh_pair_payload.max_text` and the `max_text` arguments of
    `wh_pair_handshake_encode` / `_decode` do the same, and `test_pair.c`
    encodes core's pinned payload with it byte for byte.
  - **The stored record** (`PairedDevice`): `id`, `name`, `label?`,
    `addedAt`, `lastUsedAt?`, and for rotation `secret` - the secret this
    device sends on, the rules' `base` - with `candidate?` and `old?`
    beside it. A pairing made before rotation is one with only `secret`,
    so nothing was migrated. `role?` (`'first'` for the device that showed
    the code or QR) and `peerMaxText?` (the other side's `mt`) are fixed at
    pairing and absent from pairings made before them. `missedInARow?`
    counts paired transfers that never met; from the third the failure
    adds `paired.pairAgainHint`, and meeting clears it.
  - **A restored app folder** (an app-data backup, a copied desktop
    profile) from before the last transfer is out of step: it can still
    reach the other device on that device's `old`, but cannot be reached,
    and its sends stop at the fingerprint (`errors.outOfStep`). It must pair
    again; nothing in the app explains why beyond the hint above, which is
    deliberate (design document, sections 9.2 and 14). The README's security
    model says so for users.
  Timeouts: sender 45 s, receiver poll 60 s, and **a code is given up after
  10 s in which nothing at all is heard** (the engine's `SILENCE_LIMIT`; see
  "Why a silent code is given up"). A device showing a pairing invitation (QR
  code or text to copy) waits `PAIRING_SHOW_TIMEOUT_MS` (10 min) instead,
  because its wait starts when the invitation appears, not when the other
  device acts; before that it gave up after 60 s and took the other side down
  with it. Pairing over a code keeps 60 s, since there the wait starts once
  the invitation has been delivered. Past the first minute a wait pauses
  `PAIRED_POLL_SLOW_PAUSE_MS` (2 s) between passes instead of 500 ms
  (`pollPauseMs`), so a long wait does not cost the server thousands of
  connections. Paired receive pauses between passes the same way; it used
  not to, and opened several connections a second for its whole
  minute. A wait nobody turned up for throws `PAIRING_TIMED_OUT`, which
  `friendlyError` maps to `pair.timedOut` (the other device never got through,
  or the clocks disagree) rather than to a network problem; the joining
  side's own timeout says `pair.peerStoppedWaiting`. A frozen test vector pins the
  derivation - **changing it breaks pairing between app versions**, so it
  changes only on purpose: it did in 1.5.0 (PortalGems Mini 0.15.0), the
  release that brought chat, and will again at 2.0.0
  (`docs/MESSAGING-DESIGN-REVISION-3.md`, "Versions"). The
  literals are pinned in core's tests and in `native/wormhole-mini`'s
  `test_pair.c`, and were checked against an independent Python
  implementation; the old test compared `deriveCode` with itself and could
  never fail. Own UTF-8
  codec (Hermes has no TextDecoder). Crypto via @noble/hashes (pure JS).
  - **Names and renames.** A device sends the name it calls itself
    (`createPairingPayload`, and the handshake), and the other side stores it
    as `PairedDevice.name`. `label` on top of it is a local rename that never
    leaves the device: `deviceLabel(d)` - `label` if non-blank, else `name` -
    is what every screen shows, and clearing the label brings the original
    back, which is why the two are kept apart. Own name: desktop localStorage
    `pg-device-name` over `os.hostname()`, mobile setting `pg-device-name`
    over Android's, Symbian `device_name` in server.txt. All three run typed
    names through `sanitizeDeviceName` (no control characters, capped at
    `DEVICE_NAME_MAX_BYTES` = 60 **bytes** on a character boundary), because
    a name crosses the wire into fixed C buffers - Symbian through
    `wh_pair_clean_name`, the same rule in C, on what is typed and on what
    server.txt holds. **What arrives is cleaned too**: `parsePairingPayload`
    and `parseHandshake` pass the peer's name through `receivedDeviceName`
    (a blank one becomes `UNNAMED_DEVICE`), and `wh_pair_decode` and
    `wh_pair_handshake_decode` do the same, because a peer with a
    hand-edited file can send anything, and the list keeps it.
    Renaming later reaches nobody: the peer keeps the name it learned, and
    renames its own end.
  - **Pairing the same device again.** Every pairing makes a new secret, and
    nothing on the wire says two pairings are one device, so pairing again
    used to leave the old entry in the list, looking the same and no longer
    working. The name it gave is the only clue, and names are not unique,
    so the apps ask rather than decide: `earlierPairingNamedLike` finds an
    earlier entry with the same `name` (never a rename), only when exactly
    one matches, and the success card asks whether it is the same device.
    Yes runs `withEarlierReplaced`: the old entry goes and its rename moves
    to the new one, unless the new one was given its own. Symbian asks the
    same with a yes/no query (`AskAboutEarlierPairingL`). A device identity
    sent at pairing would make the question unnecessary for new builds; it
    is not built, and would change the pairing record.
  - **Most recently used first.** `PairedDevice.lastUsedAt` is set by each
    app's `markDeviceUsed` when a transfer with that device completes, in
    either direction (a received message counts at the offer, which is when
    it is complete). `loadDevices` returns the list through `sortByRecent`
    (`lastUsedAt`, else `addedAt`), so every list is in that order. The
    timestamp is stored for that and nothing else: it is never shown. A
    "Last transfer 5 min ago" line under each device was removed in
    1.4.3, because the app is to keep no visible record of transfers. Local
    only, like `label`. Symbian keeps `pairs.txt` itself in
    that order instead - see `docs/SYMBIAN.md`.
  - **Getting the payload across.** Three ways, one payload: a QR code,
    copy/paste, or *pairing over a code* - the displayer allocates an ordinary
    wormhole code and sends the encoded payload through it as a text message
    (`send_text`); the joiner types the code, gets the payload from
    `IncomingFile.text()`, and from there both sides run the unchanged
    handshake (joiner sends its name over the derived code, displayer polls for
    it). No new format and no new derivation, so existing pairings and the QR
    path are untouched. `classifyPairingInput` lets one field take either a
    typed code or a pasted payload. Desktop leads with the code (it has no
    camera); Android keeps its QR buttons first and offers the code below them
    for a peer without a camera. Mobile's `receivePairingInvitation` declines a
    file offered on the code, so its sender fails cleanly.
  - **Why a silent code is given up.** A nameplate still claimed by a sender
    that died while waiting (killed, crashed, battery) makes a receiver join
    and then wait forever for a PAKE that never comes; the loop's own deadline
    is only checked *between* attempts, so one stale code stalled paired
    receive indefinitely. Found while testing pairing: the harness's
    timed-out senders left exactly such claims. Reproduced on purpose (one
    SIGKILLed sender on `b+1`) and shown abandoned after 10 s before the real
    offer was found. The server counts everyone who ever claimed a nameplate,
    so after one abandoned attempt the stale one reports "crowded" and fails
    fast from then on. (A sender that was cancelled leaves no claim any more;
    this is about one that could not say goodbye.)
    The wait for the offer once the two have met is limited too
    (`OFFER_SILENCE_LIMIT`, 20 s): a sender that died right after the
    handshake held the Receive screen open until the user left it. It is
    longer because a live sender may be quiet for longer there - it asks a
    STUN server for its address before it offers a file, up to 4 s.
  - **Why silence is what is limited.** Up to 1.4.8 the apps gave each
    attempt 10 s in all, the connection included. A join is about seven
    round trips, and the public server is at times slow enough for those
    alone to take 12-15 s: the receiver left a live sender in the middle of
    the handshake, its claim stayed behind, every retry was `crowded`, and
    the transfer timed out on both sides. The limit now sits in the engine's
    one mailbox read (`limit_silence`, the seventh patch in
    `native/magic-wormhole/PORTALGEMS-PATCH.md`), is set by
    `paired_connect_receive` and lifted once the offer is in; opening the
    connection has `CONNECT_TIMEOUT` (20 s). The apps set no limit of their
    own on these calls. Symbian always worked this way
    (`WH_PAIRED_ATTEMPT_TIMEOUT_MS` is a read timeout). Tested with a server
    that delays every message (`TestMailbox::set_delay`).
- `devicestore.ts` - the one way the apps change the paired-device list.
  `deviceStore({ read, write })` takes the platform's storage and runs
  every `update(change)` in turn: read the list, apply the change, write
  it, before the next one starts. Two gaps closed by it: saves that each
  read the whole list and wrote it back, unordered, so a rename,
  `markDeviceUsed` and the "same device?" replacement could undo each
  other; and a list that failed to read (a locked keychain) being taken as
  empty and written over. Now an unreadable or malformed list fails the
  change and nothing is written; only `load()` falls back to an empty list,
  for display. The platform storage below it writes atomically (desktop:
  temporary file, fsync, rename; Android: `commit()`).
- `rotation.ts` - the rules for rotating a pairing's secret
  (`docs/PAIRING-ROTATION-DESIGN.md`, section 16): `old`/`base`/`candidate`
  slots, `afterHandshake`, `afterCompletion`, `lookSecrets`, and
  `baseFingerprint` for the handshake's version record. On the stored
  record: `nextSecret(met, rotationValue)` (HMAC-SHA256(met,
  "portalgems-rotate-v1" + value), pinned against Python), `helloFor`,
  `withHandshakeStored` / `withCompletionStored` (changes for
  `deviceStore.update`), `peerBaseFor` (sender: the receiver's secret from
  its fingerprint, or stop), `senderFingerprintMatches` (receiver: the
  sender must be on the secret they met on, or stop), and
  `codesToLookFor` (every code of every secret, each tagged with the
  secret it came from, base first) with `nameplateOf` for
  `listNameplates`. Both apps use them, through `pairedexchange.ts`.
  `__tests__/rotation-model.test.ts` plays every sequence of
  events through these same functions until no new state appears, and
  checks the agreed properties after each step; it also runs broken rules
  to show each check can fail.
- `pairedexchange.ts` - a paired exchange as the apps run it around the
  engine's two-step connections, so what is stored when lives in one
  place: `pairingTurns()` (one exchange per pairing at a time;
  `takeTurn(id)` resolves once earlier turns are released, `inTurn` wraps
  a job, `takeTurnIfFree` gives the turn at once or not at all, for a
  chat), `pairedDeviceNow` (the record read fresh inside the turn),
  `transferHello`, `beginPairedSend` / `beginPairedReceive` (after the
  connect: store the handshake, clear the missed counter; throw
  `PAIRED_OUT_OF_STEP` / `PAIRED_WRONG_FINGERPRINT` when the exchange must
  stop, which a peer without a rotation record is too), `finishPairedExchange` (the completion and
  `lastUsedAt` in one write), `recordPairedMiss` /
  `shouldSuggestPairingAgain` (from `PAIR_AGAIN_AFTER_MISSES`, 3, misses in
  a row), and for pairing `pairingHello`, `pairingSecret` (the next secret) and `newPairing` (the record,
  with role and the peer's ceiling). Both apps run it: the desktop in
  `renderer/pairing.ts`, Android in `app-mobile/src/pairing.ts`.
- `chatrotation.ts` - when a chat message rotates the secret, and when it
  is delivered without (`docs/MESSAGING-DESIGN-REVISION-3.md`, section 4):
  `chatRotationDue`, `chatSendStep`, `chatReceiveStep`.
  `__tests__/chat-rotation-model.test.ts` plays exchanges that overlap;
  after a change to any rotation rule, run it with `MODEL_FULL=1` too.
- Whether chat is available: `chatState(enabled, server)` in `chat.ts` gives
  `off`, `on` or `public-server`. The switch is in both apps' Settings, off
  by default, stored under `pg-chat` (`chatsetting.ts` in each app), and
  switching it on shows `CHAT_WARNINGS` first. The page behind it, "How chat
  works", is `explainChat.*` in the order of `CHAT_EXPLAINED`, drawn by each
  app's "How it works" page. `isPublicServer` in
  `servers.ts` goes by the address that would be used: a custom server with a
  blank rendezvous field is the public one.
- `chats.ts` - `Chats` runs the chats of an app: `open(device)` starts
  looking for messages and returns `say`, `cancel`, `retry` and `leave`;
  `view(deviceId)` and `subscribe` are for the screen; `setDraft`, `forget`,
  `remove` (the pairing is gone), `forgetAll` (chat was switched off) and
  `holdsAnything` (ask before quitting). One chat is open at a time, and
  leaving it keeps the conversation. An app brings a `ChatEngine`, a few
  calls that take an `AbortSignal`, and passes in the store, the turns and
  the `rotatedAt` map that its transfers use too.
- What it is built from: `chatcodes.ts`
  (`deriveChatCode`; `ChatCodes`, the slots to look for, kept between polls
  and filled in small pieces because Hermes has no JIT compiler - a second
  of work on a laptop without one; `nextChatSecond`), `chat.ts` (the message
  `PGCHAT1:...`, what it may contain, its limits, `chatPollPauseMs` and
  `nextEasing`), `conversation.ts` (what is shown and what is queued, as one
  list and pure functions; memory only) and `chatexchange.ts` (what an
  exchange stores and when, as `pairedexchange.ts` does for transfers, and
  without touching `lastUsedAt`).
- `errors.ts` - engine-string → i18n-key mapping. A paired exchange stopped
  out of step (`PAIRED_OUT_OF_STEP`, `PAIRED_WRONG_FINGERPRINT`, or the
  engine's `CLOSED_REASON` from a receiver that closed) is
  `errors.outOfStep`, which says to pair again; a decline (the engine's
  "transfer rejected") is `errors.declinedBySender`.

Tests: `cd packages/core && npm test` (vitest, about 400 tests).

### Which versions work together

- One-time codes work between all versions, and with other wormhole clients.
- Paired devices need the same code derivation, and nothing else: whatever
  comes after the two have met is agreed in the handshake, where an older
  version passes over what it does not know. When the derivation changes,
  both devices need the update; pairings stay valid. It has changed once, in
  1.5.0 and PortalGems Mini 0.15.0: those and later versions meet each other,
  and so do the earlier ones among themselves.
- Going back to an older version is not supported. A pairing it breaks is
  made again.

## 4. The apps

Both implement the same flows/routes: home (devices + send + receive), send
(paired or code), receive (request → confirm → accept), pair (show QR /
scan / paste), settings (language + theme, persisted), explainer, user guide.

Folder flows (both apps): home has a "send folder" button next to the file
one; the send route carries a `SendItem` union (`kind: 'file' | 'folder'`).
Desktop picks via `pg:pickFolder` (openDirectory dialog + a JS tree walk for
the count/size preview), packs through `pg:prepareFolder` and sends through
`pg:sendPrepared`; mobile picks via `pickSendFolder`, shows a "Preparing
folder…" phase while `zipTreeToCache` runs, then calls `sendZipAsFolder` (the
staged zip is deleted afterwards in all outcomes). Both show the packing as
a percentage - desktop from the addon's `"packing"` events, mobile from the
module's `pgPackProgress` events (`onPackProgress` in `native.ts`); a bundle
whose providers do not all report a size shows the phase without a bar.
Symbian measures the tree first too (`TreeBytes`) and shows "Building
archive..." with a percentage. Receive confirm shows "folder name · N files · size" from the
offer metadata; the conflict prompt has folder-specific strings and warns
that overwrite replaces the whole folder. Desktop `pg:acceptDownload` moves
the unpacked directory (rename, EXDEV falls back to `fs.cp` recursive) and
clears an overwritten target with `rm -rf` only after the transfer
completed; `pg:statTarget` counts any occupant and returns `isFolder` +
recursive size.

Several files in one transfer (all three apps; the reasoning and the
alternatives that were turned down are in `docs/MULTI-FILE-DESIGN.md`):

- **On the wire** it is a directory offer with one extra member,
  `"portalgems":{"loose":true,"files":7,"folders":2}`. A client that does
  not know it saves a folder called `dirname` - which is why `dirname` is a
  readable name (`bundleName`: "7 files and 2 folders - 2026-10-11 14.32").
  `files`/`folders` count top-level entries, what will appear in the receive
  folder; `numfiles` keeps its standard meaning. The offer string is pinned
  byte for byte in two places that must agree: `test_offer_directory_loose`
  (vendored crate) and `tests/test_bundle.c` (wormhole-mini).
- **What is sent** is decided by `planSend` in core: one file is a `file`
  offer and one folder an unmarked `directory` offer, exactly as before;
  two or more items are a bundle. Never bundle a single item - other
  clients must keep receiving a lone photo as a photo.
- **Building the bundle**: desktop hands paths to the engine's `send_files`
  (`zip_items_sync`); Android zips `content://` URIs itself
  (`zipUrisToStaging`) and calls `sendZipAsFolder` with the counts. Either
  way each item is a top-level entry and same-name items are told apart
  as `name (1).ext`, compared without regard to case - `unique_entry_name`
  in Rust, `bundleEntryNames` in core for the Android path.
- **Receiving**: the engine's `accept` is unchanged and returns the unpacked
  directory; each app then moves its top-level children into the receive
  folder - `landBundle` (desktop), `landEntries` + the per-item save calls
  (Android), `LandBundle` (Symbian, out of a `.stage` folder). No conflict
  prompt, never overwrite, never merge: a taken name becomes `name (1).ext`.
  The one exception is Android without a chosen download folder, where
  MediaStore merges a same-name folder (it has no directory objects).
- **The numbering rule lives in four places** and each has the same test
  table: `create_unique`/`unique_entry_name` (Rust), `dedupPath` (desktop),
  `wh_numbered_name` (C), `numberedFileName` (core). Change one, change all.
- **All or nothing** means the transfer: nothing reaches the receive folder
  until the archive is down and unpacked in staging. The move out of
  staging is item by item, so a disk that fills during it leaves some
  behind; every app then reports "N of M" (`savedBundleText`) instead of
  success or failure.
- **Words**: `itemsText` composes "7 files and 2 folders" and every bundle
  sentence takes it whole (`bundleText`). No plural engine is involved: the
  two nouns have a form for exactly one, and Russian and Bosnian word the
  general form so the noun never follows the number.
- Symbian receives bundles and does not send them.

### Mobile - `packages/app-mobile` (`com.gemstech.portalgems`)

- **Paired transfers** (`src/pairing.ts`, on core's `pairedexchange.ts`): the
  same flows as the desktop's (see there) on the UniFFI connection objects -
  `pairedConnectSend` / `pairedConnectReceive` give a `PairedSendConnection`
  / `PairedReceiveConnection`, whose `sendText` / `sendFile` /
  `sendZipAsFolder` / `request` / `close` finish it. `sendPaired` and
  `receivePaired` hold the pairing's turn (one `pairingTurns()` for the app);
  cancelling is the `AbortSignal`, waiting for the turn included. The
  Receive screen holds the turn from the offer to the save, the decline, or
  leaving with the question open (which declines). Pairing runs on the same
  calls, so it is the first rotation.
- **Chat** (`src/chat.ts`, on core's `chats.ts`): the bindings' calls as a
  `ChatEngine`, on the store, turns and `rotatedAt` of `pairing.ts`. A call
  aborted through its `AbortSignal` is dropped by the engine, which gives the
  slot back; a connection that is no longer wanted is dropped with
  `uniffiDestroy()`. The screen is `src/screens/ChatScreen.tsx`, opened from an
  expanded device. While the app is not on screen (`AppState`) the chat goes
  on, for as long as core's `KeptChat` (`chatbackground.ts`) lets it: until an
  hour after the last message, or until it is closed from the notification.
  `ChatService` is the foreground service that takes: `remoteMessaging` from
  Android 14 on, which unlike `dataSync` has no limit of six hours a day,
  with a wake lock and the one notification. React Native stops `setTimeout`
  while its activity is paused, so everything a chat times goes through
  `afterEvenHidden`, a wait in Kotlin, passed to `Chats` as `after`. Android
  does not end the process of an app that is swiped away while it holds such
  a service, so `onTaskRemoved` has the conversations forgotten
  (`onChatClosed`). `setScreenPrivate` sets `FLAG_SECURE` for as long as the
  conversation is on screen; `MainActivity` keeps it for a window the system
  makes anew. `keepFromKeyboard` asks the keyboard to learn nothing from the
  chat's field. Unlike the other screens it does not scroll as a whole, so it
  keeps clear of the navigation bar with `SafeAreaView`. Whatever drops a pairing calls `chats.remove`, and switching
  chat off `chats.forgetAll`. To see it in a screenshot of an emulator:
  `settings put secure disable_secure_windows 1`.
- Kotlin support module `PortalGemsNative` (registered manually in
  MainApplication): SAF `copyToStaging(uri)` (Rust can't read `content://`),
  MediaStore `saveToDownloads` (API 29+ insert + legacy fallback, dedup name
  queried back), foreground `TransferService` (dataSync, held only during
  transfers; `hold` / `release` count them, and a release that comes before
  Android has delivered the start lets the service go to the foreground and
  end itself, because stopping it earlier makes Android kill the app), `consumePendingShare` (ACTION_SEND and ACTION_SEND_MULTIPLE intake,
  polled on mount + AppState active: returns every shared file's URI and
  reported name; `itemFromUris` makes one file a file and several a bundle,
  and with paired devices `App.tsx` routes it through `ShareTargetScreen` to
  choose one of them or a one-time code), EncryptedSharedPreferences pair store (saved with `commit()`, so a save
  has reached the disk when it resolves), zxing-embedded
  `scanQr()`, plain SharedPreferences `get/setSetting`,
  `zipUrisToStaging(uris, names)` (several picked or shared files into one
  archive for a multi-file send, each read once straight from its URI; the
  entry names are decided in JavaScript by `bundleEntryNames`),
  `listStaged(path)` / `removeStaged(path)` (the top-level items of an
  unpacked multi-file bundle, and the recursive cleanup of what is left of
  it - staging paths only),
  `clearStaging()` (empties both staging directories, called once at bundle
  load: no cleanup runs when Android kills the process), and constants
  (`incomingDir`, `outgoingDir`, `deviceName`, `locale`).
- **Staging is not in the cache directory.** Files wait in
  `no_backup/transfers/incoming` and `/outgoing` under the app's private
  storage. Up to 1.4.9 they were in `cacheDir`, which Android empties
  whenever storage runs low, app open or not: a picked file was deleted
  while the send waited for its receiver ("I/O error"), and `incoming`
  itself went, so every receive failed until a restart. Nothing cleans the
  new place but the app: the engine and the save calls remove received
  files, `SendScreen` removes archives, and `App.tsx` removes a single
  file's copy once no page on the stack can send it. To see the old
  failure, `adb shell pm trim-caches 4096G` does what low storage does.
- Folder support (all heavy methods run on their own `Thread`):
  `pickSendFolder` (ACTION_OPEN_DOCUMENT_TREE, read-only grant, request code
  49376), `zipTreeToStaging(uri)` (lists the DocumentFile tree once, sizes
  included, then streams it into `outgoing/<name>.zip` with
  `pgPackProgress` events, returns `{path, name, fileCount, totalBytes}` -
  the stats the engine puts in the directory offer),
  `saveFolderToDownloads` (Q+: one MediaStore insert per file with
  `RELATIVE_PATH Download/<folder>/<subdirs>` - MediaStore has no directory
  objects, so empty subfolders drop and same-named folders merge with
  per-file dedupe; pre-Q: recursive copy with top-level `name (n)` dedupe),
  `saveFolderToDownloadDir` (SAF tree: recursive createDirectory/createFile,
  keep-both `name (n)`, overwrite deletes the existing tree only after the
  transfer completed, deleted-tree fallback to Downloads with
  `fallback: true`). `statDownloadTarget` is folder-aware: any occupant of
  the name counts, `isFolder` flag, folder size = recursive walk.
- Receive path: engine → staging → publish. Default target is MediaStore
  Downloads (`saveToDownloads`); if the user picked a download folder in
  Settings (SAF `ACTION_OPEN_DOCUMENT_TREE`, persisted grant; settings
  `pg-download-dir` + `pg-download-dir-label`), `saveToDownloadDir` writes into
  that tree instead. Because the source is staged first, an overwrite only
  touches the existing file after the transfer completed. Same-name conflicts
  are detected pre-accept via `statDownloadTarget` (custom folder only -
  MediaStore can't see other apps' files, the system de-dupes there). A
  deleted/revoked tree CANNOT be recreated (no grant on its parent): the save
  falls back to Downloads and the UI shows a notice (`fallback: true`).
- Release signing: `android/keystore.properties` + keystore (gitignored;
  falls back to debug key when absent). ABIs: arm64-v8a, armeabi-v7a and
  x86_64 (`reactNativeArchitectures` in `android/gradle.properties`, matching
  the targets in `packages/wormhole-rn/ubrn.config.yaml`).

### Desktop - `packages/app-desktop`

- React DOM renderer (deliberate pivot from the react-native-web plan - shared
  *brains* in core, thin per-platform UIs), esbuild-bundled
  (`NODE_PATH=./node_modules` for the symlinked core's deps).
- Pairing storage: `safeStorage`-encrypted `paired-devices.bin` in userData,
  owner-only. `readPairs` reads a missing file as an empty list and throws
  on anything else (a file the keychain will not decrypt included);
  `writePairs` writes `paired-devices.bin.new`, fsyncs it and renames it
  over. The renderer changes it only through `deviceStore`. Settings:
  localStorage. Device name: `pg-device-name`, else the hostname.
- **Profile isolation (read before touching userData).** `app.getName()` is
  `portalgems-desktop` for dev, smoke *and* the packaged app - electron-builder
  writes no `productName` into the app's package.json, so all three resolved to
  `~/.config/portalgems-desktop`. A smoke run that persisted a scratchpad
  `pg-download-dir` therefore became the **installed** app's download folder,
  and the shipped 1.2.5 AppImage (no temp-path guard) really did save received
  files into a temp directory. `main.ts` now repoints `userData` when
  `!app.isPackaged`: smoke runs (any `PG_SMOKE_*` var) get
  `$PG_SMOKE_PROFILE` or `<tmpdir>/portalgems-smoke`, plain dev runs get
  `<appData>/portalgems-desktop-dev`. Packaged builds keep the default path, so
  no existing user's settings or pairings move. The smoke profile is stable, not
  per-run: `PG_SMOKE_PAIRED_RECEIVE`/`_SEND` reuse a pairing made by an earlier
  `PG_SMOKE_PAIR_SHOW` run.
- **Pairing smoke flows** - two instances, each with its own
  `PG_SMOKE_PROFILE`: `PG_SMOKE_PAIR_HOST=1` (prints `PAIR-CODE:<code>`) with
  `PG_SMOKE_PAIR_JOIN=<code>` pairs over a code; `PG_SMOKE_PAIR_SHOW=1`
  (prints `PAIR-PAYLOAD:...`) with `PG_SMOKE_PAIR_JOIN=<payload>` pairs by
  paste through the same field. `PG_SMOKE_DUMP_PAIRCODE=1` prints each stored
  pairing's derived code and its full poll candidate list (bucket × attempt,
  in polling order) - two paired profiles must print the same, which checks
  the secret without logging it.
  `PAIR-SLOTS:<name>:<base>,<candidate>,<old>:role=..:mt=..` gives the
  fingerprint of each secret a pairing holds (`-` for none): after a
  completed transfer two profiles print the same line.
  `PG_SMOKE_TRACE=1` logs every attempt to join a code - `requestReceive`,
  `pairedConnectSend`, `pairedConnectReceive` (server, nameplate, outcome,
  duration); it is how the stale-claim stall above was found.
  `PG_SMOKE_RENDEZVOUS` / `_TRANSIT` also set the renderer's server (as a
  custom one) for the run, so the UI flows and the main-process ones meet on
  the same server - the dev mailbox, say.
- **Chat** (`renderer/chat.ts`, on core's `chats.ts`): the addon's calls as a
  `ChatEngine`, on the store, turns and `rotatedAt` of `pairing.ts`. A cancel
  that reaches the addon before the call it is for finds nothing, so it is
  repeated until the call has ended. `openChat` also calls `pg:keepRunning`,
  which turns Chromium's background throttling off: a chat goes on behind
  other windows and minimised, where its timers would run once a minute.
  The screen is `renderer/ChatScreen.tsx`, opened from an expanded device; it
  draws `chats.view(id)` and must not write any of it anywhere. Whatever
  drops a pairing calls `chats.remove`, and switching chat off
  `chats.forgetAll`. While `chats.holdsAnything()`, the renderer has given the
  main process the words to ask with before the window closes
  (`pg:askBeforeClosing`); after a yes the window hides for a second, in which
  the slot of a waiting message is given back. A page that calls
  `window.close()` would skip that question; nothing here does.
  `PG_SMOKE_CHAT=1` is one end of a chat with the first paired device, through
  its screen, driven by lines on stdin and printing what the engine's `chat`
  example prints. `scripts/chat-smoke.py` pairs two apps and plays the cases of
  the design: absent peer, retry, both at once, leaving, forgetting, closing,
  a crash, the server going away (three to four minutes; how to run it is at
  its top). With `--mini a` or `--mini b` one side is the C client
  PortalGems Mini is made of.
- **Paired transfers** (`renderer/pairing.ts`, on core's `pairedexchange.ts`):
  `sendPaired` and `receivePaired` run every paired send and receive in the
  pairing's turn (one `pairingTurns()` for the window), on the addon's
  two-step paired calls (`pg:pairedConnectSend` / `pg:pairedConnectReceive`,
  then `pg:pairedSendFile` / `pg:pairedSendPrepared` / `pg:pairedSendText` /
  `pg:pairedRequest`, or `pg:pairedClose`). A receive lists the claimed
  nameplates once per pass (`pg:listNameplates`) and joins only listed codes
  of every secret the device holds, all of them if the list fails. The
  Receive screen holds the turn from the offer to the save, the decline, or
  leaving the screen with the question still open (which declines). Pairing
  runs on the same paired calls, so it is the first rotation
  (`pairingSecret`). Misses are counted (`notePairedMiss`); from the
  third, the "not open" and "nothing arrived" messages add the hint to pair
  again (`shouldSuggestPairingAgain`). Android does the same.
- Receives into `~/Downloads` or the folder picked in Settings (localStorage
  `pg-download-dir`). `pg:acceptDownload` stages the transfer in
  `userData/incoming/<id>` and only then moves it into the destination
  (recreating a deleted folder with `mkdir -p`); overwrite replaces the
  existing file only after the transfer completed, keep-both applies the
  `name (n).ext` convention. It resolves to `{ name, dir, fallback }` - `dir`
  is where the file *actually* landed and `fallback` is set when the chosen
  folder was not used, so the success screen reports the real destination
  instead of the requested one (see the temp-path guard below). A chosen
  folder that cannot be created - deleted, or on a drive no longer mounted -
  also falls back to Downloads rather than failing an already-completed
  transfer. `pg:statTarget` powers the pre-accept same-name warning.
- User guide: `Guide` (desktop) and `GuideScreen` (mobile) render the
  `guide.*` strings as titled cards, the same shape as the explainer. The
  section list is per app because two entries are platform-specific: `share`
  on the phone, `drop` on the desktop. Symbian's equivalent is `KHelpText`
  behind Options > Help.
- Sending several at once: `pg:pickFiles` (the open dialog with
  `multiSelections`) and `pg:statDropped` (any number of dropped paths) both
  return `describeSelection(paths)` from `src/selection.ts` - a `file`, a
  `folder`, or a `bundle` with its paths, top-level counts and totals;
  `planSend` in core makes the call, so one item is never bundled. A bundle
  goes out through `pg:sendFiles` -> `engine.sendFiles`, named by
  `bundleName` in the sender's language. Symlinks are left out of a
  multi-item selection because the engine leaves them out of the archive.
  The paired-send timeout is armed on the `code` event, not at start: a
  folder or bundle is zipped before there is a code, and that time is ours.
  Smoke: `PG_SMOKE_SEND_FILES=<paths joined like PATH>` with `PG_SMOKE_CODE`.
- Receiving a loose bundle: `pg:requestReceive` notes the id when the offer
  carries `folder.loose`, and `pg:acceptDownload` then calls `landBundle`
  (`src/landing.ts`) instead of moving one entry: each top-level child of
  the unpacked directory goes into the download folder under its own name,
  `dedupPath` keeping both on a clash, never overwriting. It returns
  `bundle: {files, folders, expected}`, counted on disk, and the renderer
  words it with `savedBundleText`. `landing.ts` has no Electron in it so
  that `npm test` (esbuild, then `node --test`) can run it.
- Drag and drop: a file or folder dropped on a paired device's row sends it
  there. `preload.ts` `dropped(file)` resolves the path with
  `webUtils.getPathForFile` (a renderer no longer sees `File.path`) and
  `pg:statDropped` returns it in the pickers' shape; `App` refuses every other
  drop on the window, which would otherwise navigate to the file.
- The send picker remembers its last-used folder: the renderer persists the
  parent dir of a picked file/folder in localStorage `pg-last-send-dir`
  (`sendlocation.ts`) and passes it to `pg:pickFile`/`pg:pickFolder`, which set
  the dialog's `defaultPath` (via `pickerDefault`, which only passes it when it
  is still an existing directory - a stale path falls back to the OS default).
  Mobile gets this natively from the SAF document picker, so it needs nothing.
- A stored `pg-download-dir` that resolves under the OS temp dir
  (`os.tmpdir()`/`app.getPath('temp')`/`/tmp`) is treated as unset: files land
  in the real Downloads folder instead. Such a value only ever comes from an
  automated run that persisted a scratchpad path into the profile - it is never
  a legitimate user choice and would vanish on reboot. `isValidDownloadDir` in
  main enforces this for `resolveDownloadDir`; the exported `pg:downloadDirValid`
  IPC lets the renderer self-heal at startup (App-mount effect clears an invalid
  stored value, so Settings and the receive screen show the default). The guard
  does NOT touch a legitimate deleted folder under `$HOME` - that is still
  recreated with `mkdir -p`. Because the guard redirects silently, the receive
  success screen must render the `dir` that `pg:acceptDownload` returns, never
  the stored setting, and show `receive.folderFallback` when `fallback` is set
  - mirroring mobile's `usedFallback`. Rendering the stored value instead is
  how a redirected save came to *claim* it had gone to a scratchpad folder.
- Smoke harness (dev-only, env-guarded in main.ts): `PG_SMOKE_RECEIVE=<code>`,
  `PG_SMOKE_RECEIVE_CANCEL=<code>`, `PG_SMOKE_PAIR_SHOW=1`,
  `PG_SMOKE_PAIRED_RECEIVE=1` (receive from the first paired device: accepts a
  file or folder, prints `SMOKE:PAIRED-TEXT=` for a message),
  `PG_SMOKE_PAIRED_SEND=<file>` (the first device's Send button, with the file
  dialog stubbed), `PG_SMOKE_PAIRED_TEXT=<message>` (its Send message),
  `PG_SMOKE_SEND_FOLDER=<dir>` + `PG_SMOKE_CODE=<code>` (folder send on a
  fixed code, bypassing the unscriptable picker dialog), `PG_SMOKE_DUMP_DLDIR=1`
  (logs `SMOKE:DLDIR=<value>` after the startup download-dir self-heal, for
  verifying stale-setting cleanup), `PG_SMOKE_PICK_DEFAULTPATH=<dir>` +
  `PG_SMOKE_PICK_FILE=<file>` (stubs the native file dialog to log
  `SMOKE:PICK-DEFAULTPATH=` / `SMOKE:REMEMBERED=`, verifying the send picker
  remembers its last dir) - drives the real
  renderer via executeJavaScript; used for all E2E verification. The receive
  smoke echoes the success screen's destination line as `SMOKE:SAVED=<text>`,
  so a run can assert where the file was reported to land - a temp
  `PG_SMOKE_DL_DIR` is rejected by the guard and must report the Downloads
  fallback, not the requested folder. The receive
  smoke handles file and folder offers (it waits on the shared "Do you want
  to receive this" prefix). Counterpart CLI harnesses:
  `cargo run --example send <path> [code]` sends a file OR folder, and
  `send --files <bundle name> <path> <path>...` a loose bundle (code from
  `PG_CODE`); `--example recv` prints `OFFER-FOLDER:name:files:bytes` and,
  for a bundle, `OFFER-LOOSE:files:folders`. `--example chat <first|second>
  <secret>` is one end of a chat between paired devices: every line typed is
  a message, `/retry` and `/quit` are understood, and it prints `SENT:<id>`,
  `RECEIVED:<id>:<text>` and so on (listed in the file). It never rotates the
  secret, and needs `PG_RENDEZVOUS_URL` set. All of them take
  `PG_RENDEZVOUS_URL`/`PG_TRANSIT_URL` - remember the app defaults to the
  PortalGems server, so point the examples there or they meet nothing. Receive
  add-ons: `PG_SMOKE_DL_DIR=<dir>` (seed the download-folder setting; cleared
  when unset - the profile persists) and `PG_SMOKE_CONFLICT=overwrite|keepboth`
  (expect the same-name warning and resolve it). Isolate from the real profile
  with `XDG_CONFIG_HOME=<tmp>` (copy `user-dirs.dirs` in, else `getPath('downloads')`
  degrades to `$HOME`); note the smoke's `Receive` click hits a paired-device
  row first if the profile has devices.
- Run: `npm run build && npx electron . --no-sandbox`
  (**unset ELECTRON_RUN_AS_NODE** - VS Code shells export it).

### Notifications (both apps)

A transfer that finishes or fails while the app is not in front raises a
system notification; one that the user cancelled does not, and nothing is
shown while the app is being looked at - the screen already says it. Four
titles (`notify.*`: received, sent, receive failed, send failed) over the
file or folder name, `itemsText` for a bundle, "Message" for a text, or the
`friendlyError` text. Deliberately bare:

- **No actions, and a tap only brings the app forward.** Nothing in a
  notification opens a received file - decided against, so that a file is
  never opened by accident. There is no "open" or "show in folder" on the
  success screens either, for the same reason.
- **A message's words stay out of it.** A notification is read over a
  shoulder or on a lock screen.
- **It can be switched off**: Settings > Notifications, stored as
  `pg-notifications` = `'0'` on both platforms (absent means on).

Desktop: `renderer/notifications.ts` holds the setting and `notify()`;
`pg:notify` in `main.ts` shows an Electron `Notification` only when the
window is not focused, keeps it referenced until it closes (a collected one
loses its click handler), and sets the AppUserModelID on Windows, which
shows nothing without one. `PG_SMOKE_NOTIFY=1` logs each call as
`SMOKE:NOTIFY=<title>|<body>` whether or not it was shown.

Android: `src/notify.ts` checks `AppState` and the setting, then calls
`notifyFinished` in the Kotlin module, which posts on its own channel
("Finished transfers", so it can be silenced apart from the foreground
service's "File transfers") and does nothing, quietly, without the
notification permission - the one `withTransferService` already asks for.
The JavaScript is still running at that point because the foreground service
is what kept the transfer alive.

### About and licenses (all apps)

GPLv3 asks that whoever receives the app is shown the license and where the
source is, and the components it bundles have notices of their own. So:

- `About` (desktop), `AboutScreen` (Android) and `AboutPage.qml` (Ubuntu
  Touch), reached from the Help &
  settings card, show the installed version (`pg:version` ->
  `app.getVersion()`; `appVersion` from the package manager, not a number
  copied into the JavaScript), the GPL notice, `SOURCE_URL`, a line on
  privacy, one on the terms of use (`TERMS.md`), and the component list for that
  platform. The address is text to copy, not a link - the desktop window never
  navigates. Symbian has an
  ABOUT paragraph at the end of `KHelpText`.
- The list is `COMPONENTS` in `packages/core/src/about.ts`, read from
  `licenses.json`, which is **generated** by `node scripts/gen-licenses.mjs`
  from what is installed and locked: npm packages walked from each app's
  `dependencies`, Rust crates from `cargo metadata` (normal dependencies
  only), plus a short table in the script for what no package manager
  reports - Electron and Chromium, the Android libraries Gradle pulls in,
  and the code vendored into the Symbian client. The Ubuntu Touch app takes
  single files out of npm packages; `TOUCH_BUNDLED` in the script names
  those, and `js/build.mjs` stops at a package or a version that is not in
  the list. The same run writes
  `THIRD-PARTY-LICENSES.txt` at the repository root: the lists, then every
  distinct license text with the components it came with. The desktop
  installers carry that file and `LICENSE` in their resources folder
  (`extraResources`).
- **Run the script after changing a dependency and before a release**, and
  commit both files. But for the npm packages of the Ubuntu Touch app,
  nothing checks that they are current.
- The strings are `about.*` in all six languages; license names and texts
  stay in English.

### Branding / icons

- Canonical logo: `assets/logo.png` (450px, opaque black background);
  `assets/brand-sheet.png` is the full brand exploration sheet;
  `assets/banner.png` (998x172, README header) has the six gem portals with a
  transparent background outside each circle so it works on GitHub light and
  dark themes. All app icons are generated from the logo - regenerate at these
  sizes if it changes:
- Android: legacy `mipmap-*/ic_launcher{,_round}.png` (48dp base,
  circle-masked), adaptive foreground rasters
  `mipmap-*/ic_launcher_foreground.png` (108dp base, logo at 70% so the ring
  stays inside the 66dp safe zone), background `#000000` in
  `values/colors.xml`, themed-icon vector
  `drawable/ic_launcher_monochrome.xml`.
- Desktop: `packages/app-desktop/build/icon.png` (512px) - electron-builder
  auto-derives all platform formats; also the BrowserWindow icon in `main.ts`.

### The third app - Symbian

`packages/app-symbian` is an Avkon application over `native/wormhole-mini`, a
second implementation of the wormhole protocol in freestanding C89. It shares
nothing with this tree: no `packages/core`, no Rust engine, no bindings - the
only thing in common is the wire format, which is the whole point of keeping
it. Adding a protocol feature means implementing it twice, and the two
implementations checking each other is what has caught the subtle bugs.

Rotation is implemented there a second time too, and the phone app rotates
(`pairs.txt` keeps the three secrets, the role, the ceiling and the
misses): `src/rotate.c` holds the
rules of `rotation.ts` and the exchange steps of `pairedexchange.ts`, the
version record carries the same hello (`wh_mailbox_version_paired`), and a
paired receiver looks on every secret a pairing holds
(`wh_paired_open_receiver`). `tests/test_rotate.c` plays core's named cases
and pins the same vectors.

So is chat: `src/chatlog.c` is the message and the conversation (`chat.ts`,
`conversation.ts`), `src/chat.c` the codes, the pauses and what runs a chat
(`chatcodes.ts`, `chatrotation.ts`, `chatexchange.ts`, `chats.ts`), and
`tests/test_chat.c` pins core's vectors. A rule changed in core has to change
there as well. See "Chat" in `docs/SYMBIAN.md`.

If you are touching the protocol, read `docs/SYMBIAN.md` before assuming a
change is confined to the Rust engine. Its tests run with no Symbian SDK
(`cd native/wormhole-mini && make test && make test-arm`), so there is no
excuse for letting it drift.

### The Ubuntu Touch app

`packages/app-ubuntu-touch` is plain QtQuick 2.12 over Qt 5.15, with the
Android app's layout and core's colours. How it came to be, what was seen on
the phone and how each part is tested is in `docs/UBUNTU-TOUCH-HANDOFF.md`.

- **`js/` is what the pages stand on**, in TypeScript: core, Android's
  `pairing.ts` and `server.ts`, and an object per transfer, pairing or chat
  that a page shows (`sending.ts`, `receiving.ts`, `joining.ts`, `chat.ts`).
  `node js/build.mjs` bundles it into `qml/js/core.js`, which is not
  committed. Qt's engine is old and has faults of its own. The script rewords
  what it can (arrow functions, spread in calls, the one BigInt) and refuses
  the rest (`\p{...}` or a look behind in a pattern). **A change in
  core or in those two Android files changes this app**; the `touch` job in
  `test.yml` runs core's tests in Qt's engine and the apps against each other.
- **`qml/`**: `ui/App.qml` holds the shared code, the language, the server
  and the way from page to page, `ui/Theme.qml` colours and sizes, `pages/`
  the pages, `platform/` what exists only on the phone and is loaded only
  there. `Remote.qml` and `Drive.qml` are what the tests drive the app with,
  and are not in a release.
- **`src/`**: `files.cpp` is all that touches the user's files, `host.cpp`
  the rest of the system. The app is unconfined, because a confined one can
  neither read a folder nor save to Downloads.
- **Texts** are core's. What only this app says is `touch.*` in
  `js/owntexts.ts`. Where a sentence of core's is not true here - a
  notification, scanning a QR code, protected storage - `REWORDED` there has
  another, in all six languages; the build stops when core's sentence has
  changed, so that both are looked at.
- **Pairing secrets** are in `pairs.json` in the app's data folder, not
  encrypted, mode 0600, replaced in one step. There is no keystore for apps.
  PRIVACY.md and the "How it works" page say so.
- **Leaving the app freezes it** after a moment, unless "Keep running in the
  background" is on. A transfer that runs survives that; one that waits for
  the other side starts again (`js/frozen.ts`), and a chat is closed and
  opened again.

## 5. Build gotchas (cost hours; read before touching builds)

1. npm `file:` symlinks: Metro needs `watchFolders` + `nodeModulesPaths` +
   `blockList` (wormhole-rn's own react copies!); tsc needs `paths` entries;
   esbuild needs NODE_PATH. New core deps must be installed into BOTH apps.
2. ubrn regeneration re-emits Kotlin-flavor files → always via
   `yarn ubrn:android[:release]` (postgen script), never raw `--and-generate`.
3. @noble/hashes v2 requires `.js` suffixes in subpath imports.
4. Emulator/adb: `adb shell input text` mangles >~20 chars (chunk it);
   MediaStore ownership resets on reinstall; debug↔release signature clash
   needs uninstall.
5. `cargo new` creates nested git repos - check `git status` shows FILES, not
   a bare directory name, after adding a crate.
6. F-Droid discipline: no Google/proprietary deps anywhere (zxing-embedded and
   androidx are fine); toolchains pinned; everything builds from source.
7. **Duplicate-instance bug**: packages/core has its own node_modules (for
   vitest). If a bundler resolves i18next/react-i18next from there, the app
   gets a second instance and every string renders as its raw key. Guards:
   esbuild `--alias:i18next/react-i18next` (desktop build script), metro
   blockList on `core/node_modules` (mobile). Keep both when touching builds.
8. Packaging: **Linux builds locally** - `npm run dist:linux` → AppImage +
   `.deb` + `.rpm` (the `.rpm` target needs the `rpm` tool). **Windows (.exe)
   and macOS (.dmg) are built in CI on native runners**
   (`.github/workflows/release.yml`), NOT cross-compiled: napi-build's
   GNU-Windows path demands a `libnode.dll` you can't get on Linux, so the old
   `dist:win`/mingw route is a dead end (build on the target OS, or let CI do
   it). Desktop bundling is `build:bundles` (esbuild) - it uses `cross-env` for
   `NODE_PATH` so it runs on Windows runners too; each job copies the per-OS
   native addon into `dist/` before electron-builder. `asarUnpack: **/*.node`;
   engine.ts prefers `wormhole_node-<platform>-<arch>.node`, falls back to
   `wormhole_node.node`. The pipeline (create-release → linux/android/desktop
   matrix, each uploading binaries + `.sha256`) fires on any `v*` tag;
   `scripts/package-release.sh` collects local Linux/Android artifacts for
   manual uploads. The `ubuntu-touch` job builds the click in Clickable's
   Docker image and names it by that app's own version, not by the tag.
   Android CI needs `cargo-ndk` + the three rustup Android
   targets (arm64, **armv7**, x86_64 - `release.yml` installs them) + keystore
   secrets (`ANDROID_KEYSTORE_BASE64` etc.).
9. **Stale Metro bundle on incremental Android builds**: `assembleRelease`
   tracks the app's own JS but NOT edits inside the symlinked `@portalgems/core`
   source, so a change there (e.g. a constant in `servers.ts`) can be silently
   left out of the packaged Hermes bundle - the app runs old core code. CI is
   safe (clean checkout); locally, delete `app/build/generated/assets/react` +
   `app/build/intermediates/{assets,merged_assets}/release` before reassembling,
   and verify with `strings <apk>/assets/index.android.bundle | grep <token>`.
10. **The keyboard, from Android 15 on**: with `targetSdk` 35 or higher every
    window is drawn edge to edge, `edgeToEdgeEnabled=false` or not, and
    `adjustResize` no longer shrinks it. `MainActivity.keepClearOfKeyboard`
    pads the content by the keyboard's height instead, so screens need no
    `KeyboardAvoidingView`. It covers the main window only: a text field
    inside a React Native `Modal` has a window of its own.

## 6. Feature recipes

- **New UI string** → en.json + 5 translations (tests enforce) → use via `t()`.
  Is it true on Ubuntu Touch as well? If not: `REWORDED` in its `owntexts.ts`.
- **New engine capability** → wormhole-core generic fn (+cancel param) →
  ffi.rs uniffi export → `yarn ubrn:android` + `yarn prepare` →
  wormhole-node napi fn → engine.ts/main.ts/preload.ts IPC → both UIs; for
  Ubuntu Touch a method in wormhole-ut and in its `js/wormhole.ts`.
- **New setting** → mobile `get/setSetting` + desktop localStorage; add to
  both settings screens. (Example: the download-location picker -
  `pg-download-dir` on both platforms.)
- **New screen** → Route union + screen component per app; strings in core. On
  Ubuntu Touch a file in `qml/pages`, opened with `App.open`.

## 7. Security review (2026-10-11, after 1.4.3; fixes released in 1.4.4)

A read of all three clients for input that crosses a trust boundary: the
network, another app on the phone, the renderer, the environment. What it
found and what was done, so the reasoning is not lost:

- **Android: a shared file's name was trusted** (the serious one).
  `copyToStaging` (then `copyToCache`) joined the display name a content provider reports to the
  cache directory as it stood. A provider is another app, so
  `../../shared_prefs/x.xml` let any app that shares a file into PortalGems
  write a file anywhere in its private storage - at intake, before the user
  chose anything. The name is now reduced to a name (`safeLeafName`) and the
  destination checked to be directly inside the staging directory. Several
  files were never affected: `bundleEntryNames` already did this.
- **Android: only `content://` is read for sending** (`sendableUri`, and the
  filter in `MainActivity.captureShare`). A `file://` URI is opened with the
  app's own access, so a share could name the app's private files and have
  the user send them on; a provider belonging to the app itself is refused
  for the same reason.
- **Symbian: a frame length wrapped on a 32-bit long** (`ws.c`). The
  WebSocket length is 64-bit on the wire; `header + length` wrapped to a
  small number, after which a ping was echoed from four gigabytes past the
  receive buffer - memory, keys included, sent to the server - and a
  continuation frame was copied past the caller's buffer. The phone talks
  cleartext to the server, so anyone on the path could send either. Two
  checks in `test_proto.c` pin it; they passed on the 64-bit host and
  crashed under qemu-arm before the fix, which is what `make test-arm` is
  for.
- **Desktop: the pairing store was readable by other accounts.**
  `paired-devices.bin` was written with default permissions, and its
  encryption is not always real: no keyring means none, and Electron's
  `basic_text` fallback on Linux uses a fixed key. It is now mode 0600.
- **Desktop: the handshake file left the profile.** It was written to and
  accepted into the system temp directory under a fixed name. It now lives
  in `userData/handshake` (0700), and `pg:writeTemp`, `pg:readText`,
  `pg:deleteFile` and `pg:accept` are confined to that directory instead of
  taking any path the renderer names. (All of it went in 1.5.0, with the
  handshake as a file.)
- **Desktop: the smoke harness and `PG_ADDON_PATH` worked in packaged
  builds.** `PG_SMOKE_RECEIVE=<code>` made the installed app receive and
  accept a transfer by itself, and `PG_ADDON_PATH` made it load a native
  library of the caller's choosing. Both need control of the app's
  environment, which is most of the way to running code already, but
  neither had any business in a release: the variables are now dropped when
  `app.isPackaged`.
- **Desktop: the window cannot navigate.** `will-navigate` is cancelled and
  `setWindowOpenHandler` denies, on top of the CSP (`default-src 'self'`,
  no inline script) and the explicit `sandbox`/`nodeIntegration` settings.
- **Both apps: the pairing handshake file is checked before it is taken.**
  It is the one transfer accepted without asking, and nothing limited it:
  whoever held the pairing secret could have any file, or a folder, written
  unprompted. `isHandshakeOffer` in core refuses folders and anything over
  `PAIRING_HANDSHAKE_MAX_BYTES` (4096). (Since 1.5.0 no file is taken at
  all while pairing: the handshake is always a message.)
- **Engine: names from the network are made storable on Windows**
  (`windows_safe_name`, applied under `cfg!(windows)` only): a `:` would
  name a hidden NTFS stream inside another file, a trailing dot changes the
  extension silently, and `CON`/`NUL`/`COM1` are devices.
- **Dependencies.** Electron 38 was past its support window and had a
  use-after-free fixed in 39.8.1: now 44. `rustls` 0.23.41 -> 0.23.45
  (handshake messages accepted at the wrong encryption level) and
  `event-listener` 5.4.1 -> 5.4.2, in both Cargo.lock files. Checked with
  `npm audit` and the OSV database for all 330 crates.

Added afterwards: a cap on the number of entries in a received archive
(`entry_cap`, above), which the review had left open. Its test also turned
up an overflow in the byte cap: `allowed + 1` on a cap of `u64::MAX`, which
an offer claiming an absurd size could reach, read nothing at all in a
release build and panicked in a debug one. It saturates now.

Looked at and found sound: zip unpacking in both engines (traversal
refused, size capped against the offer), received file and folder names,
the C client's JSON, transit and zip readers, the Android manifest (one
exported activity, no backup, cleartext off in release), the renderer (no
`innerHTML`, React escapes peer-supplied names and messages), and the
pairing derivation. What is left open - three hardening items, parked on
2026-10-12 - is in `docs/BACKLOG.md` under "Left from the security review".

## 8. Verified-state summary & known gaps

Verified E2E over real servers: manual send/receive (all platform pairs,
checksummed), receive confirmation + decline, share-sheet intake, friendly
errors, cancel (waiting phase, both engines), pairing (desktop↔emulator),
settings (language/theme live-switch, persisted), 6-language completeness.

Download location + same-name handling (2026-07-14) verified E2E against the
live PortalGems server on BOTH platforms. Desktop (smoke harness): custom
folder, deleted-folder recreation, overwrite (content replaced only after
completion), keep-both (`name (1).ext`), default-Downloads regression.
Android (Pixel 6a, release APK, adb-driven UI): SAF picker + persisted grant,
receive into the chosen tree, conflict prompt with existing-file size,
overwrite, keep-both, deleted-tree fallback to Downloads with notice, reset
to default. That run also found the engine's connect had no timeout - with
Wi-Fi off it hung on "Connecting" until cancelled. `CONNECT_TIMEOUT` (section
1) is the fix; it is covered by a unit test against a server that never
answers and has not been re-run on a device yet.

Packaging is done: all six binaries (APK, AppImage, deb, rpm, Windows .exe,
macOS .dmg) build and publish from a single `v*` tag via CI (first shipped in
v1.0.0/v1.0.1).

Folder transfer (2026-07-19) - the engine sends/receives protocol-v1
directory offers via the vendored magic-wormhole patch. Verified: engine unit
tests (zip round-trip incl. empty dirs, symlink skip, zip-slip rejection,
size-cap enforcement, folder-name dedupe) plus an ignored network folder
round-trip; **interop with the Python reference CLI in BOTH directions** over
the public server (Python's zip drops empty dirs, ours keeps them); desktop
E2E over the live PortalGems server via the smoke harness (folder confirm UI
with count/size, receive into custom download dir, keep-both → `name (1)`,
overwrite replacing the old tree only after completion, desktop folder send →
Python CLI unpack, single-file regression). **Android on-device (Pixel 6a,
release APK, adb-driven UI, live PortalGems server)**: receive folder (confirm
UI "name · N files · size", MediaStore publish into `Download/<folder>/` with
subdirs, checksums matched) from both the Rust example sender AND the Python
`wormhole send <dir>` CLI (real cross-client interop); send folder (SAF tree
picker → `zipTreeToCache` counted 3 files/24.5 KB → `sendZipAsFolder` →
laptop receiver, checksums matched incl. nested `sub/`).

Server picker (rendezvous + transit override) verified E2E on the desktop
engine against a locally-run mailbox + transit relay (64 KiB round-trip
checksummed; bad-URL and unreachable-rendezvous error mappings confirmed).
Android has the same picker in Settings and passes the resolved config on
every call. The `PORTALGEMS_*`
server (be-my-guest.io) is deployed and live - it served all the 2026-07-19
folder E2E runs - and is the app's default choice; note the CLI examples and
the reference CLI default to the PUBLIC server, so cross-testing needs
explicit server flags on one side.

Gaps, each with its reasoning in `docs/BACKLOG.md`: a connection lost while
waiting goes unnoticed. Not yet
verified end to end: QR *camera* scan (needs a real phone), cancel in the
middle of a transfer, and the paired-transfer buttons in the UI (smoke modes
exist). Not started: F-Droid recipe, store metadata.

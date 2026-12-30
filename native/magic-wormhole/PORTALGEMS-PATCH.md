# Vendored magic-wormhole 0.8.1 - PortalGems patch notes

This directory is a vendored copy of the `magic-wormhole` crate, version
0.8.1, from crates.io (upstream: https://github.com/magic-wormhole/magic-wormhole.rs,
license EUPL-1.2 - see LICENSE). It exists because PortalGems needs two
protocol-v1 offer types - "directory" and "message" - which the released
crate supports on the wire but does not expose through its API. The patches
are deliberately small and are candidates for upstreaming.

## Why

The wormhole file-transfer protocol v1 has a `directory` offer type
(`{"offer":{"directory":{dirname, mode:"zipped", zipsize, numbytes,
numfiles}}}`) - it is what the Python reference client sends for
`wormhole send <dir>`. It is the only interoperable way to tell a receiver
"this payload is a zipped folder, unpack it" as opposed to "this is a zip
file the user chose to send".

Stock 0.8.1 behavior:

- `transfer::send_folder` does NOT use the directory offer; it streams an
  uncompressed tar and offers it as a regular *file* named `<name>.tar`.
- On receive, a directory offer is flattened into a file offer named
  `<dirname>.zip`; the `numfiles`/`numbytes` metadata and the fact that it
  was a folder are discarded before reaching the caller.

## The patch (vs. crates.io 0.8.1)

`src/transfer/v1.rs`:

- The body of `send_file` was factored into a private `send_blob` that takes
  the offer `PeerMessage` as a parameter; `send_file` is now a thin wrapper.
- New `pub(crate) send_zipped_directory`: sends a caller-provided zip stream
  under a `directory` offer (`mode: "zipfile/deflated"` - the only mode the
  Python reference implementation emits or accepts; note upstream's own test
  fixture says "zipped", which Python rejects).
- `request` now preserves directory-offer metadata in a new public
  `DirectoryOfferInfo { dir_name, num_files, num_bytes }` carried by
  `ReceiveRequest` (accessor: `directory_offer()`). Directory modes other
  than "zipfile/deflated" are rejected as `UnsupportedOffer` (previously the
  mode was ignored).
  The synthesized `<dirname>.zip` file name and `file_size() == zipsize`
  behavior are unchanged, so existing callers are unaffected.

`src/transfer.rs`:

- New public `transfer::send_zipped_directory(...)` wrapper.
- `pub use v1::DirectoryOfferInfo`.

## The second patch: text messages

The protocol has always had a `message` offer
(`{"offer":{"message":"..."}}`), and 0.8.1 can even serialize one - the
constructors `offer_message_v1` and `message_ack_v1` exist, marked
`#[allow(dead_code)]`, because nothing reaches them. PortalGems needed text
on every platform, so they are now wired up.

`src/transfer/v1.rs`:

- New `pub(crate) send_message`: sends the offer and waits for
  `{"answer":{"message_ack":"ok"}}`. It negotiates **no transit at all**.
  This is not an optimization, it is the protocol: the reference sender
  builds a `TransitSender` only when there is a file, so a receiver that
  volunteers a transit message to a text sender reaches
  `ts.add_connection_hints(...)` with `ts = None` and crashes it with an
  `AttributeError`. The read loop tolerates a stray transit message anyway,
  because the reference implementation's own loop does.
- `request` now reads the peer's **first** message before sending anything,
  and branches on it: a transit message means a file or folder is coming, an
  offer on its own means the payload is that message. Upstream sent its
  transit message unconditionally and then demanded one back, which can only
  ever work for file transfers. Reading first is also what the reference
  receiver does - it sends transit only in reply to transit.
- `request` returns the new public `IncomingOffer { File(ReceiveRequest),
  Text(String) }`. A text offer is acknowledged and the wormhole closed
  before it is handed back, so there is nothing left to accept.
- New `request_file_only`, the old signature, for callers that cannot act on
  a text offer; it reports one as `UnsupportedOffer`.
- `cancel::debug_err` became `pub(crate)` so the text path can close its
  wormhole the same way every other path does.

`src/transfer.rs`:

- New public `transfer::send_message(...)` and `transfer::request_offer(...)`.
- `transfer::request_file` now delegates to `v1::request_file_only`, so its
  signature and behaviour are unchanged for existing callers.
- `pub use v1::IncomingOffer`.

Verified in both directions against the Python reference client (`wormhole
send --text` / `wormhole receive`), including multi-line and non-ASCII text,
and file transfers were re-checked through the reordered receive path.

No other files were modified. Local additions to this directory:
this file. Registry metadata (`.cargo_vcs_info.json`, `Cargo.toml.orig`,
`Cargo.lock`, `.github/`, dotfiles) was not copied.

## The third patch: a panic when the peer leaves mid-handshake

`src/transit/transport.rs`, in `wrap_tcp_connection`:

```rust
peer_addr: socket.peer_addr().expect("Internal error: socket must be IP"),
```

became `socket.peer_addr()?`.

Nothing guarantees the peer is still there when transit finishes negotiating.
If the other side cancels - or its own attempt is cut short - the socket is
already gone, `peer_addr` fails with `ENOTCONN`, and stock 0.8.1 panics in
whatever worker thread it happens to be on. That is reachable from ordinary
use: it fires every time a pairing handshake is interrupted while transit is
coming up. Returning the error instead costs nothing, because the connection
is dead either way and every caller already handles a transit failure; a
panic crossing the FFI is a far worse outcome, and on Android worse still.

Observed as `Panic in async function` through the napi addon before the fix.

## The fourth patch: the loose marker on a directory offer

PortalGems sends several files in one transfer by zipping them and offering
the archive as a `directory` - the only container protocol v1 has. To tell a
receiver that the archive is a selection of loose files and not one folder,
the offer carries one extra member:

    {"offer":{"directory":{"dirname":...,"mode":"zipfile/deflated",
        "zipsize":...,"numbytes":...,"numfiles":...,
        "portalgems":{"loose":true,"files":7,"folders":2}}}}

`files` and `folders` count the top-level entries of the archive - what will
appear in the receive folder - so the receiver can say "7 files and 2
folders" before accepting. `numfiles` keeps its standard meaning.

A receiver that does not know it ignores it and saves a folder called
`dirname`: the Python client reads the five standard members by name, and
this crate's `OfferMessage` has never denied unknown fields. The design and
its reasoning are in `docs/MULTI-FILE-DESIGN.md`.

`src/transfer/v1.rs`:

- `OfferMessage::Directory` gains `portalgems: Option<serde_json::Value>`,
  defaulted on read and omitted on write when `None`, so an unmarked offer
  serialises byte for byte as before. It is a raw value on purpose: a
  malformed or newer extension must never make an otherwise valid directory
  offer fail to parse.
- New public `LooseBundle { files, folders }`.
- New `loose_marker()` and `directory_loose()`: the one place that writes
  the member and the one place that reads it. Only an object with
  `"loose": true` counts; without two usable counts it is still loose, with
  `numfiles` standing in for the files and no folders.
- `send_zipped_directory` takes `loose: Option<LooseBundle>`;
  `DirectoryOfferInfo` gains `loose: Option<LooseBundle>`.

`src/transfer.rs`:

- `offer_directory_v1` and the public `send_zipped_directory` take `loose`;
  `LooseBundle` is re-exported.
- Tests: the marked offer pinned byte for byte
  (`test_offer_directory_loose`), every shape the member can arrive in
  (`test_offer_directory_loose_parsing`), and the pre-extension enum parsing
  a marked offer (`test_offer_directory_loose_is_ignored_by_old_receivers`) -
  the proof that an old receiver degrades to a folder instead of failing.

## The fifth patch: a message in an unknown phase

`src/core.rs`, in `Wormhole::receive`:

```rust
if peer_message.phase.to_num().is_none() {
    // TODO: log and ignore, for future expansion
    todo!("log and ignore, for future expansion");
}
```

became a warning and `continue`, through a new `Phase::is_application()`
(the phase is a number, as every application message's is).

Stock 0.8.1 panics on any peer message whose phase is not a number and has
not been seen before - a phase that is merely repeated is dropped earlier,
as a duplicate, by `MailboxMachine::receive_message`. Whoever can put a
message in the mailbox can do it: a hostile or broken server, or a peer on a
later protocol that adds a named phase. The panic ends the engine's task and
crosses the FFI as `Panic in async function`. Skipping the message is what
the TODO itself says.

Tested in the engine rather than here, because CI runs `wormhole-core`'s
tests and not this crate's: `a_message_in_an_unknown_phase_is_skipped_not_a_crash`
in `native/wormhole-core/src/lib.rs` puts such a message ahead of a sender's
offer through the in-process mailbox (`src/test_mailbox.rs`), and fails
with this crate's original `todo!()` in place.

## The sixth patch: listing nameplates on their own

`src/core.rs` gains a public `list_nameplates(&AppConfig<V>)`, exported from
`src/lib.rs`: connect to the rendezvous server, send `list`, return the
claimed nameplates, close. Nothing existing changes.

The server connection type (`RendezvousServer`) is crate-internal, and the
only `list` the crate sends is inside `MailboxConnection::connect`, which
lists before joining a single code and then claims it. A paired receiver
looks for up to three secrets with nine codes each; joining each in turn
is a fresh connection apiece, where one list says which of them anyone is
on. The Symbian client has always asked this way.

Tested in the engine: `list_nameplates_sees_a_claimed_code_and_no_other`
in `native/wormhole-core/src/paired.rs`, through the in-process mailbox.

## The seventh patch: a limit on silence

`limit_silence(Option<Duration>)` on `MailboxConnection`, `Wormhole` and
`ReceiveRequest`, and `RendezvousError::Silent`. With a limit set, waiting
for a message fails once nothing has been heard from the server for that
long; without one, the default, nothing changes.

A receiver that joins a code whose sender has died waits for ever, and the
caller can only limit the whole exchange from outside, which also ends a
live exchange over a slow server. Only the read itself can tell the two
apart. `src/core/rendezvous.rs` renames `WsConnection::receive_message` to
`read_message` and puts the limit in a new `receive_message` around it;
pings and messages of an unknown type are skipped inside the wait, so they
do not extend it.

Tested in the engine, in `native/wormhole-core/src/paired.rs`:
`a_slow_server_does_not_end_a_live_exchange`,
`a_code_left_by_a_dead_sender_is_given_up_on`,
`a_sender_gone_after_the_handshake_is_given_up_on` and
`the_limit_ends_with_the_offer`.

## The eighth patch: giving the code back when an exchange is dropped

`src/core/rendezvous.rs`: `RendezvousServer` has a `Drop` that releases the
nameplate and closes the mailbox it still holds.

Stock 0.8.1 does both only in `shutdown`, at the end of an exchange that ran
its course. One that is cancelled never gets there. Cancelling means dropping
the future with the connection inside it: the Android app aborts it, and the
engine's own `cancel` wins a race against it. An error or a timeout drops it
too. The server then kept the nameplate claimed until it expired (11 minutes
on the stock server), listed for everyone, and a receiver that joined it
waited for a sender that was gone.

- `Drop` cannot wait, so it hands the connection to a short-lived thread
  (`wormhole-goodbye`) that says goodbye and ends within `GOODBYE_LIMIT`,
  10 s. There is no runtime to use instead: the caller's may be stopping.
- `goodbye` assumes nothing about where the exchange was cut. It sends
  `release` and `close` without waiting for each acknowledgement, then reads
  past whatever is still on its way until both are confirmed.
- `Asked` records an `allocate` or `claim` that has not been answered. The
  server may have acted on it already, so the goodbye releases that nameplate
  too, and closes the mailbox once the late answer names it.
- `shutdown` forgets what it has given back piece by piece, so a `shutdown`
  that is itself cut short is finished by `Drop`.
- `read_message` returns an error where it had an `expect`, when the stream
  has ended: the goodbye may be reading a connection that is already gone.
- Not on wasm, which has no threads. There a dropped connection leaves its
  nameplate to expire, as before.

A crash, a lost network or a process that ends at once still leaves the claim
behind: nobody is there to give it back.

Tested in the engine, in `native/wormhole-core/src/paired.rs`:
`a_cancelled_send_gives_its_code_back`,
`a_cancelled_one_time_code_is_given_back`,
`a_send_cancelled_while_it_is_still_claiming_leaves_nothing` and
`a_receiver_that_leaves_takes_only_its_own_claim`; and through the desktop
addon against the stock Python server 0.8.0, reading its database.

## The ninth patch: a cancelled receive is an error

`src/transfer/v1.rs`, `ReceiveRequest::accept`: cancelled through its `cancel`
future, it returned `Ok(())`, as for a file that had arrived. It now returns
the new `TransferError::Cancelled` (`src/transfer.rs`). A cancel after the
last byte only cuts the goodbye short, and is still `Ok`.

The desktop cancels this way, and took the part that had arrived for the
whole file: it was saved, and replaced an existing file if the user had asked
for that. Android cancels by dropping the future and was not affected.

Tested in the engine: `a_receive_cancelled_by_signal_is_an_error_and_leaves_nothing`.

## The tenth patch: listing nameplates more than once

`src/core.rs` gains a public `NameplateLister`, exported from `src/lib.rs`:
`connect`, `list` as often as wanted, `limit_silence`, `close`.
`list_nameplates` (the sixth patch) is now one use of it. Nothing else
changes.

A chat asks the server every 10 to 30 seconds for as long as it is on
screen, and a new connection each time would cost a phone more than the
question does.

A `list` whose future is dropped leaves its answer on the way, and the next
`list` would read that as its own, one behind from then on. The type says so
and does not guard against it; the engine does
(`native/wormhole-core/src/poll.rs`).

Tested in the engine, in `native/wormhole-core/src/poll.rs`.

## The eleventh patch: a text handed over before it is acknowledged

`src/transfer/v1.rs` gains `request_message`, exported from
`src/transfer.rs`, and what it returns, `MessageRequest`, with `message`,
`acknowledge` and `refuse(reason)`. `request` is unchanged.

`request` acknowledges a text as soon as it has read it, so the sender shows
it as delivered whatever the app then makes of it. A chat has to look at a
message first, and sometimes store something, and only then say so.

- Anything else than a text - a file or a folder starts with a transit
  message - ends in `UnsupportedOffer` on both sides, without transit being
  built.
- `acknowledge` returns once the server has confirmed the message, like every
  send in this crate. If it fails or is cancelled before that, the sender may
  have been told or not. Cancelled after it, only the goodbye is cut short.
- `refuse` sends the protocol's error message, as a rejected file does.

Tested in the engine, in `native/wormhole-core/src/paired.rs`, from
`a_message_is_acknowledged_when_the_app_says_so_and_not_before` on.

## Upgrading

To move to a newer upstream release: re-vendor the new version and re-apply
the changes above. The directory-offer changes are additive and small; the
text-message change to `request` reorders the first two messages, so re-read
that function rather than pattern-matching the diff. Check first whether
upstream has gained native directory-offer or message support (issue tracker:
transfer-v2 work may supersede both).

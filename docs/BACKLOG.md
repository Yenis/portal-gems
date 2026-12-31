# Backlog

Things worth doing that are not done yet, and what has been decided about
them. Each entry says what the problem actually is, so the next person does
not have to rediscover it. Reviewed against the code at 1.5.0 (2026-12-30).

## Open gaps, in the order they are to be worked

1. TODO: a contact for complaints
2. What has not been verified end to end
3. A connection lost while waiting goes unnoticed

### TODO: a contact for complaints

There is no private way to send a complaint or a legal request: GitHub issues
are public, and `SECURITY.md` is for vulnerabilities. Yenis is getting a domain
and an email address for it; the chat release does not wait for them
(2026-12-30). The address then goes into About in both apps, `TERMS.md`,
`docs/CHAT-SAFETY.md` (each has a comment where) and `PRIVACY.md`.

### What has not been verified end to end

- QR *camera* scan, which needs a real phone.
- Cancel in the middle of a transfer, on the desktop's screens. The engine's
  side is covered by tests both ways, and on Android a receive cancelled
  partway was watched in an emulator (2026-12-29).
- The paired-transfer buttons in the UI. The desktop smoke modes drive the
  same code underneath them.
- The 1.4.6 folder changes on the screens. The engine's half - packing
  progress, the executable bit, the skipped-link count, a packed archive
  discarded on cancel - ran end to end through the desktop addon over the
  public server. Not yet watched: the desktop and Android progress bars,
  the "ready" notification on either, the Android `pgPackProgress` events
  on a phone (the Kotlin compiles), and Symbian's "Building archive..."
  percentage on the E72 (it builds).
- The 1.4.7 pairing changes, on any device. Covered by core's tests and
  `test_pair.c`, and the apps type-check and build; not yet seen: a QR code
  scanned after more than a minute on screen, the two timeout messages,
  the "same device?" question on all three apps, and on the E72 the
  16-pairing note and a long Cyrillic device name.
- The 1.4.8 rotation of the pairing secret, case by case on real devices.
  It works in general use on Android and the E72 (2026-12-29). Covered by
  core's model and tests, the engine's tests, `test_rotate.c`, and the
  apps' pairing code run against each other and against the C client on a
  local mailbox; the checklist of what needs real devices is
  `docs/PAIRING-ROTATION-TESTING.md`.
- The 1.4.9 fix for a slow server, on a phone while the server is slow.
  1.4.10, which includes it, works on a phone (2026-12-29); the slow case
  itself has only been seen in Node, against a server slowed to 3 s a round
  trip and the public server on a slow day.
- The 1.4.11 changes, on a phone. The keyboard fix was measured in emulators
  on Android 14, 15 and 16, on the home, pairing and settings screens (the
  message screen on 16 only). Codes given back on a cancel were checked on
  Android 16.
- The 1.5.0 transfer codes, on real devices, the E72 above all. All three
  apps build with them. Pairing and paired transfers ran between two
  desktops, the C client that PortalGems Mini is built on, and Android in an
  emulator, also over pairings made with the old codes. Chat was used
  between a phone and a laptop on 2026-12-29, before the codes changed, and
  between the emulator and a desktop since.
- The chat of PortalGems Mini 0.15.0, on a phone. The C code ran against the
  desktop app, and the phone's network layer on a computer, against a stand-in
  for the Symbian calls. It works on the
  E72 with an Android phone and with a laptop (Yenis, 2026-12-30). Not
  reported on yet: the red key and coming back, a message arriving meanwhile,
  a long conversation scrolled, leaving Wi-Fi and returning, and an evening's
  battery.

Android has one Jest file and the desktop two test files, so the UI on both
is covered by hand and by the smoke harness. That Jest file is the React
Native template's and is not in CI (`.github/workflows/test.yml`): it needs
the native modules mocked before a pass would mean anything.

The connect timeout (`CONNECT_TIMEOUT`, 20 s) is covered by a unit test
against a server that never answers; it has not been watched on a phone
with its Wi-Fi off, which is where the hang was first seen.

A crowded code now has its own error (`Error::Crowded`, shown as "This code
can no longer be used") instead of being reported as an unreachable
server. The conversion is unit-tested; nobody has put three devices on one
code and read the screen. On Symbian the same case says "That code is not
waiting on this server", which is imprecise but does not send the user off
to change servers, so it was left alone.

Symbian's later paired codes (PortalGems Mini 0.13.0) are tested on the
host and under qemu-arm against core's vectors. Not yet done: a
`wh-mini paired-send --attempt 1` picked up by a real desktop, and on the
E72 itself a paired send cancelled and then repeated inside one bucket.

Notifications: seen working on the desktop (Linux). Not yet seen on
Android, where the Kotlin (`notifyFinished`) has not even been compiled
outside a release build, nor on Windows, where a portable `.exe` is the
least certain case for the AppUserModelID.

### A connection lost while waiting goes unnoticed

The connect timeout covers reaching the server and stops once the code is
claimed. A sender whose Wi-Fi drops after that, while its code is on screen,
still shows a code nobody can use until the user cancels. Telling that apart
from an ordinary wait needs a liveness check on the mailbox connection
(a WebSocket ping), inside the vendored crate.

### Left from the security review (2026-10-11)

The review and its fixes are in `docs/ARCHITECTURE.md` section 7, and
went out in 1.4.4.

**Parked on 2026-10-12, to be picked up later.** None is urgent; they are
written down so that they are not forgotten:

- **Pin the CI actions to commits.** `actions/checkout@v4`,
  `actions/setup-node@v4` and `dtolnay/rust-toolchain@stable` are labels
  their owners can move, and the release job that uses them holds the
  Android signing keystore. Replacing each label with the commit SHA of the
  version in use, with the version in a comment beside it, means the code
  cannot change underneath a release. Ten minutes and no change in
  behaviour; the price is bumping the SHAs by hand now and then. The
  quickest of the three, and the one that guards the signing key.
- **Update the build tooling.** `npm audit` lists advisories in Vitest and
  its dependencies (`packages/core`), the React Native CLI, Metro and Jest
  (`packages/app-mobile`), and electron-builder's downloader
  (`packages/app-desktop`). None of it is inside an APK or an installer;
  the exposure is the machine doing the build. Run `npm audit fix` in each
  of the three, then build and test - Android above all, since its tooling
  is the touchiest about versions. It failed in the sandbox on an npm
  error (`Cannot read properties of null (reading 'edgesOut')`), so it
  wants a normal machine.
- **Sign the release checksums.** Each download has a `.sha256` beside it,
  which proves the file arrived intact and not who made it: whoever could
  replace a binary on the release page could replace its checksum too.
  A signing key kept offline, its public half published somewhere other
  than the release page, and one signed checksum list per release would
  let a download be verified without trusting the download site. It adds a
  manual step to every release and a key that must never be lost or
  leaked, so it is a decision about how much release ceremony is wanted.
  Code signing for Windows and macOS is a separate matter and costs money
  every year.

- **Tell the sender when a receiver fails before it starts.** If the engine
  cannot create the file it is about to receive (`create_unique` in
  `PendingReceive::accept`), it returns the error without telling the other
  side, whose send then waits with nothing to end it. Seen on 2026-12-28
  with the staging directory missing; a full disk can still cause it. It
  should send the transfer protocol's error message first, as a decline
  does.

**Released in 1.5.0** (PortalGems Mini 0.15.0; there is no 0.14): chat between paired devices in all three apps
(`docs/MESSAGING-DESIGN-REVISION-3.md`), and new codes for paired transfers
in all three apps, so that both devices need the update (ARCHITECTURE,
"Which versions work together").

**Released in 1.4.11** (PortalGems Mini stays 0.13.5): a cancelled exchange
gives its code back to the server (under "Paired send" below), and a receive
cancelled partway on the desktop is no longer taken for a finished one. It
used to save the part that had arrived, over an existing file if asked to
replace it (`PORTALGEMS-PATCH.md`, "The ninth patch"). On Android 15 and
later the keyboard no longer covers the field being typed into
(ARCHITECTURE, section 5, item 10).

**Released in 1.4.10** (PortalGems Mini stays 0.13.5): on
Android, files being sent or received no longer wait in the cache
directory, which Android empties when storage runs low, and a transfer
that fails at once no longer crashes the app (ARCHITECTURE,
"Staging is not in the cache directory").

**Released in 1.4.9** (PortalGems Mini stays 0.13.5): a
paired receiver gives a code up after hearing nothing for 10 s, and no
longer after 10 s in all, which a slow server used up on a live sender
(ARCHITECTURE, "Why silence is what is limited").

**Released in 1.4.8** (PortalGems Mini 0.13.5): the
pairing secret rotates. Every completed paired transfer, and pairing
itself, moves both devices to a new secret, so a copied secret stops
working (`docs/PAIRING-ROTATION-DESIGN.md`). With it: a hint to pair again
after repeated misses, an out-of-step message, a bounded wait for the offer
once two paired devices have met, and the pairing record's role and text
ceiling for the planned chat.

**Released in 1.4.7** (PortalGems Mini 0.13.4): an audit
of pairing across the three apps. A shown invitation waits ten minutes,
a timeout says what went wrong, paired receive paces its polling, names
that arrive are cleaned up, pairing the same device again offers to drop
the old entry, and Symbian checks its pairing limit first and retries a
file handshake. No change to the wire format or the code derivation.

**Standing notes:**

- **The server keeps no logs, and that was checked.** On 2026-10-11 the
  PortalGems server turned out to be writing each HTTP request to the
  journal with its address. Both services now run with
  `--log-level=error`, confirmed on the server after a transfer; the
  firewall's logging is off and the old journal was cleared the same day.
  `docs/VPS-SETUP.md` has the flag and a section on checking a running
  server. Worth re-running those checks after any change to the server.
- **The license list is regenerated by hand.** `scripts/gen-licenses.mjs`
  must be run after a dependency changes; nothing in CI notices when
  `licenses.json` and `THIRD-PARTY-LICENSES.txt` have fallen behind, but for
  the npm packages of the Ubuntu Touch app, which its build compares. The
  Android app does not carry the license texts themselves, only the list
  and the address where they are.

## For 2.0.0

- **Change the codes of paired devices again**, the transfer codes and the
  chat codes together. Decided on 2026-12-29; the first change comes with
  chat, in 1.5.0. The prefix of the pairing invitation (`PGPAIR2:`) counts up
  with them. Both are in `packages/core` and `native/wormhole-mini`, and all
  three apps have to be released at once
  (`docs/MESSAGING-DESIGN-REVISION-3.md`, "Versions").

## Features: what has been decided (2026-10-11)

Undecided:

- **A verification string** - a short phrase both people compare before a
  one-time-code transfer proceeds, as `wormhole --verify` does. If it is
  ever built: an off-by-default setting, one-time codes only. It costs one
  spoken comparison and a tap on each side, and the sender can no longer
  start a send and walk away. Parked.

Later, not now:

- **Updates.** Wanted: an auto-update toggle and a "Check for updates"
  button in Settings, against the GitHub releases - a sideloaded APK and a
  portable `.exe` otherwise never learn that a new version exists. Delayed
  until its shape is decided, because "auto-update" cannot mean the same
  thing everywhere. An AppImage can replace itself. A `.deb` or `.rpm`
  belongs to the package manager, a running portable `.exe` cannot cleanly
  replace itself, and an unsigned macOS app cannot self-update at all.
  Android can download the APK and open the system installer, with a
  confirmation each time and the "install unknown apps" permission. Symbian
  cannot reach GitHub over modern TLS. So the choice is between "check and
  tell" - say a newer version exists and open the download page, the same
  on every platform, no new permissions - and "install where possible",
  which behaves differently per platform and must be switched off again
  for F-Droid, which does not allow self-updaters. Also open: whether the
  automatic check is on by default, since it would be the only time the
  app contacts anything but the chosen connection server.
- **F-Droid recipe and store metadata.** Planned; the "no proprietary
  dependencies" discipline in `docs/ARCHITECTURE.md` section 5 exists for it.

Decided against:

- **iOS.** `packages/app-mobile/ios` is the untouched React Native template.
  Everything in the Kotlin `PortalGemsNative` module would need a Swift
  counterpart, and the platform allows no distribution outside a paid
  developer account and Apple's own channels.
- **Sending several files from Symbian.** It receives a selection and sends
  one file or one folder at a time, which is enough.
- **A desktop tray icon that keeps listening for paired devices.** It would
  make phone to laptop one tap, but only that direction: Android stops a
  background app unless it holds a permanent foreground service or uses
  Google's push, and neither is wanted. It also needs engine work, because
  polling as the Receive button does - a new connection per code - cannot
  run around the clock; the listener would have to ask one long-lived
  connection for the nameplate list, as the Symbian client does. Not worth
  it for half the benefit.
- **Sending the clipboard to a paired device.** A message can already be
  typed or pasted into the send screen.
- **"Open" and "Show in folder" after a receive, and actions on a
  notification.** A received file should never be opened by accident; the
  notification only says what happened.
- **A QR code for a one-time code.** The code is short enough to type.
- **A transfer history.** Nothing about past transfers is stored.

## Paired send: the codes a dead sender leaves claimed - what is left

The original problem: a paired sender must use the code derived for the
current five-minute bucket, and a sender that dies while waiting leaves its
claim on that nameplate. Confirmed on the host (2026-09-18) against a local
`magic-wormhole-mailbox-server`, the one `docs/VPS-SETUP.md` installs:

- A killed sender leaves its claim behind. A retry in the same bucket claimed
  the nameplate a second time without error and sat on a perfectly normal
  waiting screen, so nothing on the sending device suggested a problem.
- The receiver that then joined was the third claim, and the server rejected
  it: `ServerError: crowded`. The send could not complete for the rest of the
  bucket, and the failure surfaced on the wrong device.
- The sender retry was not even needed. A dead sender plus one bounded
  receiver attempt (now the engine's `SILENCE_LIMIT`) sufficed: the receiver's own
  second poll of that code got `crowded`.
- A completed transfer releases cleanly, so back-to-back paired sends inside
  one bucket were always fine. The fault is strictly the sender that does not
  finish - and that includes a user-pressed Cancel and an expired
  `PAIRED_SEND_TIMEOUT_MS`, not only a crash.

**Fixed:** each bucket now holds `PAIRED_CODE_ATTEMPTS` codes instead of one.
A marker written before a paired send, and cleared only when one completes,
tells the next send to move on to the following code; the receiver looks for
all of them (`candidateCodes`). Verified end to end on the local server: a
killed sender, a retry, and a receiver that walks its candidate list pays one
bounded 10 s attempt on the dead code and then completes on the next one -
where before, the same retry left the receiver with `crowded` and no way
through until the bucket rolled over.

**Fixed in 1.4.11: a cancelled send gives its code back,** on the
desktop and Android. The vendored crate releases the nameplate and closes the
mailbox whenever a connection is dropped (`PORTALGEMS-PATCH.md`, "The eighth
patch"), so a cancel, a timeout and an error no longer leave a claim behind.
On the stock server a receiver joining such a code used to wait 10 s, and the
code was then unusable; now it hears at once that nobody is there, and the
code works again. The attempt codes stay, for what cannot say goodbye: a
crash, a killed app, a lost network.

What that does **not** cover:

- **The Nokia app's cancelled send still leaves its claim.** Its cancel stops
  every network call at once, the goodbye included. Its own attempt marker
  routes around the claim, as the other apps' did.
- **A different device's crashed send still burns the code.** The derivation
  is direction-agnostic, so if the peer was the one that died mid-send, the
  marker on this device knows nothing about it. Ground truth would be a
  `list_nameplates` probe in the engine before claiming; it costs a round
  trip per send and a rebuild of both bindings.

## ~~Android: a cancelled receive leaks its partial file and renames the next~~ - done

Found while testing pairing, unrelated to it. The engine staged an incoming
file in the app's private `incomingDir` under a never-overwrite name. A
receive that was cancelled or failed left its partial file there, so the next
transfer of the same name was staged as `name (1).ext` - and `ReceiveScreen`
took the final name from the staged path, so the `(1)` reached Downloads even
when nothing there had that name. Both halves were reproduced on the host:
killing a receive mid-transfer left a 5 MB partial behind, and the next
transfer of that name arrived as `big (1).bin`.

Three changes:

- `PendingReceive::accept` guards the staged file and the unpacked folder
  with `Drop` rather than an error branch. Cancellation is not an error
  return: the apps abort the UniFFI future, which drops the Rust one
  mid-write, so nothing after the `await` would run. The folder path's zip is
  still removed on every outcome.
- `ReceiveScreen` saves under the offer's own name, not the staged file's.
- Android empties the staging directory at app start, the only cover for a
  process the OS kills outright, where no `Drop` runs.

`cancelled_receive_leaves_no_partial_file` covers the regression: an
`#[ignore]`d network test that cancels the way the apps do, by dropping the
future, and fails without the guard. The fix reaches a phone only once the
native library is rebuilt, and has not been re-run on a device yet.

Only Android showed the rename, because only Android stages every transfer
into one shared directory and took the saved name from the staged path.
Desktop downloads were never affected either way: each one gets its own
`incoming/<id>` directory, removed in a `finally`. The leak itself was in the
engine, though, so it reached further than the symptom did - the pairing
handshake accepts into a shared directory on both platforms (the OS temp
directory on the desktop, `incomingDir` on Android), where a cancelled or
failed handshake left its partial `pg-pair-handshake.json` behind for good.
Harmless, since that path is used as returned and then deleted, but it is the
same fault and the same guard fixes it. (Since 1.5.0 the handshake is never a
file.) The Symbian client has its own C
implementation and never ran this code.

## ~~Using the reference CLI against the PortalGems server~~ - done

`wormhole receive <code>` fails against a code issued by a PortalGems client
with `ServerError: crowded`, or with a nameplate that does not exist. The
reason is mundane - the reference client defaults to the **public** relay:

```
rendezvous: ws://relay.magic-wormhole.io:4000/v1
```

so it looks for the code on a different server entirely, where that
nameplate belongs to somebody else. Nothing is broken; the flags are simply
required:

```sh
wormhole --relay-url ws://<server>:4000/v1 \
         --transit-helper tcp:<server>:4001 receive <code>
```

`scripts/pg-wormhole.sh` supplies them. Usage is exactly the CLI's:

```sh
scripts/pg-wormhole.sh send ./file
scripts/pg-wormhole.sh send ./folder
scripts/pg-wormhole.sh receive 7-crossover-clockwork
```

`PG_RENDEZVOUS_URL` and `PG_TRANSIT_URL` override the server, using the same
names `native/wormhole-core`'s examples use. It also translates the transit
relay from the URL form the apps carry (`tcp://host:port`) to the form the
CLI wants (`tcp:host:port`), so a value can be copied out of the app's
settings unedited.

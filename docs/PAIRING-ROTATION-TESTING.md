# Pairing rotation - manual tests

Tests for secret rotation (`docs/PAIRING-ROTATION-DESIGN.md`) that need a
person, real devices, or both. Automated coverage is the model and the
named cases in `packages/core` (vitest), the engine's tests through the
in-process mailbox (`cargo test`), the C client's `tests/test_rotate.c`
(`make test` and `make test-arm` in `native/wormhole-mini`), and Node
harnesses, not committed, that ran the desktop's and Android's pairing glue
over the real addon against each other and against the C client (steps 4b,
4c and 5a in the design document).

## Done

- **Desktop to desktop, on the dev mailbox (2026-12-25).** Two instances
  with their own profiles, driven through the real UI by the smoke harness:
  pairing over a code, a file one way, a message the other. Both rotated
  after each exchange and stayed in step; the file arrived intact; each
  receive joined only the one listed code.

- **The C client against the desktop, on the dev mailbox (2026-12-25).**
  `wh-mini` (native/wormhole-mini) against the desktop's pairing glue over
  the real addon, natively and as a 32-bit ARM build under qemu: pairing
  with either side showing, files and messages both ways, each side
  stopping after the handshake, a restored C folder, a forged out-of-step
  pairing. Both sides held the same secrets after every step.

- **On real devices (2026-12-29).** Android with 1.4.10, on the phone where
  receiving had crashed and sending had failed, and PortalGems Mini 0.13.5
  on the E72: the maintainer reports both working. This was a general pass,
  not the lists below, so the items there stay open until each is seen.

## To do

### Setup: two desktops on one machine, no network

1. Start the dev mailbox and leave it running:

       cd native/wormhole-core && cargo run --example dev_mailbox 127.0.0.1:4300

2. Build the desktop app once: `cd packages/app-desktop && npm run build`.
3. Run each instance with its own profile. Keep received files out of your
   real Downloads with a scratch `XDG_CONFIG_HOME` holding a
   `user-dirs.dirs` whose `XDG_DOWNLOAD_DIR` points at a scratch folder.
   For example, one run of instance A:

       unset ELECTRON_RUN_AS_NODE
       XDG_CONFIG_HOME=/path/xdg PG_SMOKE_PROFILE=/path/profA \
         PG_SMOKE_RENDEZVOUS=ws://127.0.0.1:4300/v1 \
         PG_SMOKE_PAIRED_RECEIVE=1 npx electron . --no-sandbox

   Without any `PG_SMOKE_*` variable the app opens normally with the
   developer profile; set the custom server in Settings to
   `ws://127.0.0.1:4300/v1` to use the dev mailbox by hand.
4. `PG_SMOKE_DUMP_PAIRCODE=1` prints `PAIR-SLOTS:<name>:<base>,<candidate>,<old>`
   (fingerprints, never secrets). After an exchange completes, both
   profiles must print the same line.

Pair first with `PG_SMOKE_PAIR_HOST=1` on A (prints `PAIR-CODE:`) and
`PG_SMOKE_PAIR_JOIN=<code>` on B. `PG_SMOKE_DEVICE_NAME=<name>` before that
gives each a name to tell them apart.

### Desktop, by hand

- [ ] **A send nobody picks up.** Send to the paired device with nothing
  receiving. After 45 seconds: "doesn't seem to have PortalGems open". Do
  it three times in a row: the third adds the hint to pair again. Then a
  send that is received must still work, and the next miss shows no hint
  (meeting resets the count). The same for a receive that finds nothing.
- [ ] **Decline a file.** On the receiver, Decline. The sender reports the
  decline. Both now hold a candidate (`PAIR-SLOTS` shows the middle
  fingerprint on both). The next transfer, in either direction, works and
  both print the same line again with no candidate.
- [ ] **Leave the question open.** On the receiver, go back while "Do you
  want to receive this file?" is shown. The sender hears the decline at
  once, and a new transfer with that device works straight away.
- [ ] **A folder and a selection of several files** to a paired device, and
  back. Both rotate.
- [ ] **Cancel** on both sides: while waiting, and mid-transfer. Nothing
  breaks; the next transfer works.
- [ ] **Pair by QR/paste** (Show a QR code, Copy pairing code, paste on the
  other): pairs and rotates like pairing over a code.
- [ ] **On the PortalGems server and the public one** instead of the dev
  mailbox: pairing, a file, a message.

### Android

Step 4c is released and works on a phone (see Done). Still to be seen
there, one by one:

- [ ] **First, a build:** `yarn android` or the release build; the app
  opens, the paired-device list shows, an existing pairing (made before
  this version) still sends and receives, and starts rotating.
- [ ] **A folder and several files** to and from Android over a pairing
  (sent as a zip on the connection - the one Android path the Node check
  could not cover).

- [ ] Pair Android and desktop by QR code, in both directions (each side
  showing). Then a file and a message each way.
- [ ] Android to Android, if two devices are at hand.
- [ ] Decline, cancel, and a send nobody picks up, as on the desktop.
- [ ] Kill the app during a transfer (swipe it away), reopen, transfer
  again: it still meets.

- [ ] **The new texts read well** in all six languages: the pair-again
  hint, the out-of-step error, the guide's troubleshooting entry and How it
  works > How pairing works.

### Symbian (the E72)

- [ ] **Pair with the desktop and with Android**, the phone showing the
  code and the phone entering it. Each pairing rotates at once: the
  desktop's `PAIR-SLOTS` shows a base that is not the invitation's, and
  `pairs.txt` (`C:\private\e1000001\`, readable over a PC Suite backup or
  a file manager with the capability) shows the same new base.
- [ ] **A file, a folder and a message each way** with each. Both sides
  move to the same new base after each; the device moves to the top of
  the phone's paired menus.
- [ ] **A pairing made by the previous release**, before updating the
  phone: it still works, and starts rotating at the first transfer.
- [ ] **Three sends in a row with the other device closed**: the third
  failure shows the pair-again dialog, with the device's name.
- [ ] **Out of step**: restore `pairs.txt` from before the last transfer
  (or pair again on one side only); a send from the phone shows the
  out-of-step dialog.
- [ ] **Rename a device while a transfer to it runs**: the rename is kept,
  and so is the transfer's rotation.
- [ ] **Pull the battery during a transfer**, restart, transfer again: it
  still meets.
- [ ] **Help** reads well: PAIR and IF IT FAILS.

### Older devices (rotation must not break them)

- [ ] **An installed 1.4.7** on one side, if one is at hand: the same.
  Its pairings were made before rotation; a pairing made by the new
  version with it must keep working without rotating.

### Upgrading

- [ ] A pairing made with 1.4.7 on both devices, then both updated: the
  first transfer afterwards starts rotating it (`PAIR-SLOTS` changes on
  both and matches).

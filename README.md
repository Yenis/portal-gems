<p align="center">
  <img src="assets/banner.png" alt="PortalGems gem portals" width="800">
</p>

# PortalGems

**Secure device-to-device file transfer, powered by the [magic-wormhole](https://magic-wormhole.readthedocs.io/) protocol.**

PortalGems sends files - or whole folders - from one device to another with
nothing but a short, one-time code - no accounts, no cloud storage, no
middleman that ever sees your data. It runs on **Android**, on **Ubuntu Touch**
and on the **desktop** (Linux, Windows, and macOS, built with Electron), and it
interoperates with **any** magic-wormhole client, including the original
`wormhole` CLI on a server or laptop.

It also runs on **Symbian** - a Nokia E72 from 2010 sends and receives files
and folders to and from a modern phone and laptop, and chats with them. As far as any public record
shows, this is the first magic-wormhole client for the platform. See
[PortalGems on Symbian](#portalgems-on-symbian) and
[A first for the platform](#a-first-for-the-platform).

---

## Table of contents

- [Download](#download)
- [Why PortalGems?](#why-portalgems)
- [Features](#features)
- [How it works](#how-it-works)
- [Several files, one transfer](#several-files-one-transfer)
- [Security model](#security-model)
- [Device pairing (no backend)](#device-pairing-no-backend)
- [Chat between paired devices](#chat-between-paired-devices)
- [PortalGems on Ubuntu Touch](#portalgems-on-ubuntu-touch)
- [PortalGems on Symbian](#portalgems-on-symbian)
- [Architecture](#architecture)
- [Building from source](#building-from-source)
- [Development](#development)
- [A first for the platform](#a-first-for-the-platform)
- [License](#license)
- [Acknowledgments](#acknowledgments)
- [Self-hosting a server](#self-hosting-a-server)

---

## Download

Grab the latest build for your platform from the
**[releases page](https://github.com/Yenis/portal-gems/releases/latest)**:

| Platform | File | Notes |
|---|---|---|
| Android | `PortalGems-<version>-android.apk` | Sideload; enable "install from unknown sources" |
| Ubuntu Touch | `PortalGems-<version>-ubuntu-touch-arm64.click` | For 64-bit ARM phones on Ubuntu Touch 24.04-1.x. See [PortalGems on Ubuntu Touch](#portalgems-on-ubuntu-touch) |
| Linux (portable) | `PortalGems-<version>-linux-x86_64.AppImage` | `chmod +x` then run; no install needed |
| Debian/Ubuntu | `PortalGems-<version>-linux-amd64.deb` | `sudo apt install ./PortalGems-*.deb` |
| Fedora/RHEL | `PortalGems-<version>-linux-x86_64.rpm` | `sudo dnf install ./PortalGems-*.rpm` |
| Windows | `PortalGems-<version>-windows-x64.exe` | Portable; just run it, no installer |
| macOS (Apple Silicon) | `PortalGems-<version>-macos-arm64.dmg` | Unsigned; right-click → Open on first launch |
| Symbian (S60 3rd ed. FP2) | `PortalGems-Mini-<version>-symbian.sis` | Self-signed; needs a cleartext server. See [PortalGems on Symbian](#portalgems-on-symbian) |

Building from source instead? See [Building from source](#building-from-source).

### Verifying your download

Every binary ships with a matching `.sha256` file so you can confirm it
downloaded intact and untampered. After downloading both the binary and its
`.sha256`, run:

```bash
# Linux / macOS
sha256sum -c PortalGems-1.0.0-linux-x86_64.AppImage.sha256

# Windows (PowerShell) - compare the two hashes match
Get-FileHash PortalGems-1.0.0-windows-x64.exe -Algorithm SHA256
Get-Content PortalGems-1.0.0-windows-x64.exe.sha256
```

A matching hash means the file is byte-for-byte what was published.

## Why PortalGems?

Sending files directly from device to device can be needlessly complex - unless
you hand them over to yet another cloud service. Email attachments have size
limits, chat apps recompress your photos, cloud drives want accounts and sync
everything - and some ecosystems deliberately make moving files between your
laptop and your phone awkward unless both carry the right logo.

PortalGems takes a different approach, inherited from magic-wormhole:

- **One short code** (like `7-crossover-clockwork`) spoken, typed, or scanned
  once - that's the entire setup.
- **End-to-end encrypted, always.** The code bootstraps a strong shared key via
  a PAKE (password-authenticated key exchange). Nobody in the middle can read
  your file.
- **Direct when possible.** Two devices on the same Wi-Fi transfer directly,
  peer-to-peer, at LAN speed. A public relay is used only as a fallback - and
  it only ever sees ciphertext.
- **No accounts, no backend of ours, no stored data.** Everything lives on your
  devices.
- **Interoperable.** PortalGems speaks the standard magic-wormhole protocol, so
  you can send from your VPS with `wormhole send` and receive on your phone, or
  from your phone to a friend's laptop running any compatible client.
  Other clients meet on the public magic-wormhole server, so pick **Public
  server** in Settings first; the in-app User guide walks through it.

## Features

| | |
|---|---|
| Send & receive files | Between any two magic-wormhole clients, any direction |
| Send whole folders | Pick a folder and it arrives as a folder - subfolders and all, and on Linux and macOS a program in it can still be run - using the standard wormhole directory transfer (CLI-compatible). Symbolic links cannot travel; the desktop app tells you how many it left out |
| Send several files at once | Select as many as you like and they go as one transfer: the receiver accepts once, and every file lands directly in their receive folder - not in a folder of its own. See [Several files, one transfer](#several-files-one-transfer) |
| Send a text message | Type a message instead of picking a file; it travels inside the handshake, so no relay and no direct connection is ever involved |
| Chat | Two paired devices write to each other while both have the chat open. Every message under a key of its own, nothing saved anywhere, no account. Off until you switch it on. See [Chat between paired devices](#chat-between-paired-devices) |
| Receive confirmation | See the file name and size - or the folder name, file count, and total size - and accept or decline before a byte flows |
| Your download folder | Pick where received files land (defaults to Downloads); same-name files and folders warn you first - overwrite or keep both |
| Direct LAN transfers | Same Wi-Fi → peer-to-peer at full speed, no relay |
| CLI interop | Works with `wormhole` on servers, laptops, anything |
| Device pairing | Scan a QR once; from then on, transfers need only a confirmation tap |
| Drag and drop | On the desktop, drop files and folders on a paired device to send them there - any number, in one transfer |
| Share-sheet integration | Select one photo or fifty in any Android or Ubuntu Touch app, "Share → PortalGems", then pick a paired device or a one-time code |
| Notifications | On Android and the desktop: told when a transfer finishes or fails while the app is in the background, when a chat message arrives on an Android phone - and when a large folder has been packed and the other device should tap Receive. Nothing in the notification opens a file, a message's text is never shown in it, and you can switch them off in Settings |
| Built-in user guide | Every feature on one page, in the app, in your language |
| 6 languages | English, Deutsch, Bosanski, Русский, Français, Español |
| 5 gem themes | Diamond, Sapphire, Emerald, Ruby, Amethyst - each in light & dark |
| No accounts | No backend of ours, no cloud, everything stored locally |
| Built-in explainer | The full "how it works & why it's safe" story, in-app |
| Runs on Symbian | A separate client of about 90 KB for S60 3rd edition phones - files and folders in both directions, and chat |

## How it works

A transfer involves three parties: the two devices, plus a lightweight public
**mailbox server** used only for the initial handshake.

```
 Sender                        Mailbox server                      Receiver
   │  1. allocate mailbox,          │                                 │
   │     get code ────────────────► │                                 │
   │                                │ ◄──────────── 2. join with code │
   │  3. PAKE handshake (SPAKE2) - both sides derive the same         │
   │     strong session key from the short code ───────────────────► │
   │                                                                  │
   │  4. exchange connection hints (encrypted) ─────────────────────► │
   │                                                                  │
   │  5. TRANSFER: direct TCP if reachable (same Wi-Fi/LAN),          │
   │     otherwise via a transit relay - encrypted either way         │
   ▼                                                                  ▼
```

1. The **sender** connects to the mailbox server and gets (or supplies) a code
   like `7-crossover-clockwork`. The number is a "nameplate" (a rendezvous
   slot); the words are a one-time password.
2. The **receiver** enters the same code and joins the same mailbox.
3. Both sides run **SPAKE2**, a password-authenticated key exchange: from the
   short code, they derive an identical, strong 256-bit session key. A wrong
   code - or an attacker guessing - causes the handshake to fail *safely*, and
   the code is burned.
4. Using that key, the devices exchange **encrypted connection hints** (their
   IP addresses on local networks, etc.).
5. The file flows over the best available path: a **direct TCP connection**
   (same Wi-Fi → phone-to-phone at LAN speed) or, if the devices can't reach
   each other, through a public **transit relay** that blindly forwards
   encrypted bytes.

> **PortalGems is not an offline / LAN-only tool.** Even when the file itself
> travels directly over your local network (step 5), the two devices must first
> meet at the **mailbox server over the internet** to run the handshake (steps
> 1-3). That handshake *is* the security model - without a server to broker it,
> two devices have no way to find each other or agree on a key. So a connection
> to a mailbox server is **always required**; a direct LAN path only makes the
> transfer faster, it never removes the mailbox. (If you don't want to depend on
> the public server, run your own - see [Self-hosting a server](#self-hosting-a-server).)

The in-app **"How it works"** page explains all of this, in all six supported
languages.

## Several files, one transfer

Most of what people send is not one file. It is the dozen photos from this
afternoon, or three documents for a meeting. PortalGems sends a selection
like that as a single transfer:

- **Select them however is natural.** Tick several files in the app's
  picker; select photos in your gallery and share them to PortalGems; or, on
  the desktop, drop any mix of files and folders onto a paired device.
- **The receiver is asked once.** They see what is coming - "12 files - 48
  MB", or "7 files and 2 folders - 40 MB" - and accept or decline the lot.
- **The files arrive as files.** Each one lands directly in the receive
  folder, next to everything else. Send five photos and then five more, and
  there are ten photos in the folder - not two folders to dig through.
- **Nothing is ever overwritten.** If a name is already taken, the new file
  is kept beside it as `name (1).jpg`. Two photos of the same name in one
  selection are kept apart the same way.
- **It works with a one-time code and with a paired device alike.**

Two things are worth knowing:

- **A transfer is all or nothing.** The files travel together, so if a
  transfer is cancelled or fails, none of them are saved - you never end up
  with an unknown half of a selection. Nothing touches the receive folder
  until everything has arrived.
- **Both devices need a PortalGems that knows how to do this.** Sent to an
  older PortalGems, or to any other magic-wormhole client, the same files
  arrive inside one folder named for what it holds and when - for example
  `12 files - 2026-10-11 14.32` - instead of loose. Nothing is lost; it is
  one folder to open.

That second point is also how it stays compatible. The wormhole protocol
carries one file, one folder or one message per code, and has no way to say
"here are twelve files". So a selection travels as a standard folder
transfer - the same one `wormhole send <folder>` uses - with a small note
attached that says "these are loose files". PortalGems reads the note and
unpacks them where they belong; every other client ignores it and sees an
ordinary folder. Selecting a single file still sends a single file, exactly
as before.

On Symbian, PortalGems Mini receives several files this way; it sends one
file or one folder at a time.

## Security model

- **Confidentiality:** every byte of the file (and of the metadata) is
  encrypted end-to-end with keys derived from the SPAKE2 handshake. The mailbox
  server and the transit relay see only ciphertext and cannot decrypt anything.
- **Active attackers:** the code is single-use. An attacker who tries to
  intercept must guess the code *on the first try*; a failed guess is
  immediately visible to both users and invalidates the transfer.
- **Paired devices** use 256 bits of stored entropy instead of a two-word code,
  making online guessing effectively impossible.
- **No metadata trail:** no accounts, no server-side history, no telemetry.
  Pairing secrets are stored in the Android Keystore / OS keychain; Ubuntu
  Touch offers apps no such store, so there they are in a file that only you
  and apps with full access to the phone can read.
- **Pairing secrets move on.** Completing a pairing, and every transfer after
  it, replaces the shared secret with a new one that both devices derive from
  that exchange's encrypted session; the old one is kept only until the other
  device has caught up. So a photo of the pairing QR code is useless once
  pairing is done, and a copy of the secret taken later - from a backup, say -
  stops working after the next transfers. The flip side: a device whose app
  data is restored from a backup older than its last transfer is out of step
  with the other and must be paired again (the app suggests it after a few
  tries that find nothing).
- **Chat messages** pass through the mailbox server encrypted, each under a
  key from a handshake of its own, and never touch a transit connection. A
  message leaves your device only after the other device has proved that it
  holds the pairing secret. The server cannot read it; it can see that two
  addresses exchange messages, when, and roughly how long they are.
- **Text messages** ride inside the offer itself and never touch a transit
  connection, so the relay is not involved and no IP addresses are exchanged.
  The encryption is the same: it is an ordinary mailbox message, sealed with a
  key derived from the same handshake. The one difference is consent - a
  message is delivered by the act of offering it, so unlike a file there is
  nothing to accept or decline. Anyone you give a code to can put text in
  front of you.
- **What we don't defend against:** an attacker with full control of *your
  unlocked device*, and traffic analysis (an observer can see *that* you
  transferred something and roughly how large it was, but not *what*).

What leaves your device, who can see it and what is kept is set out in
[PRIVACY.md](PRIVACY.md). What PortalGems asks of you in return is in
[TERMS.md](TERMS.md), and how chat could be misused and what limits that in
[docs/CHAT-SAFETY.md](docs/CHAT-SAFETY.md). To report a security flaw, see
[SECURITY.md](SECURITY.md).

## Device pairing (no backend)

The wormhole protocol lets a sender *choose* the code instead of getting a
random one. PortalGems uses this to make repeat transfers between your own
devices effortless - with no server involved:

1. **Pair once,** whichever way suits the two devices. One shows a QR code and
   the other scans it - it waits up to ten minutes for that, so there is no
   rush; or one shows a one-time pairing code and you type it on
   the other, which is how two computers pair when there is no camera between
   them. Either way the same thing crosses - a device name and a random
   256-bit secret - and both devices store it locally (see the security model
   above). A
   typed code carries the secret through an encrypted wormhole rather than
   across the room on a screen, and it works once. Pairing asks nothing of
   your network beyond the meeting point both devices have already reached -
   they never have to connect to each other directly - so it works the first
   time, even between a laptop and a phone that have never met.
2. **Name things how you like.** Each device has a name it gives out when
   pairing - the computer's hostname, the phone's own name - and you can
   change it in Settings. You can also rename any device you have paired
   with, which is a label kept on your device alone: renaming a phone to
   "Kitchen tablet" changes nothing on the phone itself. The moment a
   pairing succeeds you are offered exactly that rename, along with a first
   transfer to try the pairing out. Pair a device you were already paired
   with, and PortalGems asks whether it is the same one, so the old pairing
   does not linger in the list.
3. **Transfer forever after:** when you tap *Send* / *Receive* on a paired
   device, both sides independently derive the same one-time wormhole code from
   the shared secret and the current time window - and connect automatically.
   You just confirm the incoming file. Each completed transfer then moves both
   devices on to a new secret (see the security model above). A paired device takes anything a
   one-time code does: a file, a whole folder, or a text message.
4. **Both apps must be open.** There is no background service and no push
   server. If the other device isn't listening, the transfer times out with a
   clear message.

**Keep all your devices up to date.** Paired devices find each other from
version 1.5.0 on (PortalGems Mini: 0.15.0), and a device on an older version
does not find them until it is updated. You do not have to pair anything
again: once both are updated, the pairing works as before. One-time codes work
between all versions.

Paired devices can be removed at any time. Losing a phone? Remove it on the
other device and the stored secret becomes useless.

## Chat between paired devices

Two walkie-talkies, not a phone line. On Android, Ubuntu Touch, the desktop and a
[Nokia](#portalgems-on-symbian), two paired devices can write to each other -
and that is all there is to it:

- **It works while both of you have the chat open.** There is no inbox on a
  server holding messages for later. A message waits two minutes for the other
  device; if it does not turn up, the app says so and offers to try again.
- **An open chat stays open.** Turn off the phone's screen or switch to another
  app: messages still arrive, until an hour has passed without one. On Android
  a notification shows that the chat is open and closes it with one tap. On
  Ubuntu Touch this needs "Keep running in the background" in Settings;
  without it the chat closes when you leave the app and opens again when you
  come back.
- **Nothing is saved.** A conversation lives in the app's memory and is gone
  when the app closes. "Forget this conversation" clears it sooner. On
  Android, screenshots and the recent-apps preview are blocked in the chat.
- **Every message has a key of its own.** For each one the two devices meet at
  a new place on the connection server, which both work out from their
  pairing, agree on a fresh key, and throw it away afterwards.
- **Only your paired devices.** No accounts, no contact lists, no search:
  nobody can write to you whom you have not paired with. Removing the pairing
  ends it.

It is made for the devices you already transfer between, not to replace your
messenger: text only, up to 400 characters a message, and the first message
can take half a minute to arrive.

Chat is off until you switch it on in Settings, which tells you what to know
first. It runs on the PortalGems server or [your own](#self-hosting-a-server).
On the public magic-wormhole server it is deliberately not available:
volunteers run that one for file transfers, and a chat asks a server far more
often than a transfer does. The in-app page "How chat works" has the whole
story, in all six languages.

## PortalGems on Ubuntu Touch

A native app for phones running **Ubuntu Touch 24.04-1.x** on 64-bit ARM. It
does what the Android app does - transfers with a code or between paired
devices, chat, the same themes and the same six languages - with the same
engine, and it meets every other PortalGems and the `wormhole` CLI as an equal.

- **Files and folders in one place.** Its own file browser lets you tick files
  and whole folders, in as many places as you like, and send them as one
  transfer. What you receive lands in Downloads, or in any folder you choose.
- **Share from other apps**, or open a file with PortalGems: photos from the
  Gallery, a download from the browser. A link or a text goes as a message.
- **Keep running in the background** is a switch in Settings, off at first.
  Ubuntu Touch pauses an app as soon as you leave it: a transfer then waits for
  you and goes on when you come back. Switched on, transfers and an open chat
  go on while you use other apps or lock the screen.

Two things differ from Android: there are no notifications, and it cannot scan
a QR code. It *shows* one for an Android phone to scan, and pairs with
everything else by a one-time code.

**It runs unconfined.** Ubuntu Touch normally locks an app into a folder of its
own, where it could neither read the folder you want to send nor save to
Downloads. So PortalGems has access to all of your files, as a desktop program
does. It reads what you choose to send, and writes where you told it to save.

**To install it,** download the `.click` file with the phone's browser and open
it with the OpenStore app. It warns that installing apps from outside the
OpenStore can be risky, and installs it once you confirm. Or, in the phone's
Terminal app:

```bash
gdbus call --system --dest com.lomiri.click --object-path /com/lomiri/click \
  --method com.lomiri.click.Install ~/Downloads/PortalGems-<version>-ubuntu-touch-arm64.click
```

## PortalGems on Symbian

PortalGems runs on **Symbian OS 9.3 / S60 3rd edition, Feature Pack 2** -
the Nokia E72, E52, E55, E5, N86, X5 and their contemporaries. It sends and
receives files and whole folders, in both directions, to and from PortalGems
on Android and the desktop, and to and from the `wormhole` CLI. Same
protocol, same codes, no bridge or gateway in between.

Developed and tested on an E72. Other FP2 devices should work and have not
been tried; earlier feature packs are not targeted by the package.

It is a **separate implementation**, not a port. Nothing in the Rust engine
can run on a 2010 ARMv5 phone with no modern toolchain, so the protocol was
rewritten from the specification in about 8,000 lines of **C89** that assume
no standard library, allocate no memory after startup, and keep every buffer
static. `native/wormhole-mini` is the client; `packages/app-symbian` is the
Avkon UI around it. The installable package is about **90 KB**.

**What it does**

- Send and receive single files, to and from the memory card
- Send and receive folders, using the standard wormhole directory transfer -
  a folder sent from the phone arrives as a folder in the desktop app and
  under `wormhole receive` alike
- Send and receive text messages, typed on the phone's keyboard
- Enter a code on the keyboard, or generate one for the other side
- Pair with another device over a one-time code, then send it a file, a
  folder or a message - or receive from it - with no code at all
- [Chat](#chat-between-paired-devices) with a paired device, on Android, the
  desktop or another Nokia. The red key leaves the chat open behind other
  applications, and the phone says when a message arrives
- Receive several files sent at once from the other apps: each lands in
  `E:\PortalGems` under its own name, and a name already taken is kept
  beside the existing file, never replaced
- Rename and remove paired devices; the one used last is listed first
- Options > Help lists everything the menus can do
- Direct LAN connections, off by default and switchable in Settings

**What it does not do**

- No QR pairing (there is no camera API worth the name here, so it pairs
  over a typed code instead), no themes, no translations
- **It needs a cleartext server.** Symbian's TLS is TLS 1.0 with a 2009 root
  store and cannot reach a modern `wss://` mailbox, so the phone talks to a
  cleartext `ws://` listener instead. Options > Settings > Server offers the
  same three choices as the other apps, at addresses this phone can reach:
  the PortalGems server, the public magic-wormhole server (which still
  answers plain WebSocket on port 4000, though nothing promises it always
  will), or your own - see [Self-hosting a server](#self-hosting-a-server),
  one extra port.

  Cleartext costs less than it sounds: the mailbox only ever carries PAKE
  messages and ciphertext, so an observer on that port learns which code slot
  was used and when, never the key and never the file. Cleartext is exactly
  the setting a PAKE is designed for. The transit relay was never encrypted
  on any platform - the file inside it is.

**Installing**

The `.sis` is **self-signed**, so the phone will warn that the supplier
cannot be verified and, on some firmware, that the application is not
compatible - both are expected; continue past them. It requests only
user-grantable capabilities (`NetworkServices`, `ReadUserData`,
`WriteUserData`). Copy the file to the phone and open it from the file
manager, then set your server under **Options > Settings**.

The build story - the toolchain on a modern Linux host, the protocol work,
and a long list of things that were only findable on real hardware - is in
[docs/SYMBIAN.md](docs/SYMBIAN.md).

## Architecture

One protocol engine, written in Rust on top of
[magic-wormhole.rs](https://github.com/magic-wormhole/magic-wormhole.rs)
(vendored with a small patch that adds the protocol's standard folder
transfer, `native/magic-wormhole/PORTALGEMS-PATCH.md`), shared by every
platform through thin bindings:

```
                ┌─────────────────────────────────────────────┐
                │             packages/core (TS)              │
                │ themes · 6 languages · pairing · error text │
                └──────────┬───────────────────────┬──────────┘
                           │                       │
             packages/app-mobile          packages/app-desktop
             (React Native, Android)   (Electron: Linux/Windows/macOS)
                           │                       │
             packages/wormhole-rn         native/wormhole-node
             (uniffi → JSI bindings)      (napi-rs addon)
                           └───────────┬───────────┘
                                       │
                        native/wormhole-core (Rust)
                    app-shaped API over magic-wormhole.rs
```

Ubuntu Touch hangs on the same two ends: `packages/app-ubuntu-touch` is a
C++/QML app that runs `packages/core` in Qt's own JavaScript engine and reaches
the Rust engine through a few C functions, `native/wormhole-ut`.

Symbian sits outside this tree entirely. `native/wormhole-mini` is a second,
independent implementation of the same protocol in freestanding C89, with
`packages/app-symbian` as its UI - see
[PortalGems on Symbian](#portalgems-on-symbian). It shares no code with the
Rust engine and is tested against it, which is the point: two implementations
written from the specification disagree loudly, and every disagreement so far
has been a real bug in one of them.

The full technical reference - engine API, binding layers, pairing protocol
spec, build system, testing, and a hard-won list of gotchas - lives in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Building from source

### Prerequisites

- [Rust](https://rustup.rs/) (stable)
- Node.js ≥ 20
- For Android: Android SDK + NDK, JDK 17
- Optionally the reference CLI for interop testing: `pipx install magic-wormhole`

### Android APK

```bash
cd packages/wormhole-rn && yarn install && yarn ubrn:android:release
cd ../app-mobile && npm install
cd android && ./gradlew assembleRelease
# → app/build/outputs/apk/release/app-release.apk
```

Release builds are signed with your own keystore via
`android/keystore.properties` (see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md));
without one they fall back to the debug key.

### Desktop

**Linux** packages build locally:

```bash
cd packages/app-desktop && npm install
npm run dist:linux      # → release/  (AppImage + .deb + .rpm)
```

The `.rpm` target needs the `rpm` tool (`sudo apt-get install rpm`).

**Windows (`.exe`) and macOS (`.dmg`)** are built in CI on native runners
(see [`.github/workflows/release.yml`](.github/workflows/release.yml)) - the
napi-rs engine addon can't be reliably cross-linked to Windows from a Linux
host, so each desktop OS is built on its own runner. To build them by hand you
need the matching operating system; pushing a version tag builds and publishes
all platforms automatically.

### Ubuntu Touch (`.click`)

Needs [Clickable](https://clickable-ut.dev/) 8.9 or newer and Docker; Rust comes with
Clickable's image.

```bash
(cd packages/core && npm install)
cd packages/app-ubuntu-touch && npm install && node js/build.mjs
clickable build --arch arm64 --accept-review-errors
# → build/aarch64-linux-gnu/app/portal-gems.yenis_<version>_arm64.click
```

The review error that is accepted is the one about the app being unconfined.

### Symbian (`.sis`)

Needs the GnuPoc cross-toolchain and the S60 3rd edition FP2 SDK; setup for a
modern Linux host, including the patches that make a 2008 SDK work with a
current Perl, is in
[packages/app-symbian/toolchain/README.md](packages/app-symbian/toolchain/README.md).

```bash
export EPOCROOT=$HOME/symbian-sdk/s60_32/
export PATH=$HOME/symbian-sdk/gnupoc:$PATH
cd packages/app-symbian/group && bldmake bldfiles && abld build gcce urel
cd ../../.. && scripts/symbian-sign.sh
# → packages/app-symbian/sis/whmini-signed.sis
```

The C client builds and tests on the host on its own, with no SDK at all:

```bash
cd native/wormhole-mini
make test        # 345 checks against known-answer vectors
make test-arm    # the same suite cross-compiled and run under qemu-arm
make cli         # build/wh-mini, for interop testing against any client
```

### Tests

```bash
cd packages/core && npm test                      # protocol + i18n suites
cd native/wormhole-core && cargo test             # engine unit tests
cargo test -- --ignored                           # + network round-trip
```

## Development

Start with [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) - it contains the
system map, feature recipes (how to add a string, a setting, a screen, or an
engine capability), and the build gotchas. Historical design notes live in
[PLAN.md](PLAN.md) and `docs/phase*.md`.

## A first for the platform

No magic-wormhole client for Symbian appears to have existed before this one.
The protocol's own [ecosystem
list](https://magic-wormhole.readthedocs.io/en/latest/ecosystem.html) records
implementations in Python, Rust, Go, Haskell and Dart, and clients for desktop,
web, Android and iOS - nothing for Symbian, and no implementation in C at all.
The chronology is most of the explanation: magic-wormhole was first published
around 2015, and Nokia had wound down Symbian by 2012-2013. The two never
overlapped, so nobody had reason to write one.

That claim is bounded by what can be found. Symbian had a large hobbyist scene,
much of it never indexed and much of it not in English, and a client that was
written but never published would leave no trace. What can be stated precisely
is that no public implementation is known, and that this repository is the first
to publish one.

The audience deserves equal candor: Symbian is a dead platform, and this client
realistically has one user. I still carry an E72 - for music and podcasts, for
notes, and as a phone - and getting an MP3 onto it used to mean finding a USB
cable. Now it takes a code. That is why this exists, and it does the job well
enough that I use it.

The engineering is the part that outlives the platform. The transfer core is
portable C89 that assumes no standard library, allocates nothing after startup,
and makes no platform calls at all; every device-specific line sits behind one
small interface. It was written and proved against the real engine on a laptop,
cross-checked on 32-bit ARM under emulation, and only then met the phone. The
full account, including the failures that only appeared on real hardware, is in
[docs/SYMBIAN.md](docs/SYMBIAN.md).

## License

PortalGems is free software, licensed under the
**[GNU General Public License v3.0 or later](LICENSE)**. Every app says so
on its About screen (Options > Help on Symbian), names the components it is
built on, and points here; their license texts are in
[THIRD-PARTY-LICENSES.txt](THIRD-PARTY-LICENSES.txt).
It builds on [magic-wormhole.rs](https://github.com/magic-wormhole/magic-wormhole.rs)
(EUPL-1.2, combined and distributed under GPLv3 via the EUPL's compatibility
clause).

## Acknowledgments

- [Brian Warner](https://github.com/warner) and the
  [magic-wormhole](https://github.com/magic-wormhole/magic-wormhole) project -
  the protocol, the reference implementation, and the public mailbox/relay
  infrastructure.
- The [magic-wormhole.rs](https://github.com/magic-wormhole/magic-wormhole.rs)
  maintainers - the Rust implementation at the heart of PortalGems.
- Please be kind to the public community servers: for heavy use, consider
  self-hosting them.

## Self-hosting a server

PortalGems meets two devices at a **rendezvous** (mailbox) server to exchange
the short code, then moves the file directly or through a **transit relay** when
a direct connection is not possible. By default the app uses the **PortalGems
server**; in **Settings -> Connection server** you can switch to the public
community server or your own self-hosted one.

Running your own means you never depend on anyone else's uptime, and (since the
file is end-to-end encrypted) the server only ever sees ciphertext. You need a
small always-on machine - a cheap VPS is plenty. The steps below are the short
version; see **[docs/VPS-SETUP.md](docs/VPS-SETUP.md)** for the full runbook
(systemd services, TLS via Caddy, firewall, verification).

### 1. Install the servers

Both are maintained by the magic-wormhole project and run on Python 3:

```bash
python3 -m venv ~/wormhole && source ~/wormhole/bin/activate
pip install magic-wormhole-mailbox-server magic-wormhole-transit-relay
```

### 2. Run them

```bash
# Rendezvous / mailbox server - clients connect at ws(s)://host:4000/v1
twist wormhole-mailbox --port tcp:4000

# Transit relay - clients connect at tcp://host:4001
twist transitrelay --port tcp:4001
```

For a real deployment, run each under a process manager so it restarts on
reboot. A minimal systemd unit for the mailbox:

```ini
# /etc/systemd/system/wormhole-mailbox.service
[Unit]
Description=Magic Wormhole mailbox server
After=network.target

[Service]
User=you
WorkingDirectory=/home/you
# --log-level=error: without it every request is logged with its address.
# --channel-db=:memory: and MemorySwapMax=0: nothing is written to the disk.
ExecStart=/home/you/wormhole/bin/twist --log-level=error wormhole-mailbox --port tcp:4000 --channel-db=:memory:
MemorySwapMax=0
Restart=always

[Install]
WantedBy=multi-user.target
```

(Duplicate it for `--log-level=error transitrelay --port tcp:4001`, without the
two memory settings, then
`sudo systemctl enable --now wormhole-mailbox wormhole-transitrelay`.)

### 3. Use TLS (recommended)

Mobile networks and browsers prefer secure WebSockets. Put a reverse proxy in
front of the mailbox so clients can reach it at `wss://relay.example.com/v1`.
With [Caddy](https://caddyserver.com) it is one line (automatic HTTPS):

```
relay.example.com {
    reverse_proxy 127.0.0.1:4000
}
```

The transit relay is a raw TCP protocol - expose port 4001 directly (open it in
your firewall); it does not need TLS because the payload is already encrypted.

**If you want to use the Symbian client**, also expose the mailbox's own
cleartext port 4000 (open it in your firewall, and in your provider's firewall
if you have one). Symbian cannot negotiate modern TLS, so it connects at
`ws://your-host:4000/v1`; the proxied `wss://` endpoint stays available for
everything else, and both reach the same mailbox and the same channels. See
[docs/VPS-SETUP.md](docs/VPS-SETUP.md) for the full setup.

### 4. Point the app at it

In **Settings -> Connection server**, choose **Custom** and enter:

- **Rendezvous URL:** `wss://relay.example.com/v1` (or `ws://your-host:4000/v1`
  without a proxy)
- **Transit relay URL:** `tcp://your-host:4001`

Leave a field blank to keep the public default for just that server. Every
device you want to connect must use the **same** rendezvous server. Because
PortalGems keeps the standard magic-wormhole app id, the reference `wormhole`
CLI pointed at your server (`wormhole --relay-url ... --transit-helper ...`)
interoperates too.

### Common pitfalls (learned the hard way)

- **The mailbox crash-loops on startup.** Without `--channel-db=:memory:` it
  writes `relay.sqlite` in its working directory and needs a writable one. Use
  the unit above, then `systemctl reset-failed wormhole-mailbox` and
  restart.
- **Phones can't connect over plain `ws://`.** Android blocks cleartext traffic
  by default, so for mobile the mailbox effectively **must** be `wss://` (TLS) -
  do step 3 (Caddy). Desktop works fine with plain `ws://`. TLS is one line with
  Caddy and the cert is issued automatically, so just use it.
- **Transit port 4001 is unreachable even after `ufw allow`.** Your VPS
  provider almost certainly has its own cloud firewall / security group. Open
  **4001** (and 443) there too - non-standard ports are commonly blocked
  upstream even when the host firewall allows them.
- **You already run a web server on port 80.** Caddy can serve the mailbox on
  443 without touching 80: add a global `{ http_port 8080 }` block to the
  `Caddyfile` so Caddy never binds 80; the certificate still issues via the
  TLS-ALPN challenge on 443. Your existing site on 80 is untouched.
- **Always verify before trusting it.** Run a round-trip with the reference CLI
  pointed at your server (both `--relay-url wss://host/v1` and
  `--transit-helper tcp:host:4001`) - if that works, the app will too.

Full, corrected, copy-paste runbook with all of this baked in:
**[docs/VPS-SETUP.md](docs/VPS-SETUP.md)**.

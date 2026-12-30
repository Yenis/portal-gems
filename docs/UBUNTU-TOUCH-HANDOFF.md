# PortalGems for Ubuntu Touch - handoff

Written 2026-12-30. The decisions in section 6 were made with Yenis the same
day, and the order of work in section 7 agreed; where an older section
disagrees with section 6, section 6 counts.

Read as well: `docs/ARCHITECTURE.md` (the engine, `packages/core`, the pairing
rules), and `docs/DEVELOPING.md` in GemPlayer's repository
(`Yenis/ut-media-player`), which holds what two earlier Ubuntu Touch apps
taught about the platform.

Facts below are marked **[tried]** (run on 2026-12-30), **[device]** (seen on
the phone, for GemPlayer or since), **[source]** (read in the system's source
or policy files, not run) or **[assumed]**.

## 1. The goal

A fourth PortalGems client, a native Ubuntu Touch app with the features of the
Android one: files, folders and messages with a one-time code; paired devices;
chat. It has to work with every other client, and share their engine and rules
so that it stays that way.

The phone is the Pixel 3a GemPlayer was tested on: arm64, Ubuntu Touch
24.04-1.x **[device]**; on 1.7, the stable release, since 2026-12-30.

## 2. What can be reused

| Part | State |
|---|---|
| `native/wormhole-core`, the engine | Pure Rust with rustls and ring, no OpenSSL. Runs on x86-64 Linux and arm64 Android. Not yet built for arm64 Linux with glibc **[assumed]** to work |
| `packages/core`, pairing, rotation and chat | Runs in Qt 5.15's JavaScript engine, see section 3 **[tried]** |
| `packages/core/src/i18n/*.json`, `tokens.ts` | Plain data. `i18n/index.ts` is tied to React, so a small lookup of our own reads the JSON |
| `packages/core/src/errors.ts` | Takes the translation function as an argument; imports only a type |
| The screens | None. The Android app is the model for what they do, GemPlayer for how they look and are built |

Neither `native/wormhole-mini` nor the Electron app is the way: the first
exists because the Nokia cannot run the Rust engine, and the second is not
made for the phone.

## 3. The shared TypeScript in Qt's JavaScript engine

**[tried]** `pairing`, `rotation`, `pairedexchange`, `chatcodes`, `chats`,
`devicestore`, `files` and `servers` from `packages/core/src` were bundled with
esbuild (`--format=iife --target=es2016`) and loaded by `qmlscene` in the image
`clickable/amd64-ut24.04-2.x-amd64`, which has Qt 5.15.13. All of them load.
The frozen code vector, a chat code, an invitation with accents and an emoji,
and async functions gave what Node gives; 100 codes took 67 ms there. The
rotation, exchange and chat loops were only loaded, not run, and nothing ran on
the phone.

The engine lacks these, and the bundle has to bring them:

| Missing | Used by | What to do |
|---|---|---|
| `BigInt`, and so `setBigUint64` | One line of `@noble/hashes`, `_md.js` | Rewrite the line while bundling, below |
| `crypto.getRandomValues`, `globalThis` | `@noble/hashes`' `randomBytes`: **every pairing secret comes from it** | From the engine, which has the system's random source. **Never `Math.random`**, which the trial used |
| `setTimeout`, `clearTimeout` | `chats.ts` | From C++ (`QTimer`), or QML timers |
| `AbortController`, `AbortSignal` | `chats.ts`, and its engine calls | A small class; the trial's was ten lines |
| `TextEncoder`, `queueMicrotask` | Not needed by these files | |

QML's global object is frozen, so stand-ins cannot be assigned to it; esbuild
puts them in place of the names (`inject`).

**This is built now**: `packages/app-ubuntu-touch/js`. `node js/build.mjs`
makes the bundle, `--tests` a second one with core's own test files, which run
in Qt's engine under a small stand-in for vitest (`js/test/vitest.js`). Loading
the files, as above, had shown little. Running the tests found, and the bundle
or core now avoids **[device]**:

| In Qt 5.15.13 | What it broke | What is done |
|---|---|---|
| An arrow function that contains another can lose its `this` and get the object it is called on | Every message typed in a chat | The bundle has no arrow functions. The rule holds for QML files too: `var self = this` |
| The built-in prototypes are frozen, so `error.name = ...` or `list.push = ...` on an object of one's own throws | Leaving a chat, any cancel | `Object.defineProperty` |
| `flatMap`, `flat`, `at`, `Object.fromEntries`, `finally`, `matchAll`, `replaceAll`, `trimEnd`, `Intl` are missing, and `\p{L}` in patterns | Every paired receive (`codesToLookFor`) | Reworded in core |
| `Array.from(text)` gives an emoji in two halves; `[...text]` and `for of` do not | The length of a chat message, a device name cut short | Reworded in core |
| `sort` does not keep equal items in order | Nothing: core gives every item a place | Do the same in new code |
| No `URL` | Checking a server's address | A stand-in, read by `QUrl` |
| A method that declares a variable of its own name is refused | The i18next library, not used here | |

It is slow at hashing: 300 HMACs took 515 ms on the phone, and Qt's own
(`QMessageAuthenticationCode`) 8 ms for the same bytes. An open chat needs up
to 2,160 of them at once. `Host::hmacSha256` is there; the bundle should use it
in place of `@noble/hashes`.

## 4. The proposed shape

```
packages/app-ubuntu-touch
  qml/            screens and components (plain QtQuick, GemPlayer's style)
  qml/platform/   what exists only on Ubuntu Touch, each behind a Loader
  js/             the bundle of packages/core, built, not committed
  src/            C++: starts the app, and a QML plugin over the engine
native/wormhole-ut  Rust: a C interface over wormhole-core
```

- **The bridge.** The engine has bindings for React Native (uniffi) and Node
  (napi), neither of which C++ can use. `native/wormhole-node/src/lib.rs`,
  727 lines, is the model: each call takes a number, and events and the result
  are reported under it. The same calls behind a C interface, and a `QObject`
  that hands them to QML. Callbacks come from the engine's threads and have to
  be queued to Qt's.
- **The glue** between core and the engine is
  `packages/app-desktop/src/renderer/pairing.ts` and `chat.ts`; the port needs
  its own version of both.
- **Compiled code changes the package.** GemPlayer and GemTicker are QML only,
  one click for every phone. This one is built per architecture and for one
  framework. Images for arm64 exist for 24.04-1.x and 2.x
  (`clickable/amd64-ut24.04-1.x-arm64`); neither is downloaded here, and they
  are several GB. Only the 2.x amd64 image is.

## 5. What is known to be awkward

- **The app is frozen a few seconds after it leaves the foreground**
  **[device]**, or when the screen locks. The way to keep it running is the list `com.canonical.qtmir lifecycle-exempt-appids`; GemPlayer
  puts itself on it when the user allows it
  (`qml/platform/BackgroundRunning.qml`). A confined app cannot write that
  setting: its policy denies it the settings database **[source]**.
- **Confinement.** Confined, files go in and out only through Content Hub. It
  passes files and no folders, several at once, and saving one is a second
  step in the File Manager **[source]**. That is why the app is unconfined.
- **Temporary files.** The engine packs folders in `std::env::temp_dir()`
  (`native/wormhole-core/src/lib.rs`). Set `TMPDIR` to the app's cache folder
  before the engine starts: the phone's `/run/user` is 356 MB of memory
  **[device]**, and `/tmp` is not made for large archives either.
- **Pairing secrets.** Every unconfined app can read the user's files,
  whether the app that wrote them is confined or not. The phone runs
  gnome-keyring, but its login keyring was locked while the phone was in use
  **[device]**, so it is not relied on.
- **Replacing secrets must be atomic.** Rotation loses a pairing if its file is
  half written: write a new file, sync, rename. `devicestore.ts` has the rules.
- **Direct connections** need the phone to accept incoming ones. The relay
  always works, so this can come later.
- **The camera** for QR codes can wait. Pairing with a typed code is enough,
  and is how the Nokia does it.
- **Notifications** for a message or a finished transfer: not looked into.
- After an install the old process keeps running the old QML, and
  `lomiri-app-launch` hangs over adb. GemPlayer's `tools/dev.sh` handles both;
  start from it. The phone must be unlocked with the screen on.

## 6. Decided with Yenis on 2026-12-30

PortalGems is built for Yenis' own use first and shared so that others can
benefit; that weighed in several of these.

| Question | Decision |
|---|---|
| Where it lives | Here: `packages/app-ubuntu-touch` and `native/wormhole-ut` |
| Confinement | **Unconfined**, for sending folders and for saving straight to Downloads. File access stays in one part of the code |
| Systems | arm64 on 24.04-1.x first. 24.04-2.x when someone can test it; 20.04 and 32-bit only if asked for |
| Name | PortalGems, package `portal-gems.yenis`. Test builds are a package of their own, "PortalGems Test" |
| Version | Its own, starting at 1.0.0; whether it joins the other apps' number is decided after Yenis has tested it |
| Look | PortalGems' colours and the Android app's layout, in plain QtQuick. Turns with the phone, one column either way |
| First release | Everything the Android app has, without *scanning* QR codes (showing them is in) and without notifications |
| Choosing what to send | A file browser of our own: files and folders together, sent as one transfer. Opens in the folder last used, keeps the selection across folders, sorts by name or newest, shows previews, leaves hidden files out. It chooses the download folder too, with "New folder" |
| Background | Freezes like any app, unless "Keep running in the background" is on: off by default, and mentioned on the screen that shows a code. On, it covers transfers and an open chat, which ends an hour after its last message as on Android |
| During a transfer | The screen stays on while a code waits or a transfer runs; "Try again" when the connection was lost |
| Back in a chat | Asks the server at once, then every 10 or 30 seconds |
| Pairing secrets | A file in the app's own folder, mode 0600, not encrypted, replaced in one step. The privacy text says so |
| Testing | Development builds may be installed on the phone and driven over adb, as GemPlayer's are. Releases have no remote |
| Publishing | GitHub first, the `.click` built by the release workflow. The OpenStore after Yenis has used it for a few weeks and tested everything; it needs a manual review and a reason for being unconfined |

## 7. The order of work

One step and one commit at a time; Yenis runs git and tests between steps.

1. **A trial app**, to answer what can only be seen on the phone:
   - the engine built for arm64 sends a file to the laptop and gets one back;
   - core's own tests pass on the phone, in section 3's bundle;
   - what happens to a transfer when the app is left and the screen locked,
     with and without the exemption;
   - folders can be read and files saved to Downloads;
   - a file shared from Gallery arrives.
2. The bridge and the glue, tested on the computer against the desktop app with
   `dev_mailbox` (`native/wormhole-core/examples`), without screens.
3. The shell, settings and servers.
4. Sending and receiving with a code, with the file browser, Downloads and the
   background switch.
5. Pairing, paired transfers and rotation.
6. Chat, with the same switch and warnings as the other apps.
7. Sharing from other apps.
8. The guide, About and licences, the six languages; README, PRIVACY.md and
   ARCHITECTURE.md.
9. Packaging and the release.

`scripts/chat-smoke.py --mini` shows how another client is run against the
desktop app, and is the pattern for testing this one.

## 8. What the trial app showed

On the Pixel 3a with 24.04-1.7, on 2026-12-30, over Wi-Fi and the PortalGems
server, against `wormhole-core`'s examples on a laptop **[device]**:

| Question | Answer |
|---|---|
| Does the engine work? | Yes. 20 MB each way and a folder each way, byte for byte the same, at 1.5 to 2 MB/s, connected directly |
| Core's tests in the phone's engine | All pass but the two `*-model` files, which were not run there. In Qt on the laptop `rotation-model` passes, and `chat-rotation-model` was not through after 15 minutes. Eight more are left out: they test texts, with patterns Qt does not have or the i18next library |
| A transfer while the app is away | Frozen for 20 s and for 119 s, it went on when the app came back, and the file was right. The other side waited |
| A code while the app is away | Frozen for 59 s with the code shown, and the receiver came in the meantime: the transfer started on coming back |
| A transfer while the screen is locked | Frozen for 60 s, it went on after unlocking. Cancelled then, at 600 MB of 2.5 GB, not run to the end |
| Two photos shared from Gallery | Arrive together, in one `onShareRequested`, as hard links under `HubIncoming` in the app's cache |
| With "Keep running" on | Never frozen; it went on in the background |
| Reading folders, saving to Downloads | Yes |

So a frozen app is a pause and not a failure, for minutes at least. How long
the other side waits in the end was not looked for.

Not seen yet: "Keep running" with the screen locked, where the phone may put
its Wi-Fi to sleep. To be looked at in step 4, which brings the switch.

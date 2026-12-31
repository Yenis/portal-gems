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
| A call with a spread argument, `f(...list)`, keeps a place on the engine's stack that it never fills. Collecting garbage during the call reads it and **crashes the app**, or not, by what was there before | Anything that ran from a timer, so every pause in pairing and chat | `js/build.mjs` rewrites such calls to `apply`, and refuses one it cannot. In QML files: write `apply` |
| The code its JIT compiler makes can leave the stack in such a state as well | Core's tests for files and chat codes crashed, seldom before and always once the bundle had grown | The app turns the JIT off (`QV4_FORCE_INTERPRETER`, in `main.cpp`) |
| `sort` does not keep equal items in order | Nothing: core gives every item a place | Do the same in new code |
| No `URL` | Checking a server's address | A stand-in, read by `QUrl` |
| A method that declares a variable of its own name is refused | The i18next library, not used here | |

The two that crash were found on 2026-12-31, with `QV4_MM_AGGRESSIVE_GC=1`,
which collects at every allocation: with both avoided, core's tests and whole
pairings and transfers get through that. After a change here, or a crash
nobody understands, run `scripts/qt-core-tests.py --gc` (section 9).

**A change to Android's code or to core can bring one of these back**, and
shows in that app only. What finds it, all of it on GitHub (`touch` in
`.github/workflows/test.yml`, on Ubuntu 24.04, which has the phone's Qt):

| What is wrong | What refuses it |
|---|---|
| A method or a name Qt's engine does not have | `npm run typecheck`. `lib` in `tsconfig.json` and `js/engine.d.ts` name exactly what there is |
| A pattern it cannot read | `js/build.mjs` |
| An import only Android has, or one that means something else here | The type check (`js/contract.ts`) and the bundle |
| A connection, an offer or an archive that nobody closes: Android closes what is forgotten, nothing does here | `scripts/shared-pairing-smoke.py`, which asks the engine what is open after every part |
| Anything else that goes wrong only when it runs | The same script, and `scripts/qt-core-tests.py` |

Each was tried on 2026-12-31 by breaking `pairing.ts` that way.

It is slow at hashing: 300 HMACs took 515 ms on the phone, and Qt's own
(`QMessageAuthenticationCode`) 8 ms for the same bytes. So the bundle takes
HMACs from Qt (`js/hmac.js`). 300 whole codes take 386 ms on the phone, without
the JIT; an open chat may need up to 2,160 at once, which `chats.ts` works out
25 at a time.

## 4. The proposed shape

```
packages/app-ubuntu-touch
  qml/            screens and components (plain QtQuick, GemPlayer's style)
  qml/platform/   what exists only on Ubuntu Touch, each behind a Loader
  js/             what is bundled with packages/core for Qt's engine
  src/            C++: starts the app; the engine and the system for QML
native/wormhole-ut  Rust: a C interface over wormhole-core
```

Built in steps 1 and 2:

- **The bridge**, `native/wormhole-ut`: every call of the engine the app needs,
  behind three C functions. The table at the top of its `src/lib.rs` lists the
  calls. `cargo test` there tries them, cancelling at any moment included.
- **The engine in JavaScript**, `js/wormhole.ts`: the calls as promises, under
  the names of `wormhole-rn`, the Android app's bindings.
- **Pairing and paired transfers** are the Android app's own
  `packages/app-mobile/src/pairing.ts`, not a copy: it asks for `wormhole-rn`,
  `./native` and `./server`, and `js/build.mjs` gives it this app's. A third
  copy of the code around the secrets would be one more place to forget. What
  is different: nothing is closed by being forgotten. A screen that is left with
  an offer unanswered or an archive unsent has to `drop` it; aborting a signal
  ends a call that runs, and not what one has left open.
- **Chat**, `js/chat.ts`: the engine for core's `Chats`. Android's `chat.ts` is
  not used, being half about Android's service and notifications.
- **The list of pairings**: `js/native.ts` over `Host::readStored` and
  `writeStored` (section 5).
- `npm run typecheck` checks all of it, Android's file included.
- **Compiled code changes the package.** GemPlayer and GemTicker are QML only,
  one click for every phone. This one is built per architecture and for one
  framework. Images for arm64 exist for 24.04-1.x and 2.x; here are
  `clickable/amd64-ut24.04-1.x-arm64` for the phone and
  `clickable/amd64-ut24.04-2.x-amd64` for the computer, 6 GB each.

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
  half written: `Host::writeStored` writes a new file, syncs it and renames it.
  A list that cannot be read is an error, never an empty list, so nothing is
  written over it (`devicestore.ts` has the rules).
- **Quitting while something waits.** The engine gives a claimed code back on a
  thread of its own, just after a cancel; an app that ends at once would leave
  the code taken until the server lets it expire. So `main.cpp` ends with
  `pg_finish`, which cancels everything and waits for those threads, 3 seconds
  at most, with the window gone already. SIGTERM takes the same way.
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
   `dev_mailbox` (`native/wormhole-core/examples`), without screens. **Done**,
   see section 9.
3. The shell, settings and servers. **Done**: `qml/ui` has the building blocks,
   `qml/pages` the pages. `App.qml` holds the shared code, the language, the
   server and the way between pages, `Theme.qml` the colours and sizes. What
   comes with a later step is dimmed on the home page.
4. Sending and receiving with a code, with the file browser, Downloads and the
   background switch. **Done**:
   - `js/sending.ts` and `js/receiving.ts` are what the pages show, one object
     per transfer; `src/files.cpp` is all that touches the user's files.
   - What arrives is written to a hidden folder inside the download folder and
     moved from there in one step, so nothing half received is ever seen under
     its own name. What a crash left there is removed at the next start.
   - A name that is taken is always asked about: keep both, overwrite, decline.
     Several items sent together never overwrite.
   - If the chosen download folder is gone, it goes to Downloads and says so.
   - While a transfer runs there is no way back but "Cancel". Leaving a page
     otherwise cancels, and declines an offer that was not answered.
   - Texts only this app has are in `js/owntexts.ts`, in all six languages.
   - A new kind of text field needs an `Editing` and a `PointHandler`, or it has
     no menu. Not a `TapHandler`: it keeps short taps from the field.
   - In a `ListView` with a header the top is `originY`, not 0.
5. Pairing, paired transfers and rotation. **Done**:
   - `js/joining.ts` is the pairing page, `js/devicelist.ts` the list on the
     home page; `sending.ts` and `receiving.ts` take a paired device as well as
     a code. What goes on around the secrets is Android's `pairing.ts`.
   - Pairing by a code, by the text of the QR code, or by showing the QR code
     (`js/qr.ts`, the squares from the `qrcode` package that the desktop app
     uses too; its licence goes on the page of step 8).
   - Two devices that look for each other do not survive a frozen app as two
     that talk already do: the engine leaves a silent one after 10 s. So a send
     that was frozen while it waited starts again on the next code, and a
     receive whose time ran out while it was frozen looks again
     (`js/frozen.ts`).
   - A list of pairings that cannot be read is said on the home page, and
     nothing is written over it.
6. Chat, with the same switch and warnings as the other apps. **Done**:
   - `qml/pages/ChatPage.qml` draws core's `Chats`; `keptChat` in `js/chat.ts`
     keeps it open while the page is there, with core's `KeptChat` as on
     Android, and `chatRow` makes the text under a message.
   - `App.away` says when the app was left. Without "Keep running" that is when
     the system says "suspended", 1.4 s before it freezes the app
     **[device]**: the chat is left at once, which gives its code back, and
     opened again on return, which asks the server at once. With it the app
     only becomes "inactive" and the chat goes on, for an hour after the last
     message. The panel pulled down over the app makes it "inactive" as well
     **[device]**, and must end nothing.
   - While a chat goes on in the background, `Host::keepAwake` asks repowerd
     not to let the phone sleep. The service takes such a request
     **[device]**; whether the phone would sleep without it was not seen.
     Transfers do not ask for it: one went on with the screen locked.
   - Where a shared text is not true of this phone, `js/owntexts.ts` has
     sentence for it (`REWORDED`), or another word for "Android" (`SYSTEM`).
   - Pressing a message long copies it. As text to select it would keep the
     list from being scrolled.
   - Android also keeps the chat out of screenshots and the list of open apps.
     There is no such thing here, which belongs in the privacy text (8).
7. Sharing from other apps. **Done**; Yenis tried it with the phone's own apps
   **[device]**: Gallery with this app open and closed, the file manager or
   the browser, and over an open chat.
   - `qml/platform/ContentImport.qml` takes what comes by "Share" and by "Open
     with". The hub makes hard links to the originals, or copies from another
     disk, in a folder of the app's cache; `finalize` removes that folder and
     nothing else **[source]**. It is called when the page that asks where to
     send is gone, which is below the send page: "Try again" needs the files.
   - `js/sharing.ts`: files go as files, texts and links as a message, which
     the Android app does not take. If one of several files cannot be read,
     nothing is sent.
   - An app that is closed before that gives nothing back, and a link keeps the
     space of a file that was deleted taken: one of 150 MB was found on the
     phone. `Files::dropOldShared` clears those older than an hour at the next
     start.
   - `App.shared` puts the page over those that are there, and they go on: a
     chat, a code that waits, a transfer. `App.home` then leads back to them
     (`floors`).
   - It asks also when there are no paired devices, unlike Android, which
     shows a code at once.
8. The guide, About and licences, the six languages; README, PRIVACY.md and
   ARCHITECTURE.md. **Done**:
   - `ExplainPage.qml` is all three pages to read, `AboutPage.qml` the licences.
     The words are core's, but for the sentences in `REWORDED`.
   - README and PRIVACY.md speak of the app as one that can be downloaded, so
     they are to reach `master` together with the release, not before.
9. Packaging and the release. **Prepared**, not released:
   - `release.yml` has a job `ubuntu-touch`: a `v*` tag builds the click and
     uploads it as `PortalGems-<version>-ubuntu-touch-arm64.click`, in the
     version of `CMakeLists.txt`. It has not run on GitHub yet; its commands
     were run in a fresh copy of the repository.
   - The manifest keeps Yenis' e-mail address as the maintainer's, by their
     decision.
   - CHANGELOG.md has the entry under "Unreleased". The workflow takes the
     notes from the section named like the tag, so it is to be renamed.
   - The README says to open the downloaded file with the OpenStore app.
     OpenStore takes any file handed to it **[device]**; the installation that
     way is still to be seen.
   - The release is a package of its own: it does not have the pairings and
     settings of "PortalGems Test".

## 8. What the trial app showed

On the Pixel 3a with 24.04-1.7, on 2026-12-30, over Wi-Fi and the PortalGems
server, against `wormhole-core`'s examples on a laptop **[device]**:

| Question | Answer |
|---|---|
| Does the engine work? | Yes. 20 MB each way and a folder each way, byte for byte the same, at 1.5 to 2 MB/s, connected directly |
| Core's tests in the phone's engine | All pass but the two `*-model` files, which were not run there; again on 2026-12-31, 367 of them, as the app runs now. In Qt on the laptop `rotation-model` passes, and `chat-rotation-model` was not through after 15 minutes. Eight more are left out: they test texts, with patterns Qt does not have or the i18next library |
| A transfer while the app is away | Frozen for 20 s and for 119 s, it went on when the app came back, and the file was right. The other side waited |
| A code while the app is away | Frozen for 59 s with the code shown, and the receiver came in the meantime: the transfer started on coming back |
| A transfer while the screen is locked | Frozen for 60 s, it went on after unlocking. Cancelled then, at 600 MB of 2.5 GB, not run to the end |
| Two photos shared from Gallery | Arrive together, in one `onShareRequested`, as hard links under `HubIncoming` in the app's cache |
| With "Keep running" on | Never frozen; it went on in the background |
| Reading folders, saving to Downloads | Yes |

So a frozen app is a pause and not a failure, for minutes at least. How long
the other side waits in the end was not looked for.

"Keep running" with the screen locked was seen by Yenis on 2026-12-31: the
transfer went on.

## 9. Testing

`qml/Remote.qml` and `qml/Drive.qml`, in test builds only, do what they are told:
the first uses the pages, the second pairs, sends, receives and chats over the
code the pages use. On the phone `tools/dev.sh cmd
pair-host` and so on send the commands; on the computer these do, against the
real desktop app and `dev_mailbox`:

| Script | What it plays |
|---|---|
| `scripts/ubuntu-touch-smoke.py` | Pairing from either side; texts, files, folders and selections, paired and with codes, both ways where the desktop's smoke runs can; one declined, one cancelled, the app killed after the handshake, a list of pairings that cannot be read |
| `scripts/shared-pairing-smoke.py` | Two of these apps with each other, without the desktop app: invitations, transfers and a chat, refusals, cancels, a list of pairings that cannot be stored; and nothing left open after any of it |
| `scripts/ubuntu-touch-ui-smoke.py` | The pages, tapped and typed in: the cut and paste menu by touch in each kind of field; what is chosen shows at once and is there after a restart, light and dark, a code given back when the app ends, the pages to read and what they say only here, no complaints from Qt. With a folder behind it, pictures of the pages |
| `scripts/ubuntu-touch-transfer-smoke.py` | Two of these apps, by tapping: things ticked across folders, a message, a name that is taken, declined, cancelled, a new folder, a folder that is gone or cannot be written, a wrong code, the server away, a folder longer than the screen |
| `scripts/ubuntu-touch-pairing-smoke.py` | Two of these apps, by tapping: pairing with a code and with the text, the same two again, rename and remove, transfers and messages both ways, declined, cancelled, nobody there, either app frozen while it looks for the other, a list that cannot be read; the secrets of both after each |
| `scripts/ubuntu-touch-chat-smoke.py` | Two of these apps, by tapping: chat switched on and off, messages both ways, copied, too long, more than fit; a draft kept, forgotten, the device removed; the app left with and without "Keep running"; the server away; the public server, an old pairing |
| `scripts/ubuntu-touch-share-smoke.py` | Two of these apps, by tapping: files, a folder, a link and a text as another app would share them, to a device and with a code; over an open chat, over a code that waits; given back in the end, or cleared at the next start; one that is gone |
| `scripts/chat-smoke.py --ubuntu-touch a`, and `b` | The chat cases of the desktop and the Nokia: bursts, both at once, cancel and retry, forgetting, nobody there, killed while sending, the server away for a while |

The transfer and chat scripts compare what arrived and the secrets either side holds afterwards.
`scripts/smokeapps.py` says how to build for them.

`scripts/qt-core-tests.py` runs core's own tests in Qt's engine, and with
`--gc` a part of them with a garbage collection at every allocation.
`QV4_MM_AGGRESSIVE_GC=1` before `ubuntu-touch-smoke.py` does that to whole
pairings and transfers.

**On the phone**, on 2026-12-31 **[device]**, against the desktop app: paired
with a code, a file of 5 MB each way with the same bytes, the same secrets on
both, and a chat message each way. The phone was on no network, so all of it went
through the USB cable (`adb reverse`) and a relay; paired transfers over Wi-Fi
have not been seen there yet.

The pages were seen there the same day **[device]**: they follow the system's
dark theme, the phone calls itself "Pixel 3a" (`device-info`), a field stays
above the keyboard, and a setting changed a third of a second before the app
was ended was kept.

Sending and receiving by tapping, the same day **[device]**, between the phone
and this app on the laptop, again through the cable and a relay:

- 16 MB each way, the same bytes; previews of pictures and videos.
- The app left for 14 s while it received 40 MB: with "Keep running" on it was
  done by then; with it off the transfer stood still, and went on to the end
  after coming back.

Yenis then sent and received files and messages with a code between the phone
and another device, also with the app in the background and with the screen
locked **[device]**.

Yenis also found that nothing could be pasted: plain QtQuick fields have no
menu. `qml/ui/Editing.qml` brings one, on a long press or a selection. Pasting
was then tried on the phone, also after leaving and restarting the app, when
the text comes from the system.

Pairing by the pages, the same day **[device]**, with this app on the laptop
through the cable: the QR code read from a picture of the phone's screen, a
file of 6 MB each way, the same secrets after each, and a send that was frozen
for 50 s while it waited. Yenis then paired it with the Android app, by its
camera, and with the desktop app, and sent files to it over Wi-Fi.

Yenis found that no field could be typed in after the paste menu came: a tap
did nothing, while the tests typed by command. Since then they tap first. The
shell user of the phone may write to its touch screen (`/dev/input/event2`),
and `mirscreencast` pictures all of it, keyboard included: with both, typing
can be tried there as a finger does it.

Chat by its page, the same day **[device]**, with this app on the laptop
through the cable: switched on in the settings, and a message each way. Leaving
the app was not seen there: when the test brought System Settings to the front,
Lomiri itself crashed (signal 11) and took all apps with it. The kernel went
on. A test had ended System Settings by `kill` some minutes before, which may or
may not be why; the same switch had worked before. No app started any more after
that until the phone was restarted, so restart it after such a crash. Do not end other apps that
way, and ask Yenis before switching apps by script.

Yenis then chatted on the phone, which went well, and asked for the title and the
arrow back to stay in place on long pages (`qml/ui/Page.qml`).

# Changelog

All notable changes to PortalGems are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.6.0] - 2026-12-31

PortalGems comes to Ubuntu Touch.

### Added

- **PortalGems for Ubuntu Touch 1.0.0**, a native app for 64-bit ARM phones on
  Ubuntu Touch 24.04-1.x. It sends and receives files, folders and messages
  with a one-time code or between paired devices, chats, takes what other
  apps share, and has the same themes and languages as the other apps.
  - Files and whole folders are chosen together, in its own file browser, and
    received ones are saved to Downloads or a folder of your choice.
  - The system pauses an app when you leave it: a transfer waits and goes on
    when you come back. "Keep running in the background" in Settings lets
    transfers and an open chat go on meanwhile. It is off at first.
  - There are no notifications, and it cannot scan a QR code: it shows one for
    the other device to scan, or you pair with a code.
  - It runs unconfined, because a confined app could neither send a folder nor
    save to Downloads. The pairing secrets are in a file that is not
    encrypted, as the system has no protected storage for apps. PRIVACY.md
    says what that means.

### Good to know

- **Paired devices need 1.5.0 or later**, and PortalGems Mini 0.15.0, to find
  the Ubuntu Touch app. One-time codes work with every version.
- **The Android and desktop apps work as in 1.5.0**, so there is no hurry to
  update them.
- **PortalGems Mini (Symbian)** does not change and stays at 0.15.0.

[1.6.0]: https://github.com/Yenis/portal-gems/releases/tag/v1.6.0

## [1.5.0] - 2026-12-30

Paired devices can chat. And please update all your devices: paired devices
on older versions are no longer found.

### Update all your devices

- **Paired devices need this version on both sides.** The codes that paired
  devices use to find each other have changed. A device with 1.5.0 and one
  with an older version do not find each other, and cannot be paired with
  each other, until both are updated. **You do not have to pair anything
  again:** once both have the update, the pairing works as before.
- **On a Nokia, install PortalGems Mini (Symbian) 0.15.0,** which is part of
  this release.
- **One-time codes are not affected.** They work between all versions, and
  with other wormhole clients.

### Added

- **Chat between paired devices**, on Android, the desktop and Symbian. Two paired
  devices can write to each other while both have the chat open: text, up to
  400 characters a message. There are no accounts and there is no inbox on a
  server. A message waits two minutes for the other device, and if it is not
  picked up, the app says so and offers to try again. The first message can
  take half a minute to arrive.
  - It is off until you switch it on in Settings, which tells you what to
    know first. Do that on both devices, then tap a paired device and choose
    Chat.
  - Nothing is saved. A conversation is gone when the app closes, and you can
    forget it sooner. On Android, screenshots are blocked in the chat.
  - Every message is encrypted with a key of its own. The server cannot read
    it; it can see that two addresses are in contact, and when.
  - On a phone, an open chat goes on when the screen is off or you use
    another app, until an hour has passed without a message. A notification
    shows that it is open.
  - It works on the PortalGems server or your own. It is not available on the
    public magic-wormhole server, which volunteers run for file transfers.
  - Pairings made before 1.4.8 cannot chat until the two devices are paired
    again. Their transfers go on working.
  - **On a Nokia** it is under Options > Chat with paired device. The red key
    leaves the chat open in the background, and the phone says when a message
    has come. It keeps the last 100 messages, and nothing else can be sent or
    received while a chat is open.
- **"How chat works"** explains what happens to a message and what chat does
  not protect against, and the user guide has a section on it.
- **Terms of use**, in About and in `TERMS.md`.

### Changed

- **A pairing code from an older version is recognized.** The app says that
  the other device needs the update.
- **The hint after several tries that found nothing** now says to update both
  devices first, before pairing them again.

### Fixed

- **Symbian: a connection that got no answer never gave up.** The time limits
  on connecting, reading and writing did not take effect, so the phone could
  wait until you cancelled. They now do. (PortalGems Mini 0.15.0)
- **Symbian: Help and received messages closed the app.** So did any other
  text shown in a box that scrolls. They now open. (PortalGems Mini 0.15.0)

### Good to know

- **PortalGems Mini goes from 0.13.5 to 0.15.0.** Install it over the
  old version; your pairings stay.

[1.5.0]: https://github.com/Yenis/portal-gems/releases/tag/v1.5.0

## [1.4.11] - 2026-12-29

Cancelling a transfer cleans up properly, and the keyboard keeps out of the
way on newer Android versions.

### Fixed

- **Desktop: cancelling a receive partway no longer keeps a broken file.**
  The part that had arrived was saved and shown as received. If you had
  chosen to replace a file of the same name, the broken one took its place.
  A cancelled receive now leaves nothing behind and touches no other file.
- **A cancelled transfer frees its code at once.** The server used to keep
  the code in use for several minutes, and a device that tried it waited
  for a sender that was no longer there. The same goes for a transfer that
  timed out or failed. This is in the desktop and Android apps.
- **Android 15 and later: the keyboard no longer covers what you type.** It
  opened over the code field on the home screen, so you typed the code
  without seeing it. The page now moves up, and Receive works with the
  keyboard still open.

### Good to know

- **PortalGems Mini (Symbian)** does not change and stays at 0.13.5.

[1.4.11]: https://github.com/Yenis/portal-gems/releases/tag/v1.4.11

## [1.4.10] - 2026-12-28

Android: transfers work on a phone that is short of storage.

### Fixed

- **Sending no longer fails with "I/O error" when storage is low.** The app
  kept the file you picked in a place Android clears when space runs out,
  so it could be gone before the other device answered. It is now kept
  where Android leaves it alone, and the app removes it afterwards.
- **Receiving no longer fails or crashes the app when storage is low.** The
  folder that incoming files arrive in was cleared the same way, and every
  file after that failed until the app was restarted.
- **A transfer that fails straight away shows its error** instead of
  crashing the app.

### Good to know

- Only the Android app changes. The desktop apps are the same as 1.4.9
  apart from the version number, and **PortalGems Mini (Symbian)** stays at
  0.13.5.

[1.4.10]: https://github.com/Yenis/portal-gems/releases/tag/v1.4.10

## [1.4.9] - 2026-12-28

Paired devices find each other on a slow server too.

### Fixed

- **A slow server no longer cuts a paired transfer off.** The receiving
  device allowed 10 seconds to connect and meet the sender. When the
  server was slow to answer, as the public one is at times, that ran out
  while the two were still meeting. The receiver gave up on a sender that
  was there, could not get back in, and the transfer timed out on both
  devices. It now gives up only after hearing nothing for a while. The
  sender still waits 45 seconds for the other device, as before. Pairing
  two devices had the same fault and has the same fix. The fix is in the
  device that receives, so update both.

### Good to know

- **PortalGems Mini (Symbian)** never had this fault and stays at 0.13.5.

[1.4.9]: https://github.com/Yenis/portal-gems/releases/tag/v1.4.9

## [1.4.8] - 2026-12-25

Pairing: the secret two paired devices share no longer stays the same.

### Added

- **The pairing secret moves on.** Two paired devices used to keep the
  secret they exchanged when pairing for as long as the pairing existed,
  so anyone who got hold of a copy - from a backup, a copied profile, a
  device sold without being wiped - could pose as either device for good.
  Now the two replace it with a new one once pairing is done and after
  every transfer, worked out together from that transfer's encrypted
  session. A photo of the pairing QR code is useless once pairing is done,
  and a copy of the secret taken later stops working after the next
  transfers. Existing pairings start doing this at their first transfer
  once both devices are updated; there is no need to pair again.
  PortalGems Mini (Symbian) does the same.

- **A hint to pair again.** Two devices that have lost track of each
  other - for example because one was restored from an old backup - look
  exactly as if the other one were switched off. From the third paired
  transfer in a row that never reaches the other device, the message
  suggests removing the pairing on both and pairing again, if PortalGems
  is open on the other one.

- **Out of step says so.** When two paired devices meet but no longer
  share a secret, the transfer stops before anything is sent and says to
  pair the two again, instead of failing with a generic error.

### Fixed

- **A declined transfer says it was declined.** When the other device
  turned a transfer down, the sending one showed the engine's raw error
  text instead of the usual message.

- **PortalGems Mini keeps its paired devices safe on a write.** The list
  of paired devices was overwritten in place, so a battery that ran out at
  the wrong moment could leave it half written. It is now written whole
  beside the old one and then put in its place.

### Good to know

- **A device restored from a backup** older than its last transfer with a
  paired device is out of step with it and has to be paired again. The
  hint above appears after a few tries.
- **Older versions.** A pairing between this version and an older one keeps
  working, and keeps its secret. A device moved back to an older version
  after transfers with this one may need to be paired again.

[1.4.8]: https://github.com/Yenis/portal-gems/releases/tag/v1.4.8

## [1.4.7] - 2026-12-23

Pairing: more time to finish it, clearer words when it does not, and no
dead entries left behind.

### Added

- **Pairing a device again offers to remove the earlier pairing.** Every
  pairing makes a new secret, so pairing the same two devices twice used
  to leave the old entry in the list - looking just like the new one, and
  no longer working. When the new pairing has the same name as exactly one
  earlier one, the success screen now asks whether it is the same device.
  Yes removes the earlier pairing and keeps the name you gave it; No keeps
  both, since two devices can share a name. PortalGems Mini (Symbian) asks
  the same.

### Fixed

- **A QR code waits for you.** The device showing a pairing QR code, or
  the text to copy, gave up after one minute - counted from the moment
  the code appeared, not from when the other device scanned it. A slow
  scan, or pasting the text after sending it to yourself, failed on both
  devices. It now waits ten minutes. Pairing with a typed code was not
  affected.

- **A pairing that did not finish says why.** It used to say "Network
  problem", which sent people to check a connection that was fine. Now the
  device that showed the code says the other device never got through,
  and the one that joined says the other stopped waiting - and both say
  to check that the two clocks agree to within a few minutes, which is
  the usual cause.

- **Receiving from a paired device is easier on the server.** While it
  looked for the sender, the receiving device opened a new connection to
  the server several times a second, for a whole minute. It now pauses
  between rounds, which costs at most half a second before the transfer
  starts.

- **A device name that arrives is cleaned up.** A name sent by the other
  device was stored exactly as it came, so a line break or a very long
  name - from an older build, or a hand-edited settings file - stayed in
  your list. It is now cleaned up the way a name you type is: no control
  characters, and at most 60 bytes.

- **PortalGems Mini says when its pairing list is full before pairing.**
  It holds 16 pairings and found out it was full only after the other
  device had already saved its end, which left that device paired with a
  phone that was not paired with it. It now says so before anything is
  sent.

- **PortalGems Mini tries a failed pairing handshake again.** With a
  PortalGems older than 1.4.0, the last step of pairing needs a direct
  connection, and when that failed the phone gave up at once while the
  other device was still trying. Both sides of a pairing on the phone now
  try again, as the other apps do.

- **PortalGems Mini keeps a long device name.** A device name of more than
  about 32 Cyrillic letters was refused without a word. It is now
  shortened to fit, and like the other apps the phone keeps its own name
  to 60 bytes.

[1.4.7]: https://github.com/Yenis/portal-gems/releases/tag/v1.4.7

## [1.4.6] - 2026-10-19

Large folders: they arrive working, and sending one no longer has to be
timed by guesswork.

### Added

- **Packing a folder shows how far it has got.** A folder - or several
  files sent together - is packed into one archive before anything is
  sent, and for a large one that takes minutes. The desktop used to say
  "Connecting..." the whole time, which looked like a hang; the phone said
  "Preparing folder..." with nothing to show it was moving. Both now show
  a progress bar and a percentage, and PortalGems Mini (Symbian) shows the
  percentage under "Building archive...".

- **A packed folder tells you when to tap Receive.** Between paired
  devices the receiving side looks for a transfer for a minute. Tap Send
  and Receive together on a large folder and the receiver gave up while
  the sender was still packing. Once packing is done, the sender now says
  "Ready - on (device), open PortalGems and tap Receive next to this
  device", and if you have switched to another window or app, a
  notification says the same. With a code instead of a paired device, the
  notification says the code is ready to share.

- **The desktop says how many symbolic links a folder left out.** A
  folder transfer cannot carry them, so they have always been skipped -
  silently, which made a folder that relies on them look complete and fail
  at the other end with no clue why. The count now stays on the send
  screen to the end.

### Fixed

- **A folder keeps its executable files.** Programs and scripts in a sent
  folder arrived as plain files that could not be run: no file permission
  travelled at all. The sender now records each file's permissions, as
  the reference wormhole client does, and the receiver makes a file
  executable when it was executable where it came from. Nothing else is
  taken from the sender - a file it marked writable by everyone is not
  writable by everyone here. On Linux and macOS; Windows and phones have
  no such permission to keep.

- **A large folder between paired devices no longer goes out on a code
  nobody is looking for.** The code a paired send uses changes every five
  minutes, and the sender chose it when Send was pressed - before packing.
  A folder that took more than five to ten minutes to pack was then sent
  on a code the other device had stopped looking for, and failed as if
  that device were not open. The code is now chosen when packing is done.
  PortalGems Mini already did this.

- **PortalGems Mini shows the right percentage for a large file.** The
  percentage overflowed past about 43 MB and showed nonsense for the rest
  of the transfer, sending and receiving alike.

### Changed

- The Android notification channel "Finished transfers" is now called
  "Transfer updates", since it also carries the "ready" notification. A
  channel you switched off stays off.

[1.4.6]: https://github.com/Yenis/portal-gems/releases/tag/v1.4.6

## [1.4.5] - 2026-10-12

Keyboard navigation on the desktop, and one more limit on what you receive.

### Added

- **The desktop app can be used from the keyboard.**
  - **Enter** in the receive field starts receiving, as soon as what you
    typed is a complete code. It also confirms a pairing code and a new
    name for a paired device. In a field that saves when you leave it -
    the device name, a custom server address - Enter leaves it.
  - **Ctrl+Enter** sends a message from the compose box (Cmd+Enter on a
    Mac). Enter alone is still a new line.
  - **Tab** reaches everything. The back arrow, the theme and server
    choices and the notifications switch could not be reached without a
    mouse; now they can, and Enter or Space presses them.
  - **Escape** goes back from Settings, the User guide, How it works and
    About. It does not leave a transfer or a pairing that is under way,
    because leaving one cancels it.
  - An outline shows where you are when you move by keyboard, and stays
    out of the way when you use the mouse.

### Changed

- **Desktop: every page opens at its top.** A page opened from a button at
  the bottom of the previous one used to appear scrolled to wherever that
  one had been - the middle of Settings, say.

- **Desktop: the back arrow and the page title stay at the top** while the
  page scrolls beneath them, so the way back is always in reach.

### Security

- **A received folder is limited by how many items it holds, not only by
  its size.** A folder is checked against the size its sender announced
  before it is unpacked, but an archive of a million empty files has no
  size to speak of, and would have been created file by file. It is now
  refused, before anything is written, when it holds far more than the
  number of files you were shown and agreed to. No real folder comes near
  the limit. On the desktop, on Android and in PortalGems Mini (Symbian)
  0.13.2.

- **A transfer announcing an impossible size no longer arrives as empty
  files.** At the very top of its range the size limit wrapped round to
  nothing, so a folder claiming to be billions of gigabytes would have
  been unpacked as files with nothing in them. Found by the test written
  for the limit above. Nothing could be read or overwritten by it.

[1.4.5]: https://github.com/Yenis/portal-gems/releases/tag/v1.4.5

## [1.4.4] - 2026-10-11

A security release. Please update.

After 1.4.3 the code of all three apps was read through for anything that
trusts what it should not: the network, another app on the phone, the
environment it runs in. Two of the findings are serious. None of them was
reported from use - they were found by looking - but that is no reason to
stay on an older version.

### Security

- **Android: another app could write files into PortalGems' private
  storage.** When a file was shared into PortalGems, the name the sharing
  app gave it was used as it stood. A name built to climb out of the
  folder it belonged in let any app on the phone plant a file anywhere in
  PortalGems' own storage, at the moment of sharing and before you had
  chosen anything. The name is now reduced to a plain name, and the
  destination checked.

- **Android: a share can no longer point at PortalGems' own files.** Only
  content handed over by the sharing app is accepted. A share that named a
  file path directly - which is read with PortalGems' own access, and so
  could name its private files and have you send them on - is refused.

- **PortalGems Mini (Symbian) 0.13.1: a crafted message from the server
  could read or corrupt the phone's memory.** A length far larger than any
  real message was mishandled by the phone's 32-bit arithmetic. The phone
  could then be made to send back memory it should never have sent, or to
  write past the end of a buffer. Because the phone talks to the server
  without transport encryption, anyone on the network path could send
  such a message, not only the server. Lengths are now checked the right
  way round, and a test that crashed before the fix is part of the suite.

- **Desktop: the list of paired devices was readable by other accounts on
  the same computer.** The file is encrypted with the system keychain
  where there is one, but on Linux without a keyring that encryption is
  not real, and the file's permissions were the default. It is now
  readable by your account only.

- **Desktop: the pairing handshake no longer passes through the shared
  temporary folder**, and the window's access to files is confined to one
  private folder inside the app's profile.

- **Desktop: testing switches no longer work in the released app.**
  Environment variables used by the development test harness were honoured
  by installed builds; one of them made the app receive and accept a
  transfer without being asked. They are ignored outside a source
  checkout.

- **Pairing: the one transfer accepted without asking is now checked
  first.** With a device on a version older than 1.4.0, the last step of
  pairing arrives as a small file, and nothing limited what that file
  could be. It must now be one file of at most 4 KB.

- **Windows: received file names are made safe to store.** A name with a
  colon would have become a hidden stream inside another file; a trailing
  dot quietly changes a file's extension; and names like `CON` are
  devices. All are adjusted before saving.

- **The desktop window can no longer navigate or open other windows**,
  whatever it is shown.

- **Updated components.** Electron 38, which had reached the end of its
  support and had a known memory-safety flaw, is replaced by Electron 44.
  The TLS library is updated past a handshake flaw (rustls 0.23.45).

### Added

- **About & licenses**, on the home screen under Help & settings. It
  shows the version you are running, the license PortalGems is under (the
  GNU GPL, version 3 or later), where the source code is, and every
  component the app is built on with its license. In all six languages.
  On Symbian it is the last paragraph of Options > Help. The full license
  texts are in `THIRD-PARTY-LICENSES.txt`, in the repository and inside
  the desktop installers.

- **A privacy page and a security page**: [PRIVACY.md](PRIVACY.md) says
  what leaves your device, who can see it and what is kept, and
  [SECURITY.md](SECURITY.md) says how to report a flaw privately.

### Changed

- **The PortalGems server writes nothing down about who uses it - and
  until now it did.** While writing the privacy page we checked the
  server instead of assuming, and found its request log switched on: it
  recorded the address of anything that connected to it directly, which
  includes Symbian phones. Connections from the Android and desktop apps
  were recorded without their address. Logging is now limited to errors,
  the firewall's log is off, and what had been recorded was deleted the
  same day. The setup guide for running your own server has the same
  setting, and a section on checking that a server really keeps nothing.

[1.4.4]: https://github.com/Yenis/portal-gems/releases/tag/v1.4.4

## [1.4.3] - 2026-10-11

Notifications.

### Added

- **A notification when a transfer ends while PortalGems is in the
  background.** Start a large send, switch to something else, and you are
  told when it is done - or when it failed, and why. "Transfer received",
  "Transfer sent", "Receiving failed" or "Sending failed", with the name of
  what was transferred or the reason underneath. On the desktop and on
  Android.

  It is deliberately plain. Nothing appears while you are looking at the
  app, or for a transfer you cancelled yourself. Clicking or tapping it
  brings PortalGems forward and does nothing else: there are no buttons in
  it, so a received file is never opened by accident. The words of a
  received message are never shown in it. And it can be switched off:
  **Settings > Notifications**.

### Changed

- **A server that does not answer no longer leaves you on "Connecting"
  forever.** If the connection server has not answered within 20 seconds,
  the transfer stops and says so: "Could not reach the connection server in
  time. Check that this device is online. If it is, the server may be down -
  you can switch servers in Settings." Waiting for the other person is not
  affected: a sender showing a code still waits as long as it takes.

- **A code that is already used up says so, instead of blaming the
  server.** A code takes one sender and one receiver. Anything that tried
  to join after that - most often your own earlier attempt that did not
  finish cleanly - was told "Could not reach the connection server" and sent
  off to change servers, when the server was fine. It now reads "This code
  can no longer be used. Start the send again to get a fresh code."

- **Paired devices no longer show when the last transfer was.** The line
  under each device's name is gone; PortalGems keeps no visible record of
  your transfers. The device you used last is still at the top of the list.

- **The descriptions of the servers promise less and say more.** The public
  server "on rare occasions can be overloaded or unavailable"; the
  PortalGems server is one "we work to keep reliable and always running".
  In Settings, the user guide and How it works, in all six languages.

- **PortalGems Mini (Symbian) 0.13.0: a paired send that did not finish no
  longer blocks the next one.** Cancel a send to a paired device, or let it
  time out, and the retry inside the same five minutes used to go
  unanswered until the five minutes were up. The phone now moves to a fresh
  code for the retry, as the other apps do, and when it is the one
  receiving it finds a sender that had to do the same.

[1.4.3]: https://github.com/Yenis/portal-gems/releases/tag/v1.4.3

## [1.4.2] - 2026-10-11

Send the whole selection.

### Added

- **Several files in one transfer.** Select as many files as you like and
  they are sent together: the receiver sees "12 files - 48 MB", accepts
  once, and every file lands directly in their receive folder - not in a
  folder of its own. Send five, then five more, and there are ten files
  there. It works with a one-time code and with a paired device.

  - **From the picker.** "Choose files to send" - on the home screen, on a
    paired device, and right after pairing - now lets you select several.
    One file is still sent as a single file, exactly as before.
  - **From Android's share sheet.** Select several photos in the gallery, or
    files in a file manager, and share them to PortalGems. Until now only a
    single shared file was accepted.
  - **By dropping on the desktop.** Drop any number of files and folders on a
    paired device. A mix is sent together, and the receiver is told what is
    coming: "7 files and 2 folders".

  A name that is already taken is never overwritten: the new file is kept
  beside it as `name (1).jpg`, and two files of one name in the same
  selection are kept apart the same way.

  **A transfer is all or nothing.** If it is cancelled or fails, none of the
  files are saved; nothing touches the receive folder until everything has
  arrived.

  **Both devices need this version.** An older PortalGems, or any other
  magic-wormhole client, receives the same files inside one folder named for
  its contents and the time - `12 files - 2026-10-11 14.32` - instead of
  loose. That is also why it stays compatible: on the wire a selection is a
  standard folder transfer carrying a note that the files are loose, which
  other clients simply ignore.

  PortalGems Mini (Symbian) 0.12.0 receives selections sent this way, each
  file under its own name in `E:\PortalGems`; it sends one file or one
  folder at a time.

- **The user guide has a section on it**, "Several files at once", in all six
  languages, and Options > Help on Symbian says how such files arrive.

### Changed

- **The desktop no longer refuses a drop of several items.** "Drop one file
  or folder at a time" is gone; they are sent together.

- **Sending a large folder to a paired device is no longer cut short on the
  desktop.** The 45 seconds allowed for the other device to pick a transfer
  up used to start when the send screen opened, so the time spent packing a
  large folder counted against it and could end in "doesn't seem to have
  PortalGems open". It now starts when there is something to pick up.

[1.4.2]: https://github.com/Yenis/portal-gems/releases/tag/v1.4.2

## [1.4.1] - 2026-10-10

Knowing which server you are on.

### Added

- **The user guide explains the connection server, and how to use PortalGems
  with other magic-wormhole apps.** Two new sections, in all six languages.
  The first says what the server does (it helps two devices find each other
  and never sees your files), which three you can choose from, and that both
  devices must be on the same one. The second covers the `wormhole` terminal
  program and other magic-wormhole apps: they meet on the public server, so
  switch to Public server in Settings first, then exchange one-time codes as
  usual. PortalGems Mini (Symbian) 0.11.1 has both in Options > Help.

- **The sending and receiving screens say how the transfer travels.** A line
  under the title names the server in use - "Sending via PortalGems server" -
  and, once the two devices are connected, says whether the file goes
  directly to the other device or is relayed.

- **The home screen names the server under the receive field**, with a
  reminder that the sender must use the same one. A code that never connects
  is most often two devices on different servers, and now the answer is on
  the screen where the code is typed.

### Changed

- **How it works & security, User guide and Settings moved into a card of
  their own** at the bottom of the home screen, titled Help & settings, as
  three full-width buttons. They used to sit as loose links above everything
  else.

- The "Direct connection" / "Connected via relay" line above the progress bar
  is gone - the new line under the title says the same thing.

[1.4.1]: https://github.com/Yenis/portal-gems/releases/tag/v1.4.1

## [1.4.0] - 2026-10-09

Pairing, finally dependable.

### Changed

- **Pairing no longer needs the two devices to reach each other.** This is
  the fix for a bug worth describing, because it was the worst kind: pairing a
  computer with a phone for the first time left both sides waiting on
  "Waiting for the other device" until they gave up - and then worked on the
  second try, every time.

  The reason: the last step of pairing, where each device learns the other's
  name, was sent as a file. A file travels over a connection the two devices
  open directly to each other, and the first time two devices meet that
  connection is the thing most likely to fail - a laptop and a phone usually
  cannot reach each other until something opens the way. Your second attempt
  worked because the first one had opened it.

  That step is now a message, which travels through the same meeting point
  that carried the code - no connection between the devices required. Pairing
  two devices that have never met is now one round trip, and typically
  finishes in well under a second.

  PortalGems Mini (Symbian) 0.11.0 has this too. Pairing with a device still
  on 1.3.x keeps working: the pairing code a device shows now says which form
  it can read, so the other device sends the one it understands - the new way
  wherever both sides have it, the old way with anything older. Devices
  already paired are unaffected: existing pairings keep working and nothing
  needs setting up again.

### Fixed

- **A pairing that fails now says so, instead of leaving both devices
  waiting.** When the two sides do lose each other, both say what happened
  rather than sitting until a timeout, and they move on to a fresh code
  together instead of waiting on one that can no longer work. A phone no
  longer cuts a pairing short while the connection is still being made, and a
  connection that cannot be made is now named as that rather than reported as
  a mysterious failure.

- A device that disappeared at the wrong moment could crash the engine's
  worker thread instead of reporting an error.

[1.4.0]: https://github.com/Yenis/portal-gems/releases/tag/v1.4.0

## [1.3.5] - 2026-10-08

Paired devices, without the detours.

PortalGems Mini (Symbian) 0.10.0 catches up on the same ground: a paired
device can be sent a folder or a message as well as a file, a finished
pairing offers the first transfer and a rename, the paired menus list the
device used last first, and Options > Help says what every menu does.

### Added

- **Send a folder or a message to a paired device.** Until now a paired
  device only took a single file; folders and messages needed a one-time
  code. Open a device's row on the desktop or Android and both are there. On
  Symbian, choosing a device under Send to paired device now asks: File,
  Folder or Message.

- **Share to a paired device on Android.** "Share -> PortalGems" from the
  gallery or a file manager used to go straight to a one-time code. With
  paired devices it now asks where to send: one of them, or a code.

- **Drag and drop on the desktop.** Drop a file or a folder on a paired
  device to send it there.

- **A pairing that ends somewhere useful.** "Paired!" is now followed by the
  two things people do next: give the device a name of your own, and try a
  first transfer, in either direction.

- **Most recently used first.** Paired devices are listed by when you last
  transferred with them, and the desktop and Android show that time under
  the name.

- **A user guide in every app.** Everything the app can do on one page,
  linked from the home screen, in all six languages; Options > Help on
  Symbian.

### Changed

- **Paired devices take less room.** Each one is a single row with Send and
  Receive on it; the rest - send folder, send message, rename, remove - opens
  from the device's name. On the desktop this also gives a long device name
  the space the four buttons used to take.

- **Removing a paired device on the desktop** is confirmed in the device's
  own row, with the same question Android asks, instead of a bare system
  dialog.

### Fixed

- **A file dropped on the desktop window no longer replaces the app** with
  the file itself. Drops are refused everywhere except on a paired device.

[1.3.5]: https://github.com/Yenis/portal-gems/releases/tag/v1.3.5

## [1.3.4] - 2026-09-18

When a transfer goes wrong, the next one still works.

PortalGems Mini (Symbian) 0.9.1 adds Options > Settings > Server: the same
PortalGems / public / custom choice the other apps have, at cleartext
addresses the phone can reach. It turns out the public magic-wormhole mailbox
still answers plain WebSocket on port 4000, so a Symbian phone no longer
needs a self-hosted server to talk to anything - the README said it did, and
that is now corrected.

### Fixed

- **A paired send can be retried straight away.** Sending to a paired device
  uses a code both devices work out for themselves, and until now a send that
  was cancelled, timed out or crashed left that code unusable: trying again
  looked normal on the sending device, but the other one could never pick the
  transfer up, and there was nothing to do but wait up to five minutes for the
  code to change. Each code period now holds several, and a send that did not
  finish moves the next one on to the next code.

- **A stopped transfer no longer renames the next one.** On Android, a
  receive you cancelled - or one that failed - left its half-written file in
  the app's private staging folder, so the next file of that name arrived in
  Downloads as "name (1)" even when nothing there was called that. The
  partial file is now removed whenever a transfer does not finish, the file
  is saved under the name the sender offered, and anything left behind by the
  system killing the app mid-transfer is cleared at startup.

[1.3.4]: https://github.com/Yenis/portal-gems/releases/tag/v1.3.4

## [1.3.3] - 2026-09-18

Call your devices what you like.

### Added

- **Name your devices.** Settings now has a device name: what this device
  calls itself when you pair with another one, instead of a hostname or a
  model number like "sdk_gphone64_x86_64".

- **Rename a paired device.** Any device you have paired with can be renamed
  on your side - "Kitchen tablet", "Work laptop" - and the name is yours
  alone: nothing is sent anywhere, the other device never learns of it, and
  clearing the name brings back the one it gave. Both the desktop and Android
  rename from the device's row.

  The two are independent on purpose. Renaming your own device later does not
  reach devices already paired with you - they keep the name they learned,
  and can relabel you themselves.

### Fixed

- A device name typed in Settings on Android was lost if you left the screen
  with Back without tapping elsewhere first, because it was only saved when
  the field lost focus. Names are saved as they are typed now, on the desktop
  too.

[1.3.3]: https://github.com/Yenis/portal-gems/releases/tag/v1.3.3

## [1.3.2] - 2026-09-14

Pair two devices without a camera between them.

### Added

- **Pair using a code.** Pairing used to mean one device photographing the
  other's screen, which rules out two desktops, a phone whose camera is
  broken, and anything without a camera at all. Now either device can show a
  one-time pairing code instead, and you type it on the other. QR pairing is
  unchanged and still the quickest way when a camera is at hand: on the
  desktop the code comes first, and on Android it sits below the QR buttons
  for when the *other* device is the one without a camera.

  The same thing crosses either way - a device name and a random 256-bit
  secret - so a device paired by code and one paired by QR are
  indistinguishable afterwards, and pairings made by earlier versions keep
  working. A typed code carries the secret through an ordinary encrypted
  wormhole rather than across the room on a screen: one guess at the code,
  and a wrong guess fails visibly on both devices. One field accepts either a
  typed code or a pasted pairing code.

### Fixed

- **A paired receive could wait for ever.** If the sending device died while
  waiting - killed, crashed, out of battery - its claim on the one-time code
  stayed on the server, and the receiver would join it and wait for a
  handshake that could never arrive. The minute-long limit on the search was
  only checked between codes, never during one, so the screen sat there until
  it was cancelled. Each attempt is now given ten seconds before the receiver
  moves on to the next code.

[1.3.2]: https://github.com/Yenis/portal-gems/releases/tag/v1.3.2

## [1.3.1] - 2026-09-11

Send a text message, on every platform.

### Added

- **Text messages.** Type a message instead of picking a file and send it with
  a one-time code, on the desktop, on Android and on Symbian. Received
  messages can be copied straight out. It is the standard wormhole `message`
  offer, so `wormhole send --text` and `wormhole receive` interoperate with it
  in both directions.

  A message travels inside the offer itself rather than over a transit
  connection, which means the relay is never involved and no IP addresses are
  exchanged. The encryption is unchanged - it is an ordinary mailbox message
  sealed with a key from the same handshake. One difference is worth knowing:
  a message is delivered by the act of offering it, so unlike a file there is
  nothing to accept or decline.

  On Symbian (PortalGems Mini 0.6.0) it is Options > Send message; a received
  message opens in a scrollable dialog and stays under Options > Show message.
  Up to 400 characters, with accented letters converted properly rather than
  mangled.

[1.3.1]: https://github.com/Yenis/portal-gems/releases/tag/v1.3.1

## [1.3.0] - 2026-09-08

PortalGems runs on Symbian. A Nokia E72 from 2010 sends and receives files
and folders with the Android app, the desktop app, and the `wormhole` CLI.

### Added

- **Symbian support (S60 3rd edition, Feature Pack 2).** A separate client
  for Symbian OS 9.3 phones - the Nokia E72, E52, E55, E5, N86, X5 and their
  contemporaries - written from the protocol specification in freestanding
  C89, with a native Avkon interface. It sends and receives single files and
  whole folders in both directions, interoperating with every other
  PortalGems platform and with any magic-wormhole client. The installable
  package is 52 KB. Developed and tested on an E72.

  It needs a self-hosted server with a cleartext `ws://` listener, because
  Symbian's TLS is TLS 1.0 with a 2009 root store and cannot reach a modern
  `wss://` mailbox. That costs the handshake nothing: the mailbox carries
  only PAKE messages and ciphertext, so an observer on that port learns which
  code slot was used and when, never the key and never the file. See
  [PortalGems on Symbian](README.md#portalgems-on-symbian) and
  [docs/SYMBIAN.md](docs/SYMBIAN.md).
- **Direct connections on Symbian**, off by default and switchable in
  Settings. On a local network the phone connects straight to the other
  device instead of relaying.

### Fixed

- **No way to remove a paired device on Android.** Removing one was possible,
  but only by long-pressing the device's name - an invisible gesture with
  nothing on screen to suggest it, so in practice the option did not exist on
  the phone while desktop had a plain Remove button. Each paired device now
  shows Send, Receive and Remove buttons on Android too.
- **The remove confirmation said nothing.** The dialog repeated the word
  "Remove" as its only text. It now explains what happens: the device is
  unpaired, and you can pair with it again later.

### Note

The 1.2.8 version number was prepared but never tagged or published, so its
two Android pairing fixes above reach users for the first time here.

[1.3.0]: https://github.com/Yenis/portal-gems/releases/tag/v1.3.0

## [1.2.7] - 2026-09-04

Received files land where you chose, and the app tells you where they really
went. A desktop fix for files turning up in a folder you never picked.

### Fixed

- **Received files could land in a folder you never chose.** On desktop, the
  installed app shared one settings profile with builds run from source, so
  anything run on the same machine could quietly repoint your download folder
  and the installed app would obey it - saving your files somewhere you would
  never think to look. The installed app now keeps its profile to itself. Your
  existing settings and paired devices carry over untouched.
- **The "file saved" screen could name the wrong folder.** When your chosen
  download folder could not be used, PortalGems saved the file to Downloads
  but still named the folder you had picked, so the file looked like it had
  gone missing. It now names the folder the file is really in, and says when
  it fell back to Downloads.
- **A completed transfer no longer fails** when the chosen download folder has
  become unwritable - the file is saved to Downloads instead, rather than the
  transfer erroring out after the data has already arrived.

[1.2.7]: https://github.com/Yenis/portal-gems/releases/tag/v1.2.7

## [1.2.6] - 2026-07-20

Send whole folders, not just single files. Pick a folder and it arrives as a
folder on the other side - subfolders and all.

### Added

- **Send a folder** on Android and desktop. Choosing a folder shows its file
  count and total size before sending; the receiver sees the same and, on
  accepting, gets the folder rebuilt in their download location (nested
  subfolders included). It uses the standard magic-wormhole directory transfer,
  so it interoperates both ways with the `wormhole` command-line client and
  other compatible apps. Same-name folders warn first - overwrite or keep both,
  just like files.
- **Desktop remembers your last send folder**: the file and folder pickers
  reopen wherever you last picked from. (Android already does this through the
  system picker.)

### Fixed

- **Desktop download location could get stuck on a temporary path** left behind
  by an earlier build, silently saving received files somewhere unexpected.
  PortalGems now ignores such a path and falls back to your real Downloads
  folder, correcting the setting automatically.

[1.2.6]: https://github.com/Yenis/portal-gems/releases/tag/v1.2.6

## [1.2.5] - 2026-07-14

Your files, your folder. Received files can now land in a folder you choose,
and PortalGems asks before overwriting anything.

### Added

- **Default download location** in Settings, on Android and desktop. Pick any
  folder for received files, or keep the default Downloads folder. If the
  chosen folder goes missing, desktop recreates it; Android (where a deleted
  folder cannot be recreated) saves to Downloads instead and says so.
- **Same-name warning**: when an incoming file's name already exists in your
  download folder, PortalGems shows the existing file's size and asks -
  overwrite, keep both, or decline. An overwritten file is only replaced after
  the transfer has fully completed, so a failed transfer never costs you the
  original.

[1.2.5]: https://github.com/Yenis/portal-gems/releases/tag/v1.2.5

## [1.2.4] - 2026-07-14

Tidier settings. The language picker is now a compact dropdown, and on Android
the theme picker is a row of gem swatches.

### Changed

- **Language selector is now a dropdown** in Settings, on both Android and
  desktop, instead of a full list - room to add more languages without a long
  scroll. On desktop it uses a custom menu that matches the app's look rather
  than the default browser control.
- **Android theme picker** switched from a labelled vertical list to a
  horizontal row of the five gem swatches, with a **Current theme** label above
  so the active theme is always named.

[1.2.4]: https://github.com/Yenis/portal-gems/releases/tag/v1.2.4

## [1.2.3] - 2026-07-13

New look. PortalGems has a new brand icon - a diamond gem inside a swirling
portal - now used everywhere the app shows its face.

### Changed

- **New app icon** on Android (launcher, adaptive, and Android 13+ themed-icon
  variants) and on desktop (window icon plus AppImage/deb/rpm, Windows .exe,
  and macOS .dmg icons).
- README: brand logo added, decorative emoji removed.

[1.2.3]: https://github.com/Yenis/portal-gems/releases/tag/v1.2.3

## [1.2.2] - 2026-07-13

Choose your server. Transfers now default to the reliable **PortalGems server**,
and when you want you can switch to the public community server (for interop
with other magic-wormhole clients) or your own self-hosted one.

### Added

- **Connection server picker** in Settings: Public, the **PortalGems server**,
  or a Custom self-hosted server (with fields for your own rendezvous and
  transit-relay URLs).
- **Secure (`wss://`) rendezvous support.** The engine now speaks TLS to the
  mailbox server (rustls + bundled roots), so hosted/self-hosted TLS servers
  work; previously only cleartext `ws://` did.
- **[docs/VPS-SETUP.md](docs/VPS-SETUP.md)** and a README section: run your own
  mailbox + transit relay on a VPS (systemd, TLS via Caddy, firewall, common
  pitfalls, verification).
- Engine, both binding layers, and both apps thread a `ServerConfig` through
  every send/receive/pair call. The magic-wormhole app id stays fixed, so any
  two clients (including the reference `wormhole` CLI) on the *same* server
  still interoperate.
- **32-bit device support:** the Android build now includes the `armeabi-v7a`
  ABI, so older phones can install (they previously failed with "app not
  supported").
- **Back navigation:** a back arrow in the header on every non-home screen (both
  apps), and on Android the hardware **Back** button / back gesture now goes
  back one page instead of leaving the app.
- On a send **connection error**, a **Change server** shortcut jumps straight to
  Settings and scrolls to the server picker.
- **First-visit server helper:** a dismissible card in Settings (reopenable via
  an info button) explaining the Public / PortalGems / self-hosted options, with
  the same explanation added as a "Choosing a server" section on the in-app "How
  it works" page.

### Changed

- When the rendezvous server is unreachable, the error is now plain-language
  and actionable ("switch servers or self-host"), in all six languages, instead
  of a raw exception string.
- **Clarified that PortalGems is not an offline / LAN-only tool** - a mailbox
  server always brokers the handshake, even for same-network transfers - in the
  README and the in-app "How it works" page (all six languages).

### Fixed

- Pairing no longer crashes: tapping **Show pairing code** threw
  "crypto.getRandomValues must be defined" because Hermes has no Web Crypto. The
  secure-random polyfill is now loaded at startup.

[1.2.2]: https://github.com/Yenis/portal-gems/releases/tag/v1.2.2

## [1.0.1] - 2026-07-12

Maintenance release. No user-facing changes; the app is functionally identical
to 1.0.0.

### Fixed

- Release pipeline now builds every platform (APK, AppImage, deb, rpm, Windows
  .exe, macOS .dmg) on native CI runners from a single tag push.

[1.0.1]: https://github.com/Yenis/portal-gems/releases/tag/v1.0.1

## [1.0.0] - 2026-07-12

First public release. Secure, direct device-to-device file transfer over the
[magic-wormhole](https://magic-wormhole.readthedocs.io/) protocol - no accounts,
no cloud, end-to-end encrypted, and interoperable with any magic-wormhole client.

### Added

- **Send and receive files** between any two magic-wormhole clients, in any
  direction, using a short one-time code.
- **Receive confirmation** - see the file name and size and accept or decline
  before any data flows.
- **Direct LAN transfers** - two devices on the same network transfer
  peer-to-peer at full speed; a public relay is used only as an encrypted
  fallback.
- **Device pairing** - scan a QR code once, then repeat transfers between your
  own devices need only a confirmation tap, with no backend involved.
- **Android share-sheet integration** - "Share -> PortalGems" from any app.
- **CLI interop** - works with the reference `wormhole` client on servers and
  laptops.
- **6 languages** - English, Deutsch, Bosanski, Russkij, Francais, Espanol.
- **5 gem themes** (Diamond, Sapphire, Emerald, Ruby, Amethyst), each in light
  and dark.
- **Built-in explainer** covering how it works and why it is safe.
- Platforms: **Android** (APK) and **desktop** (Linux AppImage, Windows
  portable .exe) built on a shared Rust engine.

[1.0.0]: https://github.com/Yenis/portal-gems/releases/tag/v1.0.0

# Privacy

Last updated: 2026-12-31

PortalGems moves files and messages from one device to another. It has no
accounts, no analytics, no advertising and no telemetry, and the people who
make it cannot read anything you send. This page says exactly what leaves
your device, who can see it, and what is kept.

## What stays on your device

Everything the app stores is stored locally and never uploaded:

- **Paired devices** - the name of each device you paired with, and the
  secret the two devices share. The two replace that secret with a new one
  after every transfer, and now and then in a chat, so for a short while a
  pairing may also hold the
  one before or the one after it. Beside it: which of the two devices
  showed the pairing code, the longest message the other device said it
  can receive, and how many transfers in a row have not reached it (to
  suggest pairing again). On Android this is held in encrypted storage
  backed by the system keystore; on the desktop it is encrypted with the
  operating system's keychain where one is available, in a file only your
  account can read; on Symbian it is in the app's private directory. On
  Ubuntu Touch, which has no such storage for apps, it is **not encrypted**:
  it is in a file that only your user account can read. Ordinary apps on
  the phone are confined and cannot reach it; an app that runs unconfined
  can, and so can anyone who has your phone unlocked.
- **Settings** - language, theme, download folder, device name, which
  connection server you chose, and whether notifications and chat are on
  (on Ubuntu Touch there are no notifications).

The app keeps no history of your transfers. On the desktop, Android and
Ubuntu Touch it notes, for each paired device, only when the last transfer
with it finished, so that the device used last is listed first; the time is never
shown, and on Symbian the order of the list does the same job. Removing a
paired device deletes its secret. Because the secret changes, a copy of
it - in a backup, say - stops working after the next transfers, and a
device restored from a backup older than its last transfer has to be
paired again. Uninstalling the app on Android removes everything above.
On the desktop, uninstalling leaves the app's profile folder behind, as
desktop programs usually do; deleting that folder removes the rest
(`~/.config/portalgems-desktop` on Linux, `%APPDATA%\portalgems-desktop`
on Windows, `~/Library/Application Support/portalgems-desktop` on macOS).
On Ubuntu Touch the app's folders may stay behind in the same way:
`~/.local/share/portal-gems.yenis`, which holds the pairings and settings,
and `~/.cache/portal-gems.yenis`.

When you share something to PortalGems on Ubuntu Touch, the system puts it
in the app's cache folder for it. PortalGems has it removed once you are
done with sending it. If the app is closed before that, it stays there until
the app is started again an hour or more later.

### Chat

Two paired devices can chat, once it is switched on in Settings on both. A
conversation is held in the app's memory and nowhere else:

- It is never written to storage, on your device or on any other. It is gone
  when the app closes, when you choose to forget it, when you remove the
  paired device, or when you switch chat off.
- No record is kept that you chatted, with whom, or when. A chat does not
  count for the "used last" order above. One trace remains: the two devices
  replace their shared secret in the first message after the app starts, and
  once a day after that, so the file the pairings are kept in shows when it
  was last changed. That tells of a chat or a transfer, not which, or with
  whom.
- On Android a chat cannot be captured in a screenshot and is not shown among
  the recent apps. On the desktop and on Ubuntu Touch it can.
- On Android a chat goes on when the screen is off or another app is in front,
  until an hour has passed without a message. A notification says that a chat
  is open, and that a message has come if one has; it never says from whom, or
  what. If you have switched on Android's own notification history, Android
  notes those two notifications there.
- On Ubuntu Touch the chat closes when you leave the app or the screen goes
  off, and opens again when you come back. If you switch on "Keep running in
  the background", it goes on for as long as on Android. Nothing on the
  screen says so meanwhile.
- On Symbian a chat goes on in the same way after the red key. When a message
  comes meanwhile, the phone says so in a short note on the screen, without a
  name or the text.

Some things are beyond the app. The other person can copy what you write, or
photograph it. A message you copy is on your clipboard, like anything else
you copy. And the keyboard of a phone may remember words you type: on Android
the chat asks it not to, but whether it obeys is up to the keyboard.

## What leaves your device

A transfer makes two kinds of connection, and nothing else in the app
contacts anything:

1. **To a connection server**, so that the two devices can find each
   other. It is told a meeting-slot number and passes a handful of small
   encrypted messages between the two devices.
2. **To the other device**, directly when the two can reach each other, or
   through a relay when they cannot.

A chat makes only the first kind: every message is encrypted on your device
and passed to the other one through the connection server. A message leaves
your device only once the other one is there to take it. For as long as a chat
is open, your device also stays connected to the server and keeps
asking it, usually every 10 to 30 seconds, which meeting slots are in use.

Your files and messages, their names and their sizes are encrypted on your
device with a key that only the two devices hold. Two paired devices also
tell each other, inside those encrypted messages, a short fingerprint of
the secret each is using, so that they can keep their pairing in step; it
reveals nothing about the secret, and no server sees it. A connection server or a
relay cannot read them. What they can observe is what any server can: the
internet address a connection comes from, when it happens, the meeting-slot
number, and - for a relay carrying a transfer - roughly how much encrypted
data passed.

From a chat, a connection server can observe for how long each device has it
open, that two addresses exchange messages, when, and roughly how long the
messages are. The slot numbers of a chat are longer than those of a transfer,
so it can tell the two apart. Slot numbers in use can be listed by anyone who
connects to the server. They are different for every message and say nothing
about who uses them.

## The servers

You choose the connection server in Settings.

### The PortalGems server (the default)

Run by the maintainer of PortalGems. It is set up to write nothing down
about the people who use it:

- No log of connections or requests is kept. Both services run with their
  logging limited to errors, and the web server in front of them has no
  access log.
- No usage statistics are collected.
- An internet address is known to the server only for as long as its
  connection lasts, because a connection cannot exist without one.
- Open meeting slots, and the encrypted messages waiting in them, are held
  until both devices are done or the slot expires, and then removed. They
  are not tied to an address.

The server's firewall keeps no log either. One thing is outside the
maintainer's control, and is said here so that this page is not more
reassuring than the facts: the company hosting the server may keep network
records of its own.

The exact setup is public, in [docs/VPS-SETUP.md](docs/VPS-SETUP.md), with
the commands to check that a server really is logging nothing.

### The public magic-wormhole server

Run by the magic-wormhole project, not by PortalGems. It can see the same
things described above; what it records is up to its operators. Chat is not
available on it.

### Your own server

If you run your own, what it records is up to you. The setup guide shows
how to run one that records nothing.

## Symbian

PortalGems Mini talks to the connection server without transport
encryption, because the phone cannot do modern TLS. Your files and
messages are still encrypted end to end, exactly as on the other
platforms. The difference is that someone watching the network between the
phone and the server can see the meeting-slot number and the timing, which
on the other platforms only the server sees. For a chat that means they can
tell what the server can: that one is open, when messages pass, and roughly
how long they are.

## Permissions (Android)

- **Internet** - to make the two connections above.
- **Notifications** and **foreground service** - to keep a transfer alive
  while the screen is off and to tell you when one ends, and to keep an open
  chat going in the same way and tell you when a message has come. What tells
  you of an end or a message can be switched off in Settings.
- **Keeping the phone awake** - only while a chat goes on in the background,
  so that it can ask for messages.
- **Camera** - asked for only when you scan a pairing QR code.
- **Storage** - on Android 9 and older only, to save received files.
  Newer versions need no storage permission.

Files are read only when you pick or share them, and written only to the
download location you chose.

## Access to your files (Ubuntu Touch)

The app runs unconfined: the system does not limit what it can reach.
Confined, it could neither send a folder you choose nor save to Downloads.
Files are read only when you pick or share them - the app's own file browser
shows names, sizes and small previews of the folder you open in it - and
written only to the download location you chose, Downloads at first.

"Keep running in the background" adds PortalGems to the system's own list of
apps that are not paused. It is off until you switch it on, and switching it
off takes the app out of the list. While an open chat goes on in the
background, the phone is asked not to fall asleep.

## Children, sale of data, third parties

There is no data to sell or share: none is collected. The app contains no
third-party trackers or advertising code. It is not directed at children
and treats every user the same way, by knowing nothing about them.

## Changes and questions

If this page changes, the date at the top changes with it, and the history
is public in the repository. Questions can be raised at
<https://github.com/Yenis/portal-gems/issues>.

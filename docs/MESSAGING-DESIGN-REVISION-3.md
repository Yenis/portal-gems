# Messaging between paired devices - design, revision 3

Status: **final for step one, agreed 2026-10-12** (branch `messaging`).
Corrected on 2026-12-29, once rotation had been built: how a chat rotates
(section 4), the mark in the message, what the app resends by itself, and
how the poll is divided (section 3). The rules of section 4 are built and
modelled. Section 14 says how far the rest has got, and section 15 lists what
still has to be verified while building.

This is the consolidated design. It stands on its own for what is to be
built. The reasoning behind each choice, and everything that was
considered and dropped, is in the three earlier documents, kept as
written:

- `docs/MESSAGING-DESIGN.md` - the first plan and the list of what can go
  wrong (its item numbers, such as "5.8", are used below),
- `docs/MESSAGING-DESIGN-REVISION-1.md` - how the mailbox behaves, the
  first draft of the explanation screen, the compliance lists,
- `docs/MESSAGING-DESIGN-REVISION-2.md` - why the server is not patched,
  the queue rules, interoperability.

Where they disagree with this file, this one is right. Rotation of the
pairing secret is designed in `docs/PAIRING-ROTATION-DESIGN.md` and is
built on master before chat.

## 1. What it is

**Two walkie-talkies, not a phone line.** Two paired devices open a chat
with each other and exchange text. It works while both have the chat open.
Nothing is delivered to a device that is not in the chat, nothing is kept,
and there are no accounts.

- **Off by default.** Switched on in Settings, which shows a disclaimer
  and a guide: how to use it, the security model, what it does not do.
- **Not on the public server.** Chat needs the PortalGems server or a
  custom one. On the public magic-wormhole server it is disabled, and the
  app says this is deliberate, to keep from overloading a server run by
  volunteers. Every description of the feature says so. What counts is the
  address really used, so a custom server with a blank rendezvous field, or
  with the public address typed in, is the public one too. The setting is
  kept while on that server, and counts again on another.
- **Switching chat off forgets every conversation** at once and cancels a
  waiting message. Switching it on always shows the disclaimer first.
- **Stock servers only.** The mailbox server is not patched or forked.

## 2. Step one

In:

- text between two paired devices, up to 400 characters a message,
- held in memory only,
- a fresh key exchange for every message,
- received and shown without a prompt while the chat is open,
- "sent" shown only when acknowledged, and a retry button on a message
  that failed,
- desktop and Android.

Out, for later: replies, reactions, editing and deleting, disappearing
messages, read receipts, typing indicator (dropped for good), photos,
files, voice notes, links that open, stored history, an outbox across
sessions, an announcement on entering the chat. Symbian gets chat on a
branch of its own taken from this one; nothing here may make that harder.

## 3. How a message travels

### Codes and slots

- A message is sent as the protocol's ordinary text offer, on a code only
  the two paired devices can derive. Nothing new goes on the wire.
- The code is derived from the pairing secret, a label of its own (so a
  chat code can never be a transfer code), **the sender's role**, and
  **the second in which the message is sent**.
- The role is recorded at pairing: the device that showed the code or QR
  is "first", the one that joined is "second". Both can send. The role
  only makes the two directions use different codes, so two people
  sending at once do not meet each other.
- Exactly: HMAC-SHA256(secret, `portalgems-chat-v1:<role>:<second>`), with
  the role as `first` or `second` and the second in Unix time. Bytes 0 to 3
  and 4 to 7, as big-endian numbers, give the two halves of the slot number
  (10,000,000 + n mod 90,000,000, and n mod 100,000,000 with its zeros), so
  nobody needs 64-bit arithmetic; bytes 8 to 17 in hex are the password,
  `xxxxxxxxxx-xxxxxxxxxx`. **Once chat is released it changes only together
  with the transfer codes** ("Versions", below): two devices that calculate
  it differently never meet, and it looks as if the other were not there.
- **Every message gets a slot of its own and no slot is used twice.** A
  retry goes out on a new slot. The limit of one message a second is what
  makes "the second" unique.
- Chat slot numbers are 16 digits (transfers use 8), so that a receiver
  holding several hundred candidate codes cannot land on a stranger's
  slot by chance. The Rust crate takes any length and the C client up to
  31 digits; the server's own limit is to be confirmed in the first
  engine step.
- Clocks may differ by 5 minutes either way.

### Sending

1. The message enters the queue. **One message is in flight at a time.**
2. The sender claims the slot and waits for the other device, for up to
   **2 minutes**.
3. Acknowledged: the message shows as sent, and the next one in the queue
   goes at once.
4. Not picked up, or failed for any reason: the message shows as failed
   with a retry button, **and every message queued behind it fails with
   it**, each with its own button.
5. A waiting message can be cancelled; it becomes a failed one. A message
   that is retried moves to the end of the conversation, where the other
   device will show it.
6. Whenever a wait ends without success, the sender **releases its claim
   cleanly**.
7. **The app resends by itself in one case only:** transfers have moved the
   secret on twice while the message waited, so the other device no longer
   looks for its code. The message then goes out again on the current
   secret, with the same identity and within the same 2 minutes. When the
   other person is simply not there, it fails with its button.
8. **Every message checks that the two devices are in step,** by the
   fingerprints in the handshake, whether or not it rotates. If they are
   not, the message and the queue behind it fail, and the chat says on both
   devices that they have to be paired again. Retry stays available and
   nothing is removed.

### Receiving

1. While a chat screen is open, the device keeps one connection to the
   server and asks for the list of slots: **every 10 seconds for one
   minute after any message was sent or received, otherwise every 30
   seconds.** Each number is one constant.
2. It computes the codes the other device could be using now - every
   second of the last 2 minutes, plus the clock tolerance - and looks for
   their slots in the list. It keeps the codes and adds the new seconds:
   for three secrets they are 2,160, too many to work out again at every
   poll on a phone. The first batch is computed in small pieces, and none
   at all while the list holds no 16-digit slot.
3. It joins only **the newest one it finds**. Anything older is a
   leftover.
4. The offer is checked **before it is acknowledged**: it must be a
   text offer, carry the chat marker, and be within this device's byte
   ceiling. Anything else - a file, a folder, an oversized or unmarked
   text - is refused, so the sender sees a failure and not "sent". The
   engine refuses what is not a text; the marker and the ceiling are
   checked in `packages/core` (`takeChatMessage`), which knows them already.
5. A message whose identity was already seen is acknowledged and not
   shown again. That is what makes a retry safe. A message whose
   acknowledgement could not be sent is shown too: it has arrived, and
   whether the sender was told is not known.
6. After a message, the device asks for the list again at once, then after
   1 second and after 2 more. Only the first message of a burst waits for a
   poll. Asking at once is not enough: the sender's next message is claimed
   up to a second later. A server that is already slow is asked only once.
7. A slot that was joined and turned out dead is remembered and skipped.
   An attempt on a slot is given up after 10 seconds in which nothing is
   heard, for the handshake and again for the message. There is no limit on
   the total: one cut off live devices on a slow server until 1.4.9.
8. **When the server is slow, the device eases off.** If a poll takes
   more than 3 seconds to answer, or gets no answer, the polling interval
   doubles, up to 1 minute, and returns to normal once replies are quick
   again. No longer than that, because a message waits only 2 minutes and
   would otherwise be missed. Section 9
   shows why: a busy server is otherwise pushed over by its own clients.

If the connection turns out to be gone when it is asked - the device slept,
or changed networks - the device connects again at once, and only then counts
the server as not answering.

Polling stops when the chat screen is left. On the desktop a chat goes on
behind other windows and minimised, and on Android with the screen off or
another app in front, for an hour after the last message (section 7; both
decided 2026-12-29). A message in flight when it stops is
cancelled, released, and marked failed.

### The message

    PGCHAT1:<identity>:<mark>:<text>

No nested JSON, so that the Symbian client can read it with what it has.
The `1` is the format's version. The identity is random and chosen by the
sender, 16 hex digits, and a retry keeps it. The mark is `r` if this exchange rotates the
pairing secret and `n` if it does not (section 4); a retry decides it
again. No timestamp travels: each device shows its own time of sending or
receiving.

### What the engine gains

- A fix for the `todo!()` that a server can trigger (5.21). Independent of
  chat, and first.
- Release on cancel, in the vendored crate. Paired transfers gain from it
  too.
- A poll, as three calls: open a connection, list its slots, close it.
  When to ask, easing off, and matching the list against the codes are in
  `packages/core`, where both apps share them and they can be tested as
  plain functions. Only the chat on screen polls, so there is one such
  connection at a time.
- A chat receive that hands over the message before acknowledging it, so
  that the app can refuse it, or store a rotation first. Today a text is
  acknowledged as soon as it is read.

Sending needs nothing new: it is a paired connection
(`paired_connect_send`, which carries the fingerprint and the wish to
rotate) and `send_text` on it.

### Versions

What two devices need before they meet cannot be agreed between them, and is
fixed: the server, the secret, the codes, and how long a sender waits against
how far back a receiver looks. Everything after that can change from one
release to the next, because the handshake comes before the message: a newer
version says there what it can do, and an older one passes over what it does
not know. That is how secret rotation was added in 1.4.8, and how replies or
photos would be.

Decided on 2026-12-29:

- **The transfer codes change once, in the release that brings chat,** and
  again at 2.0.0. There are few users yet, so this is the time for it. The
  chat codes start with that release and change with the transfer codes
  from then on.
- **A device going back to an older version is not supported.** If that
  breaks a pairing, the two devices are paired again.

What the change means for a pair where only one device has been updated:
paired transfers and chat do not work until the other is updated too, and
neither can it be paired anew. One-time codes keep working between all
versions. Nothing has to be paired again once both are updated, since a
pairing keeps the secret and not the codes. (Only a pairing from before
1.4.8 has to be, and only for chat: section 4.)

As built (2026-12-30), for 1.5.0 and PortalGems Mini 0.15.0:

- A transfer code is taken from
  `HMAC-SHA256(secret, "portalgems-code-v2:<bucket>:<attempt>")`, the attempt
  always included. Its shape is unchanged.
- An invitation starts with `PGPAIR2:` instead of `PGPAIR1:`. A new version
  that meets an old invitation says that the other device needs the update;
  an old one says that it is not an invitation.
- The pairing handshake is always a message.
- Both sides of a paired connection send their rotation record. One without
  it is treated as out of step.
- After three tries that found nothing, the app suggests updating both
  devices before pairing them again.

## 4. What chat needs from pairing

- **A role and the device's byte ceiling in the pairing record**,
  exchanged at pairing. They are added by the rotation work on master, so
  the record changes once.
- **A pairing made by a version without them cannot chat.** The app says
  so and asks for the two devices to be paired again.
- Because the ceiling is exchanged at pairing, a sender always knows it
  before the first message.
- **Rotation.** Every completed paired transfer rotates the secret, a text
  outside chat included. Chat rotates when one is due, and only when it can
  do so without holding anything up; the rules are below.
- With rotation a device may hold up to three secrets for a pairing, so a
  receiver computes its candidate codes for each of them.

### How a chat rotates

Rotation is safe only while one exchange per pairing touches the secrets at
a time. A transfer sees to that by holding the pairing's turn from before
it claims its code until it is complete. A chat message cannot: it may wait
2 minutes while the same device goes on receiving, both people may send at
once, and a file may be on its way beside them. So a chat holds the turn
only while it really rotates, and **a message that cannot rotate is
delivered without**. A transfer never delays a message.

- **When one is due:** on the first message since the app started, and
  again once 24 hours have passed since the last rotation with that device.
  A completed transfer is a rotation too. The time is kept in memory only.
- **Either device may ask.** The first messages of two people may cross:
  both are then delivered without rotating, and the next one asks again.
- **The receiver** takes its turn before it joins, if it is free, and says
  in the handshake whether it got it. It gives the turn back at once if the
  sender does not want to rotate.
- **The sender,** once the two have met, rotates only if the receiver can,
  its own turn is free, and **none of the secrets it holds has changed**
  since it claimed the code. It stores the handshake and marks the message
  `r`. Otherwise it stores nothing and marks it `n`.
- **The receiver stores the handshake once the message has arrived, and
  then acknowledges.** A transfer's receiver stores as soon as the two have
  met; here that is too early.
- A receiver that said it cannot rotate refuses an `r`. A repeated
  message marked `r` still rotates; it is only not shown again.

Two of these were found by playing the sequences, and each breaks the
pairing without its rule:

1. *A message meets B, and B gives up before A acts on it. A sends a file; B
   completes it and its acknowledgement is lost. A acts on the message's
   handshake.* A's base is still the same, so checking only that would let
   the handshake replace the candidate B has moved to.
2. *A sends a file. B completes it, and A has not yet read the
   acknowledgement. B finds an older message of A's on its previous secret
   and stores its handshake at once.* That drops the secret A is about to
   move to.

The rules are `packages/core/src/chatrotation.ts`.
`__tests__/chat-rotation-model.test.ts` plays every sequence of overlapping
exchanges through them, with the checks of the rotation model
(`docs/PAIRING-ROTATION-DESIGN.md`, section 16): any three open at once,
which includes a message each way beside a file, and any two with a thief
who copies the secrets and takes part. Any three with a thief takes most of
a minute, so it runs on request (`MODEL_FULL=1`); it passed on 2026-12-29.
Rules broken on purpose, the two above among them, are caught.

## 5. The numbers

| What | Value |
|---|---|
| Typed length | 400 characters |
| Byte ceiling, desktop and Android | 2,000 bytes for the whole message |
| Byte ceiling, Symbian | what the phone announces at pairing; 1,000 bytes today |
| Sending | 1 message per second |
| Wait for the other device | 2 minutes |
| Polling | every 10 s for a minute after any message, otherwise every 30 s |
| Easing off | a poll slower than 3 s doubles the interval, up to 1 minute |
| One attempt on a slot | given up after 10 seconds of silence, for the handshake and again for the message |
| Asking again after a message | at once, after 1 s, after 2 s more |
| Answer from a device that was met | 30 seconds, then the message fails; the 2 minutes are only for it to turn up |
| Rotation due | on the first message since the app started, then every 24 hours |
| Clock tolerance | 5 minutes either way |
| Conversation in memory | the last 500 messages per paired device; the oldest drop off and the screen says so |
| Slot number | 16 digits |

All of these are single constants. The ceiling and the 500 may change.

A message too long for the device it is going to is refused at the
sender, before sending, with the reason.

## 6. What a message may contain

Text. Line breaks are kept. Control characters and direction-override
characters are stripped on receipt, and from what is typed, so that both
people see the same. The plain direction marks that Arabic and Hebrew need
stay. Nothing in a message is a link,
nothing is rendered as markup, nothing is fetched. A message can be
copied to the clipboard.

## 7. On the device

- **Memory only.** No message, draft, log line or crash report with
  message text reaches disk. On the desktop nothing goes to localStorage.
- **Forgotten when the app's process ends.** Not on leaving the chat
  screen, not in the background. Conversations with several devices can
  be held at once.
- **Android can end a background app without asking,** and the
  conversation goes with it. The disclaimer says so plainly.
- **The desktop asks once on quit** when a conversation has messages, or
  something typed and not sent.
- **"Forget this conversation"** in the chat clears this side only
  (decided 2026-12-29).
- **Screenshots and the recent-apps preview are blocked in the chat on
  Android.** The desktop is left as it is.
- **The keyboard is asked to learn nothing** from what is typed in the chat on
  Android. Whether it obeys is up to the keyboard.
- **On Android an open chat goes on in the background,** sending and
  receiving, until an hour has passed without a message; then it is left, and
  opened again when the user is back. Android allows this only with a
  notification, so there is one for as long as it lasts, with a button that
  closes the chat (decided 2026-12-29; before that, leaving the app left the
  chat, and the screen was kept on). Swiping the app away ends it and forgets
  every conversation.
- **Removing a pairing** drops its conversation at once. It is also the
  only block there is, and it is reachable from inside the chat.
- **Chat does not touch the "last used" time** of a paired device. That
  value is written to disk and would record when two people last talked.
- **A rotation does leave a trace.** It stores a new secret, so the file
  the pairings are kept in shows when it was last changed: that there was a
  chat or a transfer, not with whom. Accepted, since the alternative is not
  to rotate; `PRIVACY.md` says so.
- **An unanswered message does not count towards the hint to pair again**
  that follows three transfers in a row that never met. In a chat it
  mostly means that the other person is not there. A message that meets the
  other device clears that count. The words on a failed message may name
  pairing again as one possible cause.
- **The notification says "Chat is open" or "New message"** and never from
  whom or what. The second makes a sound, and does not appear if notifications
  are switched off in Settings. There is none on the desktop.
- A transfer and a chat with the same device can run at once.
- A peer with chat switched off and a peer that is not there look the same:
  the message times out. So does a pairing so far out of step that the two
  never meet; one where they still do is found out at once (section 3).

## 8. The server

- Stock `magic-wormhole-mailbox-server`, as documented in
  `docs/VPS-SETUP.md`.
- **Its slot list stays on.** The poll depends on it.
- **Someone else on a slot (5.11) is accepted.** A stranger who watches
  the list can make one exchange fail, cannot read or forge anything, and
  the retry covers it. It is the one problem left open by not patching
  the server.
- **The database is in memory** (`--channel-db=:memory:`, an ordinary
  option), and the service may not swap (`MemorySwapMax=0`). Section 9 is
  why; it also means waiting ciphertext never rests on a disk. No memory
  filesystem is needed for it, and one in `/run` would share its small space
  with the system. A restart then loses the slots in flight, which
  costs the people in them one retry. `docs/VPS-SETUP.md` gets the same
  advice for anyone running their own server.
- The "keeps no logs" checks are run again after any change.

## 9. Measurements (2026-10-12)

`scripts/mailbox-load.py` loads a local stock server the way open chats
would: two polling connections per chat, a share of chats with a sender
waiting unanswered, and full message exchanges at a set rate. It speaks
the server's protocol with made-up bodies, so no cryptography is involved.
The file's header says how to run it. It refuses any server that is not
on the same machine.

Run on a laptop (8 cores, of which the server uses one; NVMe disk; server
0.8.0), with no TLS and no Caddy in front. **The figures show the shape,
not what the VPS will do.**

**Messages are the expensive part, and the disk is the limit.**

| Database on | Messages per second | Time per message | Server CPU |
|---|---|---|---|
| disk | 10 | 0.2 s | 35% |
| disk | 20 offered, 10 carried | 20 s and rising | 51% |
| memory | 20 | 0.05 s | 48% |
| memory | 76 | 0.05 s | 82% |
| memory | 200 offered, 38 carried | 17 s and rising | 100% |

On disk the server stalls at about 10 messages a second with half its
processor idle: it is waiting for the disk. In memory it carries about
seven times that before the processor is the limit.

**Polling is cheap until there is a lot of it.** Polling only, every 10
seconds, one chat in ten with a sender waiting:

| Chats | Connections | Polls per second | Typical reply time | Server CPU | Memory |
|---|---|---|---|---|---|
| 1,000 | 2,100 | 200 | 27 ms | 31% | 93 MB |
| 4,000 | 8,400 | 490 of 840 wanted | 5.7 s | 90% | 221 MB |
| 8,000 | 16,800 | 354 of 1,680 wanted | 5.4 s | 99% | 237 MB |

The ceiling is around 400 to 500 polls a second. Every reply carries the
whole list, so the cost of a poll grows with the number of slots in use.

**Both together**, database in memory, every chat polling every 10
seconds and sending 4 messages a minute:

| Chats | Reply time | Time per message | Server CPU |
|---|---|---|---|
| 500 | 2 ms | 0.03 s | 55% |
| 1,000 | 9 ms | 0.07 s | 89% |
| 2,000 | 1.3 s | 16 s | 100% |

With the database on disk the same mix was fine at 100 chats and had
collapsed at 500.

What follows from it:

1. **Put the database in memory.** It is the difference between roughly
   a hundred busy chats and several hundred, for one option on the
   command line.
2. **On this evidence one small server carries some hundreds of chats
   that are all busy at once**, and more that are idle at the 30-second
   poll. That is ample for now and not unlimited.
3. **Overload is not graceful.** Past the limit, exchanges time out, the
   ones that time out leave their slots behind, the list every poll
   returns grows from a few kilobytes to over a hundred, and that slows
   everything further. So the clean release is not a nicety, and clients
   ease off when the server is slow (section 3).
4. The numbers to repeat on the real VPS, through Caddy, before release.
   (Done, below.)

**On the PortalGems server** (2026-12-30; one processor, 856 MB, about
360 MB of it available). `scripts/server-load-test.sh`, run on the server
itself against a second mailbox with its database in memory and a second
Caddy. Every chat polls every 10 seconds and sends 4 messages a minute:

| Chats | List reply, typical / 95% | Message, typical / 95% | Mailbox CPU | Caddy memory | Least free memory |
|---|---|---|---|---|---|
| 50 | 1 / 2 ms | 0.02 / 0.03 s | 4% | 66 MB | 338 MB |
| 100 | 1 / 3 ms | 0.02 / 0.04 s | 6% | 88 MB | 306 MB |
| 250 | 1 / 5 ms | 0.02 / 0.05 s | 16% | 159 MB | 212 MB |
| 500 | 2 / 196 ms | 3.3 / 17.8 s, and 960 errors | 15% | 207 MB | 67 MB |

- **250 busy chats pass easily,** the mark set for this release being
  replies under a second.
- **500 do not, and it is most likely memory, not the processor,** which was
  mostly idle. Caddy needs the most of it, and more with every connection.
  The test's own load and the second Caddy and mailbox shared that memory,
  so the real server should carry somewhat more. More memory is the first
  thing to buy if it is ever needed.
- The times are on the machine itself, without TLS and without the
  distance to the user.
- **The easing-off numbers stay** (3 seconds, 1 minute). A poll was answered
  within 0.04 s at 250 chats, so the server alone never reaches 3 seconds in
  normal use, while a lower limit would mistake a slow connection for a slow
  server. An overloaded server mostly refuses or drops connections, and a
  poll without an answer eases off as well.

## 10. Tests

Every step of the build ships with its tests. What is wanted in total:

- **Derivation:** chat codes pinned by literal vectors in `packages/core`
  and again in `native/wormhole-mini`, checked against an independent
  implementation, as the pairing codes are. Direction, second, slot
  length, and no overlap with transfer codes.
- **Rules as pure functions in `packages/core`,** each with its table:
  candidate codes and "newest only", the queue (one in flight, fail
  together, cancel, retry keeps the identity), the duplicate filter, the
  message format and its refusals, the limits, the poll timing, the
  stripping of characters.
- **Engine:** unit tests for release on cancel, the poll, and the chat
  receive refusing a file, a folder, an unmarked text and an oversized
  one before any acknowledgement; round trips for a message, a retry and
  two devices sending at once, on the in-process server.
- **A command-line chat example** beside `send` and `recv`, so two
  terminals can talk and a script can drive either end.
- **Desktop smoke modes** for two instances with separate profiles: open
  a chat, send, receive, a peer that is absent, retry, both sending at
  once, leaving and returning.
- **Android:** the pure logic under Jest, which first needs the native
  modules mocked (`docs/BACKLOG.md`); the chat screen driven on a device
  through adb, as the receive flows were.
- **Across platforms:** desktop to Android in both directions over the
  live PortalGems server, and later Symbian.
- **The failure list:** each numbered item of section 5 of the first
  document gets a test or a written reason why it cannot have one.
- **Load:** `scripts/mailbox-load.py`, rerun when the polling numbers or
  the server change.

## 11. Words

- The explanation screen: `explainChat` in the translations. It began as
  revision 1, section 7, and says what was built since: the polling, that a
  conversation outlasts leaving the chat, that a message passes through the
  server, and that a stranger there can get in its way.
- The disclaimer shown when chat is switched on: `settings.chat` in the
  translations, with a link to the explanation.
- The guide: `guide.chatTitle` and `guide.chatBody`. The Symbian help text
  follows when Symbian gets chat.
- `PRIVACY.md` and the README have a section on chat each.
- Every string goes into `en.json` first and then all five translations.

## 12. Compliance

Revision 1, section 8 has the lists: what the feature must have, and what
it must never have. Step one needs nothing removed.

- Server in Germany, maintainer in Bosnia and Herzegovina. The server
  stays where it is until someone qualified says otherwise (revision 2,
  section 10).
- **A paid or premium version would weaken the "free and non-commercial"
  position** that the EU classification rests on, for the whole app. Not
  a blocker; a question for the lawyer.
- A lawyer in Bosnia and Herzegovina is consulted before release.

## 13. Deferred, with where it is written down

- Features beyond step one: first document, section 6.
- Symbian: its own branch. Its client does one exchange at a time, so
  sending and receiving at once needs a design of its own (revision 2,
  section 7).
- A custom server, as part of a possible premium product: revision 2,
  section 9.
- Hiding the slot list, a verification string, stored history: first
  document, section 6.

## 14. Order of work

On master first:

1. Fix the `todo!()` in the vendored crate.
2. Rotation of the pairing secret, from its own document, with the role
   and the byte ceiling added to the pairing record.

Then on this branch, one step and one commit at a time, each with its
tests:

3. Release on cancel, in the Rust crate. (1 to 3 are done and released, 3
   from master.) Then the rules of rotation in a chat, with their model
   (section 4).
4. The poll in the engine, through both bindings. (Done.)
5. Chat codes and the other rules in `packages/core`. (Done. The vectors in
   `native/wormhole-mini` come with Symbian's own branch.)
6. The chat receive in the engine; the command-line example. (Done.)
7. The setting, the disclaimer, and the refusal on the public server. (Done.)
8. The desktop chat; its smoke modes. In two commits: the part that runs a
   chat, `packages/core/src/chats.ts`, with the desktop's engine calls and
   the smoke script; then the screen, the question on quit, and
   forgetting. (Done.)
9. The Android chat. (Done.)
10. The explanation, the guide, `PRIVACY.md`, the README. (Done.)
11. The load test against the real VPS; the database moved to memory. (Done.)
12. The new transfer codes (section 3, "Versions"), in `packages/core` and
    `native/wormhole-mini` at once, with new vectors in both. What only
    served older versions goes with it: the pairing handshake as a file, and
    peers that do not rotate. The release notes say that both devices need
    the update. **PortalGems Mini has to be released together with the
    apps,** or a Nokia can no longer exchange files with a paired device.
    (Done.)

Then chat for Symbian, on its own branch.

## 15. Still to verify while building

Nothing here is undecided; these are facts the design assumes and nobody
has checked yet.

1. **The server's limit on the length of a slot number.** The 16-digit
   chat slots depend on it. Checked in the first engine step; if the
   limit is lower, the slot number shrinks to fit. **Verified:** the stock
   server 0.8.0 allows 40 digits, and a message crossed on 16.
2. **That other wormhole clients ignore an extra field in the handshake's
   version record,** which the rotation request relies on. Part of the
   rotation work on master. **Verified** for older versions of PortalGems;
   only paired devices meet on chat codes.
3. **The measurements on the real VPS, through Caddy,** before release.
   **Done,** section 9.
4. **The easing-off numbers** (3 seconds, 1 minute). Starting values, to
   be adjusted against that same test. **Kept,** section 9.

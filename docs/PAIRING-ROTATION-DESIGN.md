# Rotating the pairing secret - design

Status: **design agreed 2026-10-12; the rules verified by the model
2026-12-24** (section 16); **built on the desktop, Android and Symbian
2026-12-25** (steps 2 to 6, at the end of section 16). The tests that need
real devices are listed in `docs/PAIRING-ROTATION-TESTING.md`. Sections 14, 15 and 16 record what was decided
after the first draft and take precedence over the sections they name. The
rules in section 6 are the draft; the verified ones are in section 16.

## 1. The problem

Pairing gives two devices one 32-byte secret, and it never changes. Every
paired transfer derives its one-time code from that secret and the clock
(`packages/core/src/pairing.ts`). So anyone who obtains a copy of the
secret - from a stolen or copied profile, a backup, malware, a device sold
without being wiped - can, for as long as the pairing exists:

- pose as either device to the other,
- pick up a paired transfer meant for one of them, by being first on the
  code,
- send a file or message that arrives as if from the paired device.

Nothing tells the two real devices that this is happening. The only cure
today is to remove the pairing and pair again, which nobody does without a
reason.

What already limits it: the secret is in protected storage (Android
keystore; the operating system's keychain on the desktop, where there is
one), and whoever can read it can usually read the device's files too.
Recorded past transfers stay closed even with the secret, because each
used its own key exchange. Neither is a reason to leave it.

## 2. What rotation should achieve

- **A stolen copy stops working by itself.** After the two real devices
  have completed a transfer or two, the copy is useless, without anyone
  doing anything.
- **Using a stolen copy has a cost for the thief.** If the copy is used,
  the real devices end up out of step with each other instead of carrying
  on as if nothing happened.
- **No pairing is ever broken by an ordinary failure:** a lost
  acknowledgement, a cancelled transfer, a crash, a flat battery.
- **Devices that do not know rotation keep working** with devices that do.

Not goals:

- Protecting against someone who holds the device, unlocked, now. They
  have the current secret.
- Protecting against a thief who sits in the middle of **every** exchange
  from the moment of the theft. They can follow each rotation. Missing a
  single exchange locks them out.

## 3. The idea

Deriving the next secret from the current one alone is worthless: a thief
with a copy computes the same next secret, and the one after.

Every completed wormhole produces a session key that only the two devices
in that exchange know. It comes out of the key exchange, not out of the
pairing secret, and someone merely holding a copy of the secret cannot
work it out, even having recorded the traffic. So:

    next secret = HMAC-SHA256(current secret,
                              "portalgems-rotate-v1" || value from session key)

where the value is derived from the wormhole's session key under a label
of our own (the crate exposes the key for exactly this: `Wormhole::key`,
"can be used to derive sub-keys"). A thief who was not in that exchange
cannot follow.

## 4. Why it is hard

The two devices must move to the new secret together, and over a network
there is no "together". Whatever message ends the exchange can be lost,
and then one side believes the transfer finished and the other does not.
Example: the phone sends a file; the laptop receives it and moves on; its
"got it" is lost; the phone thinks the transfer failed and stays. They now
derive different codes and never meet again.

No protocol removes this. It can only be absorbed: a device that is unsure
which secret the other is on keeps both until it finds out. All of the
design is in getting that exactly right, through every lost message and
every crash.

## 5. The two rules everything must obey

1. **A device never sends on a secret unless it has evidence the other
   device holds it.**
2. **A device never forgets a secret the other might still send on.**

A design that keeps both can never break a pairing through an ordinary
failure. A design that breaks either can.

## 6. Two ways to do it

### A. Store before proceeding

Both devices compute the candidate next secret as soon as the handshake
completes, and **store it before any payload moves**. Then a completed
transfer is evidence: if the payload arrived, the sender had stored the
candidate first; if the acknowledgement arrived, so had the receiver.

Draft rules (unverified). A device holds up to three secrets for a
pairing - `old`, `base`, `candidate` - sends on `base`, and looks for the
other device on all three:

- **Handshake completes on a secret H.** `base` becomes H, `candidate`
  becomes next(H, session key), replacing any earlier candidate. Stored
  before anything else happens.
- **The transfer completes.** `old` becomes `base`, `base` becomes
  `candidate`, `candidate` is cleared.
- Anything else - cancelled, declined, failed, crashed - changes nothing
  further.

What that gives: after one completed transfer the thief's copy can no
longer receive anything; after a second it cannot send either.

What it needs: the engine must let the app store between the handshake and
the payload, on both sides, for every kind of paired transfer. Today it
does not. A send runs from code to completion in one call, and a received
text is acknowledged inside the engine before the app sees it
(`native/magic-wormhole/PORTALGEMS-PATCH.md`, "A text offer is
acknowledged and the wormhole closed before it is handed back"). So the
engine's paired calls would be split in two: open and hand back the value,
then carry on. The same in the Symbian client, which is sequential and
should find it easy.

### B. Announce, then adopt

The candidate is computed and stored whenever convenient, and not used.
At the **next** handshake each device says, inside the encrypted part of
the handshake, which candidate it holds. Only when both announce the same
one do they adopt it.

What that gives: correctness does not depend on when anything is written
to disk. What it costs: the copy dies one exchange later than in A, there
are more states to get right, and both engines must carry an extra field
in the handshake.

### Leaning

A, because it has fewer states and locks a copy out sooner. But neither
has been checked, and the choice should be made by the model in section
10, not by preference.

## 7. Which exchanges rotate

- Every completed paired transfer, in either direction: file, folder,
  several files, text.
- Not a transfer over a typed one-time code. That involves no pairing.
- The pairing handshake itself: open. It is the first exchange on the
  secret and could be the first rotation.
- A planned chat feature would complete many exchanges a minute. Whether
  it rotates on each, or at most once per some interval, is open: every
  rotation is a chance to exercise the hard cases.

## 8. Devices that do not know rotation

A pairing only rotates when both devices have said they can. The wormhole
handshake already carries an application version record that each side
sends the other, encrypted; a field there announces rotation. Until both
have announced it in the same exchange, the secret stays as it is, and a
device on an older version notices nothing.

That would let existing pairings start rotating at their first transfer
after both devices are updated, without pairing again. To be confirmed:
that the Python reference client and other wormhole clients ignore an
extra field there, as the protocol says they should.

## 9. What can go wrong

1. **Out of step looks exactly like "not there".** If two devices ever do
   end up on different secrets, each simply never finds the other: a paired
   send times out, as it does when the other device is switched off. There
   is no error to show. Options: suggest pairing again after several
   failures in a row; or keep a separate value from the original pairing,
   used for nothing but letting two devices tell each other "we are out of
   step" - which a thief could use to raise false alarms and nothing more.
   Open.
2. **A restored or copied app folder.** This is not about accounts; there
   are none. The desktop app keeps its paired devices in a file in its own
   data folder on that computer (`~/.config/portalgems-desktop` on Linux).
   Operating systems copy such folders: a system backup that is later
   restored, a disk cloned to a new machine, a migration assistant. The
   copy holds the secret as it was on the day of the backup. Today that
   keeps working. With rotation the two devices have moved on since, so
   the restored computer is out of step and must pair again. That is
   correct - a restored copy is exactly what a stolen copy looks like -
   but users will meet it. Android is not affected: the app is excluded
   from Android's backups. Symbian is, if `pairs.txt` is restored from a
   phone backup.
3. **The write itself.** The stored secret must change in one step, never
   half-written: a temporary file and a rename on the desktop
   (`paired-devices.bin`), one commit on Android, and on Symbian a
   replacement of `pairs.txt` that survives the battery coming out.
4. **A crash between the handshake and the write** (approach A). The
   device comes back without the candidate while the other has it. Rules 1
   and 2 must cover it; the model must show they do.
5. **More codes to look for.** A receiver checks every code of every
   secret it holds: up to three secrets where there is one today, each
   with nine codes. With today's one-connection-per-code polling that
   triples the worst case. Likely order: `base`, then `candidate`, then
   `old`.
6. **Three implementations.** `packages/core` (the rules, shared by the
   desktop and Android), the Rust engine (the value from the session key,
   and the split calls) and `native/wormhole-mini` in C. The rules and
   their test vectors must be identical in TypeScript and C, as the code
   derivation already is.
7. **Someone holding the copy uses it first.** They complete an exchange
   with device A; A moves on with them. Depending on which secret A still
   holds, the real device B either pulls A back into step - dropping the
   thief - or is left out of step (item 1). Both are acceptable outcomes;
   neither is silent success for the thief for long.
8. **Clock, attempts and buckets** are untouched: rotation changes which
   secret goes into the derivation, not the derivation.

## 10. How it is to be verified

Before any app code: a model of the rules as a pure state machine in
`packages/core`, with a test that plays every sequence of events for
several exchanges - transfer completes, acknowledgement lost, cancelled
before the payload, crash before the write, crash after it, on either
device, in either direction - and asserts after each one that:

- the two devices still share at least one secret that one of them sends
  on and the other looks for (rule 1 and rule 2 held), and
- a copy taken at any point stops being accepted within a stated number of
  completed exchanges.

If draft A fails the model, the rules change or B is taken. The same
sequences then become test vectors for the C implementation.

## 11. Riding along

The pairing record changes for rotation, so two things a planned chat
feature needs could be added in the same change, to avoid changing the
record twice. Proposed, not decided:

- **A role**, fixed at pairing: the device that showed the code or QR is
  "first", the one that joined is "second". It lets later features derive
  different codes for the two directions.
- **Limits the device announces at pairing**, such as the longest text it
  can receive (Symbian's buffer is 1000 bytes).

## 12. Open questions

1. Approach A or B - after the model.
2. What the user sees when a pairing is out of step (9.1).
3. Does the pairing handshake count as the first rotation?
4. How often a chat would rotate.
5. Is `old` dropped only by the rules, or also after some time?
6. Do the role and the limits ride along (section 11)?
7. Symbian: in the first version of rotation, or after the other two?

## 13. Likely order of work

1. The model and its tests (section 10). Decide A or B.
2. The engine: the value from the session key, and whatever the chosen
   approach needs of the calls. Both bindings.
3. `packages/core`: the stored record, the rules, the candidate order.
4. Desktop, then Android: storage and the paired flows.
5. `native/wormhole-mini` and the Symbian app, against the same vectors.
6. Privacy page, explainer and guide: what pairing now does.
   `docs/ARCHITECTURE.md` and the README's security model: the same, and
   what a restored app folder leads to (section 14).

## 14. Decided since the first draft (2026-10-12)

Settled while the chat feature was being designed on the `messaging`
branch (`docs/MESSAGING-DESIGN-REVISION-3.md` there). Recorded here
because that branch's documents are not on master.

- **Rotation is built on master first,** for every paired transfer. Chat
  builds on it afterwards.
- **Every completed paired transfer rotates,** a text included (section
  7).
- **The role and the byte ceiling do ride along** (section 11, open
  question 6). The pairing record gains both in this work, so it changes
  once. The role is "first" for the device that showed the code or QR and
  "second" for the one that joined. The ceiling is the longest text the
  device can receive: 2,000 bytes on the desktop and Android, 1,000 on
  Symbian today.
- **Pairings made before this work have no role.** Chat will refuse them
  and ask for the devices to be paired again. Whether rotation itself
  needs a new pairing, or can start on an existing one as section 8
  suggests, is still open.
- **Chat will not rotate on every message** (open question 4). It rotates
  once per new chat, when either device asks for it during the handshake,
  and asking means both rotate. So the mechanism must support two modes:
  rotate always, as transfers do, and rotate only when one side asks.
- **Before this work, and independent of it:** the `todo!()` in the
  vendored crate's `Wormhole::receive`, which a server can trigger by
  sending a message whose phase is not a number.

Then, the open questions of section 12, all answered:

- **Approach A,** store before proceeding (question 1). The engine's
  paired calls are split so the app can store the candidate between the
  handshake and the payload. Condition: the model of section 10 is built
  first, and if A's rules fail it, B is taken instead.
- **Out of step** (question 2): after three paired transfers in a row
  have failed with a device, the failure message adds a hint - if the
  other device is on and nothing arrives, pair again. A separate channel
  for saying "we are out of step" is not built; it can be added later.
- **The pairing handshake is the first rotation** (question 3), for new
  pairings where both devices support rotation. A photo of the pairing
  QR code is then useless once pairing has completed.
- **`old` is dropped by the rules only,** never by time (question 5). A
  time limit could break a pairing by itself. So rotation protects
  pairings that are used.
- **Existing pairings start rotating by themselves** at the first
  transfer after both devices are updated. No new pairing is needed for
  rotation; only chat needs one, for the role.
- **Symbian comes after the desktop and Android** (question 7), as the
  next steps, against the same test vectors, in the same release if it
  can be. Rotation is negotiated, so a phone without it keeps working
  meanwhile.
- **Only a completed transfer rotates.** Cancelled, declined or failed
  changes nothing further.
- **The two modes are signalled in the handshake's version record:** each
  device says whether it supports rotation and whether it wants one now.
  A rotation happens when both support it and at least one wants it.
  Transfers always want one; chat wants one for a new chat.
- **A restored app folder** (9.2) is not explained inside the app. It is
  documented in the repository when rotation is built: in
  `docs/ARCHITECTURE.md` with the pairing notes, and in the README's
  security model. In the moment, the hint above is what the user sees.

Nothing in this design is undecided now. What remains is to verify it:
the model first, and that other wormhole clients ignore the extra field
in the version record.

## 15. Decided on 2026-12-23, before work started

Reviewed again after 1.4.7, an audit of pairing on all three apps. The
order of work (section 13) and everything in section 14 stand. Added:

- **Two prerequisites, each its own commit, before the model:**
  1. The `todo!()` in the vendored crate (section 14). Done: the fifth
     patch in `native/magic-wormhole/PORTALGEMS-PATCH.md`. It came with
     `native/wormhole-core/src/test_mailbox.rs`, an in-process mailbox
     server for the engine's tests, which step 2 below builds on: the
     split calls and the nameplate list can be tested without a network.
  2. **Pairing storage that cannot lose a write.** Two gaps that are
     harmless today and would break pairings once a write carries a
     secret. The desktop overwrites `paired-devices.bin` in place
     (section 9.3 asked for a temporary file and a rename). And every
     save on the desktop and Android reads the whole list and writes it
     back with nothing ordering the saves, so a rename, `markDeviceUsed`
     and the 1.4.7 "same device?" replacement can overwrite each other;
     today that loses a rename, with rotation it could lose a secret.
     Writes become atomic and one at a time first, so the model can take
     them as given. Done: `deviceStore` in `packages/core/src/devicestore.ts`
     orders the changes and never writes over a list it could not read;
     the desktop writes a temporary file and renames it, Android saves
     with `commit()`.
- **A nameplate list in the engine** (section 9.5), in step 2. Three
  secrets with nine codes each are 27 server connections per pass on the
  desktop and Android, where every code is a fresh connection. Symbian
  already asks for the server's nameplate list once on one connection and
  joins only codes that exist; the Rust engine gains the same, while its
  paired calls are being split anyway.
- **No device identity on the wire.** Pairing the same device again is
  handled by the 1.4.7 question (the name the device gave, confirmed by
  the user), and that is how re-pairings for chat (section 14: pairings
  made before this work have no role) will avoid leaving dead entries.
- **Before the model is written,** its events and the exact checks it
  makes are agreed first, so that "it passes" means the same thing to
  both of us.

## 16. The model, and the rules it verified (2026-12-24)

Built as section 10 asked: `packages/core/src/rotation.ts` holds the rules,
as the functions the apps will call, and
`packages/core/src/__tests__/rotation-model.test.ts` plays them. The events
and checks were agreed before it was written.

**How it works.** Secrets are small numbers; a new candidate is a number
not used before, standing for "derived from a session key nobody else
has". The test applies every event in every state, renumbering secrets so
that equal states are recognised, until no new state appears. So every
sequence of any length is covered, not a fixed depth: about 4,800 states
for each receiving order, four in five of them after a thief's exchange.

**Events.** One exchange at a time, sender X and receiver Y, in either
direction. X sends on its base; Y meets it if it looks for that secret.
Then, each step optional (stopping anywhere is a crash, a lost message, a
cancel or a decline) and in any order the prerequisites allow: X stores
the handshake, Y stores the handshake, the payload arrives (only after X
stored), Y stores the completion, the acknowledgement arrives, X stores the
completion (only after the acknowledgement). Both receiving orders are
played: the completion stored before the acknowledgement, and after it. At
any point a copy of either device's secrets can be taken; when no exchange
runs, the thief can take part in one with either device, as sender or
receiver, on any secret it holds, claiming any fingerprint it can make.

**Checks.**

1. Both directions work: each device's base is among the secrets the other
   looks for. Section 10 asked for one direction; one would let a
   device's sends fail until the other happened to send, and trip the
   pair-again hint of section 14 for no reason.
2. An exchange that completes on both devices leaves them holding the
   same secrets, whatever failed before it.
3. A copy dies. Counting exchanges that complete on both devices and
   whose handshake came after the copy: after one, neither device sends on
   a copied secret; after two, neither looks for one.
4. A thief who uses the copy does not stay in: either the two devices can
   no longer meet (out of step, the accepted outcome), or once they have
   completed two exchanges with each other, check 3 holds again.
5. No device holds more than three secrets.

Each check is shown able to fail: the same test runs rules broken on
purpose (the draft's handshake, a sender that forgets the receiver's
secret, a receiver that moves early, a payload before the store, a
completion that never moves) and requires each to be caught.

**The draft failed check 1.** A sends to B; B completes and moves on, but
its acknowledgement is lost, so A keeps the candidate B moved to. A sends
again, meets B on B's `old`, and at the handshake replaces that candidate
with a new one; B crashes before storing anything. B now sends on a secret
A no longer looks for. No rule can fix this with what the sender knows:
from its side, "B moved on" and "B did not" look the same. Keeping every
candidate instead grows without limit over a run of failed transfers.

**The fix: the receiver says where it is.** Each device puts in the
handshake's version record a fingerprint of the secret it sends on: the
first 8 bytes of HMAC-SHA256(secret, "portalgems-base-v1"), 16 hex digits
(`baseFingerprint`, vector in `rotation.test.ts`). It goes encrypted, after
the key exchange, to a device that has just shown it holds one of the
pairing's secrets, and gives nothing away. The sender uses the receiver's;
the receiver needs none, because it knows the sender is on the secret they
met on.

**The rules** (approach A, store before proceeding):

- Send on `base`. Look on `base`, then `candidate`, then `old`.
- Handshake, sender: `old` is the receiver's secret (none if it is the
  one they met on), `base` the secret they met on, `candidate` the new
  one. Stored before the payload goes.
- Handshake, receiver: `base` the secret they met on, `candidate` the new
  one, no `old`. Stored before acknowledging.
- Completion, on either side: `base` the candidate, `old` the secret they
  met on, no `candidate`. Only if the stored `base` and `candidate` are
  still this exchange's; otherwise nothing changes.
- A receiver's fingerprint that matches none of the sender's secrets: the
  sender stops the exchange before storing anything. The model shows two
  devices in step never cause it; a thief or a restored folder can.
- An exchange that does not rotate calls none of this.
- One paired exchange per pairing at a time, enforced by the apps: two at
  once would let one handshake replace the candidate the other completes
  onto.

**Decided with it.**

- **Acknowledge, then store** on the receiving side. Both orders pass, and
  this one needs the engine to pause only between the handshake and the
  payload (step 2), not inside the file transfer before its final
  acknowledgement.
- **A restored app folder** from before the last transfer is out of step
  and must pair again (section 9.2): it can still reach the other device
  on that device's `old`, but cannot be reached, and its sends stop at the
  fingerprint. `rotation.test.ts` pins this.
- The named cases in `rotation.test.ts` are the vectors for the C
  implementation (step 5).

**The engine, step 2a.** `native/wormhole-core/src/paired.rs`: paired
connections opened in two steps (`paired_connect_send` /
`paired_connect_receive`, then the transfer, or `close`), the hello in the
version record, the rotation value - HKDF-SHA256 of the session key, info
`portalgems-rotate-value-v1`, with a vector computed independently - and
`list_nameplates` (the sixth patch to the vendored crate). Tested through
the in-process mailbox, including that a paired text is not acknowledged
before the receiver asks for it, which is what lets the receiver store
first. The next secret itself, HMAC-SHA256(the secret met on,
"portalgems-rotate-v1" + the rotation value), is computed in
`packages/core` (step 3), so the formula lives beside the code derivation.

**The bindings, step 2b.** The same calls for the apps: UniFFI objects
`PairedSendConnection` / `PairedReceiveConnection` for Android
(`native/wormhole-core/src/ffi.rs`, regenerated into
`packages/wormhole-rn`), and id-registry functions `pairedConnectSend`,
`pairedSendFile`, `pairedRequest`, `pairedClose` and the rest in the
desktop addon (`native/wormhole-node`). The rotation value crosses both as
unpadded base64url, the encoding core keeps secrets in.

**Core, step 3.** The stored record keeps `secret` as the secret a device
sends on (the rules' `base`) and gains `candidate` and `old`, so a pairing
made before rotation needs no migration: it is one with only a base. It
also gains the role (`'first'` for the device that showed the code or QR)
and `peerMaxText`, the other side's text ceiling, which both sides now
announce while pairing as `mt` (2,000 bytes here). The record-level
functions are in `packages/core/src/rotation.ts`: `nextSecret`, the hello,
`rotationAgreed`, the two stores, both fingerprint checks, and the codes
a receiver looks on, tagged with their secret. Decided with it:

- **The pairing handshake rotates without an extra store.** Neither side
  stores a pairing until its handshake completes, so there is nothing to
  keep in step before that. When both support rotation, each side stores
  the new pairing already rotated - `secret` the next secret, no `old` -
  and a photo of the QR code is useless once pairing completes. A
  handshake that fails partway leaves one side with the pairing and the
  other without, as before rotation, and both pair again either way.
- **The receiver checks the sender's fingerprint** against the secret they
  met on, and stops before storing anything if it does not match.
- **Older app versions are not designed around.** There are few users so
  far; a device moved back to a version without rotation may need pairing
  again.

**The apps, step 4.** Agreed in four commits: shared logic in core (4a),
the desktop (4b), Android (4c), then the pair-again hint and the docs
(4d), with a dev mailbox server for testing two desktops on one machine.
Where each store happens:

- **Sending:** take the pairing's turn and read the device fresh; choose
  the code from `secret` as before; connect; if the two rotate, find the
  receiver's secret from its fingerprint (none: close and fail) and store
  the handshake; send; on success store the completion. Then release.
- **Receiving:** once per pass list the nameplates and try only the listed
  codes of every secret (all of them if the list fails); for each, in the
  pairing's turn: connect, check the sender's fingerprint (wrong: close
  and keep looking), store the handshake, read the offer. A text is
  complete there, so the completion is stored at once; a file once it is
  saved; a declined offer stores nothing. The turn is held from the
  connect to the completion, the user's decision on a file included.
- **Pairing:** each side stores the new pairing once, already rotated if
  both support rotation, with its role and the other side's ceiling.
- **Misses:** a send nobody picked up and a receive that found nothing
  count; meeting resets the count; from the third in a row the failure
  message suggests pairing again.

Step 4a is `packages/core/src/pairedexchange.ts`, tested on two in-memory
stores with the engine reduced to what its handshake returns.

Step 4b is the desktop (`packages/app-desktop/src/renderer/pairing.ts`),
with `native/wormhole-core/examples/dev_mailbox.rs` to try two apps on one
machine. Settled while building it:

- **The wait for the other device ends when the two meet,** at the
  handshake, where it used to end at the transit connection. A text has no
  transit, and meeting is what "the other device picked this up" means.
- **Leaving the Receive screen with the question still open declines the
  offer.** The turn is held until the offer is settled, and a question
  nobody can answer any more would hold it until the app is closed. A file
  already being saved carries on and stores its completion when it is done.
- **A code from a secret the device no longer holds is skipped,** checked
  inside the turn: a send that completed while the receive was looking may
  have moved the secrets on.

Checked against the real addon, in one Node process with the renderer's
glue bundled twice and the dev mailbox between them: pairing by message and
by file both rotate (the pairing secret is spent), four transfers both ways
each move both sides to the same new secret, and after a declined file both
hold the candidate and the next exchanges, either way, settle in step again.

The tests that need a person or real devices, done and still to do, are
listed in `docs/PAIRING-ROTATION-TESTING.md`.

Step 4c is Android (`packages/app-mobile/src/pairing.ts`), the same flows on
the UniFFI connection objects, with the same three choices as the desktop.
It cannot run in the development sandbox, so it was checked the same way:
its glue bundled for Node with the bindings swapped for a thin shim over the
desktop addon, against the desktop glue through the dev mailbox. Pairing
with either side showing rotates; files and messages both ways move both
sides to the same new secret; a decline and the exchange after it settle in
step. The UI and the real bindings are left to the device tests.

Step 4d: from the third paired transfer in a row that never met, the "not
open" and "nothing arrived" messages on both apps add a hint to pair again
(`paired.pairAgainHint`). An exchange stopped out of step - this side's
`PAIRED_OUT_OF_STEP`, or the receiver closing the connection, whose words the
engine pins - says so and asks for a new pairing (`errors.outOfStep`). The
guide's troubleshooting entry and "How it works" say the secret moves on,
the README's security model explains the restored-folder case (section
9.2), and ARCHITECTURE has it with the pairing notes. Symbian's help is
unchanged: its pairings keep their secret until step 5.

Step 5 is split in two: the C library (5a), then the Symbian app (5b).
Between them, a fix the C client's tests turned up in steps 4b and 4c: once
the two had met, a desktop or Android receiver waited for the offer with no
bound, so a sender that died right after the handshake left the Receive
screen waiting until the user gave up. That wait is now bounded by
`PAIRED_ATTEMPT_TIMEOUT_MS`, as the meeting itself is, in transfers and in
the pairing handshake, and the receive moves on to its next code. (From
1.4.9 the limit is on silence, not on the attempt, and lives in the engine:
`SILENCE_LIMIT` and `OFFER_SILENCE_LIMIT` in `paired.rs`; ARCHITECTURE,
"Why silence is what is limited".)

Step 5a is `native/wormhole-mini`: the rules and the exchange steps in
`src/rotate.c`, the hello in the version record, a receiver that looks on
all of a pairing's secrets with one nameplate list per pass, `mt` in the
pairing payload and handshake, and `WH_XFER_CLOSED` for a paired connection
the other side stopped (the engine's `CLOSED_REASON`). `tests/test_rotate.c`
plays the named cases of `rotation.test.ts`, with the fingerprint, rotation
value and next-secret vectors (the last now pinned in core too). Checked
three more ways, none of which is committed: about 100,000 rule calls from
random exchanges between two devices, restores and copies included, played
through core's functions and replayed through the C ones, all equal; and
`wh-mini`, whose pairing commands now rotate as the apps do, against the
desktop's glue over the real addon on the dev mailbox, natively and built
for 32-bit ARM under qemu. That covered pairing with either side showing,
files and messages both ways, either side stopping after the handshake (both
hold the candidate, the next exchange settles), a restored C folder (its
send stops out of step) and a desktop refusing a forged C pairing (C reads
the closed connection as out of step). The Symbian app only follows the new
signatures in 5a and behaves as before; the GCCE build succeeds.

Step 5b is the Symbian app. `pairs.txt` gains the candidate, the old
secret, the role, the other side's ceiling and the misses, after the three
fields every version wrote, and is written whole to `pairs.new` and put in
its place. One process-wide lock covers every change to it: the worker now
stores secrets mid-transfer while the UI can rename, and a rename working
from an older read would have written the replaced secret back. A transfer
finds its pairing by any secret the pairing holds, stores as core's steps
do, and moves the device to the top in the completion's write; a miss, and
an exchange stopped out of step, lead to the other apps' pair-again texts.
Pairing is the first rotation, with role and ceiling. The help text says the
secret moves on, and the apps' texts no longer except the Nokia app. The
storage code was run on the host against a stand-in for the Symbian classes
it uses: an earlier version's file, each store, a failed replace, a
half-written `pairs.new`, the CLI's files both ways, and a rename racing
the worker's stores, which loses writes without the lock and none with it.
The flows themselves only run on the phone; they follow the CLI's, which
was checked against the desktop in 5a.

Step 6 is the documents: the privacy page (`PRIVACY.md`) says what a
pairing now keeps, that a copy of the secret stops working, and that the
fingerprint travels between the two devices only; `SECURITY.md` names the
rotation code as in scope; the in-app guide, How it works, the README and
ARCHITECTURE were brought up to date with steps 4d and 5b.

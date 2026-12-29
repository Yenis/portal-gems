# Chat between paired devices - handoff

Written 2026-12-29, for whoever starts building chat in a new session. It
says where things stand, what has changed since the chat design was agreed,
and what to settle before writing code.

The design itself is `docs/MESSAGING-DESIGN-REVISION-3.md`, on branch
`messaging` (`git show messaging:docs/MESSAGING-DESIGN-REVISION-3.md`). Read
it first; this file does not repeat it. It was agreed on 2026-10-12, before
secret rotation was built. Where rotation as built contradicts it, section 2
says so.

## 1. Where things stand

The design's order of work (its section 14):

| Step | State |
|---|---|
| 1. The `todo!()` in the vendored crate | Done, on master |
| 2. Rotation, with role and byte ceiling in the pairing record | Released in 1.4.8, working on Android, desktop and the E72 |
| 3. Release on cancel | Done on master, 2026-12-29, not released yet |
| 4. The poll in the engine, through both bindings | **Next, after section 2 below is settled** |
| 5 to 11 | Not started |

No chat code exists. Branch `messaging` holds documents and
`scripts/mailbox-load.py` only, and left master at 1.4.5.

**First action: merge master into `messaging`.** The one conflict is
`docs/PAIRING-ROTATION-DESIGN.md`; master's version is the right one, whole.
Yenis runs git; see section 5.

## 2. To settle before any code

### 2.1 Chat and the one-exchange-at-a-time rule

This is the important one. As the apps work today, chat would lock up as
soon as both people type.

Rotation is only safe if **one paired exchange per pairing runs at a time**.
The apps enforce it with a queue (`pairingTurns` in
`packages/core/src/pairedexchange.ts`), and `sendPaired` holds its turn from
before it claims the code until the exchange is complete, the wait for the
other device included.

The chat design needs the opposite: a message may wait two minutes while the
same device goes on receiving, both people may send at once, and a file
transfer with the same device may run beside the chat. If chat used
`sendPaired` as it is, two people sending at once would each hold their own
turn and receive nothing until both timed out.

What can be relied on:

- An exchange that does not rotate stores nothing (section 16 of the rotation
  design), so it does not need the turn.
- Only the first delivered message of a new chat rotates (chat design,
  section 4). But both people can send that first message at the same moment,
  and a transfer can rotate the secret while a message waits.

A proposal, **not agreed and not modelled**:

1. Waiting and polling never hold the turn.
2. A message that does not rotate never takes it.
3. When two devices meet on a message that does rotate, each takes the turn
   then, reads the pairing again, and stops before storing anything if the
   secret it connected with has moved on. The message fails and its retry
   goes out on the new secret.
4. A rule for two first messages crossing. For example, only the device whose
   role is `first` asks for the rotation.

In 3 the other device is kept waiting after the handshake, for as long as the
turn is taken, which may be a whole file transfer. A receiver gives up after
`OFFER_SILENCE_LIMIT` (20 s) of silence, so failing at once may be better
than queueing.

Whatever is chosen goes through the model first
(`packages/core/src/__tests__/rotation-model.test.ts`). The first draft of
rotation looked right and failed it, and this model plays one exchange at a
time, so it has to learn to play two.

### 2.2 A paired text is acknowledged before anyone looks at it

The design wants a file, an oversized text or an unmarked text refused
*before* it is acknowledged, so that "sent" means the other device took it.
Today the vendored crate acknowledges a text as soon as it reads the offer
(`request` in `native/magic-wormhole/src/transfer/v1.rs`). The chat receive
needs a patch there, the tenth; it belongs to the design's step 6.

"Sending needs nothing new: it is `send_text`" (design, section 3) is no
longer right either. `send_text` carries no rotation request. A chat message
goes over a paired connection: `paired_connect_send` with a hello, then
`send_text` on it. That exists.

### 2.3 Smaller decisions

- **`transferHello` always asks to rotate,** and `beginPairedSend` and
  `beginPairedReceive` assume it. Chat needs the hello as a parameter
  (`helloFor(device, wants)` exists).
- **`finishPairedExchange` writes "last used".** The design says chat must
  not (section 7), so it needs a way to store a rotation without it.
- **Misses.** After three transfers in a row that never met, the apps suggest
  pairing again. Does an unanswered chat message count? It would trip easily,
  because the other person is often simply not in the chat.
- **The poll must not recompute every code.** The window is about 720 seconds,
  times up to three secrets: 2,160 derivations. On the laptop that took 0.06 s
  in Node, but 1.2 s with the JIT compiler off, which is closer to Hermes on
  Android. Keep the codes and add the new seconds, or derive them in the
  engine.
- **The keyboard on Android 15 and later.** With `targetSdk` 36 the window no
  longer shrinks for the keyboard. Seen on Android 16: it covers the code
  field on the home screen (`docs/BACKLOG.md`). A chat input sits exactly
  there. `ComposeScreen.tsx` has a `KeyboardAvoidingView` to start from.

## 3. Settled since the design was written

Its section 15 lists facts to verify:

| Question | Answer |
|---|---|
| 1. Is a 16-digit slot number accepted? | Yes. The stock server 0.8.0 allows 40 digits, and a message crossed on a 16-digit slot through the desktop addon. |
| 2. Do other clients ignore the extra field in the version record? | Older PortalGems versions do. It is not a question for chat: only paired devices meet on these codes. |
| 3. Measurements on the real VPS | Still to do, before release. |
| 4. The easing-off numbers | Still to do, with 3. |

Also known now:

- **Cancelling releases.** Dropping a connection gives its slot back, in the
  background, whatever ended it. The call returns before the release is done.
  A crash still leaves the slot until the server expires it, 11 minutes on
  the stock server. (`PORTALGEMS-PATCH.md`, "The eighth patch".)
- **A slot two devices have joined is spent.** The server counts everyone who
  ever claimed it, released or not, and refuses a third. One slot per message
  and a new one for each retry, as designed, is therefore required and not
  just tidy.
- **Give up on silence, not on total time.** 1.4.8 cut off live transfers on
  a slow server that way. Where the design says "one attempt on a slot: 10
  seconds", use the engine's `SILENCE_LIMIT`.
- **The poll needs its own engine call.** `list_nameplates` opens a new
  connection each time. The server connection type is internal to the
  vendored crate, so holding one open and asking repeatedly needs a small
  patch there.

## 4. Where things are

| What | Where |
|---|---|
| Paired connections, hello, silence limits | `native/wormhole-core/src/paired.rs` |
| Vendored crate, every patch explained | `native/magic-wormhole/PORTALGEMS-PATCH.md` |
| Bindings: desktop, Android | `native/wormhole-node`, `packages/wormhole-rn` |
| Rotation rules; the steps of an exchange | `packages/core/src/rotation.ts`, `pairedexchange.ts` |
| Pairing record (`role`, `peerMaxText`), code derivation | `packages/core/src/pairing.ts` |
| The apps' side of a paired exchange | `packages/app-desktop/src/renderer/pairing.ts`, `packages/app-mobile/src/pairing.ts` |
| Server choice, for the refusal on the public server | `packages/core/src/servers.ts` |
| System map, build gotchas, feature recipes | `docs/ARCHITECTURE.md` |

A pairing made before 1.4.8 has no `role` and cannot chat; the app asks for
the devices to be paired again.

## 5. Working on it

- **Yenis runs every git command that changes anything** (`CLAUDE.md`). Leave
  changes in the working tree and hand over a commit message without a
  "Co-Authored-By" line.
- **One step, one commit.** Agree the design of a step first, build it with
  its tests, hand it over, wait.
- **Offline tests:** `cargo test --lib` in `native/wormhole-core` meets on an
  in-process mailbox (`src/test_mailbox.rs`), which can be made slow, ping,
  inject messages, or lose a client's goodbye. The same server runs alone
  with `cargo run --example dev_mailbox`.
- **After an engine change,** rebuild the desktop addon and copy it to
  `packages/app-desktop/dist/wormhole_node.node`, which is committed. A change
  to the engine's API also needs the Android bindings regenerated.
- **Check against a stock server too** (`magic-wormhole-mailbox-server` from
  pip). It is stricter than the test one, and its database shows what was left
  behind.
- **Run Android changes in the emulator before calling them ready.** Checks in
  Node missed two failures that a phone showed at once.
- **Docs:** plain hyphens, no emoji. The README is a product page without
  development status. Each user-visible feature goes into the in-app guide,
  in all six languages.

Before release: a lawyer in Bosnia and Herzegovina is consulted (design,
section 12). Worth arranging early.

## 6. A prompt to start with

> Read docs/MESSAGING-HANDOFF.md, then docs/MESSAGING-DESIGN-REVISION-3.md
> (on branch messaging). We are starting chat. Begin with section 2.1 of the
> handoff: work out with me how chat and rotation share a pairing, and extend
> the rotation model to prove it. No app code until that is agreed.

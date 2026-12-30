# Chat between paired devices - handoff

Written 2026-12-29, for whoever starts building chat in a new session. It
says where things stand and what has changed since the chat design was
agreed.

The design itself is `docs/MESSAGING-DESIGN-REVISION-3.md`, on branch
`messaging`. Read it first; this file does not repeat it. It was agreed on
2026-10-12, before secret rotation was built, and corrected on 2026-12-29 to
fit rotation as built.

## 1. Where things stand

The design's order of work (its section 14):

| Step | State |
|---|---|
| 1. The `todo!()` in the vendored crate | Done, on master |
| 2. Rotation, with role and byte ceiling in the pairing record | Released in 1.4.8, working on Android, desktop and the E72 |
| 3. Release on cancel | Released in 1.4.11, on desktop and Android |
| Between them: how a chat rotates, rules and model | Built on `messaging` |
| 4. The poll in the engine, through both bindings | Built on `messaging` |
| 5. Chat codes and the other rules in `packages/core` | Built on `messaging` |
| 6. The chat receive in the engine; the command-line example | Built on `messaging` |
| 7. The setting, the disclaimer, the refusal on the public server | Built on `messaging` |
| 8a. What runs a chat (`Chats` in core), on the desktop; smoke script | Built on `messaging` |
| 8b. The desktop screen, the question on quit, forgetting, the texts | Built on `messaging` |
| 9. The Android chat | Built on `messaging` |
| 10. The explanation, the guide, `PRIVACY.md`, the README | Built on `messaging` |
| 11. The load test, the database in memory | Done on the PortalGems server, 2026-12-30 |
| 12. New transfer codes, in all three apps at once | Built on `messaging`, 2026-12-30 |
| The release: 1.5.0, PortalGems Mini 0.15.0 | Released, 2026-12-30 |
| Chat for Symbian, PortalGems Mini 0.15.0 | Built 2026-12-30; works on the E72 with Android and a laptop |

Branch `messaging` is merged into master. What is left to check is in
`docs/BACKLOG.md`.

## 2. Settled before any code

How chat and rotation share a pairing, when a text is acknowledged, and the
smaller decisions that stood here were settled on 2026-12-29. They are in the
design itself: section 3 (sending, receiving, the message, the engine),
section 4 (how a chat rotates) and section 7 (what reaches the disk). The
rotation rules are built and modelled:
`packages/core/src/chatrotation.ts`.

The engine hands a message over before it is acknowledged (`read_text` in
`native/wormhole-core/src/paired.rs`). `takeChatMessage` in
`packages/core/src/chatexchange.ts` is what runs between the two. The whole
exchange, in order, is at the top of that file.

`Chats` in `packages/core/src/chats.ts` runs all of it, for both apps. How the
desktop shows it was agreed on 2026-12-29, and Android does the same
(`ChatScreen.tsx` in `packages/app-desktop/src/renderer` and in
`packages/app-mobile/src/screens`):

- "Chat" comes first among the actions of an expanded device, whenever chat is
  switched on. If it cannot run - `chatState` says so, or `canChat` - opening
  it says why.
- Own messages right, the others left, each with its time; what it waits for
  with Cancel, "Sent", or why it failed with "Try again". At the top: both have
  to have the chat open; trouble with the server; pair again.
- A counter from 350 characters. What was typed stays with the conversation
  (`setDraft`).
- "Forget this conversation" (`forget`) beside "Remove this device" (`remove`),
  both asking first. Switching chat off calls `forgetAll`.

The texts are `chat.*` in the translations; only `chat.quit` is the desktop's
alone. In both apps a completed transfer that rotated notes its time in the
map that `Chats` gets as `rotatedAt`, and removing a pairing anywhere calls
`remove`. On Android besides:

- An open chat goes on while the app is not on screen, until an hour after the
  last message (`packages/core/src/chatbackground.ts`), held by a foreground
  service with a notification. Coming back opens one that was left.
- Screenshots and the recent-apps preview are blocked in the chat.
- Enter starts a new line; only the button sends.

## 3. Settled since the design was written

Its section 15 lists facts to verify:

| Question | Answer |
|---|---|
| 1. Is a 16-digit slot number accepted? | Yes. The stock server 0.8.0 allows 40 digits, and a message crossed on a 16-digit slot through the desktop addon. |
| 2. Do other clients ignore the extra field in the version record? | Older PortalGems versions do. It is not a question for chat: only paired devices meet on these codes. |
| 3. Measurements on the real VPS | Done: 250 busy chats easily, 500 not (section 9 of the design). |
| 4. The easing-off numbers | Kept: 3 seconds, 1 minute. |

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
  a slow server that way. A chat gives up after `SILENCE_LIMIT` (10 s) at
  both stages; the longer `OFFER_SILENCE_LIMIT` is for senders of files.
- **A leftover slot costs the next message up to 10 seconds.** After a crash
  the receiver joins the dead slot first, if nothing newer is listed, and
  gives up on it after 10 s of silence. A live message meanwhile waits, well
  within its 2 minutes.
- **An acknowledgement can fail after it was sent.** The app shows the
  message all the same, since it has arrived; a repeat has its identity.
- **The keyboard makes room by itself.** Since 1.4.11 the Android window
  shrinks for the keyboard on every version, so a chat input at the bottom of
  the screen needs no `KeyboardAvoidingView` (ARCHITECTURE, section 5, item
  10).
- **A question to the server that is cut off ends the connection.** Its
  answer may still come and would pass for the next one's, so after a
  `list` that failed or was aborted the app opens a new poll
  (`native/wormhole-core/src/poll.rs`).

## 4. Where things are

| What | Where |
|---|---|
| Paired connections, hello, silence limits | `native/wormhole-core/src/paired.rs` |
| The poll of a chat | `native/wormhole-core/src/poll.rs` |
| The receive of a chat | `read_text` in `paired.rs`; `readText` on Android, `pairedReadText` on the desktop |
| One end of a chat on the command line | `native/wormhole-core/examples/chat.rs` |
| How a chat rotates; the steps of an exchange | `packages/core/src/chatrotation.ts`, `chatexchange.ts` |
| What runs a chat, for both apps; each app's engine calls | `packages/core/src/chats.ts`; `packages/app-desktop/src/renderer/chat.ts`, `packages/app-mobile/src/chat.ts` |
| A chat while the phone's app is not on screen | `packages/core/src/chatbackground.ts`, `ChatService.kt` in the Android app |
| Two desktop apps chatting, as a script | `scripts/chat-smoke.py` |
| Chat codes; message, limits, poll timing; queue and conversation | `packages/core/src/chatcodes.ts`, `chat.ts`, `conversation.ts` |
| Vendored crate, every patch explained | `native/magic-wormhole/PORTALGEMS-PATCH.md` |
| Bindings: desktop, Android | `native/wormhole-node`, `packages/wormhole-rn` |
| Rotation rules; the steps of an exchange | `packages/core/src/rotation.ts`, `pairedexchange.ts` |
| Pairing record (`role`, `peerMaxText`), code derivation | `packages/core/src/pairing.ts` |
| The apps' side of a paired exchange | `packages/app-desktop/src/renderer/pairing.ts`, `packages/app-mobile/src/pairing.ts` |
| Server choice, for the refusal on the public server | `packages/core/src/servers.ts` |
| System map, build gotchas, feature recipes | `docs/ARCHITECTURE.md` |

A pairing made before 1.4.8 has no `role` and cannot chat; the app asks for
the devices to be paired again. Its transfers go on working.

The transfer codes are pinned in `packages/core/src/__tests__/pairing.test.ts`
and `native/wormhole-mini/tests/test_pair.c`, both checked against Python.
Changing them again (2.0.0) means changing both, the prefix of the invitation,
and releasing all three apps together.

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

A lawyer in Bosnia and Herzegovina is consulted (design, section 12). The
release does not wait for it (decided on 2026-12-30). For the lawyer to check: `TERMS.md`, and
`docs/CHAT-SAFETY.md`, which has the risks and why content cannot be
inspected. Both are drafts until then. Questions to bring:

- Do the UK, EU and Australian rules in section 6 of `MESSAGING-DESIGN.md`
  apply to a free project run by one person at all?
- Do the terms fit beside the GPL? They ask people not to use the app for
  anything illegal, and the GPL allows no further restrictions.
- Should the terms name a law and a court, and who the operator is?
- Would a paid version later change the answers?

**TODO, missing:** a private contact for complaints and legal requests, in
About, `TERMS.md`, `docs/CHAT-SAFETY.md` and `PRIVACY.md`. Yenis is getting an
address for it, and the release does not wait for it (`docs/BACKLOG.md`).

## 6. A prompt to start with

> Read docs/MESSAGING-HANDOFF.md, then docs/MESSAGING-DESIGN-REVISION-3.md
> (on branch messaging). We are building chat, one step and one commit at a
> time. All steps of the design's section 14 are done and went into 1.5.0,
> chat for Symbian (docs/SYMBIAN.md, "Chat") included.

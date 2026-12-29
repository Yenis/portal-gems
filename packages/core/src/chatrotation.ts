// Rotating the pairing secret from a chat: the rules
// (docs/MESSAGING-DESIGN-REVISION-3.md, section 4).
//
// A transfer holds its pairing's turn (`PairingTurns`) from before it claims
// a code until it is complete, so nothing else touches the secrets meanwhile.
// A chat cannot: a message may wait two minutes while the same device goes
// on receiving, both people may send at once, and a file may be on its way
// beside them. So a chat holds the turn only while it really rotates, and a
// message that cannot rotate is delivered without:
//
//   sender                                receiver
//   reads its secrets, claims a code      takes the turn, if it is free
//   ... waits, holding nothing ...        joins, and says in its hello
//                                         whether it got the turn
//   takes the turn, if it is free
//   reads its secrets again
//   `chatSendStep`: rotate, or not
//   stores the handshake, if so
//   sends the message with its mark       reads the message
//                                         `chatReceiveStep`: what the mark asks
//                                         stores the handshake, if it rotates
//                                         acknowledges
//   stores the completion                 stores the completion
//   gives the turn back                   gives the turn back
//
// Two things differ from a transfer, and the model in
// __tests__/chat-rotation-model.test.ts shows that both are needed:
//
// - The sender rotates only if none of its secrets changed since it claimed
//   the code. That its base is the same is not enough: a transfer whose
//   acknowledgement was lost leaves the base and adds the candidate the
//   other device has moved to, and storing this handshake would drop it.
// - The receiver stores the handshake once the message has arrived, not as
//   soon as the two have met. Until then it does not know that the sender
//   holds its turn: the sender may be completing a transfer onto a secret
//   this handshake would make the receiver drop.
//
// The secrets themselves move by the same rules as in a transfer
// (`afterHandshake` and `afterCompletion` in rotation.ts).

import { type RotationSlots } from './rotation';

/** A chat rotates again once this long has passed since the last rotation. */
export const CHAT_ROTATION_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Whether a message about to be sent should ask to rotate: on the first one
 * since the app started, then once a day. `lastRotatedMs` is when this device
 * last completed a rotation with the other one, in a chat or a transfer,
 * since the app started. It is kept in memory only, since it says when two
 * people last talked. A time in the future means the clock was set back, and
 * counts as due.
 */
export function chatRotationDue(lastRotatedMs: number | undefined, nowMs: number): boolean {
  if (lastRotatedMs === undefined || lastRotatedMs > nowMs) return true;
  return nowMs - lastRotatedMs >= CHAT_ROTATION_INTERVAL_MS;
}

/** Whether a pairing's secrets are all what they were: base, candidate and old. */
export function sameSlots<S>(a: RotationSlots<S>, b: RotationSlots<S>): boolean {
  return a.base === b.base && a.candidate === b.candidate && a.old === b.old;
}

/** What a chat sender knows once the two have met. */
export interface ChatSendFacts<S> {
  /** Whether a rotation is due (`chatRotationDue`, asked before claiming). */
  wants: boolean;
  /** Whether the receiver said that it holds its turn. */
  receiverCan: boolean;
  /** Whether this device got its own turn, now that the two have met. */
  hasTurn: boolean;
  /** This device's secrets as they were when it claimed the code. */
  claimed: RotationSlots<S>;
  /** The same, read again now - inside the turn, if it got it. */
  now: RotationSlots<S>;
  /** Which secret of `now` the receiver's fingerprint names, if any. */
  peerBase: S | undefined;
}

/**
 * What a chat sender does with its message:
 *
 * - `rotate`: store the handshake, then send it marked as rotating.
 * - `plain`: send it marked as not rotating, and store nothing.
 * - `out-of-step`: send nothing; the devices have to be paired again.
 */
export type ChatSendStep = 'rotate' | 'plain' | 'out-of-step';

/**
 * Decided for every message, whether or not a rotation is due, so that two
 * devices out of step are found out at the first one. It takes unchanged
 * secrets to say so: if a transfer moved them on while the message waited,
 * the receiver may have named one this device has since dropped.
 */
export function chatSendStep<S>(facts: ChatSendFacts<S>): ChatSendStep {
  const unchanged = sameSlots(facts.claimed, facts.now);
  if (facts.peerBase === undefined) return unchanged ? 'out-of-step' : 'plain';
  return facts.wants && facts.receiverCan && facts.hasTurn && unchanged ? 'rotate' : 'plain';
}

/**
 * What a chat receiver does with a message that has arrived, before it
 * acknowledges it: store the handshake, store nothing, or refuse it. The
 * sender decides (`marked`), but only a receiver that said it could rotate
 * is ever asked to; anything else is a fault, and storing without the turn
 * is what the rules exist to prevent.
 */
export function chatReceiveStep(saidItCan: boolean, marked: boolean): 'rotate' | 'plain' | 'refuse' {
  if (!marked) return 'plain';
  return saidItCan ? 'rotate' : 'refuse';
}

// Rotating the pairing secret: the rules (docs/PAIRING-ROTATION-DESIGN.md,
// section 16).
//
// A pairing holds up to three secrets. A device sends on `base` and looks for
// the other device on all three. Every completed paired transfer moves both
// devices to a new secret derived from that transfer's session key, which a
// copy of the old secret cannot follow.
//
// The hard part is that the two devices cannot move together: any message
// that ends an exchange can be lost, and either device can crash between any
// two steps. These functions are the whole of what a device stores, and
// when, so that no ordinary failure leaves the two devices unable to meet.
// The model in __tests__/rotation-model.test.ts plays every sequence of
// events through these same functions and checks that.
//
// What the apps must do around them:
//
// - One paired exchange per pairing at a time. Two at once would let one
//   exchange's handshake replace the candidate the other completes onto.
// - The sender stores `afterHandshake` before any payload goes, and the
//   receiver stores it before it acknowledges.
// - Each device tells the other, in the handshake's version record, the
//   fingerprint of the secret it sends on (`baseFingerprint`). The sender
//   needs the receiver's: it is the one thing the sender cannot otherwise
//   know - whether the receiver moved on in an exchange whose
//   acknowledgement was lost.
// - A completed transfer is stored with `afterCompletion`, after the
//   acknowledgement on the receiving side (or before it - the model shows
//   both orders work).
// - An exchange that does not rotate (a peer that does not support it, a
//   chat that did not ask) calls neither function.
//
// Secrets are of any type compared with `===`: base64url strings in the
// apps, small numbers in the model.

import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  candidateCodes,
  fromBase64Url,
  toBase64Url,
  utf8Encode,
  type PairedDevice,
} from './pairing';

/** A pairing's secrets, as rotation keeps them. */
export interface RotationSlots<S> {
  /** The secret this device sends on. */
  base: S;
  /**
   * The next secret, stored at a handshake and moved to at completion. It
   * stays after an exchange that did not complete: the other device may
   * have completed it.
   */
  candidate?: S;
  /** A secret the other device may still be sending on. */
  old?: S;
}

/** Which side of an exchange this device is on. */
export type ExchangeRole = 'send' | 'receive';

/** What a completed handshake tells a device, for `afterHandshake`. */
export interface HandshakeFacts<S> {
  role: ExchangeRole;
  /** The secret the exchange's code was derived from. */
  met: S;
  /** The candidate derived from this exchange's session key. */
  next: S;
  /**
   * Sender only: the secret the receiver sends on, found from the
   * fingerprint it gave (`secretForFingerprint`).
   */
  peerBase?: S;
}

/** The secret to derive a paired send's codes from. */
export function sendSecret<S>(slots: RotationSlots<S>): S {
  return slots.base;
}

/**
 * The secrets to look for the other device on, in the order to try them:
 * `base` (the usual case), then `candidate` (the other device completed an
 * exchange this one did not hear the end of), then `old` (the other way
 * round). No secret twice.
 */
export function lookSecrets<S>(slots: RotationSlots<S>): S[] {
  const out: S[] = [];
  for (const s of [slots.base, slots.candidate, slots.old]) {
    if (s !== undefined && !out.includes(s)) out.push(s);
  }
  return out;
}

/**
 * What to store once a rotating exchange's handshake has completed, before
 * the payload moves.
 *
 * The receiver knows exactly where the sender is: on `met`, and on `next` if
 * the exchange completes. So that is all it keeps.
 *
 * The sender knows the receiver holds `met`, but not whether the receiver
 * still sends on something else: it may have completed an earlier exchange
 * whose acknowledgement never arrived, and then crash before storing this
 * one. That is the secret the receiver's fingerprint names, and the sender
 * keeps it as `old`.
 */
export function afterHandshake<S>(
  slots: RotationSlots<S>,
  facts: HandshakeFacts<S>
): RotationSlots<S> {
  if (facts.role === 'receive') {
    if (!lookSecrets(slots).includes(facts.met)) {
      throw new Error('a receiver met on a secret it does not hold');
    }
    return { base: facts.met, candidate: facts.next };
  }
  if (facts.met !== slots.base) {
    throw new Error('a sender met on a secret it does not send on');
  }
  if (facts.peerBase === undefined) {
    throw new Error("a sender stores a handshake without the receiver's secret");
  }
  return facts.peerBase === facts.met
    ? { base: facts.met, candidate: facts.next }
    : { base: facts.met, candidate: facts.next, old: facts.peerBase };
}

/**
 * What to store once the transfer has completed: on the receiving side when
 * the payload has arrived, on the sending side when the acknowledgement
 * has. The other device now holds `next` and can still be on `met`.
 *
 * Only moves if the slots are still the ones this exchange's handshake
 * stored. Anything else means another exchange came in between, which the
 * apps do not allow; then nothing changes.
 */
export function afterCompletion<S>(slots: RotationSlots<S>, met: S, next: S): RotationSlots<S> {
  if (slots.base !== met || slots.candidate !== next) return slots;
  return { base: next, old: met };
}

const FINGERPRINT_LABEL = utf8Encode('portalgems-base-v1');

/**
 * The fingerprint of a secret, sent in the handshake's version record: the
 * first 8 bytes of HMAC-SHA256(secret, "portalgems-base-v1"), as 16
 * lower-case hex digits. It goes encrypted, after the key exchange, to a
 * device that has just shown it holds one of this pairing's secrets, and
 * gives away nothing about the secret it names.
 */
export function baseFingerprint(secretB64: string): string {
  const mac = hmac(sha256, fromBase64Url(secretB64), FINGERPRINT_LABEL);
  return Array.from(mac.slice(0, 8))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * The sender's side of the fingerprint: which of its own secrets the
 * receiver says it sends on. `undefined` when none matches, which no
 * device in step with this one can cause (the model shows the receiver's
 * secret is always among the sender's): the sender then stops the
 * exchange before anything is stored.
 */
export function secretForFingerprint<S>(
  slots: RotationSlots<S>,
  fingerprint: string,
  fingerprintOf: (secret: S) => string
): S | undefined {
  return lookSecrets(slots).find((s) => fingerprintOf(s) === fingerprint);
}

// ---------------------------------------------------------------------------
// On the stored record
//
// A `PairedDevice` keeps the slots as `secret` (the base), `candidate` and
// `old`, so a pairing made before rotation is simply one with only a base.
// The `with*` functions are changes for `deviceStore.update`: the store runs
// them one at a time, so each sees the list as the previous one left it.

/** What a device says about rotation in a paired connection's version record. */
export interface RotationHello {
  /** Whether it asks for a rotation in this exchange. Transfers always do. */
  wants: boolean;
  /** `baseFingerprint` of the secret it sends on. */
  base: string;
}

/** This device's hello for an exchange with `device`. */
export function helloFor(device: Pick<PairedDevice, 'secret'>, wants: boolean): RotationHello {
  return { wants, base: baseFingerprint(device.secret) };
}

/**
 * Whether an exchange rotates: the other device sent a hello (so it knows
 * rotation), and at least one of the two asked for one. Both devices see
 * both hellos, so they come to the same answer.
 */
export function rotationAgreed(ours: RotationHello, peer: RotationHello | null | undefined): boolean {
  return peer != null && (ours.wants || peer.wants);
}

const ROTATE_LABEL = utf8Encode('portalgems-rotate-v1');

/**
 * The secret after an exchange on `met` (base64url), from the value both
 * sides derived from that exchange's session key (base64url, as the engine
 * hands it over): HMAC-SHA256(met, "portalgems-rotate-v1" || value).
 */
export function nextSecret(met: string, rotationValue: string): string {
  const value = fromBase64Url(rotationValue);
  const message = new Uint8Array(ROTATE_LABEL.length + value.length);
  message.set(ROTATE_LABEL);
  message.set(value, ROTATE_LABEL.length);
  return toBase64Url(hmac(sha256, fromBase64Url(met), message));
}

/** A device's secrets as the rules see them. */
export function deviceSlots(device: Pick<PairedDevice, 'secret' | 'candidate' | 'old'>): RotationSlots<string> {
  return { base: device.secret, candidate: device.candidate, old: device.old };
}

function withSlots(device: PairedDevice, slots: RotationSlots<string>): PairedDevice {
  const { candidate: _c, old: _o, ...rest } = device;
  return {
    ...rest,
    secret: slots.base,
    ...(slots.candidate !== undefined ? { candidate: slots.candidate } : {}),
    ...(slots.old !== undefined ? { old: slots.old } : {}),
  };
}

/** Store a rotating handshake with device `id` (see `afterHandshake`). */
export function withHandshakeStored(
  devices: PairedDevice[],
  id: string,
  facts: HandshakeFacts<string>
): PairedDevice[] {
  return devices.map((d) => (d.id === id ? withSlots(d, afterHandshake(deviceSlots(d), facts)) : d));
}

/** Store a completed rotating transfer with device `id` (see `afterCompletion`). */
export function withCompletionStored(
  devices: PairedDevice[],
  id: string,
  met: string,
  next: string
): PairedDevice[] {
  return devices.map((d) =>
    d.id === id ? withSlots(d, afterCompletion(deviceSlots(d), met, next)) : d
  );
}

/**
 * Sender side: which of this device's secrets the receiver's fingerprint
 * names. `undefined` means stop the exchange before storing anything.
 */
export function peerBaseFor(device: PairedDevice, fingerprint: string): string | undefined {
  return secretForFingerprint(deviceSlots(device), fingerprint, baseFingerprint);
}

/**
 * Receiver side: a sender always sends on its base, so its fingerprint must
 * name the secret the two met on. Anything else - a thief, a bug - and the
 * receiver stops before storing anything.
 */
export function senderFingerprintMatches(met: string, fingerprint: string): boolean {
  return baseFingerprint(met) === fingerprint;
}

/** A code for a receiver to look on, with the secret it was derived from. */
export interface CodeToTry {
  code: string;
  /** The secret to pass as `met` if the two devices meet on `code`. */
  met: string;
}

/**
 * Every code a receiver looks for `device` on, in order: each of its
 * secrets (`lookSecrets`: base, candidate, old), and within each the codes
 * `candidateCodes` gives, in its order.
 */
export function codesToLookFor(device: PairedDevice, nowMs: number = Date.now()): CodeToTry[] {
  return lookSecrets(deviceSlots(device)).flatMap((met) =>
    candidateCodes(met, nowMs).map((code) => ({ code, met }))
  );
}

/** The nameplate of a code: what `listNameplates` lists. */
export function nameplateOf(code: string): string {
  return code.split('-')[0];
}

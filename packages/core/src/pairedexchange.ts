// A paired exchange as the apps run it, around the engine's two-step paired
// connections (docs/PAIRING-ROTATION-DESIGN.md, section 16). The engine calls
// stay in each app; what to store, and when, lives here once:
//
//   sender                                  receiver
//   takeTurn(device)                        takeTurn(device), per code tried
//   pairedConnectSend(code, hello)          pairedConnectReceive(code, hello)
//   beginPairedSend(...)  - may store       beginPairedReceive(...)  - may store
//   send the file / folder / text           request the offer (and accept it)
//   finishPairedExchange(...)  - stores     finishPairedExchange(...)  - stores
//   release the turn                        release the turn
//
// `begin*` throws when the exchange must stop before anything is stored; the
// app then closes the connection. A failure after `begin*` and before
// `finish*` stores nothing more, which the rules are built for.

import { newDeviceId, withDeviceUsed, type PairedDevice } from './pairing';
import { type DeviceStore } from './devicestore';
import {
  baseFingerprint,
  helloFor,
  nextSecret,
  peerBaseFor,
  rotationAgreed,
  senderFingerprintMatches,
  withCompletionStored,
  withHandshakeStored,
  type RotationHello,
} from './rotation';

/** What a paired connection's handshake told this side, as both bindings give it. */
export interface PairedHandshakeInfo {
  peer?: RotationHello | null;
  /** base64url */
  rotationValue: string;
}

/** The rotation an exchange stored at its handshake, for `finishPairedExchange`. */
export interface Rotation {
  met: string;
  next: string;
}

/**
 * The sender's receiver named a secret this device does not hold: the two
 * are out of step, and nothing more can be done in this exchange.
 */
export const PAIRED_OUT_OF_STEP = 'the paired device is on a secret this device does not hold';

/**
 * The other side's fingerprint does not name the secret the two met on. No
 * device in step causes it; a receiver closes and goes on looking.
 */
export const PAIRED_WRONG_FINGERPRINT = 'the paired device sent a fingerprint that does not match';

/** After this many paired transfers in a row that never met, suggest pairing again. */
export const PAIR_AGAIN_AFTER_MISSES = 3;

// ---------------------------------------------------------------------------
// One exchange per pairing at a time

/**
 * A queue per pairing. `takeTurn(id)` resolves once every earlier turn for
 * that id has been released, with the function that releases this one
 * (calling it again does nothing). Two exchanges at once with the same
 * device could otherwise let one handshake replace the candidate the other
 * completes onto.
 */
export interface PairingTurns {
  takeTurn(deviceId: string): Promise<() => void>;
  /**
   * The turn if nobody holds it or waits for it, else null at once. For a
   * chat message, which goes without rotating rather than wait
   * (chatrotation.ts).
   */
  takeTurnIfFree(deviceId: string): (() => void) | null;
  /** `job` in its own turn, released however it ends. */
  inTurn<T>(deviceId: string, job: () => Promise<T>): Promise<T>;
}

export function pairingTurns(): PairingTurns {
  const tails = new Map<string, Promise<void>>();
  /** Join the queue: what to wait for first, if anything, and the release. */
  const join = (deviceId: string): { before: Promise<void> | undefined; release: () => void } => {
    const before = tails.get(deviceId);
    let done!: () => void;
    const mine = new Promise<void>((resolve) => {
      done = resolve;
    });
    tails.set(deviceId, mine);
    const release = () => {
      if (tails.get(deviceId) === mine) tails.delete(deviceId);
      done();
    };
    return { before, release };
  };
  const takeTurn = async (deviceId: string): Promise<() => void> => {
    const { before, release } = join(deviceId);
    await before;
    return release;
  };
  return {
    takeTurn,
    takeTurnIfFree: (deviceId) => (tails.has(deviceId) ? null : join(deviceId).release),
    async inTurn<T>(deviceId: string, job: () => Promise<T>): Promise<T> {
      const release = await takeTurn(deviceId);
      try {
        return await job();
      } finally {
        release();
      }
    },
  };
}

// ---------------------------------------------------------------------------
// The steps of an exchange

/**
 * The device to run an exchange with, read fresh inside its turn: a screen
 * that opened before the last transfer holds a secret that has moved on.
 * Throws if the device has been removed meanwhile.
 */
export async function pairedDeviceNow(store: DeviceStore, deviceId: string): Promise<PairedDevice> {
  const device = (await store.load()).find((d) => d.id === deviceId);
  if (!device) throw new Error('the paired device was removed');
  return device;
}

/** What to send in this exchange's version record. Transfers always ask to rotate. */
export function transferHello(device: PairedDevice): RotationHello {
  return helloFor(device, true);
}

/** The device was met: no more transfers in a row that missed it. */
export function withMet(devices: PairedDevice[], id: string): PairedDevice[] {
  return devices.map((d) => {
    if (d.id !== id || d.missedInARow === undefined) return d;
    const { missedInARow: _m, ...rest } = d;
    return rest;
  });
}

/**
 * Sender, once `pairedConnectSend` has returned for `device` (the one whose
 * `transferHello` it sent). Stores the handshake if the two rotate, and
 * notes that they met. Throws `PAIRED_OUT_OF_STEP` if the receiver named a
 * secret this device does not hold.
 */
export async function beginPairedSend(
  store: DeviceStore,
  device: PairedDevice,
  handshake: PairedHandshakeInfo
): Promise<Rotation | null> {
  const peer = handshake.peer;
  if (!rotationAgreed(transferHello(device), peer)) {
    if (device.missedInARow !== undefined) await store.update((l) => withMet(l, device.id));
    return null;
  }
  const peerBase = peerBaseFor(device, peer!.base);
  if (peerBase === undefined) throw new Error(PAIRED_OUT_OF_STEP);
  const met = device.secret;
  const next = nextSecret(met, handshake.rotationValue);
  await store.update((l) =>
    withMet(withHandshakeStored(l, device.id, { role: 'send', met, next, peerBase }), device.id)
  );
  return { met, next };
}

/**
 * Receiver, once `pairedConnectReceive` has returned on a code derived from
 * `met` (one of `device`'s secrets, from `codesToLookFor`). Stores the
 * handshake if the two rotate, and notes that they met. Throws
 * `PAIRED_WRONG_FINGERPRINT` if the sender is not on `met`.
 */
export async function beginPairedReceive(
  store: DeviceStore,
  device: PairedDevice,
  met: string,
  handshake: PairedHandshakeInfo
): Promise<Rotation | null> {
  const peer = handshake.peer;
  if (!rotationAgreed(transferHello(device), peer)) {
    if (device.missedInARow !== undefined) await store.update((l) => withMet(l, device.id));
    return null;
  }
  if (!senderFingerprintMatches(met, peer!.base)) throw new Error(PAIRED_WRONG_FINGERPRINT);
  const next = nextSecret(met, handshake.rotationValue);
  await store.update((l) =>
    withMet(withHandshakeStored(l, device.id, { role: 'receive', met, next }), device.id)
  );
  return { met, next };
}

/**
 * Either side, once the transfer has completed: the sender when its send
 * returned, the receiver when a text arrived or a file was saved. Stores the
 * rotation, if there was one, and that the device was just used - one write.
 */
export async function finishPairedExchange(
  store: DeviceStore,
  deviceId: string,
  rotation: Rotation | null,
  nowMs: number = Date.now()
): Promise<void> {
  await store.update((l) =>
    withDeviceUsed(
      rotation ? withCompletionStored(l, deviceId, rotation.met, rotation.next) : l,
      deviceId,
      nowMs
    )
  );
}

// ---------------------------------------------------------------------------
// Devices that never meet

/**
 * Note a paired transfer that never met the other device - a send nobody
 * picked up, a receive that found nothing. Returns the device as stored
 * now, for `shouldSuggestPairingAgain`.
 */
export async function recordPairedMiss(
  store: DeviceStore,
  deviceId: string
): Promise<PairedDevice | undefined> {
  const after = await store.update((l) =>
    l.map((d) => (d.id === deviceId ? { ...d, missedInARow: (d.missedInARow ?? 0) + 1 } : d))
  );
  return after.find((d) => d.id === deviceId);
}

/**
 * Whether a failure message should add the hint to pair again: two devices
 * out of step never meet, which looks exactly like the other one being off,
 * so after `PAIR_AGAIN_AFTER_MISSES` misses in a row it is worth saying.
 */
export function shouldSuggestPairingAgain(device: PairedDevice | undefined): boolean {
  return (device?.missedInARow ?? 0) >= PAIR_AGAIN_AFTER_MISSES;
}

// ---------------------------------------------------------------------------
// Pairing

/**
 * The secret to store for a new pairing, from the handshake of the exchange
 * that completed it. Neither side stores the pairing before this exchange
 * completes, so there is nothing to keep in step: if both rotate, each
 * stores the next secret straight away, with no `old`, and the pairing
 * secret itself - in the QR code or the pasted text - is spent. A peer
 * without rotation (an older version, Symbian) keeps the pairing secret.
 *
 * Both sides hold only `initial`, so the other side's fingerprint must name
 * it; otherwise this throws `PAIRED_WRONG_FINGERPRINT`.
 */
export function pairingSecret(initial: string, handshake: PairedHandshakeInfo): string {
  const ours: RotationHello = { wants: true, base: baseFingerprint(initial) };
  if (!rotationAgreed(ours, handshake.peer)) return initial;
  if (handshake.peer!.base !== ours.base) throw new Error(PAIRED_WRONG_FINGERPRINT);
  return nextSecret(initial, handshake.rotationValue);
}

/** What to send in the pairing exchange's version record. */
export function pairingHello(initial: string): RotationHello {
  return { wants: true, base: baseFingerprint(initial) };
}

/** The record of a pairing that has just completed. */
export function newPairing(fields: {
  name: string;
  secret: string;
  role: 'first' | 'second';
  peerMaxText?: number;
  nowMs?: number;
}): PairedDevice {
  return {
    id: newDeviceId(),
    name: fields.name,
    secret: fields.secret,
    role: fields.role,
    ...(fields.peerMaxText !== undefined ? { peerMaxText: fields.peerMaxText } : {}),
    addedAt: fields.nowMs ?? Date.now(),
  };
}

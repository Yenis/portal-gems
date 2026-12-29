// Desktop pairing glue (renderer side). Mirrors app-mobile/src/pairing.ts;
// the protocol logic lives in @portalgems/core, engine access goes over IPC.

import {
  beginPairedReceive,
  beginPairedSend,
  candidateCodes,
  codesToLookFor,
  currentBucket,
  deriveCode,
  deviceSlots,
  encodeHandshake,
  finishPairedExchange,
  isTransitFailure,
  lookSecrets,
  nameplateOf,
  newPairing,
  pairedDeviceNow,
  pairingHello,
  pairingSecret,
  pairingTurns,
  parseHandshake,
  isHandshakeOffer,
  PAIRED_WRONG_FINGERPRINT,
  PAIRING_HANDSHAKE_FILE,
  PAIRED_CODE_ATTEMPTS,
  PAIRING_TIMED_OUT,
  pollPauseMs,
  PAIRED_RECEIVE_TIMEOUT_MS,
  recordPairedMiss,
  sanitizeDeviceName,
  transferHello,
  wantsMessageHandshake,
  deviceStore,
  earlierPairingNamedLike,
  withEarlierReplaced,
  type PairedDevice,
  type PairedHandshakeInfo,
  type PairingPayload,
  type Rotation,
  type RotationHello,
} from '@portalgems/core';
import { currentServer } from './server';

const pg = () => window.portalgems;

// Every change to the list goes through one store, one change at a time, and
// none is written over a list that could not be read (see devicestore.ts in
// core).
// The main process does the reading and writing (main.ts, readPairs and
// writePairs); there is one renderer, so this is the only writer.
export const devices = deviceStore({
  read: () => pg().pairsGet(),
  write: (json) => pg().pairsSet(json),
});

/** The list, most recently used first, which is the order every list shows. */
export function loadDevices(): Promise<PairedDevice[]> {
  return devices.load();
}

/** Store a pairing that has just completed (see `newPairing`). */
async function addDevice(device: PairedDevice): Promise<PairedDevice> {
  await devices.update((list) => [...list, device]);
  return device;
}

/**
 * Rename a paired device locally. An empty name clears the rename, so the
 * device goes back to calling itself what it calls itself; `name` is never
 * touched, which is what makes that possible.
 */
export async function renameDevice(id: string, label: string): Promise<void> {
  const clean = sanitizeDeviceName(label);
  await devices.update((list) =>
    list.map((d) => (d.id === id ? { ...d, label: clean.length > 0 ? clean : undefined } : d))
  );
}

/**
 * The earlier pairing that may be this same device paired again, for the
 * success card to ask about (see earlierPairingNamedLike).
 */
export async function earlierPairingFor(device: PairedDevice): Promise<PairedDevice | null> {
  return earlierPairingNamedLike(await loadDevices(), device);
}

/** The user said the earlier pairing is this device: drop it, keep its rename. */
export async function replaceEarlierPairing(addedId: string, earlierId: string): Promise<void> {
  await devices.update((list) => withEarlierReplaced(list, addedId, earlierId));
}

export async function removeDevice(id: string): Promise<void> {
  await devices.update((list) => list.filter((d) => d.id !== id));
}

// ---------------------------------------------------------------------------
// Paired transfers (docs/PAIRING-ROTATION-DESIGN.md, section 16; the steps
// are pairedexchange.ts in core). One exchange per pairing at a time, for
// the whole window: every paired send and receive takes its turn here.

export const turns = pairingTurns();

/**
 * When each pairing last rotated, by device id, since the app started: a
 * chat rotates only if that is a day ago (chatrotation.ts in core). Kept in
 * memory only, since it says when two people last talked.
 */
export const rotatedAt = new Map<string, number>();

/** The exchange is complete: store that, and note when it rotated. */
async function finishExchange(deviceId: string, rotation: Rotation | null): Promise<void> {
  await finishPairedExchange(devices, deviceId, rotation);
  if (rotation) rotatedAt.set(deviceId, Date.now());
}

/**
 * A paired transfer that never met the other device: a send nobody picked
 * up, a receive that found nothing. Returns the device as stored now.
 */
export function notePairedMiss(deviceId: string): Promise<PairedDevice | undefined> {
  return recordPairedMiss(devices, deviceId);
}

/**
 * Join a code as the receiver. This and `pairedRequest` need no time limit
 * here: the engine gives up by itself once it has heard nothing for a while
 * (`SILENCE_LIMIT` and `OFFER_SILENCE_LIMIT` in
 * native/wormhole-core/src/paired.rs), so a code left by a sender that died
 * does not hold the polling loop. A limit on the whole call would cut off a
 * live sender on a slow server.
 */
function connectReceive(
  transferId: number,
  code: string,
  hello: RotationHello
): Promise<PairedHandshakeInfo> {
  return pg().pairedConnectReceive(transferId, code, currentServer(), hello);
}

/**
 * The nameplates claimed on the server, asked once per pass of a receive
 * loop, so the loop joins only codes a sender holds: three secrets with nine
 * codes each would otherwise be 27 connections a pass. Null when the server
 * could not say, and then every code is tried as before.
 */
async function claimedNameplates(): Promise<Set<string> | null> {
  try {
    return new Set(await pg().listNameplates(currentServer()));
  } catch {
    return null;
  }
}

function onServer<T extends { code: string }>(codes: T[], claimed: Set<string> | null): T[] {
  return claimed === null ? codes : codes.filter((c) => claimed.has(nameplateOf(c.code)));
}

function pause(started: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(() => resolve(), pollPauseMs(Date.now() - started));
  });
}

/** What a paired send does around the engine, from the Send screen. */
export interface PairedSendSteps {
  /** Checked once the turn comes: a send cancelled while it waited stops. */
  isCancelled(): boolean;
  /** The code to claim, chosen from the device as stored now. */
  chooseCode(device: PairedDevice): string;
  /** The code is about to be claimed: the wait for the other device starts. */
  onWaiting(): void;
  /** The two have met. */
  onMet(): void;
  /** Send the payload on the connection parked under the transfer's id. */
  deliver(): Promise<void>;
}

/**
 * A paired send: in the pairing's turn, connect on a code from the secret as
 * stored now, store the handshake if the two rotate, deliver, and store the
 * completion. A failure anywhere leaves nothing parked under the id.
 */
export async function sendPaired(
  deviceId: string,
  transferId: number,
  steps: PairedSendSteps
): Promise<void> {
  const release = await turns.takeTurn(deviceId);
  try {
    const device = await pairedDeviceNow(devices, deviceId);
    if (steps.isCancelled()) throw new Error('cancelled');
    const code = steps.chooseCode(device);
    steps.onWaiting();
    const handshake = await pg().pairedConnectSend(
      transferId,
      code,
      currentServer(),
      transferHello(device)
    );
    steps.onMet();
    let rotation;
    try {
      rotation = await beginPairedSend(devices, device, handshake);
    } catch (e) {
      // Out of step, or the store failed: the receiver is told, and nothing
      // is sent.
      await pg().pairedClose(transferId).catch(() => undefined);
      throw e;
    }
    await steps.deliver();
    await finishExchange(deviceId, rotation);
  } catch (e) {
    // An archive prepared for this send, or a connection still parked.
    pg().cancel(transferId).catch(() => undefined);
    throw e;
  } finally {
    release();
  }
}

type Offer = Awaited<ReturnType<Window['portalgems']['pairedRequest']>>;

/**
 * An offer found by `receivePaired`, held in the pairing's turn until the
 * Receive screen is done with it.
 */
export interface PairedOffer {
  offer: Offer;
  /**
   * The text has been shown or the file saved: store the completion and
   * release the turn.
   */
  finish(): Promise<void>;
  /**
   * Release the turn without storing anything: declined, failed, cancelled,
   * or the screen left. Calling it again, or after `finish`, does nothing.
   */
  end(): void;
}

/**
 * One code, in the pairing's turn: connect, check the sender's fingerprint,
 * store the handshake, read the offer. Null when there was nothing there,
 * or nothing that should be taken; the turn is released then.
 */
async function tryPairedCode(
  deviceId: string,
  transferId: number,
  code: string,
  met: string,
  isCancelled: () => boolean
): Promise<PairedOffer | null> {
  const release = await turns.takeTurn(deviceId);
  let held = true;
  const end = () => {
    if (held) {
      held = false;
      release();
    }
  };
  try {
    // Read inside the turn: a send that completed meanwhile may have moved
    // the secrets on, and a code from one this device no longer holds is
    // not worth joining.
    const device = await pairedDeviceNow(devices, deviceId);
    if (isCancelled() || !lookSecrets(deviceSlots(device)).includes(met)) {
      end();
      return null;
    }
    let handshake;
    try {
      handshake = await connectReceive(transferId, code, transferHello(device));
    } catch {
      // Unclaimed (the sender is not there yet) or abandoned (a stale claim
      // from a sender that died): either way, the next code.
      end();
      return null;
    }
    let rotation;
    try {
      rotation = await beginPairedReceive(devices, device, met, handshake);
    } catch (e) {
      await pg().pairedClose(transferId).catch(() => undefined);
      // Not a device in step: close and keep looking.
      if (e instanceof Error && e.message === PAIRED_WRONG_FINGERPRINT) {
        end();
        return null;
      }
      throw e;
    }
    let offer;
    try {
      offer = await pg().pairedRequest(transferId);
    } catch {
      // The sender went away after the handshake. It moves on to its next
      // code, which the loop covers.
      end();
      return null;
    }
    return {
      offer,
      async finish() {
        if (!held) return;
        try {
          await finishExchange(deviceId, rotation);
        } finally {
          end();
        }
      },
      end,
    };
  } catch (e) {
    end();
    throw e;
  }
}

/**
 * Look for a transfer from a paired device until one is found, the wait
 * runs out (PAIRED_RECEIVE_TIMEOUT_MS) or `isCancelled`. Each pass lists the
 * claimed nameplates once and tries the listed codes of every secret the
 * device holds, in the order `codesToLookFor` gives. Rejects with
 * PAIRING_TIMED_OUT when nothing was found.
 */
export async function receivePaired(
  deviceId: string,
  transferId: number,
  isCancelled: () => boolean
): Promise<PairedOffer> {
  const started = Date.now();
  const deadline = started + PAIRED_RECEIVE_TIMEOUT_MS;
  while (Date.now() < deadline && !isCancelled()) {
    const claimed = await claimedNameplates();
    const device = await pairedDeviceNow(devices, deviceId);
    for (const { code, met } of onServer(codesToLookFor(device), claimed)) {
      if (isCancelled()) break;
      const found = await tryPairedCode(deviceId, transferId, code, met, isCancelled);
      if (found) return found;
    }
    if (isCancelled()) break;
    // Every code tried is a fresh connection to the server; without a pause
    // this loop would open several a second for the whole wait.
    await pause(started);
  }
  throw new Error(PAIRING_TIMED_OUT);
}

// ---------------------------------------------------------------------------
// Pairing

/**
 * Scanner/paster side: send our device name over the derived code.
 *
 * The name travels as a wormhole *message* where the other side can read one
 * (`payload.hs`). A file needs transit - a connection the two devices open to
 * each other - and the first time two devices meet that is exactly what tends
 * to fail, which used to strand both sides of a pairing. A message rides
 * inside the offer itself, so pairing asks nothing of the network beyond
 * reaching the mailbox, which both devices have already done by this point.
 * A peer that predates the message form is still sent a file.
 *
 * The connection is a paired one, so the pairing is the first rotation:
 * if the other side rotates too, the secret stored is the next one, and the
 * pairing secret is spent (`pairingSecret`).
 */
export async function completePairingAsScanner(
  payload: PairingPayload,
  myName: string,
  transferId: number
): Promise<PairedDevice> {
  const handshake = encodeHandshake(myName);
  // Only send a message to a device that said it can read one. Anything
  // older - and Symbian - still wants the file, and sending what the peer
  // understands is what keeps pairing across versions working.
  const path = wantsMessageHandshake(payload)
    ? null
    : await pg().writeTemp(PAIRING_HANDSHAKE_FILE, handshake);
  try {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < PAIRED_CODE_ATTEMPTS; attempt += 1) {
      try {
        const code = deriveCode(payload.secret, currentBucket(), attempt);
        const met = await pg().pairedConnectSend(
          transferId,
          code,
          currentServer(),
          pairingHello(payload.secret)
        );
        let secret;
        try {
          secret = pairingSecret(payload.secret, met);
        } catch (e) {
          await pg().pairedClose(transferId).catch(() => undefined);
          throw e;
        }
        if (path === null) {
          await pg().pairedSendText(transferId, handshake);
        } else {
          await pg().pairedSendFile(transferId, path);
        }
        return await addDevice(
          newPairing({ name: payload.name, secret, role: 'second', peerMaxText: payload.mt })
        );
      } catch (e) {
        lastError = e;
        // A message needs no transit, so this should not happen for that
        // reason any more - but a file still can, and then the code it failed
        // on is spent (the nameplate goes the moment the two sides meet), so
        // the next one is where the other side is looking.
        if (!isTransitFailure(e)) throw e;
      }
    }
    throw lastError ?? new Error('pairing failed');
  } finally {
    if (path !== null) pg().deleteFile(path).catch(() => undefined);
  }
}

/**
 * Displayer side: poll derived codes until the peer's handshake arrives, and
 * store the pairing - with the next secret, if the peer rotates too.
 */
export async function waitForPairingAsDisplayer(
  payload: PairingPayload,
  transferId: number,
  isCancelled: () => boolean,
  timeoutMs: number = PAIRED_RECEIVE_TIMEOUT_MS
): Promise<PairedDevice> {
  const tempDir = await pg().tempDir();
  const started = Date.now();
  const deadline = started + timeoutMs;
  const hello = pairingHello(payload.secret);
  const stored = (name: string, secret: string, peerMaxText: number | undefined) =>
    addDevice(newPairing({ name, secret, role: 'first', peerMaxText }));
  // Only a failure from after the peer was found is worth reporting. The
  // rest of the loop is unclaimed codes, which only ever mean "not yet".
  let realError: unknown = null;
  while (Date.now() < deadline && !isCancelled()) {
    const claimed = await claimedNameplates();
    const codes = candidateCodes(payload.secret).map((code) => ({ code }));
    for (const { code } of onServer(codes, claimed)) {
      if (isCancelled()) break;
      let secret;
      try {
        const met = await connectReceive(transferId, code, hello);
        try {
          secret = pairingSecret(payload.secret, met);
        } catch (e) {
          await pg().pairedClose(transferId).catch(() => undefined);
          realError = e;
          continue;
        }
      } catch {
        continue;
      }
      let offer;
      try {
        // The joiner sends its handshake as soon as the two have met.
        offer = await pg().pairedRequest(transferId);
      } catch (e) {
        realError = e;
        continue;
      }
      // A handshake sent as a message is already here - the engine
      // acknowledged it as it was read, so there is nothing to accept.
      if (offer.text != null) {
        const message = parseHandshake(offer.text);
        if (message) return await stored(message.name, secret, message.mt);
        realError = new Error('malformed handshake');
        continue;
      }
      try {
        // A peer on 1.3.x, or Symbian, still sends the handshake as a file;
        // take it the old way so pairing with one keeps working. Not
        // bounded, deliberately: the two sides have met by now and the
        // nameplate is already released, so cutting the transfer off would
        // strand both of them with nothing left to find.
        // This is the one transfer taken without asking, so it has to look
        // like a handshake first: one small file.
        if (!isHandshakeOffer(offer.fileSize, offer.folder != null)) {
          pg().reject(transferId).catch(() => undefined);
          realError = new Error('malformed handshake');
          continue;
        }
        const saved = await pg().accept(transferId, tempDir);
        const message = parseHandshake(await pg().readText(saved));
        pg().deleteFile(saved).catch(() => undefined);
        if (message) return await stored(message.name, secret, message.mt);
        realError = new Error('malformed handshake');
      } catch (e) {
        // The peer was here and the handshake failed - transit, usually. It
        // moves on to its next code, which this loop already covers.
        realError = e;
      }
    }
    if (isCancelled()) break;
    await pause(started);
  }
  throw realError ?? new Error(PAIRING_TIMED_OUT);
}

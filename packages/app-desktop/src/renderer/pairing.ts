// Desktop pairing glue (renderer side). Mirrors app-mobile/src/pairing.ts;
// the protocol logic lives in @portalgems/core, engine access goes over IPC.

import {
  candidateCodes,
  currentBucket,
  deriveCode,
  encodeHandshake,
  isTransitFailure,
  newDeviceId,
  parseHandshake,
  isHandshakeOffer,
  PAIRING_HANDSHAKE_FILE,
  PAIRED_ATTEMPT_TIMEOUT_MS,
  PAIRED_CODE_ATTEMPTS,
  PAIRING_TIMED_OUT,
  pollPauseMs,
  PAIRED_RECEIVE_TIMEOUT_MS,
  sanitizeDeviceName,
  wantsMessageHandshake,
  deviceStore,
  withDeviceUsed,
  earlierPairingNamedLike,
  withEarlierReplaced,
  type PairedDevice,
  type PairingPayload,
} from '@portalgems/core';
import { currentServer } from './server';

const pg = () => window.portalgems;

// Every change to the list goes through one store, one change at a time, and
// none is written over a list that could not be read (see devicestore.ts in
// core).
// The main process does the reading and writing (main.ts, readPairs and
// writePairs); there is one renderer, so this is the only writer.
const devices = deviceStore({
  read: () => pg().pairsGet(),
  write: (json) => pg().pairsSet(json),
});

/** The list, most recently used first, which is the order every list shows. */
export function loadDevices(): Promise<PairedDevice[]> {
  return devices.load();
}

export async function addDevice(name: string, secret: string): Promise<PairedDevice> {
  const device: PairedDevice = { id: newDeviceId(), name, secret, addedAt: Date.now() };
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

/** Note that a transfer with this device has just completed. */
export async function markDeviceUsed(id: string): Promise<void> {
  await devices.update((list) => withDeviceUsed(list, id));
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

/**
 * One attempt at receiving on a derived code, abandoned after
 * PAIRED_ATTEMPT_TIMEOUT_MS. A nameplate still held by a sender that died
 * while waiting would otherwise hold the attempt - and the polling loop
 * around it - open indefinitely. Cancelling rejects the pending request, so
 * callers simply move on to the next candidate.
 */
export function requestReceiveBounded(
  transferId: number,
  code: string
): ReturnType<Window['portalgems']['requestReceive']> {
  const timer = setTimeout(() => pg().cancel(transferId), PAIRED_ATTEMPT_TIMEOUT_MS);
  return pg()
    .requestReceive(transferId, code, currentServer())
    .finally(() => clearTimeout(timer));
}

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
        if (path === null) {
          await pg().sendText(transferId, handshake, code, currentServer());
        } else {
          await pg().send(transferId, path, code, currentServer());
        }
        return await addDevice(payload.name, payload.secret);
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

/** Displayer side: poll derived codes until the peer's handshake arrives. */
export async function waitForPairingAsDisplayer(
  payload: PairingPayload,
  transferId: number,
  isCancelled: () => boolean,
  timeoutMs: number = PAIRED_RECEIVE_TIMEOUT_MS
): Promise<PairedDevice> {
  const tempDir = await pg().tempDir();
  const started = Date.now();
  const deadline = started + timeoutMs;
  // Only a failure from after the peer was found is worth reporting. The
  // rest of the loop is unclaimed codes, which only ever mean "not yet".
  let realError: unknown = null;
  while (Date.now() < deadline && !isCancelled()) {
    for (const code of candidateCodes(payload.secret)) {
      if (isCancelled()) break;
      let offer;
      try {
        // Bounded: a nameplate still held by a sender that died would hold
        // the loop open otherwise.
        offer = await requestReceiveBounded(transferId, code);
      } catch {
        continue;
      }
      // A handshake sent as a message is already here - the engine
      // acknowledged it as it arrived, so there is nothing to accept.
      if (offer.text != null) {
        const message = parseHandshake(offer.text);
        if (message) return await addDevice(message.name, payload.secret);
        realError = new Error('malformed handshake');
        continue;
      }
      try {
        // A peer on 1.3.x still sends the handshake as a file; take it the
        // old way so pairing with one keeps working. Not bounded,
        // deliberately: the two sides have met by now and the nameplate is
        // already released, so cutting the transfer off would strand both of
        // them with nothing left to find.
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
        if (message) return await addDevice(message.name, payload.secret);
        realError = new Error('malformed handshake');
      } catch (e) {
        // The peer was here and the handshake failed - transit, usually. It
        // moves on to its next code, which this loop already covers.
        realError = e;
      }
    }
    if (isCancelled()) break;
    await new Promise<void>((resolve) => {
      setTimeout(() => resolve(), pollPauseMs(Date.now() - started));
    });
  }
  throw realError ?? new Error(PAIRING_TIMED_OUT);
}

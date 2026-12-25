// Mobile pairing glue: storage via the (Keystore-encrypted) native store,
// paired transfers, and the two halves of the pairing handshake, all on the
// engine's two-step paired connections. The protocol logic lives in
// @portalgems/core (pairedexchange.ts says what is stored when).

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
  PAIRED_ATTEMPT_TIMEOUT_MS,
  PAIRED_CODE_ATTEMPTS,
  PAIRING_TIMED_OUT,
  pollPauseMs,
  PAIRED_RECEIVE_TIMEOUT_MS,
  parsePairingPayload,
  recordPairedMiss,
  sanitizeDeviceName,
  transferHello,
  wantsMessageHandshake,
  deviceStore,
  earlierPairingNamedLike,
  withEarlierReplaced,
  type PairedDevice,
  type PairingPayload,
  type ServerConfig,
} from '@portalgems/core';
import {
  listNameplates,
  pairedConnectReceive,
  pairedConnectSend,
  requestReceive,
  type IncomingFileLike,
  type PairedReceiveConnectionLike,
  type PairedSendConnectionLike,
} from 'wormhole-rn';
import {
  cacheDir,
  deleteFile,
  getPairedDevicesJson,
  incomingDir,
  readTextFile,
  setPairedDevicesJson,
  writeTextFile,
} from './native';
import { currentServer } from './server';

// Every change to the list goes through one store, one change at a time, and
// none is written over a list that could not be read (see devicestore.ts in
// core).
// The native module keeps the list in the Keystore-encrypted preferences
// (PortalGemsNativeModule.kt); this is the only writer.
const devices = deviceStore({
  read: () => getPairedDevicesJson(),
  write: (json) => setPairedDevicesJson(json),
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

/**
 * Run one attempt on a derived code, abandoned after PAIRED_ATTEMPT_TIMEOUT_MS
 * or when `outer` aborts, whichever comes first.
 *
 * A nameplate still held by a sender that died while waiting makes a receiver
 * join and then wait forever for a handshake that never comes, and a polling
 * loop's own deadline is only checked between attempts - so without this one
 * stale code stalls the whole loop. Aborting rejects the attempt, and the
 * caller moves on to the next candidate.
 */
export async function withAttemptBound<T>(
  outer: AbortSignal,
  run: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const attempt = new AbortController();
  const forward = () => attempt.abort();
  if (outer.aborted) attempt.abort();
  outer.addEventListener('abort', forward);
  const timer = setTimeout(() => attempt.abort(), PAIRED_ATTEMPT_TIMEOUT_MS);
  try {
    return await run(attempt.signal);
  } finally {
    clearTimeout(timer);
    outer.removeEventListener('abort', forward);
  }
}

/** The code carried something other than a pairing invitation. */
export class NotAnInvitationError extends Error {}

/**
 * Joining side of pairing over a code: receive the invitation the other
 * device sent as a text message. A file offered on the code is declined, so
 * the sender fails cleanly instead of waiting.
 */
export async function receivePairingInvitation(
  code: string,
  signal: AbortSignal
): Promise<PairingPayload> {
  const server = await currentServer();
  const incoming = await requestReceive(code, server, { signal });
  const text = incoming.text();
  if (text === undefined) {
    incoming.reject().catch(() => undefined);
    throw new NotAnInvitationError();
  }
  const payload = parsePairingPayload(text);
  if (!payload) throw new NotAnInvitationError();
  return payload;
}

const quietListener = {
  onCode: () => {},
  onTransit: () => {},
  onProgress: () => {},
};

// ---------------------------------------------------------------------------
// Paired transfers (docs/PAIRING-ROTATION-DESIGN.md, section 16; the steps
// are pairedexchange.ts in core). One exchange per pairing at a time, for
// the whole app: every paired send and receive takes its turn here.

const turns = pairingTurns();

/**
 * A paired transfer that never met the other device: a send nobody picked
 * up, a receive that found nothing. Returns the device as stored now.
 */
export function notePairedMiss(deviceId: string): Promise<PairedDevice | undefined> {
  return recordPairedMiss(devices, deviceId);
}

/**
 * The nameplates claimed on the server, asked once per pass of a receive
 * loop, so the loop joins only codes a sender holds: three secrets with nine
 * codes each would otherwise be 27 connections a pass. Null when the server
 * could not say, and then every code is tried.
 */
async function claimedNameplates(
  server: ServerConfig,
  signal: AbortSignal
): Promise<Set<string> | null> {
  try {
    return new Set(
      await withAttemptBound(signal, (attempt) => listNameplates(server, { signal: attempt }))
    );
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
  /** The code to claim, chosen from the device as stored now. */
  chooseCode(device: PairedDevice): Promise<string>;
  /** The code is about to be claimed: the wait for the other device starts. */
  onWaiting(): void;
  /** The two have met. */
  onMet(): void;
  /** Send the payload on the connection. */
  deliver(connection: PairedSendConnectionLike): Promise<void>;
}

/**
 * A paired send: in the pairing's turn, connect on a code from the secret as
 * stored now, store the handshake if the two rotate, deliver, and store the
 * completion. `signal` cancels it, waiting for its turn included.
 */
export async function sendPaired(
  deviceId: string,
  signal: AbortSignal,
  steps: PairedSendSteps
): Promise<void> {
  const release = await turns.takeTurn(deviceId);
  try {
    const device = await pairedDeviceNow(devices, deviceId);
    if (signal.aborted) throw new Error('cancelled');
    const server = await currentServer();
    const code = await steps.chooseCode(device);
    steps.onWaiting();
    const connection = await pairedConnectSend(code, server, transferHello(device), { signal });
    steps.onMet();
    let rotation;
    try {
      rotation = await beginPairedSend(devices, device, connection.handshake());
    } catch (e) {
      // Out of step, or the store failed: the receiver is told, and nothing
      // is sent.
      await connection.close().catch(() => undefined);
      throw e;
    }
    await steps.deliver(connection);
    await finishPairedExchange(devices, deviceId, rotation);
  } finally {
    release();
  }
}

/**
 * An offer found by `receivePaired`, held in the pairing's turn until the
 * Receive screen is done with it.
 */
export interface PairedOffer {
  incoming: IncomingFileLike;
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
  server: ServerConfig,
  code: string,
  met: string,
  signal: AbortSignal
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
    if (signal.aborted || !lookSecrets(deviceSlots(device)).includes(met)) {
      end();
      return null;
    }
    let connection: PairedReceiveConnectionLike;
    try {
      // Bounded: a nameplate still held by a sender that died would hold
      // the loop open otherwise.
      connection = await withAttemptBound(signal, (attempt) =>
        pairedConnectReceive(code, server, transferHello(device), { signal: attempt })
      );
    } catch {
      // Unclaimed (the sender is not there yet) or abandoned (a stale claim
      // from a sender that died): either way, the next code.
      end();
      return null;
    }
    let rotation;
    try {
      rotation = await beginPairedReceive(devices, device, met, connection.handshake());
    } catch (e) {
      await connection.close().catch(() => undefined);
      // Not a device in step: close and keep looking.
      if (e instanceof Error && e.message === PAIRED_WRONG_FINGERPRINT) {
        end();
        return null;
      }
      throw e;
    }
    let incoming;
    try {
      // Bounded too: the sender offers straight after its own store, so a
      // wait longer than an attempt means it died in between.
      incoming = await withAttemptBound(signal, (attempt) =>
        connection.request({ signal: attempt })
      );
    } catch {
      // The sender went away after the handshake. It moves on to its next
      // code, which the loop covers.
      end();
      return null;
    }
    return {
      incoming,
      async finish() {
        if (!held) return;
        try {
          await finishPairedExchange(devices, deviceId, rotation);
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
 * runs out (PAIRED_RECEIVE_TIMEOUT_MS) or `signal` aborts. Each pass lists
 * the claimed nameplates once and tries the listed codes of every secret the
 * device holds, in the order `codesToLookFor` gives. Rejects with
 * PAIRING_TIMED_OUT when nothing was found.
 */
export async function receivePaired(deviceId: string, signal: AbortSignal): Promise<PairedOffer> {
  const server = await currentServer();
  const started = Date.now();
  const deadline = started + PAIRED_RECEIVE_TIMEOUT_MS;
  while (Date.now() < deadline && !signal.aborted) {
    const claimed = await claimedNameplates(server, signal);
    const device = await pairedDeviceNow(devices, deviceId);
    for (const { code, met } of onServer(codesToLookFor(device), claimed)) {
      if (signal.aborted) break;
      const found = await tryPairedCode(deviceId, server, code, met, signal);
      if (found) return found;
    }
    if (signal.aborted) break;
    // Every code tried is a fresh connection to the server; without a pause
    // this loop would open several a second for the whole wait.
    await pause(started);
  }
  throw new Error(PAIRING_TIMED_OUT);
}

// ---------------------------------------------------------------------------
// Pairing

/**
 * Scanner side of the handshake: send our device name over the derived code.
 * On success the displayer has stored us; we store them (payload.name).
 *
 * The name travels as a wormhole *message* where the other side can read one
 * (`payload.hs`). A file needs transit - a connection the two devices open to
 * each other - and the first time two devices meet that is exactly what tends
 * to fail, which used to strand both sides of a pairing. A message rides
 * inside the offer itself, so pairing asks nothing of the network beyond
 * reaching the mailbox, which both devices have already done by this point.
 * A peer that predates the message form is still sent a file.
 *
 * The connection is a paired one, so the pairing is the first rotation: if
 * the other side rotates too, the secret stored is the next one, and the
 * pairing secret is spent (`pairingSecret`).
 */
export async function completePairingAsScanner(
  payload: PairingPayload,
  myName: string,
  signal: AbortSignal
): Promise<PairedDevice> {
  const server = await currentServer();
  const handshake = encodeHandshake(myName);
  // Only send a message to a device that said it can read one. Anything
  // older - and Symbian - still wants the file, and sending what the peer
  // understands is what keeps pairing across versions working.
  const asMessage = wantsMessageHandshake(payload);
  const path = asMessage
    ? null
    : await writeTextFile(cacheDir, PAIRING_HANDSHAKE_FILE, handshake);
  try {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < PAIRED_CODE_ATTEMPTS; attempt += 1) {
      if (signal.aborted) break;
      try {
        const code = deriveCode(payload.secret, currentBucket(), attempt);
        const connection = await pairedConnectSend(
          code,
          server,
          pairingHello(payload.secret),
          { signal }
        );
        let secret;
        try {
          secret = pairingSecret(payload.secret, connection.handshake());
        } catch (e) {
          await connection.close().catch(() => undefined);
          throw e;
        }
        if (path === null) {
          await connection.sendText(handshake, { signal });
        } else {
          await connection.sendFile(path, quietListener, { signal });
        }
        return await addDevice(
          newPairing({ name: payload.name, secret, role: 'second', peerMaxText: payload.mt })
        );
      } catch (e) {
        lastError = e;
        // A message needs no transit, so this should not happen for that
        // reason any more - but a file still can, and then the code it
        // failed on is spent (the nameplate goes the moment the two sides
        // meet), so the next one is where the other side is looking.
        if (!isTransitFailure(e)) throw e;
      }
    }
    throw lastError ?? new Error('pairing cancelled');
  } finally {
    if (path !== null) deleteFile(path).catch(() => undefined);
  }
}

/**
 * Displayer side: poll the derived codes until the scanner's handshake
 * arrives, and store the pairing - with the next secret, if the peer rotates
 * too.
 */
export async function waitForPairingAsDisplayer(
  payload: PairingPayload,
  signal: AbortSignal,
  timeoutMs: number = PAIRED_RECEIVE_TIMEOUT_MS
): Promise<PairedDevice> {
  const server = await currentServer();
  const started = Date.now();
  const deadline = started + timeoutMs;
  const hello = pairingHello(payload.secret);
  const stored = (name: string, secret: string, peerMaxText: number | undefined) =>
    addDevice(newPairing({ name, secret, role: 'first', peerMaxText }));
  // Only a failure from after the peer was found is worth reporting. The
  // rest of the loop is unclaimed codes, which only ever mean "not yet".
  let realError: unknown = null;
  while (Date.now() < deadline && !signal.aborted) {
    const claimed = await claimedNameplates(server, signal);
    const codes = candidateCodes(payload.secret).map((code) => ({ code }));
    for (const { code } of onServer(codes, claimed)) {
      if (signal.aborted) break;
      let connection: PairedReceiveConnectionLike;
      try {
        // The bound belongs on the wait for the peer and nowhere else. A
        // nameplate still held by a sender that died would otherwise hold
        // the loop open - but the transfer that follows must be left alone,
        // because by then the two sides have met and the nameplate is
        // already released. Cutting that off strands both of them with
        // nothing left to find.
        connection = await withAttemptBound(signal, (attempt) =>
          pairedConnectReceive(code, server, hello, { signal: attempt })
        );
      } catch {
        continue;
      }
      let secret;
      try {
        secret = pairingSecret(payload.secret, connection.handshake());
      } catch (e) {
        await connection.close().catch(() => undefined);
        realError = e;
        continue;
      }
      let incoming;
      try {
        // The joiner sends its handshake as soon as the two have met.
        incoming = await withAttemptBound(signal, (attempt) =>
          connection.request({ signal: attempt })
        );
      } catch (e) {
        realError = e;
        continue;
      }
      // A handshake sent as a message is already here - the engine
      // acknowledged it as it was read, so there is nothing to accept.
      const sent = incoming.text();
      if (sent !== undefined) {
        const message = parseHandshake(sent);
        if (message) return await stored(message.name, secret, message.mt);
        realError = new Error('malformed handshake');
        continue;
      }
      try {
        // A peer on 1.3.x, or Symbian, still sends the handshake as a file;
        // take it the old way so pairing with one keeps working. This is the
        // one transfer taken without asking, so it has to look like a
        // handshake first: one small file.
        if (!isHandshakeOffer(Number(incoming.fileSize()), incoming.folderOffer() != null)) {
          incoming.reject().catch(() => undefined);
          realError = new Error('malformed handshake');
          continue;
        }
        const saved = await incoming.accept(incomingDir, quietListener, { signal });
        const message = parseHandshake(await readTextFile(saved));
        deleteFile(saved).catch(() => undefined);
        if (message) return await stored(message.name, secret, message.mt);
        realError = new Error('malformed handshake');
      } catch (e) {
        // The peer was here and the file handshake failed - transit, most
        // likely. It moves on to its next code, which this loop covers.
        realError = e;
      }
    }
    if (signal.aborted) break;
    await pause(started);
  }
  throw realError ?? new Error(PAIRING_TIMED_OUT);
}

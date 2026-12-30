// A chat message's exchange as the apps run it around the engine's paired
// connections (docs/MESSAGING-DESIGN-REVISION-3.md, section 4). The engine
// calls stay in each app; what to store, and when, lives here once, as
// pairedexchange.ts has it for transfers:
//
//   sender                                  receiver
//   pairedDeviceNow: `claimed`              takeTurnIfFree(device)
//   pairedConnectSend(code,                 pairedConnectReceive(code,
//     helloFor(claimed, due))                 helloFor(device, got the turn))
//   takeTurnIfFree(device), if due          chatSenderWants(...)  - if not,
//   beginChatSend(...)  - may store           release the turn
//   send `encodeChatMessage`                read the message
//                                           takeChatMessage(...)  - may store
//                                           acknowledge it, or refuse it
//   finishChatRotation(...)                 finishChatRotation(...)
//   release the turn                        release the turn
//
// In a chat the hello's `wants` says one thing from each side: the sender's
// that a rotation is due, the receiver's that it holds its turn and can.
//
// Nothing here touches "last used", which would record when two people talked.

import { parseChatMessage, type ChatMessage } from './chat';
import { chatReceiveStep, chatSendStep } from './chatrotation';
import { type DeviceStore } from './devicestore';
import {
  PAIRED_OUT_OF_STEP,
  PAIRED_WRONG_FINGERPRINT,
  pairedDeviceNow,
  withMet,
  type PairedHandshakeInfo,
  type Rotation,
} from './pairedexchange';
import { type PairedDevice } from './pairing';
import {
  deviceSlots,
  lookSecrets,
  nextSecret,
  peerBaseFor,
  senderFingerprintMatches,
  withCompletionStored,
  withHandshakeStored,
} from './rotation';

/** The two met, so they are not out of reach: forget transfers that missed. */
async function noteMet(store: DeviceStore, device: PairedDevice): Promise<void> {
  if (device.missedInARow !== undefined) await store.update((l) => withMet(l, device.id));
}

/**
 * Sender, once the two have met. `claimed` is the device as it was when the
 * code was claimed, and the hello made from. `due` is what that hello said,
 * and `hasTurn` whether the pairing's turn was free just now. Returns the
 * rotation it stored, or null: the message is then sent marked accordingly.
 *
 * Throws `PAIRED_OUT_OF_STEP` when the two devices have to be paired again,
 * and `PAIRED_WRONG_FINGERPRINT` when the other side said nothing of its
 * secret, which no device in a chat leaves out. Close the connection then.
 */
export async function beginChatSend(
  store: DeviceStore,
  claimed: PairedDevice,
  handshake: PairedHandshakeInfo,
  { due, hasTurn }: { due: boolean; hasTurn: boolean }
): Promise<Rotation | null> {
  const { peer } = handshake;
  if (!peer) throw new Error(PAIRED_WRONG_FINGERPRINT);
  const now = await pairedDeviceNow(store, claimed.id);
  const peerBase = peerBaseFor(now, peer.base);
  const step = chatSendStep({
    wants: due,
    receiverCan: peer.wants,
    hasTurn,
    claimed: deviceSlots(claimed),
    now: deviceSlots(now),
    peerBase,
  });
  if (step === 'out-of-step') throw new Error(PAIRED_OUT_OF_STEP);
  if (step === 'plain') {
    await noteMet(store, now);
    return null;
  }
  const met = now.secret;
  const next = nextSecret(met, handshake.rotationValue);
  await store.update((l) =>
    withMet(withHandshakeStored(l, now.id, { role: 'send', met, next, peerBase }), now.id)
  );
  return { met, next };
}

/**
 * Receiver, once the two have met on a code derived from `met`: whether the
 * sender may rotate. If not, the turn can be given back now. Throws
 * `PAIRED_WRONG_FINGERPRINT` if the sender is not on `met`; close the
 * connection then.
 */
export function chatSenderWants(met: string, handshake: PairedHandshakeInfo): boolean {
  const { peer } = handshake;
  if (!peer || !senderFingerprintMatches(met, peer.base)) throw new Error(PAIRED_WRONG_FINGERPRINT);
  return peer.wants;
}

/**
 * Receiver, with the text that arrived, before acknowledging it. `hasTurn` is
 * whether it still holds the turn it announced. Returns the message and the
 * rotation it stored, if any - or null for a text to refuse, with nothing
 * stored.
 */
export async function takeChatMessage(
  store: DeviceStore,
  deviceId: string,
  met: string,
  handshake: PairedHandshakeInfo,
  hasTurn: boolean,
  raw: string
): Promise<{ message: ChatMessage; rotation: Rotation | null } | null> {
  const message = parseChatMessage(raw);
  if (!message) return null;
  const step = chatReceiveStep(hasTurn, message.rotates);
  if (step === 'refuse') return null;
  const device = await pairedDeviceNow(store, deviceId);
  if (step === 'plain') {
    await noteMet(store, device);
    return { message, rotation: null };
  }
  const next = nextSecret(met, handshake.rotationValue);
  await store.update((l) =>
    withMet(withHandshakeStored(l, deviceId, { role: 'receive', met, next }), deviceId)
  );
  return { message, rotation: { met, next } };
}

/**
 * Either side, once the message is acknowledged: move to the next secret, if
 * the exchange rotated. The turn is given back after this.
 */
export async function finishChatRotation(
  store: DeviceStore,
  deviceId: string,
  rotation: Rotation | null
): Promise<void> {
  if (!rotation) return;
  await store.update((l) => withCompletionStored(l, deviceId, rotation.met, rotation.next));
}

/**
 * Whether a message still waiting has to go out again on a new code: transfers
 * have moved the secret on so far that neither device looks for the one its
 * code came from. The app then resends it by itself, with its identity and
 * within the time it had left.
 */
export function chatCodeIsSpent(claimed: PairedDevice, now: PairedDevice): boolean {
  return !lookSecrets(deviceSlots(now)).includes(claimed.secret);
}

// A chat message between two devices, each with its store and its turns, as
// the apps will run it: the steps of chatexchange.ts in order, with the
// engine reduced to what its handshake hands back.

import { describe, expect, it } from 'vitest';
import { encodeChatMessage, newMessageId } from '../chat';
import {
  beginChatSend,
  chatCodeIsSpent,
  chatSenderWants,
  finishChatRotation,
  takeChatMessage,
} from '../chatexchange';
import { deviceStore, type DeviceStore } from '../devicestore';
import { toBase64Url, type PairedDevice } from '../pairing';
import {
  PAIRED_OUT_OF_STEP,
  PAIRED_WRONG_FINGERPRINT,
  beginPairedReceive,
  beginPairedSend,
  finishPairedExchange,
  pairedDeviceNow,
  pairingTurns,
  transferHello,
  type PairingTurns,
} from '../pairedexchange';
import { deviceSlots, helloFor, lookSecrets, nextSecret } from '../rotation';

const bytes = (from: number) => toBase64Url(Uint8Array.from({ length: 32 }, (_, i) => (from + i) % 256));
const [S0, S9] = [bytes(0), bytes(200)];

interface Side {
  store: DeviceStore;
  turns: PairingTurns;
  writes: () => number;
  peer: () => Promise<PairedDevice>;
}

function side(over: Partial<PairedDevice> = {}): Side {
  let json = JSON.stringify([{ id: 'peer', name: 'P', secret: S0, addedAt: 1, ...over }]);
  let writes = 0;
  const store = deviceStore({
    read: async () => json,
    write: async (j) => {
      json = j;
      writes += 1;
    },
  });
  return { store, turns: pairingTurns(), writes: () => writes, peer: () => pairedDeviceNow(store, 'peer') };
}

let session = 0;

interface Options {
  due?: boolean;
  /** The device as the sender claimed with it, if that was earlier. */
  claimed?: PairedDevice;
  /** Runs once the two have met, before the sender goes on. */
  whileMeeting?: () => Promise<void>;
  /** The receiver has the message, and its acknowledgement is lost. */
  loseAck?: boolean;
}

/** One message from `from` to `to`; what the receiver took, or null. */
async function message(from: Side, to: Side, options: Options = {}) {
  const { due = true, whileMeeting, loseAck } = options;
  const claimed = options.claimed ?? (await from.peer());
  const rotationValue = bytes((session += 7) % 256);

  let release = to.turns.takeTurnIfFree('peer');
  let sendersTurn: (() => void) | null = null;
  try {
    const receiver = await to.peer();
    const met = claimed.secret;
    if (!lookSecrets(deviceSlots(receiver)).includes(met)) throw new Error('they do not meet');
    const atSender = { peer: helloFor(receiver, release !== null), rotationValue };
    const atReceiver = { peer: helloFor(claimed, due), rotationValue };
    if (!chatSenderWants(met, atReceiver)) {
      release?.();
      release = null;
    }
    await whileMeeting?.();

    sendersTurn = due ? from.turns.takeTurnIfFree('peer') : null;
    const sent = await beginChatSend(from.store, claimed, atSender, { due, hasTurn: sendersTurn !== null });
    const raw = encodeChatMessage({ id: newMessageId(), rotates: sent !== null, text: 'hi' });
    const taken = await takeChatMessage(to.store, 'peer', met, atReceiver, release !== null, raw);
    if (!taken) return null;
    await finishChatRotation(to.store, 'peer', taken.rotation);
    if (!loseAck) await finishChatRotation(from.store, 'peer', sent);
    return { ...taken, sent };
  } finally {
    release?.();
    sendersTurn?.();
  }
}

/** A file, complete unless its acknowledgement is lost. */
async function file(from: Side, to: Side, { loseAck = false } = {}) {
  const [a, b] = [await from.peer(), await to.peer()];
  const rotationValue = bytes((session += 7) % 256);
  const sent = await beginPairedSend(from.store, a, { peer: transferHello(b), rotationValue });
  const got = await beginPairedReceive(to.store, b, a.secret, { peer: transferHello(a), rotationValue });
  await finishPairedExchange(to.store, 'peer', got, 5);
  if (!loseAck) await finishPairedExchange(from.store, 'peer', sent, 5);
}

const slots = async (s: Side) => deviceSlots(await s.peer());
async function expectInStep(a: Side, b: Side) {
  expect(lookSecrets(await slots(a))).toContain((await slots(b)).base);
  expect(lookSecrets(await slots(b))).toContain((await slots(a)).base);
}

describe('a chat message', () => {
  it('moves both devices to the same new secret when a rotation is due', async () => {
    const [a, b] = [side(), side()];
    const got = await message(a, b);
    expect(got?.message.text).toBe('hi');
    expect(got?.sent).toEqual(got?.rotation);
    expect((await slots(a)).base).not.toBe(S0);
    expect(await slots(a)).toEqual(await slots(b));
  });

  it('stores nothing at all when none is due', async () => {
    const [a, b] = [side(), side()];
    expect((await message(a, b, { due: false }))?.message.rotates).toBe(false);
    expect([a.writes(), b.writes()]).toEqual([0, 0]);
  });

  it('never records when the two last talked', async () => {
    const [a, b] = [side({ lastUsedAt: 3 }), side()];
    await message(a, b);
    await message(b, a);
    expect((await a.peer()).lastUsedAt).toBe(3);
    expect((await b.peer()).lastUsedAt).toBeUndefined();
  });

  it.each([true, false])('clears the transfers that missed (rotating: %s)', async (due) => {
    const [a, b] = [side({ missedInARow: 2 }), side({ missedInARow: 4 })];
    await message(a, b, { due });
    expect((await a.peer()).missedInARow).toBeUndefined();
    expect((await b.peer()).missedInARow).toBeUndefined();
  });

  it.each(['sender', 'receiver'])('is delivered without rotating while the %s is busy with a file', async (who) => {
    const [a, b] = [side(), side()];
    const release = await (who === 'sender' ? a : b).turns.takeTurn('peer');
    const got = await message(a, b);
    expect(got).toMatchObject({ message: { text: 'hi', rotates: false }, rotation: null });
    expect([a.writes(), b.writes()]).toEqual([0, 0]);
    release();
    // The next one does it.
    expect((await message(a, b))?.message.rotates).toBe(true);
  });

  it('crosses the other person\'s first message, and both arrive', async () => {
    const [a, b] = [side(), side()];
    let other: Awaited<ReturnType<typeof message>> = null;
    // B's turn is taken by A's message, so B's own cannot rotate; A's can,
    // once B's is through.
    const mine = await message(a, b, {
      whileMeeting: async () => {
        other = await message(b, a);
      },
    });
    expect(other).toMatchObject({ message: { rotates: false } });
    expect(mine?.message.rotates).toBe(true);
    expect(await slots(a)).toEqual(await slots(b));
  });

  it('leaves the turns free afterwards', async () => {
    const [a, b] = [side(), side()];
    await message(a, b);
    expect(a.turns.takeTurnIfFree('peer')).not.toBeNull();
    expect(b.turns.takeTurnIfFree('peer')).not.toBeNull();
  });
});

describe('a chat message around a file', () => {
  it('arrives without rotating if a file moved the secret on while it waited', async () => {
    const [a, b] = [side(), side()];
    const claimed = await a.peer();
    await file(a, b);
    const before = await slots(a);
    expect((await message(a, b, { claimed }))?.message.rotates).toBe(false);
    expect(await slots(a)).toEqual(before);
    await expectInStep(a, b);
  });

  it('keeps the pairing when the file\'s acknowledgement was lost', async () => {
    const [a, b] = [side(), side()];
    const claimed = await a.peer();
    await file(a, b, { loseAck: true });
    expect((await a.peer()).secret).toBe(claimed.secret);
    expect((await message(a, b, { claimed }))?.message.rotates).toBe(false);
    await expectInStep(a, b);
    await file(a, b);
    expect(await slots(a)).toEqual(await slots(b));
  });

  it('keeps the pairing when its own acknowledgement was lost', async () => {
    const [a, b] = [side(), side()];
    await message(a, b, { loseAck: true });
    await expectInStep(a, b);
    await message(b, a);
    expect(await slots(a)).toEqual(await slots(b));
  });

  it('has to go out again once two files have moved the secret on', async () => {
    const [a, b] = [side(), side()];
    const claimed = await a.peer();
    expect(chatCodeIsSpent(claimed, await a.peer())).toBe(false);
    await file(a, b);
    expect(chatCodeIsSpent(claimed, await a.peer())).toBe(false);
    await file(b, a);
    expect(chatCodeIsSpent(claimed, await a.peer())).toBe(true);
    await expect(message(a, b, { claimed })).rejects.toThrow('they do not meet');
  });
});

describe('a chat message that must not go through', () => {
  const value = bytes(9);

  it.each([true, false])('stops at a device out of step (rotation due: %s)', async (due) => {
    // B's folder was restored: it still finds A, and A does not know its secret.
    const a = side();
    const peer = { wants: true, base: helloFor({ secret: S9 }, true).base };
    await expect(
      beginChatSend(a.store, await a.peer(), { peer, rotationValue: value }, { due, hasTurn: due })
    ).rejects.toThrow(PAIRED_OUT_OF_STEP);
    expect(a.writes()).toBe(0);
  });

  it('stops at one that says nothing of its secret', async () => {
    const a = side();
    const silent = { peer: null, rotationValue: value };
    await expect(
      beginChatSend(a.store, await a.peer(), silent, { due: true, hasTurn: true })
    ).rejects.toThrow(PAIRED_WRONG_FINGERPRINT);
    expect(() => chatSenderWants(S0, silent)).toThrow(PAIRED_WRONG_FINGERPRINT);
  });

  it('is not taken from a sender on another secret than the two met on', () => {
    const handshake = { peer: helloFor({ secret: S9 }, true), rotationValue: value };
    expect(() => chatSenderWants(S0, handshake)).toThrow(PAIRED_WRONG_FINGERPRINT);
  });

  it.each([
    ['a text that is not a chat message', 'hello', true],
    ['a rotation the receiver said it could not do', encodeChatMessage({ id: newMessageId(), rotates: true, text: 'hi' }), false],
  ])('is refused with nothing stored: %s', async (_, raw, hasTurn) => {
    const b = side({ missedInARow: 1 });
    const handshake = { peer: helloFor({ secret: S0 }, true), rotationValue: value };
    expect(await takeChatMessage(b.store, 'peer', S0, handshake, hasTurn, raw)).toBeNull();
    expect(b.writes()).toBe(0);
  });

  it('fails when the device was removed meanwhile', async () => {
    const [a, b] = [side(), side()];
    const claimed = await a.peer();
    await a.store.update(() => []);
    await expect(message(a, b, { claimed })).rejects.toThrow('removed');
  });

  it('moves to the secret both devices work out', async () => {
    const b = side();
    const handshake = { peer: helloFor({ secret: S0 }, true), rotationValue: value };
    const raw = encodeChatMessage({ id: newMessageId(), rotates: true, text: 'hi' });
    const taken = await takeChatMessage(b.store, 'peer', S0, handshake, true, raw);
    expect(taken?.rotation).toEqual({ met: S0, next: nextSecret(S0, value) });
  });
});

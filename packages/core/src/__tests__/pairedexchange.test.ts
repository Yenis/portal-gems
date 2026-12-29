// The exchange steps as the apps call them, on two devices' stores, with the
// engine reduced to what its handshake hands back.

import { describe, expect, it } from 'vitest';
import { deviceStore, type DeviceStore } from '../devicestore';
import { candidateCodes, toBase64Url, type PairedDevice } from '../pairing';
import {
  PAIRED_OUT_OF_STEP,
  PAIRED_WRONG_FINGERPRINT,
  beginPairedReceive,
  beginPairedSend,
  finishPairedExchange,
  newPairing,
  pairedDeviceNow,
  pairingHello,
  pairingSecret,
  pairingTurns,
  recordPairedMiss,
  shouldSuggestPairingAgain,
  transferHello,
  type PairedHandshakeInfo,
} from '../pairedexchange';
import { codesToLookFor, deviceSlots, nextSecret } from '../rotation';

const bytes = (from: number) => toBase64Url(Uint8Array.from({ length: 32 }, (_, i) => (from + i) % 256));
const S0 = bytes(0);
const NOW = 1_000_000;

interface Side {
  store: DeviceStore;
  writes: () => number;
  /** This side's record of the other device. */
  peer: () => Promise<PairedDevice>;
}

function side(record: PairedDevice): Side {
  let json = JSON.stringify([record]);
  let writes = 0;
  const store = deviceStore({
    read: async () => json,
    write: async (j) => {
      json = j;
      writes += 1;
    },
  });
  return { store, writes: () => writes, peer: () => pairedDeviceNow(store, record.id) };
}

const pair = () => [
  side({ id: 'b', name: 'B', secret: S0, addedAt: 1 }),
  side({ id: 'a', name: 'A', secret: S0, addedAt: 1 }),
];

/** What both sides' paired connections report, for a session with `value`. */
function handshakes(sender: PairedDevice, receiver: PairedDevice, value: string) {
  return {
    atSender: { peer: transferHello(receiver), rotationValue: value } as PairedHandshakeInfo,
    atReceiver: { peer: transferHello(sender), rotationValue: value } as PairedHandshakeInfo,
  };
}

/** The secret the receiver meets the sender on, as its loop finds it. */
function metAtReceiver(sender: PairedDevice, receiver: PairedDevice): string {
  const sent = candidateCodes(sender.secret, NOW)[0];
  const found = codesToLookFor(receiver, NOW).find((c) => c.code === sent);
  if (!found) throw new Error('the receiver does not look on the sender\'s code');
  return found.met;
}

describe('a paired transfer', () => {
  it('rotates both devices to the same new secret and marks them used', async () => {
    const [a, b] = pair(); // a holds its record of b, b its record of a
    const [atA, atB] = [await a.peer(), await b.peer()];
    const value = bytes(50);
    const h = handshakes(atA, atB, value);

    const sent = await beginPairedSend(a.store, atA, h.atSender);
    const received = await beginPairedReceive(b.store, atB, metAtReceiver(atA, atB), h.atReceiver);
    expect(sent).toEqual({ met: S0, next: nextSecret(S0, value) });
    expect(received).toEqual(sent);

    await finishPairedExchange(b.store, 'a', received, 42);
    await finishPairedExchange(a.store, 'b', sent, 42);
    const [afterA, afterB] = [await a.peer(), await b.peer()];
    expect(deviceSlots(afterA)).toEqual(deviceSlots(afterB));
    expect(afterA.secret).toBe(nextSecret(S0, value));
    expect(afterA.lastUsedAt).toBe(42);
    expect(afterB.lastUsedAt).toBe(42);
  });

  it('survives a lost acknowledgement and the next send failing on the receiving side', async () => {
    const [a, b] = pair();
    let h = handshakes(await a.peer(), await b.peer(), bytes(60));
    const first = await beginPairedSend(a.store, await a.peer(), h.atSender);
    const firstAtB = await beginPairedReceive(b.store, await b.peer(), S0, h.atReceiver);
    await finishPairedExchange(b.store, 'a', firstAtB); // a never hears it
    expect(first).not.toBeNull();

    // a sends again; b is found on its old secret and stores nothing.
    const [atA, atB] = [await a.peer(), await b.peer()];
    expect(metAtReceiver(atA, atB)).toBe(S0);
    h = handshakes(atA, atB, bytes(70));
    await beginPairedSend(a.store, atA, h.atSender);

    // Both directions still meet.
    const [nowA, nowB] = [await a.peer(), await b.peer()];
    expect(() => metAtReceiver(nowA, nowB)).not.toThrow();
    expect(() => metAtReceiver(nowB, nowA)).not.toThrow();
  });

  it('stores nothing with a device that does not rotate, and only marks it used', async () => {
    const [a] = pair();
    const atA = await a.peer();
    const old = { peer: null, rotationValue: bytes(80) };
    expect(await beginPairedSend(a.store, atA, old)).toBeNull();
    expect(await beginPairedReceive(a.store, atA, S0, old)).toBeNull();
    expect(a.writes()).toBe(0);
    await finishPairedExchange(a.store, 'b', null, 7);
    expect(await a.peer()).toMatchObject({ secret: S0, lastUsedAt: 7 });
    expect((await a.peer()).candidate).toBeUndefined();
  });

  it('stops a sender whose receiver names a secret it does not hold', async () => {
    const [a] = pair();
    const stranger = { id: 'x', name: 'X', secret: bytes(9), addedAt: 1 };
    const h = { peer: transferHello(stranger), rotationValue: bytes(90) };
    await expect(beginPairedSend(a.store, await a.peer(), h)).rejects.toThrow(PAIRED_OUT_OF_STEP);
    expect(a.writes()).toBe(0);
  });

  it('stops a receiver whose sender is not on the secret they met on', async () => {
    const [, b] = pair();
    const stranger = { id: 'x', name: 'X', secret: bytes(9), addedAt: 1 };
    const h = { peer: transferHello(stranger), rotationValue: bytes(90) };
    await expect(beginPairedReceive(b.store, await b.peer(), S0, h)).rejects.toThrow(
      PAIRED_WRONG_FINGERPRINT
    );
    expect(b.writes()).toBe(0);
  });
});

describe('devices that never meet', () => {
  it('suggest pairing again from the third miss in a row, until they meet', async () => {
    const [a, b] = pair();
    expect(shouldSuggestPairingAgain(await recordPairedMiss(a.store, 'b'))).toBe(false);
    expect(shouldSuggestPairingAgain(await recordPairedMiss(a.store, 'b'))).toBe(false);
    expect(shouldSuggestPairingAgain(await recordPairedMiss(a.store, 'b'))).toBe(true);
    expect((await a.peer()).missedInARow).toBe(3);

    // Meeting, rotating or not, clears it.
    await beginPairedSend(a.store, await a.peer(), { peer: null, rotationValue: bytes(1) });
    expect((await a.peer()).missedInARow).toBeUndefined();
    await recordPairedMiss(a.store, 'b');
    const h = handshakes(await a.peer(), await b.peer(), bytes(2));
    await beginPairedSend(a.store, await a.peer(), h.atSender);
    expect('missedInARow' in (await a.peer())).toBe(false);
  });

  it('read a device that is gone as no reason to suggest anything', () => {
    expect(shouldSuggestPairingAgain(undefined)).toBe(false);
  });
});

describe('pairing turns', () => {
  const tick = () => new Promise<void>((r) => setTimeout(r, 5));

  it('run exchanges with one device one after another', async () => {
    const turns = pairingTurns();
    const order: string[] = [];
    const first = await turns.takeTurn('b');
    const second = turns.takeTurn('b').then((release) => {
      order.push('second');
      release();
    });
    await tick();
    expect(order).toEqual([]);
    order.push('first');
    first();
    first(); // a second release changes nothing
    await second;
    expect(order).toEqual(['first', 'second']);
  });

  it('do not hold up another device', async () => {
    const turns = pairingTurns();
    await turns.takeTurn('b');
    const other = await Promise.race([turns.takeTurn('c').then(() => 'got it'), tick().then(() => 'waited')]);
    expect(other).toBe('got it');
  });

  it('release a turn whose job fails', async () => {
    const turns = pairingTurns();
    await expect(turns.inTurn('b', async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await expect(turns.inTurn('b', async () => 'next')).resolves.toBe('next');
  });

  it('give a turn at once only when nobody holds it or waits for it', async () => {
    const turns = pairingTurns();
    const first = turns.takeTurnIfFree('b');
    expect(first).not.toBeNull();
    expect(turns.takeTurnIfFree('b')).toBeNull();
    expect(turns.takeTurnIfFree('c')).not.toBeNull();

    // One that waits goes first, also right after the release.
    const waiting = turns.takeTurn('b');
    first!();
    expect(turns.takeTurnIfFree('b')).toBeNull();
    (await waiting)();
    first!(); // a second release still changes nothing
    expect(turns.takeTurnIfFree('b')).not.toBeNull();
  });

  it('make a transfer wait for a turn taken that way', async () => {
    const turns = pairingTurns();
    const release = turns.takeTurnIfFree('b')!;
    let got = false;
    const transfer = turns.takeTurn('b').then(() => {
      got = true;
    });
    await tick();
    expect(got).toBe(false);
    release();
    await transfer;
    expect(got).toBe(true);
  });
});

describe('pairing as the first rotation', () => {
  it('gives both sides the same new secret, and spends the pairing secret', () => {
    const value = bytes(100);
    const joiner = pairingSecret(S0, { peer: pairingHello(S0), rotationValue: value });
    const displayer = pairingSecret(S0, { peer: pairingHello(S0), rotationValue: value });
    expect(joiner).toBe(displayer);
    expect(joiner).toBe(nextSecret(S0, value));
    expect(joiner).not.toBe(S0);
  });

  it('keeps the pairing secret with a device that does not rotate', () => {
    expect(pairingSecret(S0, { peer: null, rotationValue: bytes(1) })).toBe(S0);
    expect(pairingSecret(S0, { rotationValue: bytes(1) })).toBe(S0);
  });

  it('refuses a peer that is not on the pairing secret', () => {
    expect(() => pairingSecret(S0, { peer: pairingHello(bytes(5)), rotationValue: bytes(1) })).toThrow(
      PAIRED_WRONG_FINGERPRINT
    );
  });

  it('records who showed the code and what the other side can receive', () => {
    const p = newPairing({ name: 'Phone', secret: S0, role: 'second', peerMaxText: 1000, nowMs: 5 });
    expect(p).toMatchObject({ name: 'Phone', secret: S0, role: 'second', peerMaxText: 1000, addedAt: 5 });
    expect(p.id.length).toBeGreaterThan(0);
    expect('peerMaxText' in newPairing({ name: 'Old', secret: S0, role: 'first' })).toBe(false);
  });
});

describe('pairedDeviceNow', () => {
  it('fails once the device has been removed', async () => {
    const [a] = pair();
    await a.store.update(() => []);
    await expect(pairedDeviceNow(a.store, 'b')).rejects.toThrow();
  });
});

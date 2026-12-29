// Rotation on the stored record: the glue between the rules (rotation.ts,
// played by the model) and `PairedDevice` as the apps keep it.

import { describe, expect, it } from 'vitest';
import {
  baseFingerprint,
  codesToLookFor,
  deviceSlots,
  helloFor,
  nameplateOf,
  nextSecret,
  peerBaseFor,
  rotationAgreed,
  senderFingerprintMatches,
  withCompletionStored,
  withHandshakeStored,
} from '../rotation';
import { candidateCodes, toBase64Url, type PairedDevice } from '../pairing';

const bytes = (from: number) => toBase64Url(Uint8Array.from({ length: 32 }, (_, i) => from + i));
const S0 = bytes(0);
const VALUE = bytes(32);

function device(id: string, extra: Partial<PairedDevice> = {}): PairedDevice {
  return { id, name: `device ${id}`, secret: S0, addedAt: 1, ...extra };
}

describe('nextSecret', () => {
  // Cross-checked against an independent Python implementation:
  // hmac.new(bytes(range(32)), b'portalgems-rotate-v1' + bytes(range(32, 64)), sha256)
  it('matches the frozen v1 vector', () => {
    expect(S0).toBe('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8');
    expect(VALUE).toBe('ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8');
    expect(nextSecret(S0, VALUE)).toBe('YjXlT0Mrz786f6HG_uiahE2EL6_cOk9h8KlSJ1JKNSE');
  });

  it('depends on both the secret and the value', () => {
    expect(nextSecret(bytes(1), VALUE)).not.toBe(nextSecret(S0, VALUE));
    expect(nextSecret(S0, bytes(33))).not.toBe(nextSecret(S0, VALUE));
  });
});

describe('the hello', () => {
  it('names the secret the device sends on', () => {
    expect(helloFor(device('a'), true)).toEqual({ wants: true, base: baseFingerprint(S0) });
  });

  it('rotates when the peer knows rotation and either side asks', () => {
    const yes = { wants: true, base: 'x' };
    const no = { wants: false, base: 'x' };
    expect(rotationAgreed(yes, yes)).toBe(true);
    expect(rotationAgreed(yes, no)).toBe(true);
    expect(rotationAgreed(no, yes)).toBe(true);
    expect(rotationAgreed(no, no)).toBe(false);
    expect(rotationAgreed(yes, null)).toBe(false);
    expect(rotationAgreed(yes, undefined)).toBe(false);
  });
});

describe('a pairing made before rotation', () => {
  it('reads as one with only a base', () => {
    expect(deviceSlots(device('a'))).toEqual({ base: S0, candidate: undefined, old: undefined });
    expect(codesToLookFor(device('a'), 1_000_000)).toEqual(
      candidateCodes(S0, 1_000_000).map((code) => ({ code, met: S0 }))
    );
  });
});

describe('a rotating exchange on the stored record', () => {
  // A sends to B. Each side's list holds the other plus an unrelated pairing.
  const other = device('other', { secret: bytes(100) });
  const a = [device('b', { label: 'Phone', role: 'first', peerMaxText: 1000, lastUsedAt: 5 }), other];
  const b = [device('a', { role: 'second', peerMaxText: 2000 }), other];
  const next = nextSecret(S0, VALUE);

  it('ends with both devices on the new secret and the old one kept', () => {
    const peerBase = peerBaseFor(b[0], baseFingerprint(b[0].secret));
    expect(peerBase).toBe(S0);
    expect(senderFingerprintMatches(S0, helloFor(a[0], true).base)).toBe(true);

    let aAfter = withHandshakeStored(a, 'b', { role: 'send', met: S0, next, peerBase });
    let bAfter = withHandshakeStored(b, 'a', { role: 'receive', met: S0, next });
    expect(aAfter[0]).toMatchObject({ secret: S0, candidate: next });
    expect(aAfter[0].old).toBeUndefined();
    bAfter = withCompletionStored(bAfter, 'a', S0, next);
    aAfter = withCompletionStored(aAfter, 'b', S0, next);
    expect(deviceSlots(aAfter[0])).toEqual(deviceSlots(bAfter[0]));
    expect(aAfter[0]).toMatchObject({ secret: next, old: S0 });
    expect('candidate' in aAfter[0]).toBe(false);
  });

  it('leaves everything else about the device, and every other device, alone', () => {
    const after = withCompletionStored(
      withHandshakeStored(a, 'b', { role: 'send', met: S0, next, peerBase: S0 }),
      'b',
      S0,
      next
    );
    const { secret: _s, old: _o, ...kept } = after[0];
    const { secret: _s0, ...before } = a[0];
    expect(kept).toEqual(before);
    expect(after[1]).toBe(other);
  });

  it('then looks for the other device on the new secret first', () => {
    const after = withCompletionStored(
      withHandshakeStored(b, 'a', { role: 'receive', met: S0, next }),
      'a',
      S0,
      next
    );
    const codes = codesToLookFor(after[0], 1_000_000);
    expect(codes.map((c) => c.met)).toEqual([
      ...candidateCodes(next).map(() => next),
      ...candidateCodes(S0).map(() => S0),
    ]);
    expect(codes[0].code).toBe(candidateCodes(next, 1_000_000)[0]);
  });

  it('changes nothing for a device that is no longer in the list', () => {
    expect(withHandshakeStored(a, 'gone', { role: 'receive', met: S0, next })).toEqual(a);
    expect(withCompletionStored(a, 'gone', S0, next)).toEqual(a);
  });

  it('refuses a meeting on a secret the device does not hold', () => {
    expect(() => withHandshakeStored(b, 'a', { role: 'receive', met: bytes(7), next })).toThrow();
  });
});

describe('fingerprints in the exchange', () => {
  it('lets the sender find the receiver\'s secret, or tells it to stop', () => {
    const d = device('b', { secret: bytes(1), candidate: bytes(2), old: S0 });
    expect(peerBaseFor(d, baseFingerprint(S0))).toBe(S0);
    expect(peerBaseFor(d, baseFingerprint(bytes(2)))).toBe(bytes(2));
    expect(peerBaseFor(d, baseFingerprint(bytes(9)))).toBeUndefined();
  });

  it('lets the receiver check the sender is on the secret they met on', () => {
    expect(senderFingerprintMatches(S0, baseFingerprint(S0))).toBe(true);
    expect(senderFingerprintMatches(S0, baseFingerprint(bytes(1)))).toBe(false);
  });
});

describe('nameplateOf', () => {
  it('is the part of the code before the first hyphen', () => {
    expect(nameplateOf('78847104-4b2c920e11-127666f43e')).toBe('78847104');
    expect(nameplateOf('42')).toBe('42');
  });
});

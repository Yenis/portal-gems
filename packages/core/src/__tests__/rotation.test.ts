// The rotation rules, case by case. The model (rotation-model.test.ts) plays
// every sequence; these are the cases from the design, written out so they
// can be read, and later given to the C implementation as its vectors.

import { describe, expect, it } from 'vitest';
import { toBase64Url } from '../pairing';
import {
  afterCompletion,
  afterHandshake,
  baseFingerprint,
  lookSecrets,
  nextSecret,
  secretForFingerprint,
  sendSecret,
  type RotationSlots,
} from '../rotation';

type Slots = RotationSlots<string>;
const fresh: Slots = { base: 'S0' };

/** Both devices store the handshake of a send from `sender` on its base. */
function handshake(sender: Slots, receiver: Slots, next: string): [Slots, Slots] {
  const met = sendSecret(sender);
  const peerBase = secretForFingerprint(sender, `fp:${sendSecret(receiver)}`, (s) => `fp:${s}`);
  return [
    afterHandshake(sender, { role: 'send', met, next, peerBase }),
    afterHandshake(receiver, { role: 'receive', met, next }),
  ];
}

const meets = (sender: Slots, receiver: Slots) => lookSecrets(receiver).includes(sendSecret(sender));

describe('a transfer that completes', () => {
  it('moves both devices to the new secret and keeps the one before', () => {
    const [a, b] = handshake(fresh, fresh, 'S1');
    expect(a).toEqual({ base: 'S0', candidate: 'S1' });
    expect(b).toEqual({ base: 'S0', candidate: 'S1' });
    expect(afterCompletion(a, 'S0', 'S1')).toEqual({ base: 'S1', old: 'S0' });
    expect(afterCompletion(b, 'S0', 'S1')).toEqual({ base: 'S1', old: 'S0' });
  });
});

describe('an acknowledgement that is lost', () => {
  // The receiver moved on, the sender did not hear it.
  const [a0, b0] = handshake(fresh, fresh, 'S1');
  const a = a0;
  const b = afterCompletion(b0, 'S0', 'S1');

  it('leaves each device able to reach the other', () => {
    expect(a).toEqual({ base: 'S0', candidate: 'S1' });
    expect(b).toEqual({ base: 'S1', old: 'S0' });
    expect(meets(a, b)).toBe(true);
    expect(meets(b, a)).toBe(true);
  });

  // The case the draft rules failed: the sender sends again, stores the
  // handshake, and the receiver crashes before storing its own.
  it('survives the next send failing on the receiving side', () => {
    const [a2] = handshake(a, b, 'S2');
    expect(a2).toEqual({ base: 'S0', candidate: 'S2', old: 'S1' });
    expect(meets(b, a2)).toBe(true);
    expect(meets(a2, b)).toBe(true);
  });

  it('is caught up by the next transfer, in either direction', () => {
    const [a2, b2] = handshake(a, b, 'S2');
    const done = [afterCompletion(a2, 'S0', 'S2'), afterCompletion(b2, 'S0', 'S2')];
    expect(done[0]).toEqual(done[1]);
    const [b3, a3] = handshake(b, a, 'S3');
    expect(afterCompletion(b3, 'S1', 'S3')).toEqual(afterCompletion(a3, 'S1', 'S3'));
  });
});

describe('a transfer that stops after the handshake', () => {
  it('changes nothing either device sends on', () => {
    const [a, b] = handshake(fresh, fresh, 'S1');
    expect(sendSecret(a)).toBe('S0');
    expect(sendSecret(b)).toBe('S0');
    expect(lookSecrets(a)).toEqual(['S0', 'S1']);
  });

  it('is replaced by the next handshake', () => {
    const [a, b] = handshake(fresh, fresh, 'S1');
    const [a2, b2] = handshake(a, b, 'S2');
    expect(a2).toEqual({ base: 'S0', candidate: 'S2' });
    expect(b2).toEqual({ base: 'S0', candidate: 'S2' });
  });
});

describe('the completion guard', () => {
  it('ignores a completion whose handshake is no longer the stored one', () => {
    const [a] = handshake(fresh, fresh, 'S1');
    expect(afterCompletion(a, 'S0', 'S9')).toBe(a);
    expect(afterCompletion({ base: 'S1', old: 'S0' }, 'S0', 'S1')).toEqual({ base: 'S1', old: 'S0' });
  });
});

describe('a restored app folder', () => {
  // Section 9.2: a copy from before the last transfer looks exactly like a
  // stolen one. It reaches the other device on that device's old secret,
  // but cannot be reached, and its sends stop at the fingerprint: it has to
  // pair again.
  it('is out of step after one transfer it did not see', () => {
    const [a0, b0] = handshake(fresh, fresh, 'S1');
    const b = afterCompletion(b0, 'S0', 'S1');
    expect(afterCompletion(a0, 'S0', 'S1')).toEqual(b);
    const restored = fresh;
    expect(meets(restored, b)).toBe(true);
    expect(meets(b, restored)).toBe(false);
    expect(secretForFingerprint(restored, `fp:${sendSecret(b)}`, (s) => `fp:${s}`)).toBeUndefined();
  });
});

describe('the rules refuse what the apps must never do', () => {
  it('a receiver storing a meeting on a secret it does not hold', () => {
    expect(() => afterHandshake(fresh, { role: 'receive', met: 'S7', next: 'S1' })).toThrow();
  });
  it('a sender storing a meeting off its base, or without the receiver', () => {
    expect(() => afterHandshake(fresh, { role: 'send', met: 'S7', next: 'S1', peerBase: 'S0' })).toThrow();
    expect(() => afterHandshake(fresh, { role: 'send', met: 'S0', next: 'S1' })).toThrow();
  });
});

describe('lookSecrets', () => {
  it('tries base, then candidate, then old, each once', () => {
    expect(lookSecrets({ base: 'B', candidate: 'C', old: 'O' })).toEqual(['B', 'C', 'O']);
    expect(lookSecrets({ base: 'B', old: 'B' })).toEqual(['B']);
  });
});

describe('baseFingerprint', () => {
  const secret = toBase64Url(Uint8Array.from({ length: 32 }, (_, i) => i));

  // Cross-checked against an independent Python implementation:
  // hmac.new(bytes(range(32)), b'portalgems-base-v1', sha256).hexdigest()[:16]
  it('matches the frozen v1 vector', () => {
    expect(baseFingerprint(secret)).toBe('b0e7b947de041978');
  });

  it('finds the secret it names among a pairing\'s secrets', () => {
    const other = toBase64Url(Uint8Array.from({ length: 32 }, (_, i) => 255 - i));
    const slots = { base: other, old: secret };
    expect(secretForFingerprint(slots, baseFingerprint(secret), baseFingerprint)).toBe(secret);
    expect(secretForFingerprint({ base: other }, baseFingerprint(secret), baseFingerprint)).toBeUndefined();
  });
});

describe('nextSecret', () => {
  // Cross-checked against an independent Python implementation:
  // hmac.new(bytes(range(32)), b'portalgems-rotate-v1' + bytes(255 - i for i
  // in range(32)), sha256). Pinned in native/wormhole-mini/tests/test_rotate.c.
  it('matches the frozen v1 vector', () => {
    const met = toBase64Url(Uint8Array.from({ length: 32 }, (_, i) => i));
    const value = toBase64Url(Uint8Array.from({ length: 32 }, (_, i) => 255 - i));
    expect(nextSecret(met, value)).toBe('acbq6IvYrgD7tHu3itYhmjcb64w6iPW7HcFpK6C7pmU');
  });
});

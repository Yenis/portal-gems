import { describe, expect, it } from 'vitest';
import {
  CHAT_CLOCK_TOLERANCE_S,
  ChatCodes,
  chatSlots,
  deriveChatCode,
  nextChatSecond,
  otherRole,
} from '../chatcodes';
import { candidateCodes, toBase64Url } from '../pairing';

const bytes = (from: number) => toBase64Url(Uint8Array.from({ length: 32 }, (_, i) => (from + i) % 256));
const [S0, S1, S2] = [bytes(0), bytes(50), bytes(100)];
const T = 1_800_000_000;
const slot = (secret: string, second: number, sender: 'first' | 'second' = 'first') =>
  deriveChatCode(secret, sender, second).split('-')[0];

describe('chat code derivation', () => {
  // Frozen once chat is released, until the transfer codes change too: two app
  // versions that differ here can no longer chat. Cross-checked against an independent Python implementation
  // (hmac/hashlib). The last one has a second half that needs its zero.
  it('matches the v1 vectors', () => {
    expect(deriveChatCode(S0, 'first', T)).toBe('1166660715702068-fb228cc070-1973f168bd');
    expect(deriveChatCode(S0, 'second', T)).toBe('1084644124127661-5f8524cc3b-9b9a785e63');
    expect(deriveChatCode(S0, 'first', T + 1)).toBe('5680909848373048-ea9991ff29-b0c23026c9');
    expect(deriveChatCode(S0, 'first', T + 2)).toBe('3141550705866330-d59ca141ad-ff3437fd21');
  });

  it('always has a 16-digit slot that does not start with 0', () => {
    for (let i = 0; i < 2_000; i += 1) {
      expect(deriveChatCode(S0, 'first', T + i)).toMatch(/^[1-9][0-9]{15}-[0-9a-f]{10}-[0-9a-f]{10}$/);
    }
  });

  it('never gives a slot a transfer could be on, or one that is not a chat', () => {
    const transfers = candidateCodes(S0, T * 1000).map((c) => c.split('-')[0]);
    expect(chatSlots(transfers)).toEqual([]);
    expect(chatSlots(['7', '12345678', slot(S0, T)])).toEqual([slot(S0, T)]);
  });

  it('tells the roles apart', () => {
    expect(otherRole('first')).toBe('second');
    expect(otherRole('second')).toBe('first');
  });
});

describe('what a chat receiver looks for', () => {
  const ready = (secrets = [S0], nowS = T) => {
    const codes = new ChatCodes('first');
    expect(codes.update(secrets, nowS * 1000)).toBe(true);
    return codes;
  };

  it('finds a message, with the code to join and the secret it came from', () => {
    expect(ready([S0, S1]).newest(['12345678', slot(S1, T - 5), '9'])).toEqual({
      code: deriveChatCode(S1, 'first', T - 5),
      met: S1,
      slot: slot(S1, T - 5),
      second: T - 5,
    });
  });

  it('looks two minutes back and five minutes either way, and no further', () => {
    const codes = ready();
    for (const second of [T - 420, T - 1, T, T + 300]) {
      expect(codes.newest([slot(S0, second)])?.second).toBe(second);
    }
    expect(codes.newest([slot(S0, T - 421)])).toBeNull();
    expect(codes.newest([slot(S0, T + 301)])).toBeNull();
  });

  it('does not find its own messages', () => {
    expect(ready().newest([slot(S0, T, 'second')])).toBeNull();
  });

  it('takes the newest, whichever secret it is on', () => {
    const codes = ready([S0, S1, S2]);
    const listed = [slot(S1, T - 60), slot(S2, T - 10), slot(S0, T - 30)];
    expect(codes.newest(listed)?.second).toBe(T - 10);
  });

  it('does not find a slot again that was joined', () => {
    const codes = ready();
    const listed = [slot(S0, T - 60), slot(S0, T - 10)];
    codes.markTried(codes.newest(listed)!);
    expect(codes.newest(listed)?.second).toBe(T - 60);
    codes.markTried(codes.newest(listed)!);
    expect(codes.newest(listed)).toBeNull();
    // Still so after the codes moved on.
    codes.update([S0], (T + 5) * 1000);
    expect(codes.newest(listed)).toBeNull();
  });

  it('moves on with the time', () => {
    const codes = ready();
    codes.update([S0], (T + 30) * 1000);
    expect(codes.newest([slot(S0, T + 330)])?.second).toBe(T + 330);
    expect(codes.newest([slot(S0, T - 391)])).toBeNull();
    expect(codes.newest([slot(S0, T - 390)])?.second).toBe(T - 390);
  });

  it('works out only what is new', () => {
    const codes = ready([S0, S1]);
    // Ten seconds for each of two secrets.
    expect(codes.update([S0, S1], (T + 10) * 1000, 19)).toBe(false);
    expect(codes.update([S0, S1], (T + 10) * 1000, 1)).toBe(true);
    expect(codes.update([S0, S1], (T + 10) * 1000, 0)).toBe(true);
  });

  it('can do the first batch in pieces, and ends with the same codes', () => {
    const codes = new ChatCodes('first');
    let pieces = 1;
    // The clock goes on meanwhile.
    while (!codes.update([S0, S1], T * 1000 + pieces * 100, 100)) pieces += 1;
    expect(pieces).toBe(15);
    for (const secret of [S0, S1]) {
      for (const second of [T - 418, T, T + 300]) {
        expect(codes.newest([slot(secret, second)])).toMatchObject({ met: secret, second });
      }
    }
  });

  it('forgets a secret this device no longer holds, and takes on a new one', () => {
    const codes = ready([S0]);
    codes.update([S1, S0], T * 1000);
    expect(codes.newest([slot(S0, T)])?.met).toBe(S0);
    codes.update([S2, S1], T * 1000);
    expect(codes.newest([slot(S0, T)])).toBeNull();
    expect(codes.newest([slot(S2, T)])?.met).toBe(S2);
  });

  it.each([
    ['set back a little', -60],
    ['set back a day', -86_400],
    ['put forward a little', 60],
    ['put forward a day, or the device slept', 86_400],
  ])('survives a clock %s', (_, by) => {
    const codes = ready();
    codes.update([S0], (T + by) * 1000);
    for (const second of [T + by - 420, T + by, T + by + 300]) {
      expect(codes.newest([slot(S0, second)])?.second).toBe(second);
    }
    expect(codes.newest([slot(S0, T + by - 421)])).toBeNull();
    expect(codes.newest([slot(S0, T + by + 301)])).toBeNull();
  });
});

describe('the second a message is sent in', () => {
  it('is the current one, when the last message was in an earlier one', () => {
    expect(nextChatSecond(undefined, T * 1000 + 250)).toEqual({ second: T, waitMs: 0 });
    expect(nextChatSecond(T - 1, T * 1000 + 250)).toEqual({ second: T, waitMs: 0 });
  });

  it('is the next one, once it has come, after a message in this one', () => {
    expect(nextChatSecond(T, T * 1000 + 250)).toEqual({ second: T + 1, waitMs: 750 });
  });

  it('is never used twice when the clock is set back a little', () => {
    expect(nextChatSecond(T, (T - 100) * 1000)).toEqual({ second: T + 1, waitMs: 1000 });
  });

  it('follows a clock set back further than the other device looks', () => {
    const now = T - CHAT_CLOCK_TOLERANCE_S;
    expect(nextChatSecond(T, now * 1000)).toEqual({ second: now, waitMs: 0 });
  });
});

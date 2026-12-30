import { describe, expect, it } from 'vitest';
import {
  candidateBuckets,
  candidateCodes,
  classifyPairingInput,
  createPairingPayload,
  MAX_TEXT_BYTES,
  currentBucket,
  deriveCode,
  nextSendAttempt,
  parseSendAttempts,
  withSendFinished,
  withSendStarted,
  PAIRED_CODE_ATTEMPTS,
  PAIRED_POLL_FAST_FOR_MS,
  PAIRED_POLL_PAUSE_MS,
  PAIRED_POLL_SLOW_PAUSE_MS,
  PAIRED_RECEIVE_TIMEOUT_MS,
  PAIRING_SHOW_TIMEOUT_MS,
  pollPauseMs,
  isOldPairingPayload,
  encodePairingPayload,
  fromBase64Url,
  parsePairingPayload,
  toBase64Url,
  utf8Decode,
  utf8Encode,
  PAIRING_BUCKET_SECONDS,
  deviceLabel,
  sanitizeDeviceName,
  receivedDeviceName,
  UNNAMED_DEVICE,
  encodeHandshake,
  parseHandshake,
  DEVICE_NAME_MAX_BYTES,
  sortByRecent,
  earlierPairingNamedLike,
  withEarlierReplaced,
  withDeviceUsed,
} from '../pairing';

describe('base64url + utf8', () => {
  it('roundtrips arbitrary bytes', () => {
    const bytes = Uint8Array.from({ length: 100 }, (_, i) => (i * 37) % 256);
    expect(fromBase64Url(toBase64Url(bytes))).toEqual(bytes);
  });

  it('roundtrips unicode strings', () => {
    const s = 'Ünïcode Ćirilica Кириллица 💎 déjà-vu';
    expect(utf8Decode(utf8Encode(s))).toBe(s);
  });

  it('rejects invalid base64url characters', () => {
    expect(() => fromBase64Url('ab$cd')).toThrow();
  });
});

describe('pairing payload', () => {
  it('roundtrips through encode/parse', () => {
    const payload = createPairingPayload('My Pixel 6');
    const parsed = parsePairingPayload(encodePairingPayload(payload));
    expect(parsed).not.toBeNull();
    expect(parsed!.name).toBe('My Pixel 6');
    expect(parsed!.secret).toBe(payload.secret);
  });

  it('rejects garbage, wrong prefixes and short secrets', () => {
    expect(parsePairingPayload('hello')).toBeNull();
    expect(parsePairingPayload('PGPAIR3:abcd')).toBeNull();
    expect(
      parsePairingPayload(
        `PGPAIR2:${toBase64Url(utf8Encode(JSON.stringify({ v: 2, name: 'x', secret: 'dG9vc2hvcnQ' })))}`
      )
    ).toBeNull();
  });

  it('generates distinct 32-byte secrets', () => {
    const a = createPairingPayload('a');
    const b = createPairingPayload('b');
    expect(a.secret).not.toBe(b.secret);
    expect(fromBase64Url(a.secret).length).toBe(32);
  });
});

describe('code derivation', () => {
  // Frozen test vector: if this changes, paired devices on different app
  // versions can no longer find each other. It changed once, in 1.5.0.
  const secret = toBase64Url(Uint8Array.from({ length: 32 }, (_, i) => i));

  // These literals are the derivation's actual output, cross-checked against
  // an independent Python implementation (hmac/hashlib) and against the C one
  // in native/wormhole-mini (tests/test_pair.c pins the same values). This
  // test used to compare deriveCode with itself, which could never fail.
  it('matches the frozen v2 vector', () => {
    expect(secret).toBe('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8');
    expect(deriveCode(secret, 5_900_000)).toBe('66068978-910606048d-7092dccd2b');
    expect(deriveCode(secret, 0)).toBe('27738483-e563c0de12-4d21e895ea');
    expect(deriveCode(secret, 1)).toBe('90695024-a24aea0b21-b1a39fa3bf');
    expect(deriveCode(secret, 42)).toBe('66185599-be91de7914-05f223e87c');
    expect(deriveCode(secret, 5_866_666)).toBe('87485596-d9eecfe226-39f2573566');
  });

  it('announces this device\'s text ceiling in new payloads and handshakes', () => {
    const fresh = createPairingPayload('Laptop');
    expect(fresh.mt).toBe(MAX_TEXT_BYTES);
    expect(parsePairingPayload(encodePairingPayload(fresh))!.mt).toBe(MAX_TEXT_BYTES);
    expect(JSON.parse(encodeHandshake('Laptop'))).toEqual({ v: 1, name: 'Laptop', mt: 2000 });
    expect(parseHandshake(encodeHandshake('Laptop'))).toEqual({ v: 1, name: 'Laptop', mt: 2000 });
  });

  it('reads a missing or unusable ceiling as none', () => {
    const payloadWith = (mt: unknown) =>
      parsePairingPayload(
        `PGPAIR2:${toBase64Url(utf8Encode(JSON.stringify({ v: 2, name: 'x', secret, mt })))}`
      )!;
    expect(payloadWith(1000).mt).toBe(1000);
    for (const bad of [undefined, 0, -5, 1.5, '2000', null, 1e300]) {
      expect(payloadWith(bad).mt).toBeUndefined();
      expect('mt' in payloadWith(bad)).toBe(false);
    }
    expect(parseHandshake('{"v":1,"name":"Old"}')).toEqual({ v: 1, name: 'Old' });
    expect(parseHandshake('{"v":1,"name":"Odd","mt":"lots"}')).toEqual({ v: 1, name: 'Odd' });
  });

  // Pinned on both sides: native/wormhole-mini's test_pair.c asserts these
  // exact strings, so the C client and core cannot drift on what a pairing
  // code says. Made with Python's json and base64.
  it('pins the payload encoding, non-ASCII name included', () => {
    const plain = { t: 'portalgems-pair', v: 2, name: 'Nokia E72 čćž', secret } as const;
    expect(encodePairingPayload(plain)).toBe(
      'PGPAIR2:eyJ2IjoyLCJuYW1lIjoiTm9raWEgRTcyIMSNxIfFviIsInNlY3JldCI6IkFB' +
        'RUNBd1FGQmdjSUNRb0xEQTBPRHhBUkVoTVVGUllYR0JrYUd4d2RIaDgifQ'
    );
    expect(encodePairingPayload({ ...plain, mt: 2000 })).toBe(
      'PGPAIR2:eyJ2IjoyLCJuYW1lIjoiTm9raWEgRTcyIMSNxIfFviIsInNlY3JldCI6IkFB' +
        'RUNBd1FGQmdjSUNRb0xEQTBPRHhBUkVoTVVGUllYR0JrYUd4d2RIaDgiLCJtdCI6MjAw' +
        'MH0'
    );
  });

  it('ignores what it does not know in a payload', () => {
    const raw = `PGPAIR2:${toBase64Url(
      utf8Encode(JSON.stringify({ v: 2, name: 'Future', secret, hs: 'carrier-pigeon' }))
    )}`;
    expect(parsePairingPayload(raw)).toEqual({
      t: 'portalgems-pair',
      v: 2,
      name: 'Future',
      secret,
    });
  });

  // What 1.4 showed: its codes are other ones, so pairing with it cannot work.
  it('knows a payload from before the codes changed, and does not take it', () => {
    const old = `PGPAIR1:${toBase64Url(
      utf8Encode(JSON.stringify({ v: 1, name: 'Old', secret, hs: 'msg', mt: 2000 }))
    )}`;
    expect(parsePairingPayload(old)).toBeNull();
    expect(isOldPairingPayload(` ${old}\n`)).toBe(true);
    expect(classifyPairingInput(old)).toEqual({ kind: 'old-payload' });
    expect(isOldPairingPayload(encodePairingPayload(createPairingPayload('New')))).toBe(false);
    expect(isOldPairingPayload('7-crossover-clockwork')).toBe(false);
  });

  it('changes with the bucket and with the secret', () => {
    const other = toBase64Url(Uint8Array.from({ length: 32 }, () => 7));
    expect(deriveCode(secret, 1)).not.toBe(deriveCode(secret, 2));
    expect(deriveCode(secret, 1)).not.toBe(deriveCode(other, 1));
  });

  it('produces a valid wormhole code shape (numeric nameplate)', () => {
    const [nameplate] = deriveCode(secret, 42).split('-');
    expect(Number(nameplate)).toBeGreaterThanOrEqual(10_000_000);
    expect(Number(nameplate)).toBeLessThan(100_000_000);
  });

  it('matches the frozen v2 vector for the later attempts', () => {
    expect(deriveCode(secret, 5_900_000, 1)).toBe('13446554-34d234ca06-c99f95b95b');
    expect(deriveCode(secret, 5_900_000, 2)).toBe('63307774-26c661e4c3-0d735a6a73');
  });

  it('gives each later attempt its own code', () => {
    const codes = [0, 1, 2].map((a) => deriveCode(secret, 42, a));
    expect(new Set(codes).size).toBe(3);
    // and a later attempt is not just the next bucket under another name
    expect(codes[1]).not.toBe(deriveCode(secret, 43));
  });

  it('keeps the wormhole code shape on later attempts', () => {
    const [nameplate] = deriveCode(secret, 42, 2).split('-');
    expect(Number(nameplate)).toBeGreaterThanOrEqual(10_000_000);
    expect(Number(nameplate)).toBeLessThan(100_000_000);
  });
});

describe('receiver candidate codes', () => {
  const secret = toBase64Url(Uint8Array.from({ length: 32 }, (_, i) => i));
  const now = 5_900_000 * 300 * 1000;

  it('covers every bucket and attempt, without repeats', () => {
    const codes = candidateCodes(secret, now);
    expect(codes).toHaveLength(candidateBuckets(now).length * PAIRED_CODE_ATTEMPTS);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('looks first where a working sender actually is', () => {
    expect(candidateCodes(secret, now)[0]).toBe(deriveCode(secret, currentBucket(now), 0));
  });

  it('includes the code a sender moves to after a failure', () => {
    const bumped = deriveCode(secret, currentBucket(now), 1);
    expect(candidateCodes(secret, now)).toContain(bumped);
  });
});

describe('in-flight send markers', () => {
  const now = 5_900_000 * 300 * 1000;
  const bucket = currentBucket(now);

  it('starts at attempt 0 with nothing recorded', () => {
    expect(nextSendAttempt({}, 'dev-1', now)).toBe(0);
  });

  it('steps past a send that was never seen through', () => {
    const after = withSendStarted({}, 'dev-1', 0, now);
    expect(nextSendAttempt(after, 'dev-1', now)).toBe(1);
    expect(nextSendAttempt(withSendStarted(after, 'dev-1', 1, now), 'dev-1', now)).toBe(2);
  });

  it('returns to attempt 0 once a send completes', () => {
    const started = withSendStarted({}, 'dev-1', 0, now);
    expect(nextSendAttempt(withSendFinished(started, 'dev-1'), 'dev-1', now)).toBe(0);
  });

  it('keeps one device out of another device\'s way', () => {
    const started = withSendStarted({}, 'dev-1', 0, now);
    expect(nextSendAttempt(started, 'dev-2', now)).toBe(0);
  });

  it('ignores a marker from an older bucket, and forgets it', () => {
    const old = withSendStarted({}, 'dev-1', 1, now);
    const later = now + 300 * 1000;
    expect(nextSendAttempt(old, 'dev-1', later)).toBe(0);
    expect(withSendStarted(old, 'dev-2', 0, later)['dev-1']).toBeUndefined();
  });

  it('stops at the last attempt rather than inventing codes', () => {
    const exhausted = { 'dev-1': { bucket, attempt: PAIRED_CODE_ATTEMPTS - 1 } };
    expect(nextSendAttempt(exhausted, 'dev-1', now)).toBe(PAIRED_CODE_ATTEMPTS - 1);
  });

  it('survives a round trip through storage', () => {
    const started = withSendStarted({}, 'dev-1', 1, now);
    expect(parseSendAttempts(JSON.stringify(started))).toEqual(started);
  });

  it('reads anything unusable as no markers at all', () => {
    expect(parseSendAttempts(null)).toEqual({});
    expect(parseSendAttempts('')).toEqual({});
    expect(parseSendAttempts('not json')).toEqual({});
    expect(parseSendAttempts('[1,2]')).toEqual({});
    expect(parseSendAttempts('{"dev-1":{"bucket":"x"}}')).toEqual({});
    expect(parseSendAttempts('{"dev-1":null}')).toEqual({});
  });
});

describe('waiting for the other device', () => {
  it('waits far longer for an invitation on screen than for an answer', () => {
    // The QR wait starts when the code appears, before anyone has scanned
    // it; a minute was not enough.
    expect(PAIRING_SHOW_TIMEOUT_MS).toBeGreaterThanOrEqual(5 * PAIRED_RECEIVE_TIMEOUT_MS);
  });

  it('polls quickly at first, then backs off', () => {
    expect(pollPauseMs(0)).toBe(PAIRED_POLL_PAUSE_MS);
    expect(pollPauseMs(PAIRED_POLL_FAST_FOR_MS - 1)).toBe(PAIRED_POLL_PAUSE_MS);
    expect(pollPauseMs(PAIRED_POLL_FAST_FOR_MS)).toBe(PAIRED_POLL_SLOW_PAUSE_MS);
    expect(pollPauseMs(PAIRING_SHOW_TIMEOUT_MS)).toBe(PAIRED_POLL_SLOW_PAUSE_MS);
  });

  it('keeps every ordinary wait on the short pause throughout', () => {
    // A paired receive lasts PAIRED_RECEIVE_TIMEOUT_MS, and someone is
    // watching it: it should never take the slow pause.
    expect(PAIRED_POLL_FAST_FOR_MS).toBeGreaterThanOrEqual(PAIRED_RECEIVE_TIMEOUT_MS);
  });
});

describe('time buckets', () => {
  it('buckets by 300 seconds', () => {
    const t = 1_760_000_000_000;
    expect(currentBucket(t)).toBe(
      Math.floor(t / 1000 / PAIRING_BUCKET_SECONDS)
    );
    expect(currentBucket(t + PAIRING_BUCKET_SECONDS * 1000)).toBe(
      currentBucket(t) + 1
    );
  });

  it('candidates cover current and adjacent buckets', () => {
    const t = 1_760_000_000_000;
    const b = currentBucket(t);
    expect(candidateBuckets(t)).toEqual([b, b - 1, b + 1]);
  });
});

describe('pairing input', () => {
  it('recognises a pasted payload', () => {
    const encoded = encodePairingPayload(createPairingPayload('Laptop'));
    const got = classifyPairingInput(`  ${encoded}\n`);
    expect(got?.kind).toBe('payload');
    if (got?.kind === 'payload') expect(got.payload.name).toBe('Laptop');
  });

  it('recognises a typed wormhole code, trimmed', () => {
    expect(classifyPairingInput(' 7-crossover-clockwork ')).toEqual({
      kind: 'code',
      code: '7-crossover-clockwork',
    });
  });

  it('accepts the long derived-code shape too', () => {
    expect(classifyPairingInput('12345678-0a1b2c3d4e-5f60718293')?.kind).toBe('code');
  });

  it('rejects anything else rather than guessing', () => {
    expect(classifyPairingInput('')).toBeNull();
    expect(classifyPairingInput('crossover-clockwork')).toBeNull();
    expect(classifyPairingInput('7')).toBeNull();
    expect(classifyPairingInput('PGPAIR2:not-base64-json')).toBeNull();
    expect(classifyPairingInput('7 crossover clockwork')).toBeNull();
  });

  /* The invitation sent over a code is the ordinary encoded payload, so a
   * receiver that parses a text message must get back exactly the secret the
   * displayer will later derive codes from. */
  it('an invitation survives the text round trip unchanged', () => {
    const payload = createPairingPayload('Nokia E72');
    const received = parsePairingPayload(encodePairingPayload(payload));
    expect(received).toEqual(payload);
    expect(deriveCode(received!.secret, 5_000_000)).toBe(
      deriveCode(payload.secret, 5_000_000)
    );
  });
});

describe('device names and local renames', () => {
  it('shows the name a device gave when there is no rename', () => {
    expect(deviceLabel({ name: 'xollow', label: undefined })).toBe('xollow');
    expect(deviceLabel({ name: 'xollow' })).toBe('xollow');
  });

  it('shows the rename when there is one', () => {
    expect(deviceLabel({ name: 'sdk_gphone64_x86_64', label: 'Work phone' })).toBe(
      'Work phone'
    );
  });

  it('treats a blank rename as no rename, so clearing it restores the name', () => {
    expect(deviceLabel({ name: 'xollow', label: '' })).toBe('xollow');
    expect(deviceLabel({ name: 'xollow', label: '   ' })).toBe('xollow');
  });

  it('strips blanks, line breaks and control characters', () => {
    expect(sanitizeDeviceName('  Nokia E72  ')).toBe('Nokia E72');
    expect(sanitizeDeviceName('Nokia\nE72')).toBe('Nokia E72');
    expect(sanitizeDeviceName('Nokia\tE72')).toBe('Nokia E72');
    expect(sanitizeDeviceName('   ')).toBe('');
  });

  it('caps the length in bytes, not characters', () => {
    const ascii = sanitizeDeviceName('a'.repeat(200));
    expect(ascii.length).toBe(DEVICE_NAME_MAX_BYTES);

    // Each of these costs two bytes, so half as many survive.
    const accented = sanitizeDeviceName('ž'.repeat(200));
    expect(accented.length).toBe(DEVICE_NAME_MAX_BYTES / 2);
  });

  it('never cuts a character in half', () => {
    // An emoji is two UTF-16 code units and four UTF-8 bytes; a naive cut
    // would leave a lone surrogate behind.
    const out = sanitizeDeviceName('x'.repeat(DEVICE_NAME_MAX_BYTES - 2) + '🙂');
    expect(out.endsWith('🙂')).toBe(false);
    expect(out).toBe('x'.repeat(DEVICE_NAME_MAX_BYTES - 2));
    expect([...out].every((ch) => ch === 'x')).toBe(true);

    const fits = sanitizeDeviceName('x'.repeat(DEVICE_NAME_MAX_BYTES - 4) + '🙂');
    expect(fits.endsWith('🙂')).toBe(true);
  });

  it('cleans up a name that arrives, whoever sent it', () => {
    const secret = toBase64Url(new Uint8Array(32).fill(7));
    const invite = (name: string) =>
      parsePairingPayload(
        `PGPAIR2:${toBase64Url(utf8Encode(JSON.stringify({ v: 2, name, secret })))}`
      );
    expect(invite('Nokia\nE72\t')?.name).toBe('Nokia E72');
    expect(invite('a'.repeat(5000))?.name).toBe('a'.repeat(DEVICE_NAME_MAX_BYTES));
    expect(invite('   ')?.name).toBe(UNNAMED_DEVICE);

    // The handshake is the other way a name arrives.
    expect(parseHandshake(JSON.stringify({ v: 1, name: 'Pixel\r\n6a' }))?.name).toBe('Pixel  6a');
    expect(parseHandshake(JSON.stringify({ v: 1, name: '' }))?.name).toBe(UNNAMED_DEVICE);
  });

  it('leaves a name that was already clean exactly as it was', () => {
    const name = 'Nokia E72 čćž';
    expect(receivedDeviceName(name)).toBe(name);
    expect(parseHandshake(encodeHandshake(name))?.name).toBe(name);
  });

  it('a sanitized name survives the payload round trip', () => {
    const name = sanitizeDeviceName('  Yenis\u2019 Nokia E72 čćž  ');
    const payload = createPairingPayload(name);
    const back = parsePairingPayload(encodePairingPayload(payload));
    expect(back?.name).toBe(name);
  });
});

describe('pairing the same device again', () => {
  const dev = (id: string, name: string, label?: string) => ({
    id,
    name,
    label,
    secret: id,
    addedAt: 1,
  });

  it('finds the one earlier entry with the same name', () => {
    const list = [dev('old', 'Pixel 6a', 'Work phone'), dev('x', 'Nokia E72'), dev('new', 'Pixel 6a')];
    expect(earlierPairingNamedLike(list, list[2])?.id).toBe('old');
  });

  it('goes by the name the device gave, not by a rename', () => {
    const list = [dev('old', 'Pixel 6a', 'Nokia E72'), dev('new', 'Nokia E72')];
    expect(earlierPairingNamedLike(list, list[1])).toBeNull();
  });

  it('offers nothing when two earlier entries share the name', () => {
    const list = [dev('a', 'Pixel 6a'), dev('b', 'Pixel 6a'), dev('new', 'Pixel 6a')];
    expect(earlierPairingNamedLike(list, list[2])).toBeNull();
  });

  it('never offers the new entry itself', () => {
    expect(earlierPairingNamedLike([dev('new', 'Pixel 6a')], dev('new', 'Pixel 6a'))).toBeNull();
  });

  it('replaces the earlier entry and carries its rename over', () => {
    const list = [dev('old', 'Pixel 6a', 'Work phone'), dev('x', 'Nokia E72'), dev('new', 'Pixel 6a')];
    const out = withEarlierReplaced(list, 'new', 'old');
    expect(out.map((d) => d.id)).toEqual(['x', 'new']);
    expect(out[1].label).toBe('Work phone');
    expect(out[1].secret).toBe('new');
  });

  it('keeps a rename the new entry was already given', () => {
    const list = [dev('old', 'Pixel 6a', 'Work phone'), dev('new', 'Pixel 6a', 'Home phone')];
    expect(withEarlierReplaced(list, 'new', 'old')[0].label).toBe('Home phone');
  });
});

describe('recently used devices', () => {
  const device = (id: string, addedAt: number, lastUsedAt?: number) => ({
    id,
    name: id,
    secret: 's',
    addedAt,
    lastUsedAt,
  });

  it('marks only the device that was used', () => {
    const out = withDeviceUsed([device('a', 1), device('b', 2)], 'b', 500);
    expect(out.map((d) => d.lastUsedAt)).toEqual([undefined, 500]);
  });

  it('puts the most recently used first', () => {
    const out = sortByRecent([device('a', 1, 100), device('b', 2, 300), device('c', 3, 200)]);
    expect(out.map((d) => d.id)).toEqual(['b', 'c', 'a']);
  });

  it('counts a device never used from when it was paired', () => {
    // 'new' was paired after 'old' was last used, so it leads.
    const out = sortByRecent([device('old', 1, 100), device('new', 200)]);
    expect(out.map((d) => d.id)).toEqual(['new', 'old']);
  });

  it('keeps the stored order between equals', () => {
    const out = sortByRecent([device('a', 5), device('b', 5), device('c', 5)]);
    expect(out.map((d) => d.id)).toEqual(['a', 'b', 'c']);
  });
});

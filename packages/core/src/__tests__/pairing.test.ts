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
  isHandshakeOffer,
  PAIRING_HANDSHAKE_MAX_BYTES,
  encodePairingPayload,
  fromBase64Url,
  parsePairingPayload,
  wantsMessageHandshake,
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
    expect(parsePairingPayload('PGPAIR2:abcd')).toBeNull();
    expect(
      parsePairingPayload(
        `PGPAIR1:${toBase64Url(utf8Encode(JSON.stringify({ v: 1, name: 'x', secret: 'dG9vc2hvcnQ' })))}`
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
  // versions can no longer find each other. Never change casually.
  const secret = toBase64Url(Uint8Array.from({ length: 32 }, (_, i) => i));

  // These literals are the derivation's actual output, cross-checked against
  // an independent Python implementation (hmac/hashlib) and against the C one
  // in native/wormhole-mini (tests/test_pair.c pins the same values). This
  // test used to compare deriveCode with itself, which could never fail.
  it('matches the frozen v1 vector', () => {
    expect(secret).toBe('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8');
    expect(deriveCode(secret, 5_900_000)).toBe('78847104-4b2c920e11-127666f43e');
    expect(deriveCode(secret, 0)).toBe('84198084-a64125dc4c-c6ce0273f7');
    expect(deriveCode(secret, 1)).toBe('86751495-84d8487eb6-1858ba58a6');
    expect(deriveCode(secret, 42)).toBe('93636662-ffcccbd531-9d38f615c1');
    expect(deriveCode(secret, 5_866_666)).toBe('10150805-bcac0279fb-c1ae797f75');
  });

  // The handshake capability has to be invisible to everything that came
  // before it: older builds and the Symbian client look up the keys they know
  // and ignore the rest, and a payload without the field must still encode to
  // the exact bytes they have always produced.
  it('carries the message-handshake capability on new payloads', () => {
    const fresh = createPairingPayload('Laptop');
    expect(fresh.hs).toBe('msg');
    expect(wantsMessageHandshake(fresh)).toBe(true);
    expect(wantsMessageHandshake(parsePairingPayload(encodePairingPayload(fresh))!)).toBe(true);
  });

  // Pinned on both sides: native/wormhole-mini's test_pair.c asserts this
  // exact string, so the C client and core cannot drift on what a pairing
  // code says.
  it('pins the encoding of a payload that asks for a message handshake', () => {
    expect(
      encodePairingPayload({
        t: 'portalgems-pair',
        v: 1,
        name: 'Nokia E72 čćž',
        secret,
        hs: 'msg',
      })
    ).toBe(
      'PGPAIR1:eyJ2IjoxLCJuYW1lIjoiTm9raWEgRTcyIMSNxIfFviIsInNlY3JldCI6Ik' +
        'FBRUNBd1FGQmdjSUNRb0xEQTBPRHhBUkVoTVVGUllYR0JrYUd4d2RIaDgiLCJocyI6' +
        'Im1zZyJ9'
    );
  });

  // Pinned on both sides like the one above: test_pair.c decodes this
  // string and must ignore `mt`, which it does not know yet.
  it('pins the encoding of a payload that announces its text ceiling', () => {
    expect(
      encodePairingPayload({
        t: 'portalgems-pair',
        v: 1,
        name: 'Nokia E72 čćž',
        secret,
        hs: 'msg',
        mt: 2000,
      })
    ).toBe(
      'PGPAIR1:eyJ2IjoxLCJuYW1lIjoiTm9raWEgRTcyIMSNxIfFviIsInNlY3JldCI6IkFB' +
        'RUNBd1FGQmdjSUNRb0xEQTBPRHhBUkVoTVVGUllYR0JrYUd4d2RIaDgiLCJocyI6Im1z' +
        'ZyIsIm10IjoyMDAwfQ'
    );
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
        `PGPAIR1:${toBase64Url(utf8Encode(JSON.stringify({ v: 1, name: 'x', secret, mt })))}`
      )!;
    expect(payloadWith(1000).mt).toBe(1000);
    for (const bad of [undefined, 0, -5, 1.5, '2000', null, 1e300]) {
      expect(payloadWith(bad).mt).toBeUndefined();
      expect('mt' in payloadWith(bad)).toBe(false);
    }
    expect(parseHandshake('{"v":1,"name":"Old"}')).toEqual({ v: 1, name: 'Old' });
    expect(parseHandshake('{"v":1,"name":"Odd","mt":"lots"}')).toEqual({ v: 1, name: 'Odd' });
  });

  it('treats a payload without the capability as wanting a file', () => {
    const old = { t: 'portalgems-pair', v: 1, name: 'Old Phone', secret } as const;
    const roundTripped = parsePairingPayload(encodePairingPayload(old))!;
    expect(roundTripped.hs).toBeUndefined();
    expect(wantsMessageHandshake(roundTripped)).toBe(false);
  });

  it('ignores a capability it does not understand', () => {
    const raw = `PGPAIR1:${toBase64Url(
      utf8Encode(JSON.stringify({ v: 1, name: 'Future', secret, hs: 'carrier-pigeon' }))
    )}`;
    const parsed = parsePairingPayload(raw)!;
    expect(parsed.name).toBe('Future');
    expect(wantsMessageHandshake(parsed)).toBe(false);
  });

  it('pins the payload encoding, non-ASCII name included', () => {
    expect(
      encodePairingPayload({ t: 'portalgems-pair', v: 1, name: 'Nokia E72 čćž', secret })
    ).toBe(
      'PGPAIR1:eyJ2IjoxLCJuYW1lIjoiTm9raWEgRTcyIMSNxIfFviIsInNlY3JldCI6IkFBRUNBd1FGQmdjSUNRb0xEQTBPRHhBUkVoTVVGUllYR0JrYUd4d2RIaDgifQ'
    );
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

  // Attempt 0 has to stay byte-identical to what every earlier release
  // derived, or an updated device stops meeting one that knows no attempts.
  it('leaves attempt 0 exactly where it was', () => {
    expect(deriveCode(secret, 5_900_000, 0)).toBe(deriveCode(secret, 5_900_000));
    expect(deriveCode(secret, 0, 0)).toBe('84198084-a64125dc4c-c6ce0273f7');
  });

  // Frozen the same way as the bucket vectors above, and for the same reason:
  // `native/wormhole-mini` has to derive these too before a Symbian peer can
  // meet a sender that moved past its first code.
  it('matches the frozen vector for the later attempts', () => {
    expect(deriveCode(secret, 5_900_000, 1)).toBe('40195543-473b0563ba-339609eb11');
    expect(deriveCode(secret, 5_900_000, 2)).toBe('48285071-b26659425e-40472610d4');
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
    expect(classifyPairingInput('PGPAIR1:not-base64-json')).toBeNull();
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
        `PGPAIR1:${toBase64Url(utf8Encode(JSON.stringify({ v: 1, name, secret })))}`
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

describe('isHandshakeOffer', () => {
  it('takes one small file', () => {
    expect(isHandshakeOffer(26, false)).toBe(true);
    expect(isHandshakeOffer(PAIRING_HANDSHAKE_MAX_BYTES, false)).toBe(true);
  });

  it('refuses anything that is not one', () => {
    expect(isHandshakeOffer(PAIRING_HANDSHAKE_MAX_BYTES + 1, false)).toBe(false);
    expect(isHandshakeOffer(5 * 1024 * 1024 * 1024, false)).toBe(false);
    expect(isHandshakeOffer(26, true)).toBe(false);
    expect(isHandshakeOffer(Number.NaN, false)).toBe(false);
    expect(isHandshakeOffer(-1, false)).toBe(false);
  });
});

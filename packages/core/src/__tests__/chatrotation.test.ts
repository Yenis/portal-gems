import { describe, expect, it } from 'vitest';
import {
  CHAT_ROTATION_INTERVAL_MS,
  chatReceiveStep,
  chatRotationDue,
  chatSendStep,
  sameSlots,
  type ChatSendFacts,
} from '../chatrotation';
import { afterCompletion, afterHandshake, lookSecrets, type RotationSlots } from '../rotation';

type Slots = RotationSlots<string>;

describe('when a chat rotates', () => {
  const NOW = 1_800_000_000_000;

  it('on the first message since the app started', () => {
    expect(chatRotationDue(undefined, NOW)).toBe(true);
  });

  it('then once a day, counted from the last rotation', () => {
    expect(chatRotationDue(NOW, NOW)).toBe(false);
    expect(chatRotationDue(NOW - CHAT_ROTATION_INTERVAL_MS + 1, NOW)).toBe(false);
    expect(chatRotationDue(NOW - CHAT_ROTATION_INTERVAL_MS, NOW)).toBe(true);
  });

  it('when the clock was set back, rather than not for a long time', () => {
    expect(chatRotationDue(NOW + 1, NOW)).toBe(true);
  });
});

describe('sameSlots', () => {
  const slots: Slots = { base: 'b', candidate: 'c', old: 'o' };

  it('compares all three secrets', () => {
    expect(sameSlots(slots, { ...slots })).toBe(true);
    for (const name of ['base', 'candidate', 'old'] as const) {
      expect(sameSlots(slots, { ...slots, [name]: 'x' })).toBe(false);
    }
  });

  it('takes a missing secret and an undefined one as the same', () => {
    expect(sameSlots<string>({ base: 'b' }, { base: 'b', candidate: undefined, old: undefined })).toBe(true);
    expect(sameSlots<string>({ base: 'b' }, slots)).toBe(false);
  });
});

describe('what a chat sender does once the two have met', () => {
  const facts: ChatSendFacts<string> = {
    wants: true,
    receiverCan: true,
    hasTurn: true,
    claimed: { base: 'S0' },
    now: { base: 'S0' },
    peerBase: 'S0',
  };

  it('rotates when it is due and both devices can', () => {
    expect(chatSendStep(facts)).toBe('rotate');
  });

  it.each([
    ['no rotation is due', { wants: false }],
    ['the receiver is busy', { receiverCan: false }],
    ['this device is busy', { hasTurn: false }],
    ['its base moved on while the message waited', { now: { base: 'S1', old: 'S0' } }],
    ['only its candidate changed while the message waited', { now: { base: 'S0', candidate: 'S1' } }],
  ] as [string, Partial<ChatSendFacts<string>>][])('sends without rotating when %s', (_, change) => {
    expect(chatSendStep({ ...facts, ...change })).toBe('plain');
  });

  it('sends nothing to a device out of step, whether or not a rotation is due', () => {
    expect(chatSendStep({ ...facts, peerBase: undefined })).toBe('out-of-step');
    expect(chatSendStep({ ...facts, peerBase: undefined, wants: false, receiverCan: false })).toBe('out-of-step');
  });

  it('does not call it out of step when its own secrets moved while the message waited', () => {
    expect(chatSendStep({ ...facts, peerBase: undefined, now: { base: 'S2', old: 'S1' } })).toBe('plain');
  });
});

describe('what a chat receiver does with a message', () => {
  it.each([
    [true, true, 'rotate'],
    [true, false, 'plain'],
    [false, false, 'plain'],
    [false, true, 'refuse'],
  ] as const)('said it can: %s, marked as rotating: %s - %s', (said, marked, step) => {
    expect(chatReceiveStep(said, marked)).toBe(step);
  });
});

// The two sequences that decided the rules, played out. The model finds both
// when the rule against it is taken away; here they can be read.
describe('a message that waited while a file was sent', () => {
  const inStep = (a: Slots, b: Slots) =>
    lookSecrets(a).includes(b.base) && lookSecrets(b).includes(a.base);

  it('met before the file, decided after it: the base alone does not show the change', () => {
    // A's message was claimed on S0, and B, on S0 too, joined and gave up.
    const claimed: Slots = { base: 'S0' };
    const peerBase = 'S0';
    // A then sends a file. B completes it; its acknowledgement is lost.
    const a = afterHandshake<string>(claimed, { role: 'send', met: 'S0', next: 'S1', peerBase: 'S0' });
    const b = afterCompletion(
      afterHandshake<string>({ base: 'S0' }, { role: 'receive', met: 'S0', next: 'S1' }), 'S0', 'S1'
    );
    expect(a.base).toBe(claimed.base);
    expect(inStep(a, b)).toBe(true);

    // Only now does A get to the message's handshake.
    expect(chatSendStep({ wants: true, receiverCan: true, hasTurn: true, claimed, now: a, peerBase })).toBe('plain');
    // Had it rotated, A would have dropped the secret B is on.
    const rotated = afterHandshake(a, { role: 'send', met: 'S0', next: 'S2', peerBase });
    expect(inStep(rotated, b)).toBe(false);
  });

  it('met while the file completes: the receiver waits for the message before it stores', () => {
    // A's message was claimed on S0. A then sends a file, which B completes.
    const a = afterHandshake<string>({ base: 'S0' }, { role: 'send', met: 'S0', next: 'S1', peerBase: 'S0' });
    const b = afterCompletion(
      afterHandshake<string>({ base: 'S0' }, { role: 'receive', met: 'S0', next: 'S1' }), 'S0', 'S1'
    );
    // B finds the message on its old secret, while A still holds its turn
    // for the file: A sends it without rotating, and B stores nothing.
    expect(
      chatSendStep({ wants: true, receiverCan: true, hasTurn: false, claimed: { base: 'S0' }, now: a, peerBase: 'S1' })
    ).toBe('plain');
    expect(chatReceiveStep(true, false)).toBe('plain');
    const completed = afterCompletion(a, 'S0', 'S1');
    expect(inStep(completed, b)).toBe(true);

    // Had B stored when the two met, it would have dropped the secret A
    // completes the file onto.
    const tooEarly = afterHandshake(b, { role: 'receive', met: 'S0', next: 'S2' });
    expect(inStep(completed, tooEarly)).toBe(false);
  });
});

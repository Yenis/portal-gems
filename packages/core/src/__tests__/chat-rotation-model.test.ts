// The model of rotation with a chat (docs/MESSAGING-DESIGN-REVISION-3.md,
// section 4): exchanges that overlap, played through the real rules in
// rotation.ts and chatrotation.ts.
//
// rotation-model.test.ts plays one exchange at a time, which is what
// transfers keep to. A chat message waits without holding its pairing's
// turn, so here several exchanges are open at once - messages and files, in
// either direction - and every order of their steps is played, until no
// event leads to a state not seen before. Secrets are small numbers, as
// there.
//
// Events. X sends, Y receives, and either may stop at any point, on its own:
// the other side then goes on with what had already reached it. Stopping
// stands for a crash, a lost message, a cancel, or giving up.
//   file:    X takes its turn and claims. Y takes its turn and joins. Each
//            stores the handshake; Y acknowledges once it and X have; each
//            stores the completion and gives its turn back.
//   message: X claims, holding nothing, with one message of its own waiting
//            at a time. Y joins if it gets its turn. X then takes the turn
//            if it is free and decides (`chatSendStep`); Y stores the
//            handshake only once a message marked as rotating is there.
//            The rest is as for a file. A receiver that does not get its turn
//            stores nothing and is not played.
//   thief:   copies either device's secrets at any point; sends to a device,
//            or answers one, on any secret it holds, claiming any
//            fingerprint it can.
//
// The receiving order is the apps': acknowledge, then store the completion.
//
// Checks, numbered as in rotation-model.test.ts:
//   1. Each device looks for the secret the other sends on, and no message
//      is stopped as out of step. Until the thief has taken part.
//   2. An exchange that completes on both devices leaves them identical.
//   3/4. After one exchange completed on both devices since the thief's last
//      move, neither sends on a secret it holds; after two, neither looks
//      for one.
//   5. No device holds more than three secrets.

import { describe, expect, it } from 'vitest';
import { chatReceiveStep, chatSendStep, sameSlots, type ChatSendFacts, type ChatSendStep } from '../chatrotation';
import {
  afterCompletion,
  afterHandshake,
  lookSecrets,
  secretForFingerprint,
  type RotationSlots,
} from '../rotation';

type Slots = RotationSlots<number>;
type Side = 0 | 1;

interface Rules {
  sendStep: (facts: ChatSendFacts<number>) => ChatSendStep;
  /** Broken on purpose: Y stores as soon as the two have met. */
  storeOnMeeting?: boolean;
  /** Broken on purpose: X rotates without its turn. */
  senderIgnoresTurn?: boolean;
  /** Broken on purpose: Y says it can rotate without its turn. */
  receiverIgnoresTurn?: boolean;
}

const realRules: Rules = { sendStep: chatSendStep };

interface Exchange {
  chat: boolean;
  /** Which side the thief is on. `x` is then the real device's index. */
  thief: false | 'sends' | 'receives';
  x: Side;
  /** X's secrets when it claimed. */
  claimed: Slots;
  met: number;
  /** Set when the two meet, with the secret Y sends on. */
  next: number;
  peer: number;
  xs: 'claimed' | 'stored' | 'done' | 'stopped';
  ys: 'away' | 'joined' | 'stored' | 'done' | 'stopped';
  /** What X sent is there for Y, even if X has stopped since. */
  sent: boolean;
  acked: boolean;
  /** The two met after the thief's last move. */
  counts: boolean;
}

interface State {
  dev: readonly [Slots, Slots];
  open: readonly Exchange[];
  thief: readonly number[];
  since: number;
  acted: boolean;
}

interface Step {
  event: string;
  state: State;
  bothDone?: boolean;
  /** A message stopped as out of step. */
  outOfStep?: boolean;
}

const NAMES = ['A', 'B'] as const;
const other = (i: Side): Side => (1 - i) as Side;
const fp = (s: number) => String(s);

/** Whether device `i` holds its turn: it follows from its open exchanges. */
function holdsTurn(open: readonly Exchange[], i: Side): boolean {
  return open.some((e) => {
    const sends = e.thief !== 'sends' && e.x === i;
    const receives = e.thief === 'sends' ? e.x === i : e.thief === false && e.x !== i;
    return (
      (sends && (e.xs === 'stored' || (!e.chat && e.xs === 'claimed'))) ||
      (receives && (e.ys === 'joined' || e.ys === 'stored'))
    );
  });
}

/**
 * Whether neither side can store anything more in an exchange. It is then
 * dropped, even if a device would still hold its turn for it: that only keeps
 * other exchanges waiting, and giving it up is always possible, so nothing
 * can happen with it there that does not happen without it.
 */
function over(e: Exchange, dev: State['dev'], rules: Rules): boolean {
  const now = dev[e.x];
  /** A message whose sender would not rotate whatever else is the case. */
  const refused =
    e.chat && e.xs === 'claimed' &&
    rules.sendStep({
      wants: true, receiverCan: true, hasTurn: true, claimed: e.claimed, now, peerBase: now.base,
    }) !== 'rotate';
  const xMay =
    e.thief !== 'sends' &&
    ((e.xs === 'claimed' && !refused) ||
      (e.xs === 'stored' && (e.acked || e.thief === 'receives' || e.ys === 'joined' || e.ys === 'stored')));
  const yMay =
    e.thief !== 'receives' &&
    ((e.ys === 'joined' && (xMay || e.sent || !e.chat || !!rules.storeOnMeeting)) ||
      (e.ys === 'stored' && (xMay || e.sent)));
  return !xMay && !yMay;
}

/** Drop what is over, and what the thief holds that nobody else does. */
function tidy(s: State, rules: Rules): State {
  const open = s.open.filter((e) => !over(e, s.dev, rules));
  const held = new Set([...lookSecrets(s.dev[0]), ...lookSecrets(s.dev[1])]);
  for (const e of open) {
    held.add(e.met);
    if (e.next >= 0) held.add(e.next);
  }
  let thief = [...new Set(s.thief)].filter((x) => held.has(x));
  let since = thief.length ? s.since : 0;
  if (since >= 2 && !open.some((e) => e.thief)) {
    // Checks 3 and 4 have passed here, and the devices only gain secrets the
    // thief never had: it has nothing left to try.
    thief = [];
    since = 0;
  }
  return { ...s, open, thief, since };
}

/**
 * Secrets are numbered as the devices hold them; one that no device holds is
 * '?', since nothing can bring it back. The secrets X claimed with only
 * matter for whether they are still the ones it holds: every store puts in a
 * new secret, so they never become equal again. The order of the open
 * exchanges does not matter, nor which device is called A.
 */
function key(s: State): string {
  const numbered = (a: Side) => {
    const ids: number[] = [];
    const add = (x: number | undefined) => {
      if (x === undefined) return '-';
      const at = ids.indexOf(x);
      return at >= 0 ? at : ids.push(x) - 1;
    };
    const slots = (d: Slots) => `${add(d.old)}${add(d.base)}${add(d.candidate)}`;
    return { a, ids, devices: `${slots(s.dev[a])}/${slots(s.dev[other(a)])}` };
  };
  const rest = ({ a, ids, devices }: ReturnType<typeof numbered>): string => {
    const id = (x: number) => {
      const at = ids.indexOf(x);
      return at >= 0 ? at : '?';
    };
    const open = s.open.map((e) => {
      const same = e.xs === 'claimed' && sameSlots(e.claimed, s.dev[e.x]);
      return (
        `${e.chat ? 'c' : 'f'}${e.thief || ''}${e.x === a ? 'a' : 'b'}${same ? '=' : ''}` +
        `${id(e.met)}${id(e.next)}${id(e.peer)}${e.xs},${e.ys}` +
        `${e.sent ? 's' : ''}${e.acked ? 'k' : ''}${e.counts && s.thief.length ? '+' : ''}`
      );
    });
    // The rest of what the thief holds is of no use to it: a secret that no
    // device holds, or the next one of its own exchange, which it always has.
    const thief = ids.map((x) => (s.thief.includes(x) ? 't' : '.')).join('');
    return `${devices}|${open.sort().join(';')}|${thief}|${s.since}${s.acted ? 'x' : ''}`;
  };
  const [n0, n1] = [numbered(0), numbered(1)];
  if (n0.devices !== n1.devices) return rest(n0.devices < n1.devices ? n0 : n1);
  const [k0, k1] = [rest(n0), rest(n1)];
  return k0 < k1 ? k0 : k1;
}

function freshSecret(s: State): number {
  let max = 0;
  const seen = (x: number | undefined) => {
    if (x !== undefined && x > max) max = x;
  };
  for (const d of s.dev) lookSecrets(d).forEach(seen);
  for (const e of s.open) {
    lookSecrets(e.claimed).forEach(seen);
    [e.met, e.next, e.peer].forEach(seen);
  }
  s.thief.forEach(seen);
  return max + 1;
}

/** The thief makes a move: only what meets from here on counts. */
const thiefMoves = (s: State, gains: readonly number[]): State => ({
  ...s,
  thief: [...s.thief, ...gains],
  since: 0,
  open: s.open.map((e) => (e.ys === 'away' ? e : { ...e, counts: false })),
});

const withDev = (s: State, i: Side, d: Slots): State => ({
  ...s,
  dev: i === 0 ? [d, s.dev[1]] : [s.dev[0], d],
});

function* steps(s: State, rules: Rules, most: number, withThief: boolean): Generator<Step> {
  const free = [!holdsTurn(s.open, 0), !holdsTurn(s.open, 1)];
  const next = freshSecret(s);
  const blank = {
    next: -1, peer: -1, xs: 'claimed', ys: 'away', sent: false, acked: false, counts: true, thief: false,
  } as const;

  if (withThief) {
    for (const i of [0, 1] as const) {
      yield {
        event: `copy of ${NAMES[i]}`,
        state: thiefMoves(s, lookSecrets(s.dev[i])),
      };
    }
  }

  if (s.open.length < most) {
    for (const x of [0, 1] as const) {
      const claimed = s.dev[x];
      const waiting = s.open.some(
        (e) => e.chat && e.thief !== 'sends' && e.x === x && (e.xs === 'claimed' || e.xs === 'stored')
      );
      if (!waiting) {
        yield {
          event: `${NAMES[x]} claims for a message`,
          state: { ...s, open: [...s.open, { ...blank, chat: true, x, claimed, met: claimed.base }] },
        };
      }
      if (free[x]) {
        yield {
          event: `${NAMES[x]} claims for a file`,
          state: { ...s, open: [...s.open, { ...blank, chat: false, x, claimed, met: claimed.base }] },
        };
        for (const met of s.thief) {
          if (!lookSecrets(claimed).includes(met)) continue;
          // A message or a file: with a sender that keeps to no rule, the
          // receiver's steps are the same.
          const e: Exchange = {
            ...blank, chat: true, thief: 'sends', x, claimed, met, next, ys: 'joined', sent: true, counts: false,
          };
          const after = thiefMoves(s, [next]);
          yield {
            event: `the thief sends to ${NAMES[x]}`,
            state: { ...after, acted: true, open: [...after.open, e] },
          };
        }
      }
    }
  }

  for (let i = 0; i < s.open.length; i++) {
    const e = s.open[i];
    const { x } = e;
    /** The receiving device: the thief's only other party when it sends. */
    const y = e.thief === 'sends' ? x : other(x);
    const what = e.chat ? 'message' : 'file';
    const from = e.thief === 'sends' ? "the thief's" : `${NAMES[x]}'s`;
    const put = (st: State, patch: Partial<Exchange>): State => ({
      ...st,
      open: st.open.map((o, j) => (j === i ? { ...e, ...patch } : o)),
    });
    const complete = (who: Side, patch: Partial<Exchange>): Step => {
      const after = { ...e, ...patch };
      const bothDone = !e.thief && after.xs === 'done' && after.ys === 'done';
      const st = put(withDev(s, who, afterCompletion(s.dev[who], e.met, e.next)), patch);
      return {
        event: `${NAMES[who]} completes ${from} ${what}`,
        state: bothDone && e.counts ? { ...st, since: Math.min(2, s.since + 1) } : st,
        // A copy alone changes nothing on the devices, but a thief who took
        // part since the two met may have moved one of them.
        bothDone: bothDone && (e.counts || !s.acted),
      };
    };

    // Meeting.
    if (!e.thief && e.ys === 'away' && e.xs === 'claimed') {
      if ((free[y] || (e.chat && rules.receiverIgnoresTurn)) && lookSecrets(s.dev[y]).includes(e.met)) {
        yield {
          event: `${NAMES[y]} joins ${from} ${what}`,
          state: put(s, { ys: 'joined', next, peer: s.dev[y].base, counts: true }),
        };
      }
      if (s.thief.includes(e.met)) {
        for (const peer of s.thief) {
          // Any other claim ends the exchange, as stopping does.
          if (!lookSecrets(s.dev[x]).includes(peer)) continue;
          yield {
            event: `the thief joins ${from} ${what}`,
            state: put(
              { ...thiefMoves(s, [next]), acted: true },
              { thief: 'receives', next, peer, counts: false }
            ),
          };
        }
      }
    }

    // The sender, once the two have met.
    if (e.thief !== 'sends') {
      if (e.xs === 'claimed' && e.next >= 0) {
        const now = s.dev[x];
        const peerBase = secretForFingerprint(now, fp(e.peer), fp);
        const step: ChatSendStep = e.chat
          ? rules.sendStep({
              wants: true,
              receiverCan: true,
              hasTurn: free[x] || !!rules.senderIgnoresTurn,
              claimed: e.claimed,
              now,
              peerBase,
            })
          : peerBase === undefined
            ? 'out-of-step'
            : 'rotate';
        if (step === 'rotate') {
          yield {
            event: `${NAMES[x]} stores the handshake of its ${what}`,
            state: put(
              withDev(s, x, afterHandshake(now, { role: 'send', met: e.met, next: e.next, peerBase })),
              { xs: 'stored', sent: true }
            ),
          };
        } else {
          yield {
            event: `${NAMES[x]} sends its ${what} without rotating`,
            state: put(s, { xs: 'stopped' }),
            outOfStep: step === 'out-of-step',
          };
        }
      }
      if (e.xs === 'stored' && (e.acked || e.thief === 'receives')) yield complete(x, { xs: 'done' });
      if (e.xs === 'claimed' || e.xs === 'stored') {
        yield { event: `${NAMES[x]} stops its ${what}`, state: put(s, { xs: 'stopped' }) };
      }
    }

    // The receiver.
    if (e.thief !== 'receives') {
      const mayStore = e.chat && !rules.storeOnMeeting ? e.sent && chatReceiveStep(true, true) === 'rotate' : true;
      if (e.ys === 'joined' && mayStore) {
        yield {
          event: `${NAMES[y]} stores the handshake of ${from} ${what}`,
          state: put(withDev(s, y, afterHandshake(s.dev[y], { role: 'receive', met: e.met, next: e.next })), {
            ys: 'stored',
          }),
        };
      }
      if (e.ys === 'stored' && e.sent && !e.acked) {
        yield { event: `${NAMES[y]} acknowledges ${from} ${what}`, state: put(s, { acked: true }) };
      }
      if (e.ys === 'stored' && e.acked) yield complete(y, { ys: 'done' });
      if (e.ys === 'joined' || e.ys === 'stored') {
        yield { event: `${NAMES[y]} gives up on ${from} ${what}`, state: put(s, { ys: 'stopped' }) };
      }
    }
  }
}

function violations({ state: s, bothDone, outOfStep }: Step): string[] {
  const [A, B] = s.dev;
  const [lookA, lookB] = [lookSecrets(A), lookSecrets(B)];
  const out: string[] = [];
  if (lookA.length > 3 || lookB.length > 3) out.push('5: more than three secrets');
  if (!s.acted) {
    if (!lookB.includes(A.base) || !lookA.includes(B.base)) {
      out.push('1: a device does not look for what the other sends on');
    }
    if (outOfStep) out.push('1: stopped as out of step');
  }
  if (bothDone && lookA.join() !== lookB.join()) out.push('2: not identical after an exchange completed on both');
  if (s.since >= 1 && (s.thief.includes(A.base) || s.thief.includes(B.base))) {
    out.push("3/4: a device sends on the thief's secret after one completed exchange");
  }
  if (s.since >= 2 && [...lookA, ...lookB].some((x) => s.thief.includes(x))) {
    out.push("3/4: a device looks for the thief's secret after two completed exchanges");
  }
  return out;
}

interface Result {
  states: number;
  afterThief: number;
  /** Every event that was played, for the tests to check that it was. */
  events: Set<string>;
  failures: Map<string, string[]>;
}

/** Every state reachable with at most `most` exchanges open at once. */
function explore(rules: Rules, most: number, withThief: boolean, stopAtFailure = false): Result {
  const start: State = { dev: [{ base: 0 }, { base: 0 }], open: [], thief: [], since: 0, acted: false };
  const seen = new Map<string, { from: string; event: string } | null>([[key(start), null]]);
  const queue: { s: State; k: string }[] = [{ s: start, k: key(start) }];
  const failures = new Map<string, string[]>();
  const events = new Set<string>();
  let afterThief = 0;
  const path = (k: string): string[] => {
    const out: string[] = [];
    for (let p = seen.get(k); p; p = seen.get(p.from)) out.unshift(p.event);
    return out;
  };
  for (let at = 0; at < queue.length; at++) {
    const { s, k: from } = queue[at];
    for (const step of steps(s, rules, most, withThief)) {
      events.add(step.event);
      for (const v of violations(step)) {
        if (!failures.has(v)) failures.set(v, [...path(from), step.event]);
      }
      if (stopAtFailure && failures.size) return { states: seen.size, afterThief, events, failures };
      const next = tidy(step.state, rules);
      const k = key(next);
      if (!seen.has(k)) {
        seen.set(k, { from, event: step.event });
        if (next.acted) afterThief++;
        queue.push({ s: next, k });
      }
    }
  }
  return { states: seen.size, afterThief, events, failures };
}

const report = (r: Result) =>
  [...r.failures].map(([v, events]) => `${v}\n    ${events.join(' > ')}`).join('\n');

/**
 * Each of these was played, so that a pass is not an empty one. They are all
 * A's: the same with the devices exchanged is the same state (`key`).
 */
function expectPlayed(r: Result, events: string[]) {
  expect(events.filter((e) => !r.events.has(e))).toEqual([]);
}

const ROTATED_BY_A_MESSAGE = [
  "A stores the handshake of its message",
  "B stores the handshake of A's message",
  "B completes A's message",
  "A completes A's message",
  "A sends its message without rotating",
];

const TIMEOUT = 60_000;

describe('the model of rotation with a chat', () => {
  it('holds every check with a message each way and a file, or any other three at once', () => {
    const r = explore(realRules, 3, false);
    expect(report(r)).toBe('');
    expectPlayed(r, [...ROTATED_BY_A_MESSAGE, "B completes A's file", "A completes A's file"]);
  }, TIMEOUT);

  it('holds every check with two at once and a thief', () => {
    const r = explore(realRules, 2, true);
    expect(report(r)).toBe('');
    expectPlayed(r, [...ROTATED_BY_A_MESSAGE, 'the thief sends to A', "the thief joins A's message", "the thief joins A's file"]);
    expect(r.afterThief).toBeGreaterThan(1000);
  }, TIMEOUT);

  // About 400,000 states, most of a minute: after a change to the rules, run
  // MODEL_FULL=1 npx vitest run src/__tests__/chat-rotation-model.test.ts
  it.runIf(process.env.MODEL_FULL)('holds every check with three at once and a thief', () => {
    expect(report(explore(realRules, 3, true))).toBe('');
  }, 10 * TIMEOUT);
});

// The model must be able to fail: rules broken on purpose must be caught.
describe('the model of rotation with a chat catches broken rules', () => {
  const broken = (name: string, rules: Partial<Rules>, expected: string) =>
    it(name, () => {
      const r = explore({ ...realRules, ...rules }, 2, false, true);
      expect([...r.failures.keys()].join('\n')).toContain(expected);
    }, TIMEOUT);

  broken(
    'a sender that only checks that its base is the same',
    { sendStep: (f) => chatSendStep({ ...f, claimed: { ...f.now, base: f.claimed.base } }) },
    '1: '
  );
  broken('a receiver that stores when the two meet, as in a transfer', { storeOnMeeting: true }, '1: ');
  broken('a receiver that says it can without its turn', { receiverIgnoresTurn: true }, '1: ');

  // This one moves the secrets under a file on its way, whose own handshake
  // then refuses to be stored.
  it('a sender that rotates without its turn', () => {
    expect(() => explore({ ...realRules, senderIgnoresTurn: true }, 2, false, true)).toThrow(
      'a sender met on a secret it does not send on'
    );
  }, TIMEOUT);
});

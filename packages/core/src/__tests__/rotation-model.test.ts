// The model of rotation (docs/PAIRING-ROTATION-DESIGN.md, sections 10 and
// 16): every sequence of events, of any length, played through the real
// rules in rotation.ts, with the agreed checks after every step.
//
// Secrets are small numbers. A new candidate is a number not used before,
// which stands for "derived from a session key nobody else has". States are
// compared after renumbering their secrets in order of appearance, so the
// exploration ends: when no event leads to a state not seen before, every
// sequence has been covered.
//
// Events, one exchange at a time between the two devices (sender X,
// receiver Y), each step optional - stopping anywhere stands for a crash, a
// lost message, a cancel or a decline:
//   X sends on its base; Y meets it if it looks for that secret. X learns
//   the secret Y sends on from Y's fingerprint. Then, in any order the
//   prerequisites allow: X stores the handshake, Y stores the handshake,
//   the payload arrives (after X stored), Y stores the completion, the
//   acknowledgement arrives, X stores the completion (after the ack).
//   The receiving order is played both ways: completion stored before the
//   ack is sent, or after.
// At any point: a copy of either device's secrets is taken. When no
// exchange is running: the thief completes steps of an exchange with
// either device, as sender or as receiver, on any secret it holds, claiming
// any fingerprint it can.
//
// Checks:
//   1. Both directions work: each device's base is among the secrets the
//      other looks for. Until the thief has taken part in an exchange.
//   2. An exchange that completes on both devices leaves them identical.
//   3/4. Counting exchanges that complete on both devices and whose
//      handshake came after the thief's last copy or exchange: after one,
//      neither device sends on a secret the thief holds; after two, neither
//      looks for one.
//   5. No device holds more than three secrets.

import { describe, expect, it } from 'vitest';
import {
  afterCompletion,
  afterHandshake,
  lookSecrets,
  secretForFingerprint,
  sendSecret,
  type HandshakeFacts,
  type RotationSlots,
} from '../rotation';

type Slots = RotationSlots<number>;
type Order = 'store-then-ack' | 'ack-then-store';

interface Rules {
  afterHandshake: (slots: Slots, facts: HandshakeFacts<number>) => Slots;
  afterCompletion: (slots: Slots, met: number, next: number) => Slots;
  /** A broken order for the mutation tests: the payload before the store. */
  payloadBeforeStore?: boolean;
}

const realRules: Rules = { afterHandshake, afterCompletion };

/** The exchange in progress. `x` is the index of the real sender, or of the
 *  real device when the thief is the other side. */
interface Flight {
  thief: false | 'sends' | 'receives';
  x: 0 | 1;
  met: number;
  next: number;
  /** What the sender was told the receiver sends on. */
  peer?: number;
  xHs: boolean;
  yHs: boolean;
  payload: boolean;
  yDone: boolean;
  ack: boolean;
  xDone: boolean;
  /** Whether this exchange's handshake came after the thief's last move. */
  counts: boolean;
}

interface State {
  dev: [Slots, Slots];
  flight: Flight | null;
  /** Every secret the thief holds that anyone still holds. */
  thief: number[];
  /** Exchanges completed on both devices since the thief's last move, to 2. */
  since: number;
  /** The thief has taken part in an exchange (check 1 stops applying). */
  acted: boolean;
}

const fp = (s: number) => String(s);
const NAMES = ['A', 'B'] as const;

function held(s: State): Set<number> {
  const h = new Set<number>([...lookSecrets(s.dev[0]), ...lookSecrets(s.dev[1])]);
  if (s.flight) {
    h.add(s.flight.met);
    h.add(s.flight.next);
    if (s.flight.peer !== undefined) h.add(s.flight.peer);
  }
  return h;
}

/** Drop what nobody holds any more: no secret ever comes back. */
function tidy(s: State): State {
  const h = held(s);
  let thief = [...new Set(s.thief)].filter((x) => h.has(x));
  let since = thief.length ? s.since : 0;
  if (since >= 2) {
    // Check 3/4 has passed for this state; from here the devices only gain
    // secrets the thief never had, so it has nothing left to try.
    thief = [];
    since = 0;
  }
  return { ...s, thief, since };
}

function key(s: State): string {
  const ids = new Map<number, number>();
  const id = (x: number | undefined) => {
    if (x === undefined) return '-';
    if (!ids.has(x)) ids.set(x, ids.size);
    return ids.get(x);
  };
  const slots = (d: Slots) => [id(d.old), id(d.base), id(d.candidate)];
  const f = s.flight;
  return JSON.stringify([
    slots(s.dev[0]),
    slots(s.dev[1]),
    f
      ? [f.thief, f.x, id(f.met), id(f.next), id(f.peer), f.xHs, f.yHs, f.payload, f.yDone, f.ack, f.xDone, f.counts]
      : null,
    s.thief.map((x) => ids.get(x)!).sort(),
    s.since,
    s.acted,
  ]);
}

function freshSecret(s: State): number {
  return Math.max(-1, ...held(s), ...s.thief) + 1;
}

const withDev = (s: State, i: 0 | 1, d: Slots): State => ({
  ...s,
  dev: (i === 0 ? [d, s.dev[1]] : [s.dev[0], d]) as [Slots, Slots],
});

interface Step {
  event: string;
  state: State;
  /** This step completed an exchange on both devices. */
  bothDone?: boolean;
}

function* steps(s: State, rules: Rules, order: Order): Generator<Step> {
  // A copy of either device, at any point.
  for (const i of [0, 1] as const) {
    yield {
      event: `copy of ${NAMES[i]}`,
      state: {
        ...s,
        thief: [...s.thief, ...lookSecrets(s.dev[i])],
        since: 0,
        flight: s.flight ? { ...s.flight, counts: false } : null,
      },
    };
  }
  const f = s.flight;
  if (!f) {
    for (const x of [0, 1] as const) {
      const y = (1 - x) as 0 | 1;
      const X = s.dev[x];
      const Y = s.dev[y];
      const met = sendSecret(X);
      if (lookSecrets(Y).includes(met)) {
        const peer = secretForFingerprint(X, fp(sendSecret(Y)), fp);
        if (peer === undefined) {
          yield { event: `${NAMES[x]} sends: fingerprint matches nothing`, state: { ...s, acted: s.acted } };
        } else {
          yield {
            event: `${NAMES[x]} sends to ${NAMES[y]}`,
            state: {
              ...s,
              flight: {
                thief: false, x, met, next: freshSecret(s), peer,
                xHs: false, yHs: false, payload: false, yDone: false, ack: false, xDone: false,
                counts: true,
              },
            },
          };
        }
      }
      // The thief sends to device x, on any secret x looks for.
      for (const t of s.thief) {
        if (!lookSecrets(X).includes(t)) continue;
        const next = freshSecret(s);
        yield {
          event: `thief sends to ${NAMES[x]}`,
          state: {
            ...s, acted: true, since: 0, thief: [...s.thief, next],
            flight: {
              thief: 'sends', x, met: t, next,
              xHs: false, yHs: false, payload: true, yDone: false, ack: false, xDone: false,
              counts: false,
            },
          },
        };
      }
      // Device x sends and the thief is the one on the code. It may claim
      // any secret it holds as the one it sends on.
      if (s.thief.includes(met)) {
        for (const claim of s.thief) {
          const peer = secretForFingerprint(X, fp(claim), fp);
          if (peer === undefined) continue;
          const next = freshSecret(s);
          yield {
            event: `${NAMES[x]} sends to the thief`,
            state: {
              ...s, acted: true, since: 0, thief: [...s.thief, next],
              flight: {
                thief: 'receives', x, met, next, peer,
                xHs: false, yHs: false, payload: false, yDone: false, ack: false, xDone: false,
                counts: false,
              },
            },
          };
        }
      }
    }
    return;
  }

  // An exchange is running: it may stop here, or take its next step.
  yield { event: 'the exchange stops', state: { ...s, flight: null } };
  const up = (st: State, patch: Partial<Flight>): State => ({ ...st, flight: { ...f, ...patch } });

  if (f.thief === 'sends') {
    // The real device is the receiver; the thief does whatever helps.
    if (!f.yHs) {
      yield {
        event: `${NAMES[f.x]} stores the handshake`,
        state: up(withDev(s, f.x, rules.afterHandshake(s.dev[f.x], { role: 'receive', met: f.met, next: f.next })), { yHs: true }),
      };
    } else if (!f.yDone) {
      yield {
        event: `${NAMES[f.x]} stores the completion`,
        state: up(withDev(s, f.x, rules.afterCompletion(s.dev[f.x], f.met, f.next)), { yDone: true }),
      };
    }
    return;
  }
  if (f.thief === 'receives') {
    if (!f.xHs) {
      yield {
        event: `${NAMES[f.x]} stores the handshake`,
        state: up(
          withDev(s, f.x, rules.afterHandshake(s.dev[f.x], { role: 'send', met: f.met, next: f.next, peerBase: f.peer })),
          { xHs: true }
        ),
      };
    } else if (!f.xDone) {
      yield {
        event: `${NAMES[f.x]} stores the completion`,
        state: up(withDev(s, f.x, rules.afterCompletion(s.dev[f.x], f.met, f.next)), { xDone: true }),
      };
    }
    return;
  }

  const x = f.x;
  const y = (1 - x) as 0 | 1;
  const completed = (st: State, patch: Partial<Flight>): Step => {
    const nf = { ...f, ...patch };
    const both = nf.xDone && nf.yDone;
    return {
      event: patch.xDone ? `${NAMES[x]} stores the completion` : `${NAMES[y]} stores the completion`,
      state: {
        ...st,
        flight: nf,
        since: both && nf.counts ? Math.min(2, st.since + 1) : st.since,
      },
      bothDone: both,
    };
  };
  if (!f.xHs) {
    yield {
      event: `${NAMES[x]} stores the handshake`,
      state: up(withDev(s, x, rules.afterHandshake(s.dev[x], { role: 'send', met: f.met, next: f.next, peerBase: f.peer })), { xHs: true }),
    };
  }
  if (!f.yHs) {
    yield {
      event: `${NAMES[y]} stores the handshake`,
      state: up(withDev(s, y, rules.afterHandshake(s.dev[y], { role: 'receive', met: f.met, next: f.next })), { yHs: true }),
    };
  }
  if (!f.payload && (f.xHs || rules.payloadBeforeStore)) {
    yield { event: `the payload reaches ${NAMES[y]}`, state: up(s, { payload: true }) };
  }
  if (!f.yDone && f.yHs && f.payload) {
    yield completed(withDev(s, y, rules.afterCompletion(s.dev[y], f.met, f.next)), { yDone: true });
  }
  if (!f.ack && f.yHs && f.payload && (order === 'ack-then-store' || f.yDone)) {
    yield { event: `the acknowledgement reaches ${NAMES[x]}`, state: up(s, { ack: true }) };
  }
  if (!f.xDone && f.ack) {
    yield completed(withDev(s, x, rules.afterCompletion(s.dev[x], f.met, f.next)), { xDone: true });
  }
}

function violations(step: Step): string[] {
  const s = step.state;
  const [A, B] = s.dev;
  const out: string[] = [];
  if (lookSecrets(A).length > 3 || lookSecrets(B).length > 3) out.push('5: more than three secrets');
  if (!s.acted) {
    if (!lookSecrets(B).includes(sendSecret(A))) out.push('1: B does not look for what A sends on');
    if (!lookSecrets(A).includes(sendSecret(B))) out.push('1: A does not look for what B sends on');
  }
  if (!s.acted && step.event.endsWith('matches nothing')) out.push("1: the receiver's fingerprint matches nothing");
  if (step.bothDone && JSON.stringify(lookSecrets(A)) !== JSON.stringify(lookSecrets(B))) {
    out.push('2: not identical after an exchange completed on both');
  }
  if (s.thief.length && s.since >= 1 && (s.thief.includes(sendSecret(A)) || s.thief.includes(sendSecret(B)))) {
    out.push("3/4: a device sends on the thief's secret after one completed exchange");
  }
  if (
    s.thief.length && s.since >= 2 &&
    [...lookSecrets(A), ...lookSecrets(B)].some((x) => s.thief.includes(x))
  ) {
    out.push("3/4: a device looks for the thief's secret after two completed exchanges");
  }
  return out;
}

interface Result {
  states: number;
  afterThief: number;
  /** First failure of each kind, with the events that lead to it. */
  failures: Map<string, string[]>;
}

function explore(rules: Rules, order: Order, limit = 200_000): Result {
  const start: State = {
    dev: [{ base: 0 }, { base: 0 }],
    flight: null,
    thief: [],
    since: 0,
    acted: false,
  };
  const seen = new Map<string, { from: string; event: string } | null>([[key(start), null]]);
  const queue: State[] = [start];
  const failures = new Map<string, string[]>();
  const path = (k: string): string[] => {
    const out: string[] = [];
    for (let p = seen.get(k); p; p = seen.get(p.from)) out.unshift(p.event);
    return out;
  };
  let afterThief = 0;
  while (queue.length) {
    const s = queue.shift()!;
    const from = key(s);
    for (const step of steps(s, rules, order)) {
      for (const v of violations(step)) {
        if (!failures.has(v)) failures.set(v, [...path(from), step.event]);
      }
      const next = tidy(step.state);
      const k = key(next);
      if (!seen.has(k)) {
        seen.set(k, { from, event: step.event });
        if (next.acted) afterThief++;
        queue.push(next);
      }
    }
    if (seen.size > limit) throw new Error(`more than ${limit} states: the rules do not stay bounded`);
  }
  return { states: seen.size, afterThief, failures };
}

const report = (r: Result) =>
  [...r.failures].map(([v, events]) => `${v}\n    ${events.join(' > ')}`).join('\n');

describe('the rotation model', () => {
  for (const order of ['store-then-ack', 'ack-then-store'] as const) {
    it(`holds every check in every reachable state (${order})`, () => {
      const r = explore(realRules, order);
      expect(report(r)).toBe('');
      // The exploration reached the thief's moves, not only the devices'.
      expect(r.afterThief).toBeGreaterThan(1000);
      expect(r.states).toBeGreaterThan(r.afterThief);
    });
  }
});

// Each check must be able to fail: rules broken on purpose must be caught.
describe('the rotation model catches broken rules', () => {
  const broken = (name: string, rules: Partial<Rules>, expected: string) =>
    it(name, () => {
      const r = explore({ ...realRules, ...rules }, 'ack-then-store');
      expect([...r.failures.keys()].join('\n')).toContain(expected);
    });

  broken(
    "the draft's handshake (no fingerprint: the sender keeps its old secret and drops its candidate)",
    { afterHandshake: (slots, f) => ({ base: f.met, candidate: f.next, old: slots.old }) },
    '1: '
  );
  broken(
    "a sender that forgets the receiver's secret",
    { afterHandshake: (slots, f) => afterHandshake(slots, { ...f, peerBase: f.met }) },
    '1: '
  );
  broken(
    'a receiver that moves to the candidate at the handshake',
    {
      afterHandshake: (slots, f) =>
        f.role === 'receive' ? { base: f.next } : afterHandshake(slots, f),
    },
    '2: '
  );
  broken('a payload sent before the sender stored', { payloadBeforeStore: true }, '1: ');
  broken(
    'a completion that never moves to the new secret',
    { afterCompletion: (slots, met, next) => (slots.base === met && slots.candidate === next ? { base: met } : slots) },
    "3/4: a device sends on the thief's secret after one"
  );
  broken(
    'the same, seen from the looking side',
    { afterCompletion: (slots, met, next) => (slots.base === met && slots.candidate === next ? { base: met } : slots) },
    "3/4: a device looks for the thief's secret after two"
  );
});

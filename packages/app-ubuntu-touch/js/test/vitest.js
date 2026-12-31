// As much of vitest as core's tests use, for an engine vitest cannot run in.
// A matcher that is missing fails its test; it is never passed over.

import {
  fakeTimers, useFakeTimers, useRealTimers, setTimeout,
} from './standins.js';

const show = (v) => {
  try {
    const s = typeof v === 'function' ? '[function]' : v instanceof Error ? String(v) : JSON.stringify(v);
    return s === undefined ? String(v) : s.length > 160 ? s.slice(0, 160) + '...' : s;
  } catch (e) {
    return String(v);
  }
};

const isObject = (v) => v !== null && typeof v === 'object';

/** `partial`: `expected` may leave out what `actual` has (toMatchObject). */
function equal(actual, expected, partial) {
  if (Object.is(actual, expected)) return true;
  if (!isObject(actual) || !isObject(expected)) return false;
  if (Object.prototype.toString.call(actual) !== Object.prototype.toString.call(expected)) return false;
  if (expected instanceof Date) return actual.getTime() === expected.getTime();
  if (expected instanceof Error) return actual.message === expected.message;
  if (expected instanceof Map || expected instanceof Set) {
    return equal(Array.from(actual), Array.from(expected), partial);
  }
  if (Array.isArray(expected) || ArrayBuffer.isView(expected)) {
    if (actual.length !== expected.length) return false;
    for (let i = 0; i < expected.length; i++) if (!equal(actual[i], expected[i], partial)) return false;
    return true;
  }
  const keys = (o) => Object.keys(o).filter((k) => o[k] !== undefined);
  if (!partial && keys(actual).length !== keys(expected).length) return false;
  return (partial ? Object.keys(expected) : keys(expected)).every(
    (k) => k in actual && equal(actual[k], expected[k], partial)
  );
}

function threw(error, expected) {
  if (expected === undefined) return true;
  const message = String(error && error.message !== undefined ? error.message : error);
  if (typeof expected === 'string') return message.indexOf(expected) >= 0;
  if (expected instanceof RegExp) return expected.test(message);
  if (typeof expected === 'function') return error instanceof expected;
  return message === expected.message;
}

const matchers = {
  toBe: (a, e) => Object.is(a, e),
  toEqual: (a, e) => equal(a, e, false),
  toMatchObject: (a, e) => equal(a, e, true),
  toBeNull: (a) => a === null,
  toBeUndefined: (a) => a === undefined,
  toContain: (a, e) => (typeof a === 'string' ? a.indexOf(e) >= 0 : Array.from(a).indexOf(e) >= 0),
  toHaveLength: (a, e) => a.length === e,
  toMatch: (a, e) => (typeof e === 'string' ? a.indexOf(e) >= 0 : e.test(a)),
  toBeGreaterThan: (a, e) => a > e,
  toBeGreaterThanOrEqual: (a, e) => a >= e,
  toBeLessThan: (a, e) => a < e,
  toBeLessThanOrEqual: (a, e) => a <= e,
  toHaveBeenCalled: (a) => a.calls > 0,
  toThrow(a, e) {
    try {
      a();
    } catch (error) {
      return threw(error, e);
    }
    return false;
  },
};

let checks = 0;

function against(actual, negated, note) {
  const out = {};
  for (const name of Object.keys(matchers)) {
    out[name] = (expected) => {
      checks++;
      if (matchers[name](actual, expected) === negated) {
        throw new Error(`${note || ''} ${show(actual)} ${negated ? 'not.' : ''}${name} ${show(expected)}`);
      }
    };
  }
  return out;
}

export function expect(actual, note) {
  const out = against(actual, false, note);
  out.not = against(actual, true, note);
  out.resolves = {};
  out.rejects = {};
  for (const name of Object.keys(matchers)) {
    out.resolves[name] = async (e) => against(await actual, false, note)[name](e);
    out.rejects[name] = async (e) => {
      let error;
      try {
        await (typeof actual === 'function' ? actual() : actual);
      } catch (caught) {
        error = caught;
        checks++;
        if (name === 'toThrow' ? threw(error, e) : matchers[name](error, e)) return;
        throw new Error(`rejected with ${show(error)}, not ${name} ${show(e)}`);
      }
      throw new Error('was not rejected');
    };
  }
  return out;
}

// Eight tests of the texts, not of the code: they use \p{L} in a pattern or
// the i18next library, and Qt's engine has neither. `npm test` in core runs
// them.
const NOT_HERE = [
  /^\w\w: starts with a capital or a digit$/,
  /^never puts a Russian or Bosnian noun after a number above one$/,
  /^goes through the real i18next the same way$/,
];

const files = [];
let suite = null;

export function file(name, load) {
  files.push({ name, load });
}

const newSuite = (name, parent) => ({ name, parent, before: [], after: [], tests: [] });

export function describe(name, body) {
  const outer = suite;
  suite = newSuite(outer.name ? `${outer.name} > ${name}` : name, outer);
  suite.tests = outer.tests;
  body();
  suite = outer;
}

const add = (name, body, skip) => suite.tests.push({ suite, name, body, skip });

export function it(name, body, more) {
  // vitest takes the options in either place.
  add(name, typeof body === 'function' ? body : more, NOT_HERE.some((n) => n.test(name)));
}
it.skip = (name) => add(name, null, true);
it.runIf = (yes) => (yes ? it : it.skip);
it.each = (cases) => (name, body) =>
  cases.forEach((c, i) => {
    const args = Array.isArray(c) ? c : [c];
    let at = 0;
    it(`${name.replace(/%[sdioj]/g, () => String(args[at++]))} [${i}]`, () => body(...args));
  });
export const test = it;
export const beforeEach = (run) => suite.before.push(run);
export const afterEach = (run) => suite.after.push(run);

/** Lets everything run that a promise settled just now has set going. */
async function settle() {
  for (let i = 0; i < 60; i++) await null;
}

export const vi = {
  useFakeTimers,
  useRealTimers,
  getTimerCount: () => fakeTimers().timers.length,
  async advanceTimersByTimeAsync(ms) {
    const fake = fakeTimers();
    const end = fake.now + ms;
    await settle();
    for (;;) {
      const next = fake.timers.reduce(
        (a, b) => (b.at <= end && (!a || b.at < a.at) ? b : a), null);
      if (!next) break;
      fake.timers = fake.timers.filter((t) => t !== next);
      fake.now = Math.max(fake.now, next.at);
      next.run();
      await settle();
    }
    fake.now = end;
    await settle();
  },
  spyOn(object, name) {
    const original = object[name];
    const spy = { calls: 0 };
    let instead = original;
    object[name] = function (...args) {
      spy.calls++;
      return instead.apply(this, args);
    };
    spy.mockImplementation = (f) => ((instead = f), spy);
    spy.mockRestore = () => (object[name] = original);
    return spy;
  },
};

const chain = (s, what) => (s ? [...chain(s.parent, what), ...s[what]] : []);

/**
 * Runs the files whose name `only` accepts, or all. `report` gets a line for
 * each file and each failure.
 */
export async function runAll(report, only) {
  const total = { passed: 0, failed: 0, skipped: 0, checks: 0 };
  const began = Date.now();
  for (const { name, load } of files) {
    if (only && !only(name)) continue;
    const from = Date.now();
    const count = { passed: 0, failed: 0, skipped: 0 };
    const root = (suite = newSuite('', null));
    try {
      load();
    } catch (e) {
      count.failed++;
      report(`FAIL ${name} did not load: ${e}`);
    }
    suite = null;
    for (const t of root.tests) {
      if (t.skip) {
        count.skipped++;
        continue;
      }
      try {
        for (const run of chain(t.suite, 'before')) await run();
        try {
          await t.body();
        } finally {
          for (const run of chain(t.suite, 'after').reverse()) await run();
        }
        count.passed++;
      } catch (e) {
        count.failed++;
        report(`FAIL ${name}: ${t.suite.name} > ${t.name}: ${e && e.message ? e.message : e} ${String((e && e.stack) || '').split('\n').slice(0, 4).join(' | ')}`);
      }
      // Lets the app draw between tests.
      await new Promise((ok) => setTimeout(ok, 0));
    }
    for (const k of Object.keys(count)) total[k] += count[k];
    report(`${name}: ${count.passed} passed, ${count.failed} failed, ${count.skipped} skipped, ${Date.now() - from} ms`);
  }
  total.checks = checks;
  total.ms = Date.now() - began;
  report(`TOTAL ${JSON.stringify(total)}`);
  return total;
}

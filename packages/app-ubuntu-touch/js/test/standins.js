// The stand-ins of the app, and what only core's tests need on top: a clock
// they can set (vitest's fake timers), and TextEncoder.

import * as app from '../standins.js';

// One by one: taken apart in one line, `globalThis` stayed undefined in Qt.
const AppAbortController = app.AbortController;
const AppAbortSignal = app.AbortSignal;
const theGlobal = app.globalThis;
const { crypto } = theGlobal;
export const URL = app.URL;
export { AppAbortController as AbortController, AppAbortSignal as AbortSignal, theGlobal as globalThis, crypto };

const RealDate = Date;
let fake = null;

export function useFakeTimers(options) {
  fake = { now: options && options.now !== undefined ? +options.now : RealDate.now(), timers: [], last: 1e9 };
}
export function useRealTimers() {
  fake = null;
}
export const fakeTimers = () => fake;

export function setTimeout(run, ms, ...args) {
  if (!fake) return app.setTimeout(run, ms, ...args);
  const id = ++fake.last;
  fake.timers.push({ id, at: fake.now + Math.max(0, ms || 0), run: () => run(...args) });
  return id;
}
export function clearTimeout(id) {
  if (fake && id >= 1e9) fake.timers = fake.timers.filter((t) => t.id !== id);
  else app.clearTimeout(id);
}

function TestDate(...args) {
  if (!new.target) return new RealDate(TestDate.now()).toString();
  // Not `new RealDate(...args)`: build.mjs says why.
  if (args.length > 1) {
    const [year, month, day = 1, h = 0, min = 0, s = 0, ms = 0] = args;
    return new RealDate(year, month, day, h, min, s, ms);
  }
  return new RealDate(args.length ? args[0] : TestDate.now());
}
TestDate.now = () => (fake ? fake.now : RealDate.now());
TestDate.UTC = RealDate.UTC;
TestDate.parse = RealDate.parse;
TestDate.prototype = RealDate.prototype;
export { TestDate as Date };

export class TextEncoder {
  encode(text) {
    const bytes = unescape(encodeURIComponent(text));
    return Uint8Array.from(bytes, (c) => c.charCodeAt(0));
  }
}

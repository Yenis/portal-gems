// What packages/core and its libraries expect of a JavaScript engine and Qt
// 5.15's does not have. esbuild puts these in place of the names (`inject` in
// build.mjs): QML's global object is frozen, so nothing can be added to it.
//
// What needs the system comes from the app, through `connect`.

let host = null;

/** The app's `Host` object (src/host.h), before anything else is called. */
export function connect(object) {
  host = object;
  host.timeout.connect((id) => {
    const run = waiting.get(id);
    waiting.delete(id);
    if (run) run();
  });
}

export function needHost() {
  if (!host) throw new Error('the shared code was used before connect()');
  return host;
}

// Every pairing secret comes from here: the system's random source, or an
// error. Never Math.random.
const crypto = {
  getRandomValues(array) {
    const bytes = new Uint8Array(needHost().randomBytes(array.byteLength));
    if (bytes.length !== array.byteLength) throw new Error('no random bytes from the system');
    new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(bytes);
    return array;
  },
};

const theGlobal = { crypto };
export { theGlobal as globalThis };

const waiting = new Map();
let lastTimer = 0;

export function setTimeout(run, ms, ...args) {
  const id = ++lastTimer;
  waiting.set(id, () => run(...args));
  needHost().startTimer(id, Math.max(0, ms || 0));
  return id;
}

export function clearTimeout(id) {
  if (waiting.delete(id)) needHost().stopTimer(id);
}

/** As much of URL as core asks for, read by Qt. */
export class URL {
  constructor(text) {
    const parts = needHost().urlParts(String(text));
    if (!parts.valid) throw new TypeError('Invalid URL');
    this.hostname = parts.hostname;
    this.port = parts.port;
  }
}

class Signal {
  constructor() {
    this.aborted = false;
    this.reason = undefined;
    this.listeners = [];
  }
  addEventListener(type, run, options) {
    if (type !== 'abort' || this.listeners.some((l) => l.run === run)) return;
    this.listeners.push({ run, once: !!(options && options.once) });
  }
  removeEventListener(type, run) {
    this.listeners = this.listeners.filter((l) => l.run !== run);
  }
  throwIfAborted() {
    if (this.aborted) throw this.reason;
  }
}
export { Signal as AbortSignal };

export class AbortController {
  constructor() {
    this.signal = new Signal();
  }
  abort(reason) {
    const { signal } = this;
    if (signal.aborted) return;
    signal.aborted = true;
    if (reason === undefined) {
      reason = new Error('This operation was aborted');
      // Not `reason.name =`: Qt freezes Error.prototype, and that throws then.
      Object.defineProperty(reason, 'name', { value: 'AbortError' });
    }
    signal.reason = reason;
    const { listeners } = signal;
    signal.listeners = [];
    const event = { type: 'abort', target: signal };
    for (const listener of listeners) {
      try {
        listener.run.call(signal, event);
      } catch (e) {
        // As in a browser: one listener does not keep the others from it.
        console.warn('an abort listener failed: ' + e);
      }
    }
  }
}

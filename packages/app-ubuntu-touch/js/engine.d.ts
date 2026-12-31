// For the type check only: what this app's code, core and the Android app's
// pairing.ts may use beyond the language. With `lib` in tsconfig.json it is
// exactly what there is on the phone: Qt 5.15's engine knows ES2016 with
// Object.entries, Object.values, padStart and padEnd, and js/standins.js adds
// the names below. Anything else fails the check, as it would fail there.

declare function setTimeout(run: (...args: any[]) => void, ms?: number, ...args: any[]): number;
declare function clearTimeout(id: number | undefined): void;

declare const console: {
  log(...what: unknown[]): void;
  warn(...what: unknown[]): void;
  error(...what: unknown[]): void;
};

declare const crypto: { getRandomValues<T extends Uint8Array>(array: T): T };

declare class URL {
  constructor(text: string);
  readonly hostname: string;
  readonly port: string;
}

interface AbortSignal {
  readonly aborted: boolean;
  readonly reason: any;
  addEventListener(type: 'abort', run: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: 'abort', run: () => void): void;
  throwIfAborted(): void;
}

declare class AbortController {
  readonly signal: AbortSignal;
  abort(reason?: unknown): void;
}

// Named by @noble/hashes' types. As types only: there is no BigInt.
interface BigInt64Array {
  readonly [Symbol.toStringTag]: 'BigInt64Array';
}
interface BigUint64Array {
  readonly [Symbol.toStringTag]: 'BigUint64Array';
}

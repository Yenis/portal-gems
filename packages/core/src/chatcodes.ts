// The codes of a chat (docs/MESSAGING-DESIGN-REVISION-3.md, section 3).
//
// Every message has a code of its own, derived from the pairing secret, the
// sender's role and the second it is sent in. The receiver works out every
// code the other device could be using now, and compares them with the slots
// the server lists.

import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { fromBase64Url, utf8Encode, type PairedDevice } from './pairing';
import { type CodeToTry } from './rotation';

/** 'first' showed the pairing code, 'second' joined it. */
export type ChatRole = NonNullable<PairedDevice['role']>;

/** How long a message waits for the other device. */
export const CHAT_WAIT_MS = 2 * 60_000;

/** How far apart the two clocks may be, either way. */
export const CHAT_CLOCK_TOLERANCE_S = 5 * 60;

/** Digits in a chat's slot number. A transfer's has 8. */
export const CHAT_SLOT_DIGITS = 16;

export function otherRole(role: ChatRole): ChatRole {
  return role === 'first' ? 'second' : 'first';
}

function u32(bytes: Uint8Array, at: number): number {
  return ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
}

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

function chatMac(key: Uint8Array, sender: ChatRole, second: number): Uint8Array {
  return hmac(sha256, key, utf8Encode(`portalgems-chat-v1:${sender}:${second}`));
}

/**
 * Two halves of 8 digits, each from 32 bits, so that neither JavaScript nor
 * the C client needs 64-bit arithmetic. The first digit is never 0.
 */
function slotOf(mac: Uint8Array): string {
  const high = 10_000_000 + (u32(mac, 0) % 90_000_000);
  const low = u32(mac, 4) % 100_000_000;
  return `${high}${String(low).padStart(8, '0')}`;
}

/**
 * The code of the message that `sender` sends in `second` (Unix time):
 * `NNNNNNNNNNNNNNNN-xxxxxxxxxx-xxxxxxxxxx`, a 16-digit slot number and 80
 * bits of password, from HMAC-SHA256(secret,
 * "portalgems-chat-v1:<role>:<second>").
 */
export function deriveChatCode(secretB64: string, sender: ChatRole, second: number): string {
  const mac = chatMac(fromBase64Url(secretB64), sender, second);
  const password = hex(mac.slice(8, 18));
  return `${slotOf(mac)}-${password.slice(0, 10)}-${password.slice(10)}`;
}

/** The slots of `listed` that can belong to a chat at all. */
export function chatSlots(listed: readonly string[]): string[] {
  return listed.filter((slot) => slot.length === CHAT_SLOT_DIGITS);
}

/** A message waiting for this device, as `ChatCodes.newest` finds it. */
export interface FoundMessage extends CodeToTry {
  slot: string;
  /** The second it was sent in, by the sender's clock. */
  second: number;
}

interface KnownSlots {
  /** Slot numbers by second, for every second from `from` to `to`. */
  slots: Map<number, string>;
  from: number;
  to: number;
}

/**
 * What a chat looks for on the server: the slot numbers the other device
 * could be using, for every secret this one holds. Three secrets make over
 * 2,000 of them, too many to work out at every poll on a phone, so they are
 * kept, and only what is new is added.
 *
 *     while (!codes.update(lookSecrets(slots), Date.now(), 25)) await pause();
 *     const found = codes.newest(listed);
 */
export class ChatCodes {
  private known = new Map<string, KnownSlots>();
  /** Slots already joined, with their second. */
  private tried = new Map<string, number>();

  /** `sender` is the other device's role. */
  constructor(private readonly sender: ChatRole) {}

  /**
   * Bring the codes up to date with the secrets held now and the time, doing
   * at most `most` derivations. False while some are missing: call it again,
   * after letting the screen have a turn.
   */
  update(secrets: readonly string[], nowMs: number, most = Infinity): boolean {
    const now = Math.floor(nowMs / 1000);
    const from = now - CHAT_WAIT_MS / 1000 - CHAT_CLOCK_TOLERANCE_S;
    const to = now + CHAT_CLOCK_TOLERANCE_S;
    for (const [slot, second] of this.tried) {
      if (second < from || second > to) this.tried.delete(slot);
    }
    for (const secret of this.known.keys()) {
      if (!secrets.includes(secret)) this.known.delete(secret);
    }
    let left = most;
    for (const secret of secrets) {
      let known = this.known.get(secret);
      // The clock was changed, or the device slept: nothing to build on.
      if (!known || known.to < from || known.from > to) {
        known = { slots: new Map(), from: now, to: now - 1 };
        this.known.set(secret, known);
      }
      for (; known.from < from; known.from += 1) known.slots.delete(known.from);
      for (; known.to > to; known.to -= 1) known.slots.delete(known.to);
      const key = fromBase64Url(secret);
      const add = (second: number) => {
        known.slots.set(second, slotOf(chatMac(key, this.sender, second)));
        left -= 1;
      };
      for (; known.from > from; known.from -= 1) {
        if (left <= 0) return false;
        add(known.from - 1);
      }
      for (; known.to < to; known.to += 1) {
        if (left <= 0) return false;
        add(known.to + 1);
      }
    }
    return true;
  }

  /**
   * The newest message among the `listed` slots, or null. Only that one can
   * be alive: the other device has one message on its way at a time, so
   * anything older is what a crash left behind.
   */
  newest(listed: readonly string[]): FoundMessage | null {
    const claimed = new Set(chatSlots(listed).filter((slot) => !this.tried.has(slot)));
    if (claimed.size === 0) return null;
    let found: Omit<FoundMessage, 'code'> | null = null;
    for (const [met, { slots }] of this.known) {
      for (const [second, slot] of slots) {
        if (claimed.has(slot) && (!found || second > found.second)) found = { met, slot, second };
      }
    }
    return found && { ...found, code: deriveChatCode(found.met, this.sender, found.second) };
  }

  /**
   * Do not find this one again. For every slot that was joined, whatever came
   * of it: two devices have been on it, and the server lets no third join.
   */
  markTried(found: Pick<FoundMessage, 'slot' | 'second'>): void {
    this.tried.set(found.slot, found.second);
  }
}

/**
 * Which second the next message is sent in, and how long to wait before
 * claiming its code. One message a second is the limit, and what keeps every
 * code from being used twice. `last` is the second of the message before.
 *
 * A clock set back by a little goes on counting from `last`, which the
 * tolerance covers. Set back by more than that, it starts again from the
 * clock: the other device would never look as far ahead.
 */
export function nextChatSecond(
  last: number | undefined,
  nowMs: number
): { second: number; waitMs: number } {
  const second = Math.floor(nowMs / 1000);
  if (last === undefined || second > last || last - second >= CHAT_CLOCK_TOLERANCE_S) {
    return { second, waitMs: 0 };
  }
  return { second: last + 1, waitMs: second === last ? 1000 - (nowMs % 1000) : 1000 };
}

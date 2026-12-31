// A chat's messages, their limits, and when it asks the server
// (docs/MESSAGING-DESIGN-REVISION-3.md, sections 3, 5 and 6). Plain functions,
// used by both apps.

import { randomBytes } from '@noble/hashes/utils.js';
import { type ChatRole } from './chatcodes';
import { MAX_TEXT_BYTES, utf8Encode, type PairedDevice } from './pairing';
import { isPublicServer, type ServerSettings } from './servers';

// ---------------------------------------------------------------------------
// Whether this device can chat at all

/**
 * - `off`: not switched on in Settings.
 * - `public-server`: not available, switched on or not. Volunteers run that
 *   server for file transfers, and a chat asks it far more often than one.
 *   The setting stays as it is, and counts again on another server.
 * - `on`
 */
export type ChatState = 'off' | 'public-server' | 'on';

export function chatState(enabled: boolean, server: ServerSettings): ChatState {
  if (isPublicServer(server)) return 'public-server';
  return enabled ? 'on' : 'off';
}

/**
 * What is said before chat is switched on, in order: `settings.chat.warnings`,
 * each with a `title` and a `body`.
 */
export const CHAT_WARNINGS = ['open', 'saved', 'keep', 'device', 'server'] as const;

/**
 * The page on how chat works, in order: `explainChat`, each with a `Title`
 * and a `Body`.
 */
export const CHAT_EXPLAINED = [
  'open',
  'way',
  'account',
  'server',
  'kept',
  'which',
  'limits',
] as const;

// ---------------------------------------------------------------------------
// Which devices can chat

/** A paired device with what a chat needs in its record. */
export type ChatDevice = PairedDevice & { role: ChatRole; peerMaxText: number };

/**
 * Whether the pairing has what a chat needs. One made before 1.4.8 does not:
 * the two devices have to be paired again.
 */
export function canChat(device: PairedDevice): device is ChatDevice {
  return device.role !== undefined && device.peerMaxText !== undefined;
}

// ---------------------------------------------------------------------------
// The message: PGCHAT1:<identity>:<mark>:<text>

/** How long a typed message may be, in characters. */
export const CHAT_MAX_CHARS = 400;

const MESSAGE = /^PGCHAT1:([0-9a-f]{16}):([rn]):/;

export interface ChatMessage {
  /** Chosen by the sender, 16 hex digits. A retry keeps it. */
  id: string;
  /** Whether this exchange rotates the pairing secret (chatrotation.ts). */
  rotates: boolean;
  text: string;
}

export function newMessageId(): string {
  return Array.from(randomBytes(8))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * What a message may contain: text and line breaks. Every kind of line break
 * becomes `\n`, a tab a space. Control characters go, and so do the ones that
 * turn the direction of the text around, which can make a message read as
 * something it does not say. The plain direction marks (U+200E, U+200F) stay:
 * they only place punctuation, and Arabic and Hebrew need them. Half a
 * character, which cannot be encoded, becomes U+FFFD.
 *
 * Used on what is typed, so that both people see the same, and on what
 * arrives, since the other end may not have.
 */
export function cleanChatText(raw: string): string {
  let out = '';
  for (const ch of raw.replace(/\r\n?|[\u0085\u2028\u2029]/g, '\n')) {
    const cp = ch.codePointAt(0)!;
    if (ch === '\t') out += ' ';
    else if (cp >= 0xd800 && cp <= 0xdfff) out += '\ufffd';
    else if (ch !== '\n' && (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f))) continue;
    else if ((cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069)) continue;
    else out += ch;
  }
  return out;
}

/** Characters as a person counts them, near enough: an emoji is not two. */
export function chatLength(text: string): number {
  // Not Array.from: Qt's engine (Ubuntu Touch) gives it an emoji in halves.
  return [...text].length;
}

export function encodeChatMessage({ id, rotates, text }: ChatMessage): string {
  return `PGCHAT1:${id}:${rotates ? 'r' : 'n'}:${text}`;
}

/**
 * The message in a text that arrived, or null for one to refuse: over this
 * device's ceiling, without the marker, of a version it does not know, or
 * with nothing in it to show.
 */
export function parseChatMessage(raw: string): ChatMessage | null {
  // A character is at least a byte, so this spares encoding a huge one.
  if (raw.length > MAX_TEXT_BYTES || utf8Encode(raw).length > MAX_TEXT_BYTES) return null;
  const match = MESSAGE.exec(raw);
  if (!match) return null;
  const text = cleanChatText(raw.slice(match[0].length));
  if (text.trim() === '') return null;
  return { id: match[1], rotates: match[2] === 'r', text };
}

export type TypedMessage =
  | { ok: true; text: string }
  /** `bytes`: within 400 characters, but too much for the other device. */
  | { ok: false; reason: 'empty' | 'characters' | 'bytes' };

/** What a person typed, cleaned and checked before it is sent. */
export function checkTyped(raw: string, device: Pick<ChatDevice, 'peerMaxText'>): TypedMessage {
  const text = cleanChatText(raw).trim();
  if (text === '') return { ok: false, reason: 'empty' };
  if (chatLength(text) > CHAT_MAX_CHARS) return { ok: false, reason: 'characters' };
  const whole = encodeChatMessage({ id: '0'.repeat(16), rotates: false, text });
  if (utf8Encode(whole).length > device.peerMaxText) return { ok: false, reason: 'bytes' };
  return { ok: true, text };
}

// ---------------------------------------------------------------------------
// When to ask the server

/** Between polls, for a minute after any message. */
export const CHAT_POLL_ACTIVE_MS = 10_000;
/** Between polls otherwise. */
export const CHAT_POLL_IDLE_MS = 30_000;
export const CHAT_ACTIVE_FOR_MS = 60_000;
/**
 * The first pauses after a message has arrived. The next one of a burst is
 * not on the server yet when the device asks at once: the sender hears that
 * the last one arrived, then connects again, and sends one a second. Without
 * these it would wait for the next ordinary poll.
 */
export const CHAT_BURST_PAUSES_MS: readonly number[] = [0, 1_000, 2_000];
/** A poll that takes longer than this means the server has too much to do. */
export const CHAT_POLL_SLOW_MS = 3_000;
/**
 * The longest a chat eases off to. Half of `CHAT_WAIT_MS`, so that even then
 * the other device looks while a message is still waiting.
 */
export const CHAT_POLL_MAX_MS = 60_000;

/**
 * How many times longer than normal to wait between polls: 1 at the start,
 * then after every poll, from the one before and how long the answer took -
 * null for none, which is a server in trouble too. Back to normal with the
 * first quick answer.
 */
export function nextEasing(easing: number, replyMs: number | null): number {
  if (replyMs !== null && replyMs <= CHAT_POLL_SLOW_MS) return 1;
  return Math.min(easing * 2, CHAT_POLL_MAX_MS / CHAT_POLL_ACTIVE_MS);
}

/**
 * How long to wait before the next poll. `lastMessageMs` is when a message
 * was last sent or received. Right after one that arrived,
 * `CHAT_BURST_PAUSES_MS` come first.
 */
export function chatPollPauseMs(
  easing: number,
  lastMessageMs: number | undefined,
  nowMs: number
): number {
  const active = lastMessageMs !== undefined && Math.abs(nowMs - lastMessageMs) < CHAT_ACTIVE_FOR_MS;
  const normal = active ? CHAT_POLL_ACTIVE_MS : CHAT_POLL_IDLE_MS;
  return Math.min(normal * easing, CHAT_POLL_MAX_MS);
}

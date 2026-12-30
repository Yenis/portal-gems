// A conversation with one paired device, as it is shown and as it is sent
// from (docs/MESSAGING-DESIGN-REVISION-3.md, sections 3 and 5). Held in memory
// only, and never written anywhere.
//
// Every function returns a new conversation, or the same one if nothing
// changed. The queue is not kept apart from what is shown: a message waits,
// goes out, and is then sent or failed, where it stands.

/** How many messages a conversation keeps. */
export const CHAT_KEEPS = 500;

/**
 * How many identities of received messages are remembered, to know a repeat.
 * More than are kept to show: a repeat comes soon after the first.
 */
const REMEMBERED_IDS = 2_000;

/** Why a message failed, for the words beside its retry button. */
export type ChatFailure =
  /** Nobody picked it up. */
  | 'unanswered'
  | 'cancelled'
  /** The two devices have to be paired again. */
  | 'out-of-step'
  /** Anything else: the network, the server, a refusal. */
  | 'error';

export type ChatEntry =
  | { from: 'them'; id: string; text: string; atMs: number }
  | {
      from: 'me';
      id: string;
      text: string;
      /** When it was sent, or last tried, by this device's clock. */
      atMs: number;
      status: 'queued' | 'sending' | 'sent' | 'failed';
      /** Set while it is failed. */
      failure?: ChatFailure;
    };

type Mine = Extract<ChatEntry, { from: 'me' }>;

export interface Conversation {
  entries: readonly ChatEntry[];
  /** Older messages have been dropped, which the screen says. */
  droppedOlder: boolean;
  /** Identities of messages received, oldest first. */
  receivedIds: readonly string[];
}

export const EMPTY_CONVERSATION: Conversation = {
  entries: [],
  droppedOlder: false,
  receivedIds: [],
};

const onItsWay = (e: ChatEntry): boolean =>
  e.from === 'me' && (e.status === 'queued' || e.status === 'sending');

/** Drop the oldest beyond `CHAT_KEEPS`, but none that is still to be sent. */
function trimmed(c: Conversation): Conversation {
  let over = c.entries.length - CHAT_KEEPS;
  if (over <= 0) return c;
  const entries = c.entries.filter((e) => {
    if (over <= 0 || onItsWay(e)) return true;
    over -= 1;
    return false;
  });
  return entries.length === c.entries.length ? c : { ...c, entries, droppedOlder: true };
}

function change(
  c: Conversation,
  which: (e: Mine) => boolean,
  to: (e: Mine) => Mine
): Conversation {
  let changed = false;
  const entries = c.entries.map((e) => {
    if (e.from !== 'me' || !which(e)) return e;
    changed = true;
    return to(e);
  });
  return changed ? { ...c, entries } : c;
}

const failed =
  (failure: ChatFailure) =>
  (e: Mine): Mine => ({ ...e, status: 'failed', failure });

/** A message typed and checked (`checkTyped`), at the end of the queue. */
export function withTyped(c: Conversation, id: string, text: string, nowMs: number): Conversation {
  return trimmed({
    ...c,
    entries: [...c.entries, { from: 'me', id, text, atMs: nowMs, status: 'queued' }],
  });
}

/** The message to send now, or null: one is on its way at a time. */
export function nextToSend(c: Conversation): Mine | null {
  let next: Mine | null = null;
  for (const e of c.entries) {
    if (e.from !== 'me') continue;
    if (e.status === 'sending') return null;
    if (e.status === 'queued' && !next) next = e;
  }
  return next;
}

export function withSending(c: Conversation, id: string): Conversation {
  return change(c, (e) => e.id === id && e.status === 'queued', (e) => ({ ...e, status: 'sending' }));
}

/**
 * The other device acknowledged it. That holds whatever became of the message
 * here meanwhile: one cancelled just as it arrived did arrive.
 */
export function withSent(c: Conversation, id: string, nowMs: number): Conversation {
  return trimmed(
    change(
      c,
      (e) => e.id === id && e.status !== 'sent',
      ({ failure: _failure, ...e }) => ({ ...e, status: 'sent', atMs: nowMs })
    )
  );
}

/**
 * The message on its way did not arrive, and everything queued behind it
 * fails with it: each would only wait as long again to find out the same.
 */
export function withFailed(c: Conversation, id: string, failure: ChatFailure): Conversation {
  if (!c.entries.some((e) => e.from === 'me' && e.id === id && e.status === 'sending')) return c;
  return trimmed(change(c, onItsWay, failed(failure)));
}

/**
 * The user cancelled a message. One that is only queued fails alone; the one
 * on its way takes the queue with it, as any failure does. The app then also
 * stops the exchange.
 */
export function withCancelled(c: Conversation, id: string): Conversation {
  const sending = withFailed(c, id, 'cancelled');
  if (sending !== c) return sending;
  return trimmed(change(c, (e) => e.id === id && e.status === 'queued', failed('cancelled')));
}

/** The chat was left, or the app went to the background: nothing goes out. */
export function withSendingStopped(c: Conversation): Conversation {
  return trimmed(change(c, onItsWay, failed('cancelled')));
}

/**
 * Try a failed message again, with the identity it has. It moves to the end,
 * which is where the other device will show it.
 */
export function withRetried(c: Conversation, id: string, nowMs: number): Conversation {
  const entry = c.entries.find((e): e is Mine => e.from === 'me' && e.id === id && e.status === 'failed');
  if (!entry) return c;
  const { failure: _failure, ...rest } = entry;
  return {
    ...c,
    entries: [...c.entries.filter((e) => e !== entry), { ...rest, status: 'queued', atMs: nowMs }],
  };
}

/**
 * A message that arrived. A repeat - the other device did not hear that it
 * had arrived, and sent it again - changes nothing; it is acknowledged like
 * any other.
 */
export function withReceived(c: Conversation, id: string, text: string, nowMs: number): Conversation {
  if (c.receivedIds.includes(id)) return c;
  return trimmed({
    ...c,
    entries: [...c.entries, { from: 'them', id, text, atMs: nowMs }],
    receivedIds: [...c.receivedIds, id].slice(-REMEMBERED_IDS),
  });
}

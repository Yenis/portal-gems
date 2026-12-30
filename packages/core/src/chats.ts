// The chats of an app: what is on screen, what is being sent, and what is
// looked for on the server (docs/MESSAGING-DESIGN-REVISION-3.md, sections 3
// and 7). Both apps run chat through this; each brings its engine
// (`ChatEngine`) and its screen.
//
//     const chats = new Chats({ store, turns, rotatedAt, engine });
//     const chat = chats.open(device);     // the chat is on screen
//     chat.say('hello');
//     chat.leave();                        // it is not, any more
//
// While a chat is open two things run beside each other: one asks the server
// for slots and receives, the other sends what was typed, one message at a
// time. Leaving ends both and keeps the conversation, which lives in memory
// and nowhere else.

import {
  CHAT_WAIT_MS,
  ChatCodes,
  chatSlots,
  deriveChatCode,
  nextChatSecond,
  otherRole,
  type FoundMessage,
} from './chatcodes';
import {
  beginChatSend,
  chatCodeIsSpent,
  chatSenderWants,
  finishChatRotation,
  takeChatMessage,
} from './chatexchange';
import {
  chatPollPauseMs,
  checkTyped,
  CHAT_BURST_PAUSES_MS,
  CHAT_POLL_SLOW_MS,
  encodeChatMessage,
  newMessageId,
  nextEasing,
  type ChatDevice,
  type TypedMessage,
} from './chat';
import { chatRotationDue } from './chatrotation';
import {
  EMPTY_CONVERSATION,
  nextToSend,
  withCancelled,
  withFailed,
  withReceived,
  withRetried,
  withSending,
  withSendingStopped,
  withSent,
  withTyped,
  type ChatFailure,
  type Conversation,
} from './conversation';
import { type DeviceStore } from './devicestore';
import { isOutOfStepError } from './errors';
import {
  pairedDeviceNow,
  type PairedHandshakeInfo,
  type PairingTurns,
  type Rotation,
} from './pairedexchange';
import { type PairedDevice } from './pairing';
import { deviceSlots, helloFor, lookSecrets, type RotationHello } from './rotation';

/**
 * How long the other device has to answer, once the two have met: a sender
 * waits this long for its acknowledgement, a receiver for its own to reach
 * the server. `CHAT_WAIT_MS` is only for the other device to turn up, and
 * does not cut off one that has. The engine does not limit either by itself.
 */
export const CHAT_ANSWER_MS = 30_000;

/** Codes worked out in one go, before the screen has a turn. */
const CODES_AT_ONCE = 25;

// ---------------------------------------------------------------------------
// What an app's engine does for a chat

/**
 * The engine's calls, as each app binds them. Whatever takes a signal rejects
 * soon after it is aborted, or at once if it already was, and leaves nothing
 * open behind it: a claimed slot is given back.
 */
export interface ChatEngine {
  /** Connect to the server, to ask for its slots repeatedly. */
  openPoll(signal: AbortSignal): Promise<ChatPoll>;
  /** Claim `code` and wait for the other device. */
  send(code: string, hello: RotationHello, signal: AbortSignal): Promise<ChatSending>;
  /** Join `code`, where the other device is waiting. */
  receive(code: string, hello: RotationHello, signal: AbortSignal): Promise<ChatReceiving>;
}

export interface ChatPoll {
  /** The slots claimed right now. Once it has failed, the poll is over. */
  list(): Promise<string[]>;
  /** At any time; ends a `list` that is still waiting. */
  close(): void;
}

interface Met {
  handshake: PairedHandshakeInfo;
  /** End it, telling the other device that the two are out of step. */
  close(): Promise<void>;
  /** End it without a word. */
  drop(): void;
}

export interface ChatSending extends Met {
  /** Returns once the other device has acknowledged it. */
  sendText(text: string, signal: AbortSignal): Promise<void>;
}

export interface ChatReceiving extends Met {
  readText(signal: AbortSignal): Promise<ChatArrived>;
}

/** A text the other device waits to hear about. */
export interface ChatArrived {
  text: string;
  acknowledge(signal: AbortSignal): Promise<void>;
  refuse(): Promise<void>;
}

// ---------------------------------------------------------------------------
// What a screen shows, and does

export interface ChatView {
  conversation: Conversation;
  /** Typed and not sent. */
  draft: string;
  /** The server does not answer. The chat goes on asking. */
  serverTrouble: boolean;
  /** The two devices have to be paired again. Until a message gets through. */
  outOfStep: boolean;
}

const EMPTY_VIEW: ChatView = {
  conversation: EMPTY_CONVERSATION,
  draft: '',
  serverTrouble: false,
  outOfStep: false,
};

/** A chat on screen. After `leave` none of it does anything. */
export interface OpenChat {
  /** Send what was typed, unless it is empty or too long. */
  say(typed: string): TypedMessage;
  cancel(messageId: string): void;
  retry(messageId: string): void;
  leave(): void;
}

export interface ChatsOptions {
  store: DeviceStore;
  /** The turns the app's transfers take too. */
  turns: PairingTurns;
  /**
   * When each pairing last rotated, by device id, since the app started. The
   * app's transfers note theirs here as well. In memory only: it says when
   * two people last talked.
   */
  rotatedAt: Map<string, number>;
  engine: ChatEngine;
  /** For an app whose own timers stop while it is not on screen. */
  after?: After;
}

/** Run `run` once, `ms` from now. Returns how to call that off. */
export type After = (ms: number, run: () => void) => () => void;

export const afterTimeout: After = (ms, run) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

/** A conversation, for as long as it is remembered. */
interface Room {
  device: ChatDevice;
  view: ChatView;
  /** When a message was last sent or received. */
  lastMessageMs?: number;
}

/** A chat that is open. */
interface Session {
  room: Room;
  /** Aborted when it is left. */
  left: AbortController;
  /** Ends the pause between two polls, or skips the next one. */
  askNow: () => void;
  delivery: Delivery | null;
}

/** The message on its way. */
interface Delivery {
  messageId: string;
  /** Aborted when it is cancelled, or the chat left. */
  stopped: AbortController;
  /** Claim a new code if transfers have made the one it waits on useless. */
  checkCode: (now: PairedDevice) => void;
}

class Unanswered extends Error {}

export class Chats {
  private rooms = new Map<string, Room>();
  private session: Session | null = null;
  private listeners = new Set<() => void>();
  // These two outlive a conversation that is forgotten: a second must not be
  // used for two messages, and a slot that was joined not be joined again.
  private lastSecond = new Map<string, number>();
  private codes = new Map<string, ChatCodes>();

  private readonly after: After;

  constructor(private readonly options: ChatsOptions) {
    this.after = options.after ?? afterTimeout;
  }

  /** What to show for a device. The same object until something changes. */
  view(deviceId: string): ChatView {
    return this.rooms.get(deviceId)?.view ?? EMPTY_VIEW;
  }

  /** `listener` runs after every change to any view. Returns how to stop. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * The chat with `device` is on screen: look for messages, until it is left.
   * One chat is open at a time; another one still open is left first.
   */
  open(device: ChatDevice): OpenChat {
    this.leave();
    let room = this.rooms.get(device.id);
    if (room) room.device = device;
    else this.rooms.set(device.id, (room = { device, view: EMPTY_VIEW }));
    const session: Session = {
      room,
      left: new AbortController(),
      askNow: () => undefined,
      delivery: null,
    };
    this.session = session;
    void this.receiveAll(session);

    const isOpen = () => this.session === session;
    return {
      say: (typed) => {
        const checked = checkTyped(typed, device);
        if (checked.ok && isOpen()) {
          this.change(room, (c) => withTyped(c, newMessageId(), checked.text, Date.now()), { draft: '' });
          void this.sendAll(session);
        }
        return checked;
      },
      cancel: (messageId) => {
        if (!isOpen()) return;
        this.change(room, (c) => withCancelled(c, messageId));
        if (session.delivery?.messageId === messageId) session.delivery.stopped.abort();
      },
      retry: (messageId) => {
        if (!isOpen()) return;
        this.change(room, (c) => withRetried(c, messageId, Date.now()));
        void this.sendAll(session);
      },
      leave: () => {
        if (isOpen()) this.leave();
      },
    };
  }

  /** Leave the chat that is open, if any: nothing is sent or received now. */
  leave(): void {
    const { session } = this;
    if (!session) return;
    this.session = null;
    session.left.abort();
    session.delivery?.stopped.abort();
    this.change(session.room, withSendingStopped, { serverTrouble: false });
  }

  /** Keep what was typed and not sent, for when the chat is opened again. */
  setDraft(deviceId: string, draft: string): void {
    const room = this.rooms.get(deviceId);
    if (room) this.change(room, (c) => c, { draft });
  }

  /**
   * Forget the conversation with a device. If it is on screen, it stays
   * there, empty, and goes on.
   */
  forget(deviceId: string): void {
    const room = this.rooms.get(deviceId);
    if (!room) return;
    const { session } = this;
    if (session?.room === room) {
      session.delivery?.stopped.abort();
      this.change(room, () => EMPTY_CONVERSATION, { draft: '' });
    } else {
      this.rooms.delete(deviceId);
      this.changed();
    }
  }

  /** The pairing was removed. If its chat is on screen, that is over. */
  remove(deviceId: string): void {
    if (this.session?.room.device.id === deviceId) this.leave();
    this.codes.delete(deviceId);
    this.lastSecond.delete(deviceId);
    if (this.rooms.delete(deviceId)) this.changed();
  }

  /** Forget everything: chat was switched off. */
  forgetAll(): void {
    this.leave();
    this.rooms.clear();
    this.changed();
  }

  /** Whether closing the app would lose anything. */
  holdsAnything(): boolean {
    return [...this.rooms.values()].some(
      ({ view }) => view.conversation.entries.length > 0 || view.draft.trim() !== ''
    );
  }

  // -------------------------------------------------------------------------

  private changed(): void {
    for (const listener of [...this.listeners]) listener();
  }

  private change(
    room: Room,
    conversation: (c: Conversation) => Conversation,
    rest: Partial<Omit<ChatView, 'conversation'>> = {}
  ): void {
    const before = room.view;
    const after = { ...before, ...rest, conversation: conversation(before.conversation) };
    const same = (Object.keys(after) as (keyof ChatView)[]).every((k) => after[k] === before[k]);
    if (same) return;
    room.view = after;
    // One that was forgotten meanwhile is nobody's any more.
    if (this.rooms.get(room.device.id) === room) this.changed();
  }

  // --- Sending

  /** Send what is queued, one after the other, until nothing is. */
  private async sendAll(session: Session): Promise<void> {
    const { room } = session;
    for (;;) {
      if (session.delivery || session.left.signal.aborted) return;
      const next = nextToSend(room.view.conversation);
      if (!next) return;
      const stopped = new AbortController();
      session.delivery = { messageId: next.id, stopped, checkCode: () => undefined };
      this.change(room, (c) => withSending(c, next.id));
      try {
        await this.deliver(room, session.delivery, next.text);
        room.lastMessageMs = Date.now();
        this.change(room, (c) => withSent(c, next.id, Date.now()), { outOfStep: false });
        session.askNow();
      } catch (e) {
        // One that was stopped is marked already, by whoever stopped it, and
        // may have been retried since.
        if (!stopped.signal.aborted) {
          const outOfStep = isOutOfStepError(e);
          const failure: ChatFailure = outOfStep
            ? 'out-of-step'
            : e instanceof Unanswered
              ? 'unanswered'
              : 'error';
          this.change(room, (c) => withFailed(c, next.id, failure), outOfStep ? { outOfStep } : {});
        }
      } finally {
        session.delivery = null;
      }
    }
  }

  /** Returns once the other device has it. */
  private async deliver(room: Room, delivery: Delivery, text: string): Promise<void> {
    const deadline = Date.now() + CHAT_WAIT_MS;
    while (!(await this.tryCode(room, delivery, text, deadline)));
  }

  /** On one code. False if it has to go out again on a new one. */
  private async tryCode(
    room: Room,
    delivery: Delivery,
    text: string,
    deadline: number
  ): Promise<boolean> {
    const { store, turns, rotatedAt, engine } = this.options;
    const { id, role } = room.device;
    const stopped = delivery.stopped.signal;

    const { second, waitMs } = nextChatSecond(this.lastSecond.get(id), Date.now());
    this.lastSecond.set(id, second);
    if (waitMs > 0) await sleep(this.after, waitMs, stopped);

    const claimed = await pairedDeviceNow(store, id);
    const due = chatRotationDue(rotatedAt.get(id), Date.now());
    const waiting = linked(stopped);
    const wait = { over: false, codeSpent: false };
    const callOff = this.after(Math.max(0, deadline - Date.now()), () => {
      wait.over = true;
      waiting.abort();
    });
    delivery.checkCode = (now) => {
      if (!chatCodeIsSpent(claimed, now)) return;
      wait.codeSpent = true;
      waiting.abort();
    };
    let connection: ChatSending;
    try {
      const code = deriveChatCode(claimed.secret, role, second);
      connection = await engine.send(code, helloFor(claimed, due), waiting.signal);
    } catch (e) {
      if (stopped.aborted) throw e;
      if (wait.over) throw new Unanswered();
      if (wait.codeSpent) return false;
      throw e;
    } finally {
      callOff();
      delivery.checkCode = () => undefined;
      waiting.done();
    }

    const release = due ? turns.takeTurnIfFree(id) : null;
    try {
      let rotation: Rotation | null;
      try {
        rotation = await beginChatSend(store, claimed, connection.handshake, {
          due,
          hasTurn: release !== null,
        });
      } catch (e) {
        // Only this one is worth telling: the other device then says that
        // the two have to be paired again.
        if (isOutOfStepError(e)) connection.close().catch(() => undefined);
        else connection.drop();
        throw e;
      }
      const message = encodeChatMessage({ id: delivery.messageId, rotates: rotation !== null, text });
      await within(this.after, CHAT_ANSWER_MS, stopped, (signal) => connection.sendText(message, signal));
      await this.finish(id, rotation);
    } finally {
      release?.();
    }
    return true;
  }

  /**
   * The message is acknowledged, and nothing takes that back. If storing the
   * completion fails, the pairing stands as after an acknowledgement that was
   * lost, which the rotation is built for.
   */
  private async finish(deviceId: string, rotation: Rotation | null): Promise<void> {
    if (!rotation) return;
    try {
      await finishChatRotation(this.options.store, deviceId, rotation);
      this.options.rotatedAt.set(deviceId, Date.now());
    } catch {
      // The next message is due for a rotation again.
    }
  }

  // --- Receiving

  private async receiveAll(session: Session): Promise<void> {
    const { room } = session;
    const left = session.left.signal;
    const pause = pauses(this.after, left);
    session.askNow = pause.skip;
    let poll: ChatPoll | null = null;
    let easing = 1;
    let burst: readonly number[] = [];

    /** The slots listed, and how long the answer took. Null for no answer. */
    const ask = async (): Promise<{ listed: string[]; replyMs: number } | null> => {
      for (;;) {
        const old = poll !== null;
        let asked = Date.now();
        try {
          poll ??= await this.options.engine.openPoll(left);
          asked = Date.now();
          const listed = await poll.list();
          return { listed, replyMs: Date.now() - asked };
        } catch {
          poll?.close();
          poll = null;
          // A connection that had been open may just be gone: the device
          // slept, or changed networks. Try a new one now - unless the
          // server was only too slow, and would be pushed over by that.
          if (!old || left.aborted || Date.now() - asked > CHAT_POLL_SLOW_MS) return null;
        }
      }
    };
    const closePoll = () => poll?.close();
    left.addEventListener('abort', closePoll);

    while (!left.aborted) {
      const reply = await ask();
      if (left.aborted) break;
      easing = nextEasing(easing, reply?.replyMs ?? null);
      this.change(room, (c) => c, { serverTrouble: reply === null });
      let received = false;
      try {
        const found = reply && (await this.find(room, reply.listed, left));
        if (found) received = await this.receive(room, found, left);
        const { delivery } = session;
        if (delivery) {
          delivery.checkCode(await pairedDeviceNow(this.options.store, room.device.id));
        }
      } catch (e) {
        // One that did not come through, or a list of pairings that could not
        // be read just now. The chat goes on.
        if (isOutOfStepError(e) && !left.aborted) this.change(room, (c) => c, { outOfStep: true });
      }
      // Of several messages in a row, only the first waits for a poll. A
      // server that is slow already is asked no more than once extra.
      if (received) burst = easing === 1 ? CHAT_BURST_PAUSES_MS : [0];
      const [soon, ...later] = burst;
      burst = later;
      await pause.wait(soon ?? chatPollPauseMs(easing, room.lastMessageMs, Date.now()));
    }
    left.removeEventListener('abort', closePoll);
    closePoll();
  }

  private async find(
    room: Room,
    listed: string[],
    left: AbortSignal
  ): Promise<FoundMessage | null> {
    // Nobody is waiting in a chat at all, which is what most lists say.
    if (chatSlots(listed).length === 0) return null;
    const { id, role } = room.device;
    let codes = this.codes.get(id);
    if (!codes) this.codes.set(id, (codes = new ChatCodes(otherRole(role))));
    const secrets = lookSecrets(deviceSlots(await pairedDeviceNow(this.options.store, id)));
    while (!codes.update(secrets, Date.now(), CODES_AT_ONCE)) {
      await sleep(this.after, 0, left);
      if (left.aborted) return null;
    }
    return codes.newest(listed);
  }

  /** True once a message has arrived; false for one that was refused. */
  private async receive(room: Room, found: FoundMessage, left: AbortSignal): Promise<boolean> {
    const { store, turns, engine } = this.options;
    const { id } = room.device;
    let release = turns.takeTurnIfFree(id);
    try {
      // Read inside the turn: a transfer may have moved the secrets on.
      const device = await pairedDeviceNow(store, id);
      if (left.aborted || !lookSecrets(deviceSlots(device)).includes(found.met)) return false;
      this.codes.get(id)?.markTried(found);
      const connection = await engine.receive(found.code, helloFor(device, release !== null), left);
      const { handshake } = connection;
      try {
        if (!chatSenderWants(found.met, handshake)) {
          release?.();
          release = null;
        }
      } catch (e) {
        connection.close().catch(() => undefined);
        throw e;
      }
      const arrived = await connection.readText(left);
      let taken;
      try {
        taken = await takeChatMessage(store, id, found.met, handshake, release !== null, arrived.text);
      } catch (e) {
        arrived.refuse().catch(() => undefined);
        throw e;
      }
      // Nothing is said to have arrived that nobody will see.
      if (!taken || this.rooms.get(id) !== room) {
        arrived.refuse().catch(() => undefined);
        return false;
      }
      const { message, rotation } = taken;
      room.lastMessageMs = Date.now();
      this.change(room, (c) => withReceived(c, message.id, message.text, Date.now()), {
        outOfStep: false,
      });
      // From here on it is finished even if the chat is left: the message is
      // on this device, and the other one should hear so.
      try {
        await within(this.after, CHAT_ANSWER_MS, null, (signal) => arrived.acknowledge(signal));
      } catch {
        // Whether the other device was told is not known. If it was not, it
        // sends the message again, as the same one.
        return true;
      }
      await this.finish(id, rotation);
      return true;
    } finally {
      release?.();
    }
  }
}

// ---------------------------------------------------------------------------
// Waiting

/** A controller that is aborted with `parent`. Call `done` when finished. */
function linked(parent: AbortSignal | null): {
  signal: AbortSignal;
  abort: () => void;
  done: () => void;
} {
  const control = new AbortController();
  const abort = () => control.abort();
  if (parent?.aborted) abort();
  parent?.addEventListener('abort', abort);
  return {
    signal: control.signal,
    abort,
    done: () => parent?.removeEventListener('abort', abort),
  };
}

/** `work`, aborted after `ms` or with `parent`. */
async function within<T>(
  after: After,
  ms: number,
  parent: AbortSignal | null,
  work: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const limit = linked(parent);
  const callOff = after(ms, limit.abort);
  try {
    return await work(limit.signal);
  } finally {
    callOff();
    limit.done();
  }
}

/** Resolves after `ms`, or as soon as `signal` is aborted. */
function sleep(after: After, ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const finish = () => {
      callOff();
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const callOff = after(ms, finish);
    signal.addEventListener('abort', finish);
  });
}

/** Pauses that `skip` ends early. Skipped in advance, the next one is none. */
function pauses(
  after: After,
  signal: AbortSignal
): { wait: (ms: number) => Promise<void>; skip: () => void } {
  let skipped = false;
  let end: (() => void) | null = null;
  return {
    skip: () => {
      skipped = true;
      end?.();
    },
    async wait(ms) {
      if (!skipped) {
        const pausing = linked(signal);
        end = pausing.abort;
        await sleep(after, ms, pausing.signal);
        end = null;
        pausing.done();
      }
      skipped = false;
    },
  };
}

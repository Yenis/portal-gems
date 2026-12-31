// Two devices chatting through `Chats`, each with its store and its turns, on
// a server that is a map of claimed slots. Time is vitest's.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Chats,
  CHAT_ANSWER_MS,
  type ChatArrived,
  type ChatEngine,
  type ChatReceiving,
  type ChatSending,
  type OpenChat,
} from '../chats';
import { type ChatDevice } from '../chat';
import { ChatCodes, CHAT_WAIT_MS, deriveChatCode } from '../chatcodes';
import { deviceStore, type DeviceStore } from '../devicestore';
import { pairedDeviceNow, pairingTurns, type PairingTurns } from '../pairedexchange';
import { toBase64Url, type PairedDevice } from '../pairing';
import { deviceSlots, type RotationHello } from '../rotation';

const newSecret = () => toBase64Url(crypto.getRandomValues(new Uint8Array(32)));

const S = 1000;
const MIN = 60 * S;

/** A promise that also ends when `signal` is aborted. */
function until<T>(signal: AbortSignal, start: (ok: (v: T) => void, fail: (e: Error) => void) => void) {
  return new Promise<T>((ok, fail) => {
    if (signal.aborted) return fail(new Error('cancelled'));
    signal.addEventListener('abort', () => fail(new Error('cancelled')));
    start(ok, fail);
  });
}

const after = <T>(ms: number, value: T) => new Promise<T>((ok) => setTimeout(() => ok(value), ms));

interface Meeting {
  /** The text, once it is sent, and what the sender hears about it. */
  text: Promise<string>;
  send(text: string): void;
  answered: Promise<string>;
  answer(how: string): void;
}

function meeting(): Meeting {
  let send!: (t: string) => void;
  let answer!: (how: string) => void;
  const text = new Promise<string>((ok) => (send = ok));
  const answered = new Promise<string>((ok) => (answer = ok));
  return { text, send, answered, answer };
}

class Server {
  /** Who waits on a slot: the other side of a `receive`. */
  slots = new Map<string, { code: string; join: (hello: RotationHello) => [RotationHello, string, Meeting] }>();
  codesUsed: string[] = [];
  texts: string[] = [];
  down = false;
  /** Raised to cut every open poll, as sleep or another network does. */
  cuts = 0;
  /** How long an answer to a poll takes. */
  replyMs = 0;
  loseAcks = false;
  /** How long a cancelled send takes to end. */
  slowToStop = 0;
  joined: string[] = [];

  engine(log: { opened: number; lists: number[]; closed: number }): ChatEngine {
    return {
      openPoll: async (signal) => {
        await after(0, null);
        if (signal.aborted) throw new Error('cancelled');
        if (this.down) throw new Error('connection refused');
        log.opened += 1;
        let open = true;
        const { cuts } = this;
        return {
          list: async () => {
            log.lists.push(Date.now());
            await after(this.replyMs, null);
            if (this.down || !open || cuts !== this.cuts) throw new Error('connection lost');
            return ['1234', ...this.slots.keys()];
          },
          close: () => {
            if (open) log.closed += 1;
            open = false;
          },
        };
      },
      send: async (code, hello, signal) => {
        if (this.down) throw new Error('connection refused');
        const slot = code.split('-')[0];
        this.codesUsed.push(code);
        try {
          return await until<ChatSending>(signal, (ok) => {
            this.slots.set(slot, {
              code,
              join: (theirs) => {
                const [rotationValue, met] = [newSecret(), meeting()];
                ok({
                  handshake: { peer: theirs, rotationValue },
                  close: async () => met.send('CLOSED'),
                  drop: () => undefined,
                  sendText: (text, s) =>
                    until(s, (done, fail) => {
                      this.texts.push(text);
                      met.send(text);
                      void met.answered.then((how) => {
                        if (how === 'ok') done();
                        else fail(new Error(how));
                      });
                    }),
                });
                return [hello, rotationValue, met];
              },
            });
          });
        } catch (e) {
          if (this.slowToStop > 0) await after(this.slowToStop, null);
          throw e;
        } finally {
          this.slots.delete(slot);
        }
      },
      receive: async (code, hello, signal) => {
        const slot = code.split('-')[0];
        this.joined.push(slot);
        const waiting = this.slots.get(slot);
        if (!waiting) throw new Error('Nameplate is unclaimed');
        const [theirs, rotationValue, met] = waiting.join(hello);
        const receiving: ChatReceiving = {
          handshake: { peer: theirs, rotationValue },
          close: async () => met.answer('the paired connection was closed'),
          drop: () => undefined,
          readText: (s) =>
            until<ChatArrived>(s, (ok, fail) => {
              setTimeout(() => fail(new Error('no answer in time')), 10 * S);
              void met.text.then((text) => {
                if (text === 'CLOSED') return fail(new Error('the paired connection was closed'));
                ok({
                  text,
                  acknowledge: async () => {
                    if (!this.loseAcks) met.answer('ok');
                  },
                  refuse: async () => met.answer('the message was refused'),
                });
              });
            }),
        };
        if (signal.aborted) throw new Error('cancelled');
        return receiving;
      },
    };
  }
}

interface Side {
  chats: Chats;
  store: DeviceStore;
  turns: PairingTurns;
  rotatedAt: Map<string, number>;
  log: { opened: number; lists: number[]; closed: number };
  open(): Promise<OpenChat>;
  peer(): Promise<PairedDevice>;
  shows(): string[];
  failWrites: boolean;
  /** Runs while the list of pairings is being written. */
  onWrite: () => void;
}

let server: Server;

function side(role: 'first' | 'second', secret: string): Side {
  let json = JSON.stringify([{ id: 'peer', name: 'P', secret, addedAt: 1, role, peerMaxText: 2000 }]);
  const store = deviceStore({
    read: async () => json,
    write: async (j) => {
      if (self.failWrites) throw new Error('disk full');
      self.onWrite();
      json = j;
    },
  });
  const [turns, rotatedAt, log] = [pairingTurns(), new Map<string, number>(), { opened: 0, lists: [], closed: 0 }];
  const chats = new Chats({ store, turns, rotatedAt, engine: server.engine(log) });
  const peer = () => pairedDeviceNow(store, 'peer');
  const self: Side = {
    chats, store, turns, rotatedAt, log, peer,
    failWrites: false,
    onWrite: () => undefined,
    open: async () => chats.open((await peer()) as ChatDevice),
    shows: () =>
      chats.view('peer').conversation.entries.map((e) =>
        e.from === 'them' ? `< ${e.text}` : `> ${e.text}: ${e.status}${e.failure ? ` ${e.failure}` : ''}`
      ),
  };
  return self;
}

const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const inStep = async (a: Side, b: Side) =>
  expect(deviceSlots(await a.peer())).toEqual(deviceSlots(await b.peer()));

let a: Side;
let b: Side;
let secret: string;

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_500 });
  server = new Server();
  secret = newSecret();
  [a, b] = [side('first', secret), side('second', secret)];
});
afterEach(() => {
  a.chats.leave();
  b.chats.leave();
  vi.useRealTimers();
});

describe('two open chats', () => {
  it('deliver a message, and rotate with the first one only', async () => {
    const [chatA, chatB] = [await a.open(), await b.open()];
    await run(S);
    chatA.say(' one ');
    await run(0);
    expect(a.shows()).toEqual(['> one: sending']);
    await run(30 * S);
    expect(a.shows()).toEqual(['> one: sent']);
    expect(b.shows()).toEqual(['< one']);
    await inStep(a, b);
    const { base } = deviceSlots(await a.peer());
    expect(base).not.toBe(secret);

    chatB.say('two');
    await run(10 * S);
    expect(a.shows()).toEqual(['> one: sent', '< two']);
    expect(b.shows()).toEqual(['< one', '> two: sent']);
    expect(deviceSlots(await a.peer()).base).toBe(base);
    expect((await a.peer()).lastUsedAt).toBeUndefined();
  });

  it('rotate again after a day, a transfer counting too', async () => {
    const chat = (await a.open(), await b.open());
    b.rotatedAt.set('peer', Date.now() - 23 * 60 * MIN);
    chat.say('not yet');
    await run(35 * S);
    expect(deviceSlots(await a.peer()).base).toBe(secret);
    await run(60 * MIN);
    chat.say('now');
    await run(35 * S);
    expect(deviceSlots(await a.peer()).base).not.toBe(secret);
    await inStep(a, b);
  });

  it('let only the first of a burst wait for a poll, on a code each', async () => {
    const chat = await a.open();
    await b.open();
    await run(S);
    for (const text of ['1', '2', '3', '4']) chat.say(text);
    // The poll comes at 30 seconds, and each one after it a second later.
    await run(29 * S + 4 * S);
    expect(b.shows()).toEqual(['< 1', '< 2', '< 3', '< 4']);
    expect(new Set(server.codesUsed).size).toBe(4);
  });

  it('deliver both of two sent at once', async () => {
    const [chatA, chatB] = [await a.open(), await b.open()];
    await run(S);
    chatA.say('from a');
    chatB.say('from b');
    await run(31 * S);
    expect(a.shows()).toEqual(['> from a: sent', '< from b']);
    expect(b.shows()).toEqual(['> from b: sent', '< from a']);
    chatA.say('and on');
    await run(10 * S);
    expect(b.shows()).toContain('< and on');
    await inStep(a, b);
  });

  it('deliver without rotating while a transfer holds the turn, on either side', async () => {
    for (const busy of [a, b]) {
      const release = await busy.turns.takeTurn('peer');
      const chat = await a.open();
      await b.open();
      await run(S);
      chat.say('hi');
      await run(31 * S);
      expect(b.shows().at(-1)).toBe('< hi');
      expect(deviceSlots(await a.peer())).toEqual({ base: secret });
      expect(await busy.turns.takeTurnIfFree('peer')).toBeNull();
      release();
    }
    // Nobody kept a turn.
    for (const s of [a, b]) expect(s.turns.takeTurnIfFree('peer')).not.toBeNull();
  });
});

describe('a message nobody picks up', () => {
  it('fails after two minutes with the queue behind it, and can be retried', async () => {
    const chat = await a.open();
    chat.say('one');
    chat.say('two');
    await run(CHAT_WAIT_MS - S);
    expect(a.shows()).toEqual(['> one: sending', '> two: queued']);
    expect(server.slots.size).toBe(1);
    await run(S);
    expect(a.shows()).toEqual(['> one: failed unanswered', '> two: failed unanswered']);
    expect(server.slots.size).toBe(0);
    expect(a.chats.view('peer').outOfStep).toBe(false);

    await b.open();
    const [first] = a.chats.view('peer').conversation.entries;
    chat.retry(first.id);
    await run(31 * S);
    expect(a.shows()).toEqual(['> two: failed unanswered', '> one: sent']);
    expect(b.shows()).toEqual(['< one']);
    expect(b.chats.view('peer').conversation.entries[0].id).toBe(first.id);
    // Not a transfer that missed: nothing counts towards pairing again.
    expect((await a.peer()).missedInARow).toBeUndefined();
  });

  it('gives its slot back when it is cancelled, and takes the queue with it', async () => {
    const chat = await a.open();
    chat.say('one');
    chat.say('two');
    await run(5 * S);
    chat.cancel(a.chats.view('peer').conversation.entries[0].id);
    await run(0);
    expect(a.shows()).toEqual(['> one: failed cancelled', '> two: failed cancelled']);
    expect(server.slots.size).toBe(0);
  });

  it('is not marked as failed by the attempt before, when retried at once', async () => {
    const chat = await a.open();
    chat.say('one');
    await run(5 * S);
    const [{ id }] = a.chats.view('peer').conversation.entries;
    chat.cancel(id);
    chat.retry(id);
    await run(5 * S);
    expect(a.shows()).toEqual(['> one: sending']);
    // The same over leaving and coming back, with the engine still at it.
    server.slowToStop = 2 * S;
    chat.leave();
    const again = await a.open();
    again.retry(id);
    await run(5 * S);
    expect(a.shows()).toEqual(['> one: sending']);
    expect(server.slots.size).toBe(1);
  });

  it('goes out again by itself when transfers have made its code useless', async () => {
    const chat = await a.open();
    chat.say('one');
    await run(20 * S);
    const moved = newSecret();
    for (const s of [a, b]) await s.store.update((l) => l.map((d) => ({ ...d, secret: moved, old: newSecret() })));
    await run(30 * S);
    expect(a.shows()).toEqual(['> one: sending']);
    expect(server.codesUsed).toHaveLength(2);
    await b.open();
    await run(S);
    expect(b.shows()).toEqual(['< one']);
    // and still within its two minutes
    chat.leave();
    b.chats.leave();
    const chatA = await a.open();
    chatA.say('two');
    await run(40 * S);
    for (const s of [a, b]) await s.store.update((l) => l.map((d) => ({ ...d, secret: newSecret(), old: newSecret() })));
    await run(CHAT_WAIT_MS - 41 * S);
    expect(a.shows().at(-1)).toBe('> two: sending');
    await run(2 * S);
    expect(a.shows().at(-1)).toBe('> two: failed unanswered');
  });
});

describe('a message that meets the other device', () => {
  it('is shown there once when its acknowledgement is lost and it is retried', async () => {
    const chat = await a.open();
    await b.open();
    server.loseAcks = true;
    chat.say('one');
    await run(30 * S + CHAT_ANSWER_MS);
    expect(a.shows()).toEqual(['> one: failed error']);
    expect(b.shows()).toEqual(['< one']);
    server.loseAcks = false;
    chat.retry(a.chats.view('peer').conversation.entries[0].id);
    await run(31 * S);
    expect(a.shows()).toEqual(['> one: sent']);
    expect(b.shows()).toEqual(['< one']);
    await inStep(a, b);
  });

  it('says on both that they have to be paired again, until one gets through', async () => {
    const stranger = newSecret();
    // b still looks for a's secret, but a no longer holds the one b is on.
    await b.store.update((l) => l.map((d) => ({ ...d, secret: stranger, old: secret })));
    const chat = await a.open();
    await b.open();
    await run(S);
    chat.say('one');
    chat.say('two');
    await run(31 * S);
    expect(a.shows()).toEqual(['> one: failed out-of-step', '> two: failed out-of-step']);
    expect([a, b].map((s) => s.chats.view('peer').outOfStep)).toEqual([true, true]);
    expect(deviceSlots(await b.peer())).toEqual({ base: stranger, old: secret });

    await b.store.update((l) => l.map(({ old: _old, ...d }) => ({ ...d, secret })));
    chat.retry(a.chats.view('peer').conversation.entries[0].id);
    await run(31 * S);
    expect(b.shows()).toEqual(['< one']);
    expect([a, b].map((s) => s.chats.view('peer').outOfStep)).toEqual([false, false]);
  });

  it('is refused, and not shown, if the rotation it brings cannot be stored', async () => {
    const chat = await a.open();
    await b.open();
    await run(S);
    b.failWrites = true;
    chat.say('one');
    await run(31 * S);
    expect(a.shows()).toEqual(['> one: failed error']);
    expect(b.shows()).toEqual([]);
    expect(b.chats.view('peer').outOfStep).toBe(false);
    b.failWrites = false;
    chat.retry(a.chats.view('peer').conversation.entries[0].id);
    await run(31 * S);
    expect(b.shows()).toEqual(['< one']);
    await inStep(a, b);
  });

  it('fails quietly if the sender cannot store: that is no reason to pair again', async () => {
    const chat = await a.open();
    await b.open();
    await run(S);
    a.failWrites = true;
    chat.say('one');
    await run(45 * S);
    expect(a.shows()).toEqual(['> one: failed error']);
    expect([a, b].map((s) => s.chats.view('peer').outOfStep)).toEqual([false, false]);
  });

  it('is not acknowledged once the conversation is gone', async () => {
    const chat = await a.open();
    await b.open();
    await run(S);
    // While it stores the rotation, before it answers.
    b.onWrite = () => b.chats.remove('peer');
    chat.say('one');
    await run(31 * S);
    expect(a.shows()).toEqual(['> one: failed error']);
    expect(b.shows()).toEqual([]);
  });

  it('does not hold the turn of a receiver that has nothing to store', async () => {
    const chat = await a.open();
    await b.open();
    a.rotatedAt.set('peer', Date.now());
    let free: boolean | undefined;
    // Defined, not assigned: Qt's engine freezes Array.prototype, `push` too.
    Object.defineProperty(server.texts, 'push', {
      value: () => {
        const release = b.turns.takeTurnIfFree('peer');
        free = release !== null;
        release?.();
        return 1;
      },
    });
    chat.say('one');
    await run(31 * S);
    expect(b.shows()).toEqual(['< one']);
    expect(free).toBe(true);
  });

  it('is not joined on a secret that was dropped just before', async () => {
    const chat = await a.open();
    await b.open();
    await run(S);
    const moved = newSecret();
    const { newest } = ChatCodes.prototype;
    const spy = vi.spyOn(ChatCodes.prototype, 'newest').mockImplementation(function (this: ChatCodes, listed) {
      void b.store.update((l) => l.map((d) => ({ ...d, secret: moved })));
      return newest.call(this, listed);
    });
    chat.say('one');
    await run(31 * S);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    expect(server.joined).toEqual([]);
    expect(deviceSlots(await b.peer())).toEqual({ base: moved });
  });

  it('is sent, even if this device cannot store the completion', async () => {
    const chat = await a.open();
    await b.open();
    await run(S);
    chat.say('one');
    // Fails from the acknowledgement on: the handshake is stored by then.
    const real = server.texts.push.bind(server.texts);
    server.texts.push = (t) => ((a.failWrites = true), real(t));
    await run(31 * S);
    expect(a.shows()).toEqual(['> one: sent']);
    a.failWrites = false;
    chat.say('two');
    await run(31 * S);
    expect(b.shows()).toEqual(['< one', '< two']);
  });
});

describe('leaving', () => {
  it('stops everything, keeps the conversation, and can be undone', async () => {
    const chat = await a.open();
    const chatB = await b.open();
    await run(S);
    chat.say('one');
    await run(31 * S);
    chat.say('two');
    chatB.leave();
    await run(5 * S);
    chat.leave();
    await run(0);
    expect(a.shows()).toEqual(['> one: sent', '> two: failed cancelled']);
    expect(server.slots.size).toBe(0);
    expect(a.log.closed).toBe(a.log.opened);
    const asked = a.log.lists.length;
    await run(5 * MIN);
    expect(a.log.lists).toHaveLength(asked);
    // What a left chat is asked to do, it does not.
    chat.say('nobody');
    chat.retry(a.chats.view('peer').conversation.entries[1].id);
    expect(a.shows()).toHaveLength(2);
    expect(a.shows()[1]).toBe('> two: failed cancelled');

    await a.open();
    (await b.open()).say('back?');
    await run(31 * S);
    expect(a.shows().at(-1)).toBe('< back?');
  });

  it('while the server is being connected to leaves nothing open', async () => {
    const chat = await a.open();
    chat.leave();
    await run(MIN);
    expect(a.log).toMatchObject({ opened: 0, lists: [] });
  });

  it('is what opening another chat does to the one before', async () => {
    const first = await a.open();
    first.say('one');
    await run(S);
    const other = { ...((await a.peer()) as ChatDevice), id: 'other' };
    a.chats.open(other);
    await run(S);
    expect(a.shows()).toEqual(['> one: failed cancelled']);
  });
});

describe('asking the server', () => {
  it('is every 30 seconds, and every 10 for a minute after a message', async () => {
    const chat = await a.open();
    await run(65 * S);
    expect(a.log.lists).toHaveLength(3);
    expect(a.log.opened).toBe(1);
    await b.open();
    chat.say('hi');
    await run(S);
    expect(a.shows()).toEqual(['> hi: sent']);
    a.log.lists.length = 0;
    await run(60 * S);
    expect(a.log.lists).toHaveLength(6);
    a.log.lists.length = 0;
    await run(60 * S);
    expect(a.log.lists.length).toBeLessThanOrEqual(3);
  });

  it('eases off to once a minute while the server is slow or gone, and says so', async () => {
    await a.open();
    await run(S);
    expect(a.chats.view('peer').serverTrouble).toBe(false);
    server.down = true;
    await run(30 * S);
    expect(a.chats.view('peer').serverTrouble).toBe(true);
    server.down = false;
    await run(61 * S);
    expect(a.chats.view('peer').serverTrouble).toBe(false);

    server.replyMs = 4 * S;
    await run(MIN);
    a.log.lists.length = 0;
    await run(10 * MIN);
    // 60 seconds of pause and 4 for the answer
    expect(a.log.lists.length).toBeGreaterThanOrEqual(9);
    expect(a.log.lists.length).toBeLessThanOrEqual(10);
  });

  it('takes a new connection at once when the old one turns out to be gone', async () => {
    await a.open();
    await run(S);
    server.cuts += 1;
    await run(30 * S);
    expect(a.log).toMatchObject({ opened: 2, closed: 1 });
    expect(a.log.lists).toHaveLength(3);
    expect(a.chats.view('peer').serverTrouble).toBe(false);
  });

  it('joins a slot that a crash left behind once, and the live one after it', async () => {
    const second = Math.floor(Date.now() / 1000) - 5;
    const code = deriveChatCode(secret, 'first', second);
    const slot = code.split('-')[0];
    server.slots.set(slot, { code, join: () => { throw new Error('no answer'); } });
    await b.open();
    await run(MIN);
    expect(server.joined).toEqual([slot]);
    (await a.open()).say('alive');
    await run(31 * S);
    expect(b.shows()).toEqual(['< alive']);
    expect(server.joined.filter((s) => s === slot)).toHaveLength(1);
  });
});

describe('forgetting', () => {
  it('empties a chat on screen, which goes on', async () => {
    const chat = await a.open();
    a.chats.setDraft('peer', 'half a thou');
    chat.say('one');
    await run(S);
    a.chats.setDraft('peer', 'half a thou');
    a.chats.forget('peer');
    await run(0);
    expect(a.shows()).toEqual([]);
    expect(a.chats.view('peer').draft).toBe('');
    expect(server.slots.size).toBe(0);
    (await b.open()).say('still there?');
    chat.say('yes');
    await run(31 * S);
    expect(a.shows()).toEqual(['> yes: sent', '< still there?']);
  });

  it('drops one that is not on screen', async () => {
    const chat = await a.open();
    a.chats.setDraft('peer', 'later');
    chat.leave();
    expect(a.chats.view('peer').draft).toBe('later');
    expect(a.chats.holdsAnything()).toBe(true);
    a.chats.forget('peer');
    expect(a.chats.holdsAnything()).toBe(false);
    expect(a.chats.view('peer').draft).toBe('');
  });

  it.each(['remove', 'forgetAll'] as const)('%s ends the open chat, message on its way included', async (how) => {
    const chat = await a.open();
    chat.say('one');
    await run(S);
    if (how === 'remove') a.chats.remove('peer');
    else a.chats.forgetAll();
    await run(0);
    expect(a.shows()).toEqual([]);
    expect(a.chats.holdsAnything()).toBe(false);
    expect(server.slots.size).toBe(0);
    const asked = a.log.lists.length;
    await run(5 * MIN);
    expect(a.log.lists).toHaveLength(asked);
  });

  it('never uses a second twice, not even for a message after it', async () => {
    const chat = await a.open();
    chat.say('one');
    await run(0);
    a.chats.forget('peer');
    chat.say('two');
    await run(2 * S);
    expect(server.codesUsed).toHaveLength(2);
    expect(new Set(server.codesUsed).size).toBe(2);
  });
});

describe('what a screen is told', () => {
  it('changes with every step and stays the same object in between', async () => {
    const seen: string[][] = [];
    const chat = await a.open();
    await b.open();
    await run(S);
    const stop = a.chats.subscribe(() => seen.push(a.shows()));
    const before = a.chats.view('peer');
    expect(a.chats.view('peer')).toBe(before);
    expect(chat.say('   ')).toEqual({ ok: false, reason: 'empty' });
    expect(chat.say('x'.repeat(401))).toEqual({ ok: false, reason: 'characters' });
    expect(a.chats.view('peer')).toBe(before);
    a.chats.setDraft('peer', 'hi');
    chat.say('hi');
    expect(a.chats.view('peer').draft).toBe('');
    await run(31 * S);
    expect(seen.map((s) => s.join())).toEqual([
      '',
      '> hi: queued',
      '> hi: sending',
      '> hi: sent',
    ]);
    stop();
    chat.say('again');
    expect(seen).toHaveLength(4);
  });
});

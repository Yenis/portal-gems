import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  afterTimeout,
  CHAT_BACKGROUND_MS,
  type ChatKeeper,
  type Chats,
  type ChatView,
  EMPTY_CONVERSATION,
  KeptChat,
  withReceived,
  withSending,
  withSendingStopped,
  withSent,
  withTyped,
  type Conversation,
} from '..';

const MIN = 60_000;
const HOUR = CHAT_BACKGROUND_MS;

/** Of `Chats`, what a kept chat looks at. */
class Rooms {
  view_ = { conversation: EMPTY_CONVERSATION } as ChatView;
  listeners = new Set<() => void>();
  view = () => this.view_;
  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  change(next: (c: Conversation) => Conversation, rest: Partial<ChatView> = {}) {
    this.view_ = { ...this.view_, ...rest, conversation: next(this.view_.conversation) };
    for (const l of [...this.listeners]) l();
  }
}

let rooms: Rooms;
let log: string[];
let refuse: boolean;
let kept: KeptChat;
const receive = (id: string) => rooms.change((c) => withReceived(c, id, 'hi', Date.now()));
const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  rooms = new Rooms();
  log = [];
  refuse = false;
  const keeper: ChatKeeper = {
    start: async () => {
      log.push('start');
      if (refuse) throw new Error('not allowed');
    },
    arrived: async () => void log.push('arrived'),
    stop: async (unread) => void log.push(unread ? 'stop, unread' : 'stop'),
  };
  kept = new KeptChat({
    chats: rooms as unknown as Chats,
    deviceId: 'peer',
    open: () => {
      log.push('open');
      return {
        say: () => ({ ok: false, reason: 'empty' }) as never,
        cancel: () => undefined,
        retry: () => undefined,
        leave: () => {
          log.push('leave');
          rooms.change(withSendingStopped);
        },
      };
    },
    keeper,
    after: afterTimeout,
  });
});
afterEach(() => {
  expect(rooms.listeners.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

describe('a chat whose app goes off the screen', () => {
  it('goes on, and is the same one when the app is back', async () => {
    kept.shown();
    const chat = kept.current;
    kept.hidden();
    await run(30 * MIN);
    kept.shown();
    expect(kept.current).toBe(chat);
    expect(log).toEqual(['open', 'start', 'stop']);
    kept.end();
    expect(log).toEqual(['open', 'start', 'stop', 'leave']);
  });

  it('is left after an hour without a message, and opened again', async () => {
    kept.shown();
    kept.hidden();
    await run(HOUR - 1);
    expect(kept.current).not.toBeNull();
    await run(1);
    expect(kept.current).toBeNull();
    kept.hidden();
    await run(HOUR);
    kept.shown();
    expect(log).toEqual(['open', 'start', 'stop', 'leave', 'open']);
    kept.end();
  });

  it('says that a message has come, and goes on for an hour from there', async () => {
    kept.shown();
    receive('1');
    kept.hidden();
    await run(50 * MIN);
    receive('2');
    receive('2');
    await run(50 * MIN);
    expect(log).toEqual(['open', 'start', 'arrived']);
    await run(10 * MIN);
    expect(log).toEqual(['open', 'start', 'arrived', 'stop, unread', 'leave']);
  });

  it('counts one that was sent, but does not announce it', async () => {
    kept.shown();
    rooms.change((c) => withSending(withTyped(c, 'x', 'mine', Date.now()), 'x'));
    kept.hidden();
    await run(MIN);
    rooms.change((c) => withSent(c, 'x', Date.now()));
    await run(HOUR - 1);
    expect(kept.current).not.toBeNull();
    await run(1);
    expect(log).toEqual(['open', 'start', 'stop', 'leave']);
  });

  it('does not take trouble with the server for a message', async () => {
    kept.shown();
    kept.hidden();
    await run(50 * MIN);
    rooms.change((c) => c, { serverTrouble: true });
    await run(10 * MIN);
    expect(log).toEqual(['open', 'start', 'stop', 'leave']);
  });

  it('has nothing unread once the app was back, or the user closed it', async () => {
    kept.shown();
    kept.hidden();
    receive('1');
    kept.shown();
    kept.hidden();
    receive('2');
    kept.end();
    expect(log).toEqual(['open', 'start', 'arrived', 'stop', 'start', 'arrived', 'stop', 'leave']);
  });

  it('is left at once if the phone does not let it go on', async () => {
    refuse = true;
    kept.shown();
    kept.hidden();
    await run(0);
    expect(kept.current).toBeNull();
    kept.shown();
    expect(log).toEqual(['open', 'start', 'stop', 'leave', 'open']);
    kept.end();
  });

  it('stays open if that answer comes when the app is back already', async () => {
    refuse = true;
    kept.shown();
    kept.hidden();
    kept.shown();
    await run(0);
    expect(kept.current).not.toBeNull();
    kept.end();
  });
});

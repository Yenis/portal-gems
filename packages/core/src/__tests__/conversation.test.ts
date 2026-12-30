import { describe, expect, it } from 'vitest';
import {
  CHAT_KEEPS,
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
  type Conversation,
} from '../conversation';

const typed = (...ids: string[]) =>
  ids.reduce((c, id, i) => withTyped(c, id, `text ${id}`, i), EMPTY_CONVERSATION);
/** 'a:sent b:failed(unanswered) <x', in the order shown. */
const shown = (c: Conversation) =>
  c.entries
    .map((e) =>
      e.from === 'them' ? `<${e.id}` : `${e.id}:${e.status}${e.failure ? `(${e.failure})` : ''}`
    )
    .join(' ');

describe('the queue', () => {
  it('sends one message at a time, in the order typed', () => {
    let c = typed('a', 'b', 'c');
    expect(nextToSend(c)?.id).toBe('a');
    c = withSending(c, 'a');
    expect(nextToSend(c)).toBeNull();
    c = withSent(c, 'a', 9);
    expect(nextToSend(c)?.id).toBe('b');
    expect(shown(c)).toBe('a:sent b:queued c:queued');
    expect(nextToSend(EMPTY_CONVERSATION)).toBeNull();
  });

  it('fails everything behind a message that failed, each with its reason', () => {
    let c = withSent(withSending(typed('a', 'b', 'c'), 'a'), 'a', 9);
    c = withFailed(withSending(c, 'b'), 'b', 'unanswered');
    expect(shown(c)).toBe('a:sent b:failed(unanswered) c:failed(unanswered)');
    expect(nextToSend(c)).toBeNull();
  });

  it('retries a message with its identity, at the end', () => {
    let c = withFailed(withSending(typed('a', 'b'), 'a'), 'a', 'error');
    c = withRetried(withReceived(c, 'x', 'hi', 5), 'a', 6);
    expect(shown(c)).toBe('b:failed(error) <x a:queued');
    expect(nextToSend(c)).toMatchObject({ id: 'a', text: 'text a', atMs: 6 });
    // Only a failed one can be retried.
    expect(withRetried(c, 'a', 7)).toBe(c);
    expect(withRetried(c, 'x', 7)).toBe(c);
  });

  it('cancels a queued message alone, and the one on its way with the queue', () => {
    const c = withSending(typed('a', 'b', 'c'), 'a');
    expect(shown(withCancelled(c, 'b'))).toBe('a:sending b:failed(cancelled) c:queued');
    expect(shown(withCancelled(c, 'a'))).toBe(
      'a:failed(cancelled) b:failed(cancelled) c:failed(cancelled)'
    );
    expect(withCancelled(c, 'nobody')).toBe(c);
  });

  it('believes an acknowledgement that crossed a cancel', () => {
    const c = withSent(withCancelled(withSending(typed('a'), 'a'), 'a'), 'a', 9);
    expect(shown(c)).toBe('a:sent');
    expect(withCancelled(c, 'a')).toBe(c);
    expect(withFailed(c, 'a', 'error')).toBe(c);
  });

  it('stops when the chat is left', () => {
    const c = withSendingStopped(withSending(withSent(typed('a', 'b', 'c'), 'a', 1), 'b'));
    expect(shown(c)).toBe('a:sent b:failed(cancelled) c:failed(cancelled)');
    expect(withSendingStopped(c)).toBe(c);
  });

  it('ignores a late failure of a message already queued again', () => {
    const c = withRetried(withCancelled(withSending(typed('a'), 'a'), 'a'), 'a', 5);
    expect(withFailed(c, 'a', 'error')).toBe(c);
  });
});

describe('messages that arrive', () => {
  it('are shown once, however often they are sent', () => {
    let c = withReceived(EMPTY_CONVERSATION, 'x', 'hi', 1);
    expect(withReceived(c, 'x', 'hi', 2)).toBe(c);
    c = withReceived(c, 'y', 'hi', 3);
    expect(c.entries).toEqual([
      { from: 'them', id: 'x', text: 'hi', atMs: 1 },
      { from: 'them', id: 'y', text: 'hi', atMs: 3 },
    ]);
  });

  it('are still known as repeats once they are no longer shown', () => {
    let c = EMPTY_CONVERSATION;
    for (let i = 0; i <= CHAT_KEEPS; i += 1) c = withReceived(c, `m${i}`, 'x', i);
    expect(c.entries.some((e) => e.id === 'm0')).toBe(false);
    expect(withReceived(c, 'm0', 'x', 9)).toBe(c);
  });

  it('do not fill the memory', () => {
    let c = EMPTY_CONVERSATION;
    for (let i = 0; i < 2_500; i += 1) c = withReceived(c, `m${i}`, 'x', i);
    expect(c.entries.length).toBe(CHAT_KEEPS);
    expect(c.receivedIds.length).toBe(2_000);
    expect(c.receivedIds.at(-1)).toBe('m2499');
  });
});

describe('a long conversation', () => {
  const full = () => {
    let c = EMPTY_CONVERSATION;
    for (let i = 0; i < CHAT_KEEPS; i += 1) c = withReceived(c, `m${i}`, 'x', i);
    return c;
  };

  it('drops the oldest and says so', () => {
    const c = full();
    expect(c.droppedOlder).toBe(false);
    const more = withReceived(c, 'new', 'x', 1);
    expect(more.droppedOlder).toBe(true);
    expect(more.entries.length).toBe(CHAT_KEEPS);
    expect(more.entries[0].id).toBe('m1');
    expect(more.entries.at(-1)?.id).toBe('new');
  });

  it('never drops a message that is still to be sent', () => {
    let c = withSending(typed('a', 'b'), 'a');
    for (let i = 0; i < CHAT_KEEPS + 10; i += 1) c = withReceived(c, `m${i}`, 'x', i);
    expect(c.entries.slice(0, 3).map((e) => e.id)).toEqual(['a', 'b', 'm12']);
    expect(c.entries.length).toBe(CHAT_KEEPS);
  });
});

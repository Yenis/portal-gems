import { describe, expect, it } from 'vitest';
import {
  CHAT_MAX_CHARS,
  CHAT_POLL_MAX_MS,
  CHAT_WARNINGS,
  canChat,
  chatPollPauseMs,
  chatState,
  checkTyped,
  cleanChatText,
  encodeChatMessage,
  newMessageId,
  nextEasing,
  parseChatMessage,
} from '../chat';
import { CHAT_WAIT_MS } from '../chatcodes';
import en from '../i18n/en.json';
import { MAX_TEXT_BYTES, utf8Encode, type PairedDevice } from '../pairing';

const ID = '0123456789abcdef';
const device: PairedDevice = { id: 'a', name: 'A', secret: 'x', addedAt: 1 };

describe('whether this device can chat', () => {
  it('only when it was switched on', () => {
    expect(chatState(true, { choice: 'portalgems' })).toBe('on');
    expect(chatState(false, { choice: 'portalgems' })).toBe('off');
  });

  it('never on the public server, switched on or not', () => {
    for (const enabled of [true, false]) {
      expect(chatState(enabled, { choice: 'public' })).toBe('public-server');
      // The one that is easy to miss: a custom server left blank.
      expect(chatState(enabled, { choice: 'custom' })).toBe('public-server');
    }
  });

  it('has words for every warning, and shows every one it has', () => {
    expect(Object.keys(en.settings.chat.warnings)).toEqual([...CHAT_WARNINGS]);
  });
});

describe('which pairings can chat', () => {
  it('the ones with a role and a ceiling', () => {
    expect(canChat({ ...device, role: 'first', peerMaxText: 1000 })).toBe(true);
    expect(canChat({ ...device, role: 'first' })).toBe(false);
    expect(canChat({ ...device, peerMaxText: 1000 })).toBe(false);
    expect(canChat(device)).toBe(false);
  });
});

describe('the chat message', () => {
  it('is written as designed', () => {
    expect(encodeChatMessage({ id: ID, rotates: true, text: 'hi' })).toBe(`PGCHAT1:${ID}:r:hi`);
    expect(encodeChatMessage({ id: ID, rotates: false, text: 'hi' })).toBe(`PGCHAT1:${ID}:n:hi`);
  });

  it.each(['hi', 'two\nlines', 'a:b:r:c', 'ćšž 日本 👩‍👩‍👧', ' kept as it is ', '{"json":1}'])(
    'comes back as it went: %j',
    (text) => {
      const message = { id: newMessageId(), rotates: true, text };
      expect(parseChatMessage(encodeChatMessage(message))).toEqual(message);
    }
  );

  it.each([
    ['a text sent from outside a chat', 'hello'],
    ['another version', `PGCHAT2:${ID}:n:hi`],
    ['an invitation', 'PGPAIR1:abc'],
    ['a short identity', 'PGCHAT1:0123:n:hi'],
    ['an identity in capitals', `PGCHAT1:${ID.toUpperCase()}:n:hi`],
    ['no mark', `PGCHAT1:${ID}:hi`],
    ['an unknown mark', `PGCHAT1:${ID}:x:hi`],
    ['the marker further in', ` PGCHAT1:${ID}:n:hi`],
    ['nothing in it', `PGCHAT1:${ID}:n:`],
    ['only blanks', `PGCHAT1:${ID}:n: \n `],
    ['only characters that are taken out', `PGCHAT1:${ID}:n:\u0000\u202e`],
    ['nothing at all', ''],
  ])('refuses %s', (_, raw) => {
    expect(parseChatMessage(raw)).toBeNull();
  });

  it('refuses one over the ceiling, counted in bytes', () => {
    const head = `PGCHAT1:${ID}:n:`;
    const room = MAX_TEXT_BYTES - head.length;
    expect(parseChatMessage(head + 'a'.repeat(room))).not.toBeNull();
    expect(parseChatMessage(head + 'a'.repeat(room + 1))).toBeNull();
    expect(parseChatMessage(head + 'ć'.repeat(room / 2 + 1))).toBeNull();
    expect(parseChatMessage(head + 'a'.repeat(10_000_000))).toBeNull();
  });

  it('has an identity of its own each time', () => {
    const ids = new Set(Array.from({ length: 100 }, newMessageId));
    expect(ids.size).toBe(100);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('what a message may contain', () => {
  it.each([
    ['line breaks of every kind', 'a\r\nb\rc\nd\u2028e\u2029f\u0085g', 'a\nb\nc\nd\ne\nf\ng'],
    ['a tab as a space', 'a\tb', 'a b'],
    ['no control characters', 'a\u0000\u0007\u001b[31mb\u007f\u009bc', 'a[31mbc'],
    ['nothing that turns the direction around', 'a\u202e\u202dgpj.\u2066\u2069exe', 'agpj.exe'],
    ['the plain direction marks', '\u200fשלום\u200e!', '\u200fשלום\u200e!'],
    ['joined emoji and accents whole', '👩‍👩‍👧 e\u0301', '👩‍👩‍👧 e\u0301'],
    ['no half characters', 'a\ud83db', 'a\ufffdb'],
  ])('%s', (_, raw, clean) => {
    expect(cleanChatText(raw)).toBe(clean);
    expect(cleanChatText(clean)).toBe(clean);
  });

  it('is cleaned on arrival too', () => {
    expect(parseChatMessage(`PGCHAT1:${ID}:n:a\u202eb\r\nc`)?.text).toBe('ab\nc');
  });
});

describe('a typed message', () => {
  const pc = { peerMaxText: 2000 };
  const symbian = { peerMaxText: 1000 };

  it('is sent without the blanks around it', () => {
    expect(checkTyped('  hi\nthere \n', pc)).toEqual({ ok: true, text: 'hi\nthere' });
  });

  it('needs something in it', () => {
    for (const raw of ['', ' \n\t', '\u0000']) {
      expect(checkTyped(raw, pc)).toEqual({ ok: false, reason: 'empty' });
    }
  });

  it('may have 400 characters of any script on a phone or a computer', () => {
    for (const ch of ['a', 'ć', '日', '😀']) {
      expect(checkTyped(ch.repeat(CHAT_MAX_CHARS), pc).ok).toBe(true);
      expect(checkTyped(ch.repeat(CHAT_MAX_CHARS + 1), pc)).toEqual({ ok: false, reason: 'characters' });
    }
  });

  it('has to fit the other device, with everything around the text', () => {
    // 27 bytes go to the marker, the identity and the mark.
    expect(checkTyped('日'.repeat(324), symbian).ok).toBe(true); // 999 bytes
    expect(checkTyped('日'.repeat(325), symbian)).toEqual({ ok: false, reason: 'bytes' });
    const text = '日'.repeat(324);
    expect(utf8Encode(encodeChatMessage({ id: newMessageId(), rotates: true, text })).length).toBe(999);
  });
});

describe('when a chat asks the server', () => {
  const NOW = 1_800_000_000_000;

  it('every 10 seconds for a minute after a message, otherwise every 30', () => {
    expect(chatPollPauseMs(1, undefined, NOW)).toBe(30_000);
    expect(chatPollPauseMs(1, NOW, NOW)).toBe(10_000);
    expect(chatPollPauseMs(1, NOW - 59_999, NOW)).toBe(10_000);
    expect(chatPollPauseMs(1, NOW - 60_000, NOW)).toBe(30_000);
  });

  it('is not kept busy by a clock that was set back', () => {
    expect(chatPollPauseMs(1, NOW + 3_600_000, NOW)).toBe(30_000);
  });

  it('eases off from a slow server or one that does not answer, up to a minute', () => {
    const pauses = (last: number | undefined) => {
      let easing = 1;
      return [3_001, null, 9_000, 9_000, null].map((reply) => {
        easing = nextEasing(easing, reply);
        return chatPollPauseMs(easing, last, NOW) / 1000;
      });
    };
    expect(pauses(NOW)).toEqual([20, 40, 60, 60, 60]);
    expect(pauses(undefined)).toEqual([60, 60, 60, 60, 60]);
  });

  it('always looks at least once while a message waits', () => {
    expect(CHAT_POLL_MAX_MS * 2).toBeLessThanOrEqual(CHAT_WAIT_MS);
  });

  it('goes back to normal with the first quick answer', () => {
    expect(nextEasing(6, 3_000)).toBe(1);
    expect(nextEasing(1, 20)).toBe(1);
  });
});

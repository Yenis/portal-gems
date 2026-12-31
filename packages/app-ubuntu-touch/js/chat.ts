// The chats of this app: the engine's calls as the runner in packages/core
// (chats.ts) wants them, with the store and the turns of the paired transfers.

import {
  afterTimeout,
  Chats,
  KeptChat,
  type ChatDevice,
  type ChatEngine,
  type ChatEntry,
} from '@portalgems/core';
import { devices, rotatedAt, turns } from '../../app-mobile/src/pairing';
import { currentServer } from '../../app-mobile/src/server';
import { needHost } from './standins.js';
import type { Say } from './texts';
import { openNameplatePoll, pairedConnectReceive, pairedConnectSend } from './wormhole';

const engine: ChatEngine = {
  openPoll: async (signal) => openNameplatePoll(await currentServer(), { signal }),

  async send(code, hello, signal) {
    const connection = await pairedConnectSend(code, await currentServer(), hello, { signal });
    return {
      handshake: connection.handshake(),
      close: connection.close,
      drop: connection.drop,
      sendText: (text, sending) => connection.sendText(text, { signal: sending }),
    };
  },

  async receive(code, hello, signal) {
    const connection = await pairedConnectReceive(code, await currentServer(), hello, { signal });
    return {
      handshake: connection.handshake(),
      close: connection.close,
      drop: connection.drop,
      async readText(reading) {
        const arrived = await connection.readText({ signal: reading });
        return {
          text: arrived.text(),
          acknowledge: (telling) => arrived.acknowledge({ signal: telling }),
          refuse: arrived.refuse,
        };
      },
    };
  },
};

/** Every conversation since the app started. */
export const chats = new Chats({ store: devices, turns, rotatedAt, engine });

/**
 * The chat of a page: open while that is shown. `goesOn` says whether it may
 * stay open while the app is away, which is the user's "Keep running" switch;
 * the phone is kept from sleeping then, or no message would come.
 */
export function keptChat(device: ChatDevice, goesOn: () => boolean): KeptChat {
  return new KeptChat({
    chats,
    deviceId: device.id,
    open: () => chats.open(device),
    keeper: {
      async start() {
        if (!goesOn()) throw new Error('the app is frozen when it is left');
        needHost().keepAwake(true);
      },
      // There are no notifications: the message is there on coming back.
      arrived: async () => undefined,
      stop: async () => needHost().keepAwake(false),
    },
    after: afterTimeout,
  });
}

/** A message as the page shows it, all of it plain values for a ListModel. */
export interface ChatRow {
  key: string;
  mine: boolean;
  said: string;
  atMs: number;
  /** How it is with one of ours; '' for one of theirs. */
  under: string;
  failed: boolean;
  action: '' | 'retry' | 'cancel';
}

const FAILURES = {
  unanswered: 'unanswered',
  cancelled: 'cancelled',
  'out-of-step': 'outOfStep',
  error: 'error',
};

export function chatRow(say: Say, entry: ChatEntry, name: string): ChatRow {
  const { id: key, text: said, atMs } = entry;
  const row: ChatRow = { key, mine: false, said, atMs, under: '', failed: false, action: '' };
  if (entry.from === 'them') return row;
  const mine = { ...row, mine: true };
  if (entry.status === 'failed') {
    const failure = entry.failure ?? 'error';
    return {
      ...mine,
      under: say(`chat.failed.${FAILURES[failure]}`, { name }),
      failed: failure !== 'cancelled',
      action: 'retry',
    };
  }
  if (entry.status === 'sent') return { ...mine, under: say('chat.sent') };
  const under = entry.status === 'queued' ? say('chat.queued') : say('chat.waiting', { name });
  return { ...mine, under, action: 'cancel' };
}

// The chats of this app: the engine's calls as the runner in packages/core
// (chats.ts) wants them, with the store and the turns of the paired transfers.

import { Chats, type ChatEngine } from '@portalgems/core';
import { devices, rotatedAt, turns } from '../../app-mobile/src/pairing';
import { currentServer } from '../../app-mobile/src/server';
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

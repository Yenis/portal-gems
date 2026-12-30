// Mobile chat glue: the engine's calls as the runner in @portalgems/core
// (chats.ts) wants them. It uses the store and the turns of the paired
// transfers (pairing.ts).

import i18next from 'i18next';
import { Chats, KeptChat, type ChatDevice, type ChatEngine } from '@portalgems/core';
import {
  openNameplatePoll,
  pairedConnectReceive,
  pairedConnectSend,
  type PairedReceiveConnectionLike,
  type PairedSendConnectionLike,
} from 'wormhole-rn';
import {
  afterEvenHidden,
  chatMessageArrived,
  onChatClosed,
  startChatService,
  stopChatService,
} from './native';
import { loadNotificationsEnabled } from './notify';
import { devices, rotatedAt, turns } from './pairing';
import { currentServer } from './server';

/**
 * End a connection without a word: the engine closes it once nothing holds it
 * any more. Every object of the bindings has this; their types leave it out.
 */
function drop(connection: PairedSendConnectionLike | PairedReceiveConnectionLike): void {
  (connection as unknown as { uniffiDestroy(): void }).uniffiDestroy();
}

/** `connected`, leaving nothing behind if that was aborted meanwhile. */
async function unlessAborted<T extends PairedSendConnectionLike | PairedReceiveConnectionLike>(
  signal: AbortSignal,
  connected: Promise<T>
) {
  const connection = await connected;
  if (signal.aborted) {
    drop(connection);
    throw new Error('cancelled');
  }
  return {
    connection,
    met: {
      handshake: connection.handshake(),
      close: () => connection.close(),
      drop: () => drop(connection),
    },
  };
}

// An aborted call of the bindings is dropped by the engine, which gives a
// claimed slot back and closes the connection.
const engine: ChatEngine = {
  async openPoll(signal) {
    const poll = await openNameplatePoll(await currentServer(), { signal });
    if (signal.aborted) {
      poll.close();
      throw new Error('cancelled');
    }
    return { list: () => poll.list(), close: () => poll.close() };
  },

  async send(code, hello, signal) {
    const { connection, met } = await unlessAborted(
      signal,
      pairedConnectSend(code, await currentServer(), hello, { signal })
    );
    return { ...met, sendText: (text, sending) => connection.sendText(text, { signal: sending }) };
  },

  async receive(code, hello, signal) {
    const { connection, met } = await unlessAborted(
      signal,
      pairedConnectReceive(code, await currentServer(), hello, { signal })
    );
    return {
      ...met,
      async readText(reading) {
        const arrived = await connection.readText({ signal: reading });
        return {
          text: arrived.text(),
          acknowledge: (telling) => arrived.acknowledge({ signal: telling }),
          refuse: () => arrived.refuse(),
        };
      },
    };
  },
};

/** Every conversation since the app started. */
export const chats = new Chats({
  store: devices,
  turns,
  rotatedAt,
  engine,
  after: afterEvenHidden,
});

// Swiping the app away closes it, and that forgets everything. Android spares
// the process of an app that holds a foreground service.
onChatClosed((appClosed) => {
  if (appClosed) chats.forgetAll();
});

/** The chat of a screen: open while that is shown, and on in the background. */
export function keptChat(device: ChatDevice): KeptChat {
  return new KeptChat({
    chats,
    deviceId: device.id,
    open: () => chats.open(device),
    keeper: {
      start: () => startChatService(i18next.t('chat.background.open'), i18next.t('chat.background.close')),
      arrived: async () => {
        if (await loadNotificationsEnabled()) {
          await chatMessageArrived(i18next.t('chat.background.arrived'));
        }
      },
      stop: stopChatService,
    },
    after: afterEvenHidden,
  });
}

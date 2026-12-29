// Desktop chat glue: the engine's calls over IPC, as the runner in
// @portalgems/core (chats.ts) wants them. It uses the store and the turns of
// the paired transfers (pairing.ts).

import {
  Chats,
  type ChatDevice,
  type ChatEngine,
  type OpenChat,
  type PairedHandshakeInfo,
} from '@portalgems/core';
import { newId } from './ids';
import { devices, rotatedAt, turns } from './pairing';
import { currentServer } from './server';

const pg = () => window.portalgems;

const cancel = (id: number) => void pg().cancel(id).catch(() => undefined);

/**
 * `call`, which runs under `id`, cancelled when `signal` is. The addon takes
 * up a call a moment after it was made, and a cancel that comes sooner finds
 * nothing to cancel: so it is repeated until the call has ended.
 */
async function cancellable<T>(
  id: number,
  signal: AbortSignal,
  call: () => Promise<T>
): Promise<T> {
  let again: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    cancel(id);
    again = setInterval(() => cancel(id), 250);
  };
  if (signal.aborted) {
    // Also drops a connection still held under the id.
    cancel(id);
    throw new Error('cancelled');
  }
  signal.addEventListener('abort', stop);
  try {
    return await call();
  } finally {
    clearInterval(again);
    signal.removeEventListener('abort', stop);
  }
}

/** Connect under a new id, leaving nothing behind if that was cancelled. */
async function connect(
  signal: AbortSignal,
  call: (id: number) => Promise<PairedHandshakeInfo>
) {
  const id = newId();
  const handshake = await cancellable(id, signal, () => call(id));
  const drop = () => cancel(id);
  if (signal.aborted) {
    drop();
    throw new Error('cancelled');
  }
  return { id, met: { handshake, close: () => pg().pairedClose(id), drop } };
}

const engine: ChatEngine = {
  async openPoll(signal) {
    const id = newId();
    const close = () => void pg().pollClose(id).catch(() => undefined);
    signal.addEventListener('abort', close);
    try {
      await pg().pollOpen(id, currentServer());
    } finally {
      signal.removeEventListener('abort', close);
    }
    return { list: () => pg().pollList(id), close };
  },

  async send(code, hello, signal) {
    const { id, met } = await connect(signal, (id) =>
      pg().pairedConnectSend(id, code, currentServer(), hello)
    );
    return {
      ...met,
      sendText: (text, s) => cancellable(id, s, () => pg().pairedSendText(id, text)),
    };
  },

  async receive(code, hello, signal) {
    const { id, met } = await connect(signal, (id) =>
      pg().pairedConnectReceive(id, code, currentServer(), hello)
    );
    return {
      ...met,
      async readText(s) {
        const text = await cancellable(id, s, () => pg().pairedReadText(id));
        return {
          text,
          acknowledge: (s) => cancellable(id, s, () => pg().pairedAcknowledge(id)),
          refuse: () => pg().pairedRefuse(id),
        };
      },
    };
  },
};

/** Every conversation of this window. */
export const chats = new Chats({ store: devices, turns, rotatedAt, engine });

/**
 * The chat with `device` is on screen. It goes on while the window is behind
 * others or minimised, where Chromium would otherwise slow its timers down
 * to one a minute.
 */
export function openChat(device: ChatDevice): OpenChat {
  void pg().keepRunning(true);
  const chat = chats.open(device);
  return {
    ...chat,
    leave() {
      chat.leave();
      void pg().keepRunning(false);
    },
  };
}

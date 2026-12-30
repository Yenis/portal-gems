// A chat on a phone while the app is not on screen: another app is in front,
// or the screen is off (docs/MESSAGING-DESIGN-REVISION-3.md, section 7). The
// phone lets it go on only while a notification says so, and it does not go
// on for ever: it wakes the phone every half minute to ask for messages.

import { type After, type Chats, type OpenChat } from './chats';

/**
 * How long a chat goes on in the background after its last message. Then it
 * is left, and opened again when the user comes back.
 */
export const CHAT_BACKGROUND_MS = 60 * 60_000;

/** What the phone has to do for it. */
export interface ChatKeeper {
  /** Let the app go on, and say so. Rejects if the phone does not allow it. */
  start(): Promise<void>;
  /** Say that a message has come. */
  arrived(): Promise<void>;
  /** The app need not go on. `unread`: keep saying that a message has come. */
  stop(unread: boolean): Promise<void>;
}

/** The chat of a screen, for as long as that screen is there. */
export class KeptChat {
  private chat: OpenChat | null = null;
  private background: { unread: boolean; end: () => void } | null = null;

  constructor(
    private readonly options: {
      chats: Chats;
      deviceId: string;
      open: () => OpenChat;
      keeper: ChatKeeper;
      after: After;
    }
  ) {}

  /** The chat, unless it is left just now. */
  get current(): OpenChat | null {
    return this.chat;
  }

  /** The app is on screen: open the chat, unless it still is. */
  shown(): void {
    this.endBackground(false);
    this.chat ??= this.options.open();
  }

  /** The app is not on screen any more. */
  hidden(): void {
    if (!this.chat || this.background) return;
    const { chats, deviceId, keeper, after } = this.options;
    const now = () => chats.view(deviceId).conversation.entries;
    const newest = () => [...now()].reverse().find((e) => e.from === 'them')?.id;

    let callOff = after(CHAT_BACKGROUND_MS, () => this.leave(true));
    let entries = now();
    let last = newest();
    const unsubscribe = chats.subscribe(() => {
      if (now() === entries) return;
      entries = now();
      callOff();
      callOff = after(CHAT_BACKGROUND_MS, () => this.leave(true));
      const latest = newest();
      if (latest !== undefined && latest !== last) {
        background.unread = true;
        keeper.arrived().catch(() => undefined);
      }
      last = latest;
    });
    const background = {
      unread: false,
      end: () => {
        callOff();
        unsubscribe();
      },
    };
    this.background = background;
    // Without the phone's leave it would be stopped somewhere in the middle.
    keeper.start().catch(() => {
      if (this.background === background) this.leave(true);
    });
  }

  /**
   * Leave the chat: the screen is gone, or the user closed it from the
   * notification. `shown` opens it again.
   */
  end(): void {
    this.leave(false);
  }

  private leave(sayUnread: boolean): void {
    // First, or what leaving changes would count as news.
    this.endBackground(sayUnread);
    this.chat?.leave();
    this.chat = null;
  }

  private endBackground(sayUnread: boolean): void {
    const { background } = this;
    if (!background) return;
    this.background = null;
    background.end();
    this.options.keeper.stop(sayUnread && background.unread).catch(() => undefined);
  }
}

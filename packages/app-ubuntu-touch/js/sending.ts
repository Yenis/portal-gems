// A send with a code, from what was chosen to its end. The page shows `now`;
// everything that has to be undone is undone here, whatever the page does.

import {
  bundleName,
  bundleText,
  countBundle,
  friendlyError,
  isServerUnreachableError,
  itemsText,
  planSend,
} from '@portalgems/core';
import { currentServer } from '../../app-mobile/src/server';
import type { Picked } from './selection';
import { AbortController } from './standins.js';
import { sizeText, type Say } from './texts';
import { prepareFiles, prepareFolder, sendFile, sendPrepared, sendText, type Prepared } from './wormhole';

export type SendPhase =
  | 'starting'
  | 'preparing'
  | 'waiting'
  | 'transferring'
  | 'done'
  | 'error'
  | 'cancelled';

export interface SendState {
  phase: SendPhase;
  /** What is sent, and once it is known how much that is. */
  summary: string;
  /** "Sending ..." or "... sent.", in its phase. */
  title: string;
  code: string;
  /** Null until the two are connected. */
  direct: boolean | null;
  percent: number;
  /** Null until packing has said how far it is. */
  packed: number | null;
  skippedLinks: number;
  error: string;
  serverError: boolean;
}

/** A message, or what was picked. */
export type Sent = { text: string } | { items: Picked[] };

const percent = (done: number, total: number) => (total > 0 ? Math.floor((done / total) * 100) : 100);

export class Sending {
  now: SendState;
  private abort = new AbortController();
  private changed: ((state: SendState) => void) | null;

  constructor(
    private readonly what: Sent,
    private readonly say: Say,
    changed: (state: SendState) => void
  ) {
    this.changed = changed;
    this.now = this.fresh();
  }

  private fresh(): SendState {
    return {
      phase: 'starting',
      summary: this.summary(null),
      title: '',
      code: '',
      direct: null,
      percent: 0,
      packed: null,
      skippedLinks: 0,
      error: '',
      serverError: false,
    };
  }

  private summary(prepared: Prepared | null): string {
    const { what, say } = this;
    if ('text' in what) return say('text.title');
    const [first] = what.items;
    const plan = planSend(what.items.map((i) => ({ isFolder: i.folder })));
    if (plan === 'file') return `${first.name} \u00b7 ${sizeText(first.size)}`;
    if (plan === 'folder') {
      if (!prepared) return first.name;
      const { numFiles: count, numBytes } = prepared;
      return say('folder.summary', { name: first.name, count, size: sizeText(numBytes) });
    }
    const counts = this.counts();
    if (!prepared) return itemsText(say, counts);
    return bundleText(say, 'summary', counts, { size: sizeText(prepared.numBytes) });
  }

  private counts() {
    const items = 'items' in this.what ? this.what.items : [];
    return countBundle(items.map((i) => ({ isFolder: i.folder })));
  }

  private title(over: boolean): string {
    const { what, say } = this;
    if ('text' in what) return say(over ? 'send.successText' : 'send.sendingText');
    if (what.items.length > 1) return bundleText(say, over ? 'sent' : 'sending', this.counts());
    const [{ name, folder }] = what.items;
    if (folder) return over ? say('send.successFolder') : say('send.sendingFolder', { name });
    return over ? say('send.success') : say('send.sending', { name });
  }

  private set(changes: Partial<SendState>): void {
    this.now = { ...this.now, ...changes };
    this.changed?.(this.now);
  }

  /** From the start, also after it failed: with a new code then. */
  start(): void {
    const abort = new AbortController();
    this.abort = abort;
    this.set(this.fresh());
    this.send(abort.signal).then(
      () => this.set({ phase: 'done', title: this.title(true) }),
      (e) => {
        if (abort.signal.aborted) this.set({ phase: 'cancelled' });
        else {
          this.set({
            phase: 'error',
            error: friendlyError(this.say as never, e),
            serverError: isServerUnreachableError(e),
          });
        }
      }
    );
  }

  private async send(signal: AbortSignal): Promise<void> {
    const { what } = this;
    const options = { signal };
    const listener = {
      onCode: (code: string) => this.set({ phase: 'waiting', code }),
      onTransit: (info: string) =>
        this.set({
          phase: 'transferring',
          title: this.title(false),
          direct: info.startsWith('Direct'),
        }),
      onProgress: (done: number, total: number) => this.set({ percent: percent(done, total) }),
      onPacking: (done: number, total: number) => this.set({ packed: percent(done, total) }),
    };
    const server = await currentServer();
    if ('text' in what) return sendText(what.text, undefined, server, listener, options);
    const [first] = what.items;
    if (what.items.length === 1 && !first.folder) {
      return sendFile(first.path, undefined, server, listener, options);
    }
    this.set({ phase: 'preparing' });
    const prepared =
      what.items.length === 1
        ? await prepareFolder(first.path, listener, options)
        : await prepareFiles(
            what.items.map((i) => i.path),
            bundleName(this.say, this.counts()),
            listener,
            options
          );
    try {
      this.set({ summary: this.summary(prepared), skippedLinks: prepared.skippedLinks });
      await sendPrepared(prepared, undefined, server, listener, options);
    } finally {
      prepared.drop();
    }
  }

  cancel(): void {
    this.abort.abort();
  }

  /** The page is gone. */
  leave(): void {
    this.changed = null;
    this.cancel();
  }
}

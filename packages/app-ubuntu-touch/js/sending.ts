// A send with a code or to a paired device, from what was chosen to its end. The page shows `now`;
// everything that has to be undone is undone here, whatever the page does.

import {
  bundleName,
  bundleText,
  countBundle,
  currentBucket,
  deriveCode,
  deviceLabel,
  friendlyError,
  isServerUnreachableError,
  itemsText,
  nextSendAttempt,
  PAIRED_SEND_TIMEOUT_MS,
  parseSendAttempts,
  planSend,
  SEND_ATTEMPTS_KEY,
  shouldSuggestPairingAgain,
  withSendFinished,
  withSendStarted,
  type PairedDevice,
  type SendAttempts,
} from '@portalgems/core';
import { notePairedMiss, sendPaired } from '../../app-mobile/src/pairing';
import { currentServer } from '../../app-mobile/src/server';
import type { Picked } from './selection';
import { FreezeWatch } from './frozen';
import { changeSetting, setting, storeSettings } from './settings';
import { AbortController } from './standins.js';
import { sizeText, type Say } from './texts';
import {
  prepareFiles,
  prepareFolder,
  sendFile,
  sendPrepared,
  sendText,
  type PairedSendConnectionLike,
  type Prepared,
} from './wormhole';

export type SendPhase =
  | 'starting'
  | 'preparing'
  | 'waiting'
  | 'transferring'
  | 'done'
  | 'error'
  /** The paired device did not come. */
  | 'missed'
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
  /** Missed again and again: the two may no longer know each other. */
  pairAgain: boolean;
}

/** A message, or what was picked. */
export type Sent = { text: string } | { items: Picked[] };

type Deliver = (
  connection: PairedSendConnectionLike,
  options: { signal: AbortSignal }
) => Promise<void>;

/** Nobody came for what was sent to a paired device. */
class Missed extends Error {}

const percent = (done: number, total: number) => (total > 0 ? Math.floor((done / total) * 100) : 100);

export class Sending {
  now: SendState;
  private abort = new AbortController();
  private changed: ((state: SendState) => void) | null;

  constructor(
    private readonly what: Sent,
    private readonly device: PairedDevice | null,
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
      pairAgain: false,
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
        if (e instanceof Missed) this.missed();
        else if (abort.signal.aborted) this.set({ phase: 'cancelled' });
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

  private missed(): void {
    const device = this.device!;
    this.set({ phase: 'missed', error: this.say('paired.notOpen', { name: deviceLabel(device) }) });
    notePairedMiss(device.id).then(
      (now) => this.set({ pairAgain: shouldSuggestPairingAgain(now) }),
      () => undefined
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
    const { device } = this;
    if ('text' in what) {
      if (device) return this.toDevice(device, signal, (c, o) => c.sendText(what.text, o));
      return sendText(what.text, undefined, server, listener, options);
    }
    const [first] = what.items;
    if (what.items.length === 1 && !first.folder) {
      if (device) return this.toDevice(device, signal, (c, o) => c.sendFile(first.path, listener, o));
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
      if (device) await this.toDevice(device, signal, (c, o) => c.sendPrepared(prepared, listener, o));
      else await sendPrepared(prepared, undefined, server, listener, options);
    } finally {
      prepared.drop();
    }
  }

  /** To the paired device; again if the app was frozen before it came. */
  private async toDevice(device: PairedDevice, signal: AbortSignal, deliver: Deliver): Promise<void> {
    while ((await this.tryDevice(device, signal, deliver)) === 'frozen');
  }

  /**
   * On a code both work out, for as long as the other side is given to come.
   * The wait begins once everything is packed.
   */
  private async tryDevice(
    { id }: PairedDevice,
    signal: AbortSignal,
    deliver: Deliver
  ): Promise<'sent' | 'frozen'> {
    const wait = new AbortController();
    const end = () => wait.abort();
    signal.addEventListener('abort', end);
    if (signal.aborted) end();
    let watch: FreezeWatch | null = null;
    let timer: number | undefined;
    let missed = false;
    let attempts: SendAttempts = {};
    try {
      await sendPaired(id, wait.signal, {
        // A send that does not finish leaves its code taken on the server for
        // a while. So which one it is gets stored first, and the next send
        // takes the one after it, also when the app was ended.
        chooseCode: async (now) => {
          attempts = parseSendAttempts(setting(SEND_ATTEMPTS_KEY));
          const attempt = nextSendAttempt(attempts, now.id);
          attempts = withSendStarted(attempts, now.id, attempt);
          changeSetting(SEND_ATTEMPTS_KEY, JSON.stringify(attempts));
          storeSettings();
          return deriveCode(now.secret, currentBucket(), attempt);
        },
        onWaiting: () => {
          this.set({ phase: 'waiting' });
          watch = new FreezeWatch(end);
          timer = setTimeout(() => {
            missed = !watch!.check();
            end();
          }, PAIRED_SEND_TIMEOUT_MS);
        },
        onMet: () => {
          clearTimeout(timer);
          watch!.check();
          watch!.stop();
        },
        deliver: async (connection) => {
          // Whoever that was came while the app was frozen.
          if (watch!.happened) {
            await connection.close();
            throw new Error('frozen');
          }
          await deliver(connection, { signal: wait.signal });
        },
      });
      changeSetting(SEND_ATTEMPTS_KEY, JSON.stringify(withSendFinished(attempts, id)));
      return 'sent';
    } catch (e) {
      if (signal.aborted) throw e;
      if (missed) throw new Missed();
      if (watch && (watch as FreezeWatch).happened) return 'frozen';
      throw e;
    } finally {
      clearTimeout(timer);
      if (watch) (watch as FreezeWatch).stop();
      signal.removeEventListener('abort', end);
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

// A receive with a code or from a paired device, to the file in its folder. The
// page shows `now`; what has to be undone is undone here.

import {
  bundleText,
  deviceLabel,
  friendlyError,
  isServerUnreachableError,
  landEntries,
  numberedFileName,
  PAIRING_TIMED_OUT,
  savedBundleText,
  shouldSuggestPairingAgain,
  type PairedDevice,
} from '@portalgems/core';
import { notePairedMiss, receivePaired, type PairedOffer } from '../../app-mobile/src/pairing';
import { currentServer } from '../../app-mobile/src/server';
import { FreezeWatch } from './frozen';
import { setting } from './settings';
import { AbortController } from './standins.js';
import { sizeText, type Say } from './texts';
import { requestReceive, type FolderOffer, type IncomingFileLike } from './wormhole';

export type ReceivePhase =
  | 'connecting'
  | 'confirm'
  | 'conflict'
  | 'message'
  | 'transferring'
  | 'done'
  | 'declined'
  | 'error'
  | 'cancelled';

export interface ReceiveState {
  phase: ReceivePhase;
  /** What is said of the phase: the question, what is going on, the end. */
  title: string;
  /** What is offered, or where it was saved. */
  detail: string;
  /** Under a question; or that the chosen folder was not there. */
  note: string;
  message: string;
  direct: boolean | null;
  percent: number;
  /** Not all of a selection could be saved. */
  partly: boolean;
  error: string;
  serverError: boolean;
  /** The code may still be good: the two never met. */
  again: boolean;
  /** Missed again and again: the two may no longer know each other. */
  pairAgain: boolean;
}

interface StagedItem {
  name: string;
  path: string;
  isFolder: boolean;
}

/** The app's `Files` object (src/files.h), as far as it is used here. */
export interface FilesObject {
  readonly downloads: string;
  stage(folder: string): string;
  unstage(staged: string): void;
  staged(staged: string): StagedItem[];
  existing(folder: string, name: string): { size?: number };
  place(
    from: string,
    folder: string,
    name: string,
    overwrite: boolean
  ): { path?: string; taken?: boolean; error?: string };
}

/** The setting for where received files go, a path; '' for Downloads. */
export const DOWNLOAD_FOLDER = 'pg-download-dir';

const nameOf = (path: string) => path.split('/').filter((part) => part !== '').pop() || path;

/** Into `folder`, beside one of the same name. Returns the name it got. */
function placeBeside(files: FilesObject, from: string, folder: string, name: string, isFolder: boolean): string {
  for (let n = 0; ; n++) {
    // A dot in a folder's name begins no extension.
    const as = isFolder && n > 0 ? `${name} (${n})` : numberedFileName(name, n);
    const put = files.place(from, folder, as, false);
    if (put.path) return as;
    if (!put.taken) throw new Error(put.error);
  }
}

export class Receiving {
  now: ReceiveState = {
    phase: 'connecting',
    title: '',
    detail: '',
    note: '',
    message: '',
    direct: null,
    percent: 0,
    partly: false,
    error: '',
    serverError: false,
    again: false,
    pairAgain: false,
  };
  private readonly fresh = this.now;
  private abort = new AbortController();
  private changed: ((state: ReceiveState) => void) | null;
  /** Offered, and neither accepted nor declined. */
  private offered: IncomingFileLike | null = null;
  /**
   * Of a paired device: the exchange, from when it was found until it is
   * finished or given up. It keeps others with that device waiting.
   */
  private exchange: PairedOffer | null = null;
  private folder: FolderOffer | undefined;
  private name = '';

  constructor(
    private readonly from: { code: string } | { device: PairedDevice },
    private readonly files: FilesObject,
    private readonly say: Say,
    changed: (state: ReceiveState) => void
  ) {
    this.changed = changed;
  }

  private set(changes: Partial<ReceiveState>): void {
    this.now = { ...this.now, ...changes };
    this.changed?.(this.now);
  }

  private failed(signal: AbortSignal, e: unknown, met: boolean): void {
    if (signal.aborted) {
      this.set({ phase: 'cancelled' });
      return;
    }
    this.set({
      phase: 'error',
      error: friendlyError(this.say as never, e),
      serverError: isServerUnreachableError(e),
      again: !met,
    });
  }

  start(): void {
    const abort = new AbortController();
    this.abort = abort;
    this.set(this.fresh);
    this.find(abort.signal).then(
      (incoming) => this.gotOffer(incoming),
      (e) => {
        if ('device' in this.from && e instanceof Error && e.message === PAIRING_TIMED_OUT) {
          this.missed(this.from.device);
        } else this.failed(abort.signal, e, false);
      }
    );
  }

  private async find(signal: AbortSignal): Promise<IncomingFileLike> {
    const { from } = this;
    if ('code' in from) return requestReceive(from.code, await currentServer(), { signal });
    for (;;) {
      const watch = new FreezeWatch();
      try {
        this.exchange = await receivePaired(from.device.id, signal);
        return this.exchange.incoming;
      } catch (e) {
        // Its time ran out while the app was frozen, and not while it looked.
        const again = watch.check() && !signal.aborted;
        if (!again || (e as Error).message !== PAIRING_TIMED_OUT) throw e;
      } finally {
        watch.stop();
      }
    }
  }

  private missed(device: PairedDevice): void {
    if (this.abort.signal.aborted) {
      this.set({ phase: 'cancelled' });
      return;
    }
    this.set({
      phase: 'error',
      error: this.say('paired.nothingFound', { name: deviceLabel(device) }),
      again: true,
    });
    notePairedMiss(device.id).then(
      (now) => this.set({ pairAgain: shouldSuggestPairingAgain(now) }),
      () => undefined
    );
  }

  /** It is all here: both sides go on to the next secret. */
  private finishExchange(): void {
    const exchange = this.exchange;
    this.exchange = null;
    if (exchange) exchange.finish().catch(() => undefined);
  }

  private endExchange(): void {
    const exchange = this.exchange;
    this.exchange = null;
    if (exchange) exchange.end();
  }

  private reject(incoming: IncomingFileLike): void {
    incoming.reject().catch(() => undefined);
    this.endExchange();
  }

  private gotOffer(incoming: IncomingFileLike): void {
    const { say } = this;
    const message = incoming.text();
    if (message !== undefined) {
      this.finishExchange();
      this.set({ phase: 'message', message });
      return;
    }
    if (!this.changed || this.abort.signal.aborted) {
      // The page was left, or it was cancelled, in this very moment.
      this.reject(incoming);
      this.set({ phase: 'cancelled' });
      return;
    }
    this.offered = incoming;
    const folder = incoming.folderOffer();
    this.folder = folder;
    this.name = folder ? folder.dirName : incoming.fileName();
    if (folder && folder.loose) {
      this.set({
        phase: 'confirm',
        title: say('files.incoming'),
        detail: bundleText(say, 'summary', folder.loose, { size: sizeText(folder.numBytes) }),
        note: say('files.acceptQuestion'),
      });
    } else if (folder) {
      const { dirName: name, numFiles: count, numBytes } = folder;
      this.set({
        phase: 'confirm',
        title: say('receive.incomingFolder'),
        detail: say('folder.summary', { name, count, size: sizeText(numBytes) }),
        note: say('receive.acceptQuestionFolder'),
      });
    } else {
      this.set({
        phase: 'confirm',
        title: say('receive.incoming'),
        detail: `${this.name} \u00b7 ${sizeText(incoming.fileSize())}`,
        note: say('receive.acceptQuestion'),
      });
    }
  }

  /** Asks first if there is one of that name already. */
  accept(): void {
    const { say, folder, name } = this;
    const { size } = this.files.existing(setting(DOWNLOAD_FOLDER) || this.files.downloads, name);
    // The names in a selection are only known once it has arrived.
    if (size === undefined || (folder && folder.loose)) {
      this.take(false);
      return;
    }
    this.set({
      phase: 'conflict',
      title: say(folder ? 'receive.existsTitleFolder' : 'receive.existsTitle'),
      detail: say(folder ? 'receive.existsBodyFolder' : 'receive.existsBody', {
        name,
        size: sizeText(size),
      }),
      note: '',
    });
  }

  /** Receives it. `overwrite`, or beside the one that is there. */
  take(overwrite: boolean): void {
    const incoming = this.offered;
    if (!incoming) return;
    this.offered = null;
    const { files, say } = this;

    const chosen = setting(DOWNLOAD_FOLDER);
    let folder = chosen || files.downloads;
    let staged = files.stage(folder);
    const fallback = staged === '' && chosen !== '';
    if (fallback) {
      folder = files.downloads;
      staged = files.stage(folder);
    }
    if (staged === '') {
      // Told at once, and not after the sender has waited for nothing.
      this.reject(incoming);
      this.set({ phase: 'error', error: say('touch.cannotSave'), again: false });
      return;
    }

    const abort = new AbortController();
    this.abort = abort;
    const loose = this.folder && this.folder.loose;
    this.set({
      phase: 'transferring',
      title: loose
        ? bundleText(say, 'receiving', loose)
        : say(this.folder ? 'receive.receivingFolder' : 'receive.receiving'),
      note: '',
    });
    const listener = {
      onTransit: (info: string) => this.set({ direct: info.startsWith('Direct') }),
      onProgress: (done: number, total: number) =>
        this.set({ percent: total > 0 ? Math.floor((done / total) * 100) : 100 }),
    };
    incoming
      .accept(staged, listener, { signal: abort.signal })
      .then((path) => this.save(path, folder, chosen !== '' && !fallback, overwrite))
      .then(
        (end) => {
          this.finishExchange();
          this.set({
            ...end,
            phase: 'done',
            note: fallback ? say(loose ? 'files.folderFallback' : 'receive.folderFallback') : '',
          });
        },
        (e) => {
          this.endExchange();
          this.failed(abort.signal, e, true);
        }
      )
      .then(() => files.unstage(staged));
  }

  /** It has arrived whole, at `path`. Out of there, and into its folder. */
  private async save(
    path: string,
    folder: string,
    named: boolean,
    overwrite: boolean
  ): Promise<Partial<ReceiveState>> {
    const { files, say, name } = this;
    if (this.folder && this.folder.loose) {
      const { saved, expected } = await landEntries(files.staged(path), async (item) => {
        placeBeside(files, item.path, folder, item.name, item.isFolder);
      });
      return {
        title: '',
        detail: savedBundleText(say, { saved, expected, folder: named ? nameOf(folder) : null }),
        partly: saved.files + saved.folders < expected,
      };
    }
    let as = name;
    if (overwrite) {
      const put = files.place(path, folder, name, true);
      if (!put.path) throw new Error(put.error);
    } else as = placeBeside(files, path, folder, name, !!this.folder);
    return {
      title: say(this.folder ? 'receive.successFolder' : 'receive.success'),
      detail: named
        ? say('receive.savedAsIn', { name: as, folder: nameOf(folder) })
        : say('receive.savedAs', { name: as }),
    };
  }

  decline(): void {
    const incoming = this.offered;
    if (!incoming) return;
    this.offered = null;
    this.reject(incoming);
    this.set({ phase: 'declined' });
  }

  cancel(): void {
    this.abort.abort();
  }

  /** The page is gone. An offer nobody answered is declined. */
  leave(): void {
    this.changed = null;
    this.decline();
    this.cancel();
  }
}

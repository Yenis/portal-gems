import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Selection } from './selection';

export interface PgEvent {
  id: number;
  event: 'code' | 'transit' | 'progress' | 'packing';
  code?: string;
  info?: string;
  done?: number;
  total?: number;
}

/// Which servers a transfer should use; empty/missing fields fall back to the
/// public magic-wormhole defaults.
export interface ServerConfig {
  rendezvousUrl?: string;
  transitUrl?: string;
}

/// What a device says about rotation in a paired connection.
export interface RotationHello {
  wants: boolean;
  base: string;
}

/// What a paired connection's handshake told this side.
export interface PairedHandshake {
  peer?: RotationHello | null;
  rotationValue: string;
}

/// An offer, as `requestReceive` and `pairedRequest` give it.
export interface Offer {
  fileName: string;
  fileSize: number;
  folder?: {
    dirName: string;
    numFiles: number;
    numBytes: number;
    loose?: { files: number; folders: number } | null;
  } | null;
  text?: string | null;
}

contextBridge.exposeInMainWorld('portalgems', {
  locale: (): Promise<string> => ipcRenderer.invoke('pg:locale'),
  // One file, or several from one folder: a single file comes back as a
  // file, several as a bundle that is sent in one transfer.
  pickFiles: (defaultDir?: string | null): Promise<Selection | null> =>
    ipcRenderer.invoke('pg:pickFiles', defaultDir),
  pickFolder: (
    defaultDir?: string | null
  ): Promise<{
    path: string;
    name: string;
    fileCount: number;
    totalBytes: number;
  } | null> => ipcRenderer.invoke('pg:pickFolder', defaultDir),
  // What was dropped onto the window - one file, one folder, or several of
  // either - in the shape the pickers return. The paths have to be read
  // here: a renderer no longer sees File.path, and webUtils only exists on
  // this side of the bridge.
  dropped: (files: File[]): Promise<Selection | null> =>
    ipcRenderer.invoke(
      'pg:statDropped',
      files.map((file) => webUtils.getPathForFile(file))
    ),
  send: (
    id: number,
    path: string,
    code?: string,
    server?: ServerConfig
  ): Promise<void> => ipcRenderer.invoke('pg:send', id, path, code, server),
  // A folder or a bundle: pack it ("packing" events), then send what was
  // packed under the same id.
  prepareFolder: (
    id: number,
    path: string
  ): Promise<{ numFiles: number; numBytes: number; skippedLinks: number }> =>
    ipcRenderer.invoke('pg:prepareFolder', id, path),
  prepareFiles: (
    id: number,
    paths: string[],
    bundleName: string
  ): Promise<{ numFiles: number; numBytes: number; skippedLinks: number }> =>
    ipcRenderer.invoke('pg:prepareFiles', id, paths, bundleName),
  sendPrepared: (id: number, code?: string, server?: ServerConfig): Promise<void> =>
    ipcRenderer.invoke('pg:sendPrepared', id, code, server),
  sendText: (
    id: number,
    text: string,
    code?: string,
    server?: ServerConfig
  ): Promise<void> => ipcRenderer.invoke('pg:sendText', id, text, code, server),
  requestReceive: (id: number, code: string, server?: ServerConfig): Promise<Offer> =>
    ipcRenderer.invoke('pg:requestReceive', id, code, server),
  // Paired connections, opened in two steps under one id: connect stops
  // after the handshake, so the app can store between it and the payload,
  // then one of the calls after it finishes the transfer - or `pairedClose`
  // ends it, telling the other side.
  pairedConnectSend: (
    id: number,
    code: string,
    server: ServerConfig | undefined,
    hello: RotationHello
  ): Promise<PairedHandshake> =>
    ipcRenderer.invoke('pg:pairedConnectSend', id, code, server, hello),
  pairedConnectReceive: (
    id: number,
    code: string,
    server: ServerConfig | undefined,
    hello: RotationHello
  ): Promise<PairedHandshake> =>
    ipcRenderer.invoke('pg:pairedConnectReceive', id, code, server, hello),
  pairedSendFile: (id: number, path: string): Promise<void> =>
    ipcRenderer.invoke('pg:pairedSendFile', id, path),
  // The archive prepareFolder / prepareFiles packed under the same id.
  pairedSendPrepared: (id: number): Promise<void> =>
    ipcRenderer.invoke('pg:pairedSendPrepared', id),
  pairedSendText: (id: number, text: string): Promise<void> =>
    ipcRenderer.invoke('pg:pairedSendText', id, text),
  // The offer, parked for accept / acceptDownload / reject like a
  // requestReceive's; a text arrives complete.
  pairedRequest: (id: number): Promise<Offer> => ipcRenderer.invoke('pg:pairedRequest', id),
  pairedClose: (id: number): Promise<void> => ipcRenderer.invoke('pg:pairedClose', id),
  // A chat message, read without telling the sender: that waits until one of
  // the two calls after it.
  pairedReadText: (id: number): Promise<string> => ipcRenderer.invoke('pg:pairedReadText', id),
  pairedAcknowledge: (id: number): Promise<void> =>
    ipcRenderer.invoke('pg:pairedAcknowledge', id),
  pairedRefuse: (id: number): Promise<void> => ipcRenderer.invoke('pg:pairedRefuse', id),
  // The poll of an open chat: one connection, asked as often as wanted.
  pollOpen: (id: number, server?: ServerConfig): Promise<void> =>
    ipcRenderer.invoke('pg:pollOpen', id, server),
  pollList: (id: number): Promise<string[]> => ipcRenderer.invoke('pg:pollList', id),
  pollClose: (id: number): Promise<void> => ipcRenderer.invoke('pg:pollClose', id),
  // Full speed behind other windows and minimised, for an open chat.
  keepRunning: (on: boolean): Promise<void> => ipcRenderer.invoke('pg:keepRunning', on),
  // The question before the window closes, or null to close without one; and
  // the answer was yes, a moment before it does.
  askBeforeClosing: (
    words: { title: string; body: string; close: string; cancel: string } | null
  ): Promise<void> => ipcRenderer.invoke('pg:askBeforeClosing', words),
  onClosing: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('pg:closing', listener);
    return () => {
      ipcRenderer.removeListener('pg:closing', listener);
    };
  },
  listNameplates: (server?: ServerConfig): Promise<string[]> =>
    ipcRenderer.invoke('pg:listNameplates', server),
  accept: (id: number, destDir: string): Promise<string> =>
    ipcRenderer.invoke('pg:accept', id, destDir),
  // Resolves to where the file actually landed: `dir` is the real destination
  // (not necessarily the requested one) and `fallback` is true when the
  // chosen folder was unusable and Downloads was used instead.
  acceptDownload: (
    id: number,
    dir: string | null,
    overwrite: boolean
  ): Promise<{
    name: string;
    dir: string;
    fallback: boolean;
    // Set for a loose bundle, which has no single name: what reached the
    // download folder, out of how many top-level items it held.
    bundle?: { files: number; folders: number; expected: number };
  }> => ipcRenderer.invoke('pg:acceptDownload', id, dir, overwrite),
  pickDirectory: (): Promise<string | null> => ipcRenderer.invoke('pg:pickDirectory'),
  downloadDirValid: (dir: string | null): Promise<boolean> =>
    ipcRenderer.invoke('pg:downloadDirValid', dir),
  statTarget: (
    dir: string | null,
    fileName: string
  ): Promise<{ exists: boolean; size: number; isFolder: boolean }> =>
    ipcRenderer.invoke('pg:statTarget', dir, fileName),
  reject: (id: number): Promise<void> => ipcRenderer.invoke('pg:reject', id),
  cancel: (id: number): Promise<void> => ipcRenderer.invoke('pg:cancel', id),
  deviceName: (): Promise<string> => ipcRenderer.invoke('pg:deviceName'),
  version: (): Promise<string> => ipcRenderer.invoke('pg:version'),
  tempDir: (): Promise<string> => ipcRenderer.invoke('pg:tempDir'),
  pairsGet: (): Promise<string> => ipcRenderer.invoke('pg:pairs:get'),
  pairsSet: (json: string): Promise<void> => ipcRenderer.invoke('pg:pairs:set', json),
  writeTemp: (name: string, content: string): Promise<string> =>
    ipcRenderer.invoke('pg:writeTemp', name, content),
  readText: (path: string): Promise<string> => ipcRenderer.invoke('pg:readText', path),
  deleteFile: (path: string): Promise<void> => ipcRenderer.invoke('pg:deleteFile', path),
  notify: (title: string, body: string): Promise<void> =>
    ipcRenderer.invoke('pg:notify', title, body),
  onEvent: (cb: (ev: PgEvent) => void) => {
    ipcRenderer.on('pg:event', (_e, ev: PgEvent) => cb(ev));
  },
});

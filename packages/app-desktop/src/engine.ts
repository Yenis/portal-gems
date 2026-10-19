// Desktop engine wrapper: loads the napi-rs addon (native/wormhole-node) and
// presents a typed API over its id-registry model. The addon crosses the FFI
// with strings/numbers only, keeping it compatible with Electron's V8 memory
// cage (see docs/phase0-desktop-notes.md).

import { app } from 'electron';
import { createRequire } from 'node:module';
import * as path from 'node:path';

export interface NativeTransferEvent {
  /// "packing" reports bytes packed of the total while a folder or a
  /// selection is prepared; "progress" is the transfer itself.
  event: 'code' | 'transit' | 'progress' | 'packing';
  code?: string;
  info?: string;
  done?: number;
  total?: number;
}

export interface FolderOffer {
  dirName: string;
  numFiles: number;
  numBytes: number;
  /// Set when the sender offered a selection of loose items rather than one
  /// folder: the files and folders it puts at the top level of the download
  /// folder. `dirName` is then not a name to show.
  loose?: { files: number; folders: number } | null;
}

/// For folder (directory) offers `folder` is set and fileName/fileSize
/// describe the underlying zip transfer; the UI presents the folder fields.
export interface FileOffer {
  fileName: string;
  fileSize: number;
  folder?: FolderOffer | null;
  /// Set when the sender offered text. It has already been acknowledged, so
  /// there is nothing to accept or reject and fileName/fileSize mean nothing.
  text?: string | null;
}

/// What a prepared archive will be offered as, and the symbolic links
/// packing left out.
export interface PreparedArchive {
  numFiles: number;
  numBytes: number;
  skippedLinks: number;
}

/// Which servers a transfer should use; empty/missing fields fall back to the
/// public magic-wormhole defaults. Mirrors `wormhole_core::ServerConfig`.
export interface ServerConfig {
  rendezvousUrl?: string;
  transitUrl?: string;
}

interface NativeAddon {
  sendFile(
    id: number,
    path: string,
    code: string | null,
    server: ServerConfig,
    cb: (ev: NativeTransferEvent) => void
  ): Promise<void>;
  sendText(
    id: number,
    text: string,
    code: string | null,
    server: ServerConfig,
    cb: (ev: NativeTransferEvent) => void
  ): Promise<void>;
  sendFolder(
    id: number,
    path: string,
    code: string | null,
    server: ServerConfig,
    cb: (ev: NativeTransferEvent) => void
  ): Promise<void>;
  /// Several files and folders as one loose bundle; `bundleName` is the
  /// folder name a client without the marker will save it under.
  sendFiles(
    id: number,
    paths: string[],
    bundleName: string,
    code: string | null,
    server: ServerConfig,
    cb: (ev: NativeTransferEvent) => void
  ): Promise<void>;
  /// Pack a folder, or several files and folders as one loose bundle, and
  /// hold the archive under `id` until `sendPrepared`. Nothing is offered
  /// and no code claimed before that, so the code can be chosen once the
  /// packing - which for a large folder takes minutes - is over.
  prepareFolder(
    id: number,
    path: string,
    cb: (ev: NativeTransferEvent) => void
  ): Promise<PreparedArchive>;
  prepareFiles(
    id: number,
    paths: string[],
    bundleName: string,
    cb: (ev: NativeTransferEvent) => void
  ): Promise<PreparedArchive>;
  sendPrepared(
    id: number,
    code: string | null,
    server: ServerConfig,
    cb: (ev: NativeTransferEvent) => void
  ): Promise<void>;
  requestReceive(
    id: number,
    code: string,
    server: ServerConfig
  ): Promise<FileOffer>;
  acceptReceive(
    id: number,
    destDir: string,
    cb: (ev: NativeTransferEvent) => void
  ): Promise<string>;
  rejectReceive(id: number): Promise<void>;
  cancelTransfer(id: number): void;
  createTestFile(dir: string, sizeKb: number): string;
}

// Prefer a platform-suffixed addon (multi-platform packaging), fall back to
// the plain name produced by dev builds.
const requireNative = createRequire(__filename);

function loadAddon(): NativeAddon {
  // A development override, honoured from a source checkout only: in a
  // packaged build it would let anything that can set this app's
  // environment have it load native code of its choosing.
  if (!app.isPackaged && process.env.PG_ADDON_PATH) {
    return requireNative(process.env.PG_ADDON_PATH);
  }
  const platformSpecific = path.join(
    __dirname,
    `wormhole_node-${process.platform}-${process.arch}.node`
  );
  try {
    return requireNative(platformSpecific);
  } catch {
    return requireNative(path.join(__dirname, 'wormhole_node.node'));
  }
}

const native: NativeAddon = loadAddon();

export const engine = native;

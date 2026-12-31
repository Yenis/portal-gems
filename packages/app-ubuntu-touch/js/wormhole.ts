// The engine (native/wormhole-ut) as promises: `src/engine.h` starts a call
// and reports its events, this puts the two together.
//
// The names and shapes are those of `wormhole-rn`, the Android app's bindings,
// so that its packages/app-mobile/src/pairing.ts runs here as it is
// (build.mjs). One thing more is needed than there: nothing here is closed by
// being forgotten. What a call leaves open ends with the call that uses it up,
// or with `drop`. Aborting a signal ends the call that was given it while it
// runs, and not what it has left open.

import type { PairedHandshakeInfo, RotationHello, ServerConfig } from '@portalgems/core';

interface EngineEvent {
  event: 'code' | 'transit' | 'progress' | 'packing' | 'done' | 'failed';
  code?: string;
  info?: string;
  done?: number;
  total?: number;
  result?: unknown;
  message?: string;
}

/** The app's `Engine` object, as QML hands it over. */
export interface EngineObject {
  newId(): number;
  call(id: number, method: string, args: object): void;
  cancel(id: number): void;
  event: { connect(run: (id: number, event: EngineEvent) => void): void };
}

export interface TransferListener {
  /** The code the server gave, for a send that brought none. */
  onCode?(code: string): void;
  /** Connected, and how: "Direct ..." or through a relay. */
  onTransit?(info: string): void;
  onProgress?(done: number, total: number): void;
  onPacking?(done: number, total: number): void;
}

interface Options {
  signal?: AbortSignal;
}

interface Running {
  resolve(result: unknown): void;
  reject(error: Error): void;
  listener: TransferListener;
}

let engine: EngineObject | null = null;
const running = new Map<number, Running>();

function needEngine(): EngineObject {
  if (!engine) throw new Error('the engine was used before connectEngine()');
  return engine;
}

/** The app's `Engine` object, before anything else here is called. */
export function connectEngine(object: EngineObject): void {
  engine = object;
  engine.event.connect((id, event) => {
    const call = running.get(id);
    if (!call) return;
    const { listener } = call;
    if (event.event === 'code') listener.onCode?.(event.code!);
    else if (event.event === 'transit') listener.onTransit?.(event.info!);
    else if (event.event === 'progress') listener.onProgress?.(event.done!, event.total!);
    else if (event.event === 'packing') listener.onPacking?.(event.done!, event.total!);
    else {
      running.delete(id);
      if (event.event === 'done') call.resolve(event.result);
      else call.reject(new Error(event.message));
    }
  });
}

const cancelled = () => new Error('the transfer was cancelled');

/**
 * A number of the engine's: one call at a time runs under it, and what a call
 * leaves open is kept there for the next.
 */
class Line {
  readonly id = needEngine().newId();

  async call<T>(
    method: string,
    args: object = {},
    { signal }: Options = {},
    listener: TransferListener = {}
  ): Promise<T> {
    const drop = () => this.drop();
    if (signal?.aborted) {
      drop();
      throw cancelled();
    }
    signal?.addEventListener('abort', drop);
    try {
      return await new Promise<T>((resolve, reject) => {
        running.set(this.id, { resolve: resolve as (result: unknown) => void, reject, listener });
        needEngine().call(this.id, method, args);
      });
    } finally {
      signal?.removeEventListener('abort', drop);
    }
  }

  /** End the call, or close what the last one left open. */
  drop(): void {
    needEngine().cancel(this.id);
  }
}

/** A call that leaves something open, on a line of its own. */
async function open<T>(method: string, args: object, options: Options = {}, listener?: TransferListener) {
  const line = new Line();
  const result = await line.call<T>(method, args, options, listener);
  // It was done when the abort came, and closed by that.
  if (options.signal?.aborted) throw cancelled();
  return { line, result };
}

// ---------------------------------------------------------------------------
// Sending

export function sendFile(
  path: string,
  code: string | undefined,
  server: ServerConfig,
  listener: TransferListener,
  options?: Options
): Promise<void> {
  return new Line().call('sendFile', { path, code, server }, options, listener);
}

export function sendText(
  text: string,
  code: string | undefined,
  server: ServerConfig,
  listener: TransferListener,
  options?: Options
): Promise<void> {
  return new Line().call('sendText', { text, code, server }, options, listener);
}

/** A folder or a selection, packed. Send it once, or `drop` it. */
export interface Prepared {
  readonly id: number;
  numFiles: number;
  numBytes: number;
  /** Symbolic links that were left out. */
  skippedLinks: number;
  drop(): void;
}

type Packed = Pick<Prepared, 'numFiles' | 'numBytes' | 'skippedLinks'>;

async function prepare(method: string, args: object, listener: TransferListener, options?: Options) {
  const { line, result } = await open<Packed>(method, args, options, listener);
  return { ...result, id: line.id, drop: () => line.drop() };
}

export function prepareFolder(
  path: string,
  listener: TransferListener,
  options?: Options
): Promise<Prepared> {
  return prepare('prepareFolder', { path }, listener, options);
}

/** Several files and folders; `bundleName` is the folder other clients save. */
export function prepareFiles(
  paths: string[],
  bundleName: string,
  listener: TransferListener,
  options?: Options
): Promise<Prepared> {
  return prepare('prepareFiles', { paths, bundleName }, listener, options);
}

export function sendPrepared(
  prepared: Prepared,
  code: string | undefined,
  server: ServerConfig,
  listener: TransferListener,
  options?: Options
): Promise<void> {
  return new Line().call('sendPrepared', { prepared: prepared.id, code, server }, options, listener);
}

// ---------------------------------------------------------------------------
// Receiving

export interface FolderOffer {
  dirName: string;
  numFiles: number;
  numBytes: number;
  /** A selection: what is at its top goes straight into the download folder. */
  loose: { files: number; folders: number } | null;
}

/** An offer. Unless it is a text: accept it, reject it, or `drop` it. */
export interface IncomingFileLike {
  /** The message, if that is what was sent; it is complete. */
  text(): string | undefined;
  fileName(): string;
  fileSize(): number;
  folderOffer(): FolderOffer | undefined;
  /** Returns the path it was saved under. */
  accept(destDir: string, listener: TransferListener, options?: Options): Promise<string>;
  reject(): Promise<void>;
  drop(): void;
}

interface Offer {
  fileName: string;
  fileSize: number;
  text: string | null;
  folder: FolderOffer | null;
}

const incoming = (line: Line, offer: Offer): IncomingFileLike => ({
  text: () => offer.text ?? undefined,
  fileName: () => offer.fileName,
  fileSize: () => offer.fileSize,
  folderOffer: () => offer.folder ?? undefined,
  accept: (destDir, listener, options) => line.call('acceptReceive', { destDir }, options, listener),
  reject: () => line.call('rejectReceive'),
  drop: () => line.drop(),
});

export async function requestReceive(
  code: string,
  server: ServerConfig,
  options?: Options
): Promise<IncomingFileLike> {
  const { line, result } = await open<Offer>('requestReceive', { code, server }, options);
  return incoming(line, result);
}

// ---------------------------------------------------------------------------
// Paired connections (native/wormhole-core/src/paired.rs)

/** Between the handshake and the payload: one `send*`, `close` or `drop`. */
export interface PairedSendConnectionLike {
  handshake(): PairedHandshakeInfo;
  sendFile(path: string, listener: TransferListener, options?: Options): Promise<void>;
  sendPrepared(prepared: Prepared, listener: TransferListener, options?: Options): Promise<void>;
  sendText(text: string, options?: Options): Promise<void>;
  /** End it, telling the other device. */
  close(): Promise<void>;
  /** End it without a word. */
  drop(): void;
}

/** A chat message that waits to be answered: `acknowledge` or `refuse`. */
export interface IncomingTextLike {
  text(): string;
  acknowledge(options?: Options): Promise<void>;
  refuse(): Promise<void>;
}

/** Between the handshake and the offer: `request`, `readText`, `close` or `drop`. */
export interface PairedReceiveConnectionLike {
  handshake(): PairedHandshakeInfo;
  request(options?: Options): Promise<IncomingFileLike>;
  readText(options?: Options): Promise<IncomingTextLike>;
  close(): Promise<void>;
  drop(): void;
}

const ends = (line: Line) => ({
  close: (): Promise<void> => line.call('pairedClose'),
  drop: () => line.drop(),
});

export async function pairedConnectSend(
  code: string,
  server: ServerConfig,
  hello: RotationHello,
  options?: Options
): Promise<PairedSendConnectionLike> {
  const args = { code, server, hello };
  const { line, result } = await open<PairedHandshakeInfo>('pairedConnectSend', args, options);
  return {
    handshake: () => result,
    sendFile: (path, listener, o) => line.call('pairedSendFile', { path }, o, listener),
    sendPrepared: ({ id }, listener, o) =>
      line.call('pairedSendPrepared', { prepared: id }, o, listener),
    sendText: (text, o) => line.call('pairedSendText', { text }, o),
    ...ends(line),
  };
}

export async function pairedConnectReceive(
  code: string,
  server: ServerConfig,
  hello: RotationHello,
  options?: Options
): Promise<PairedReceiveConnectionLike> {
  const args = { code, server, hello };
  const { line, result } = await open<PairedHandshakeInfo>('pairedConnectReceive', args, options);
  return {
    handshake: () => result,
    request: async (o) => incoming(line, await line.call('pairedRequest', {}, o)),
    async readText(o) {
      const text = await line.call<string>('pairedReadText', {}, o);
      return {
        text: () => text,
        acknowledge: (telling) => line.call('pairedAcknowledge', {}, telling),
        refuse: () => line.call('pairedRefuse'),
      };
    },
    ...ends(line),
  };
}

// ---------------------------------------------------------------------------
// The slots claimed on the server

export function listNameplates(server: ServerConfig, options?: Options): Promise<string[]> {
  return new Line().call('listNameplates', { server }, options);
}

/** One connection that is asked again and again. Once `list` failed it is over. */
export interface NameplatePollLike {
  list(): Promise<string[]>;
  /** At any time; ends a `list` that is still waiting. */
  close(): void;
}

export async function openNameplatePoll(
  server: ServerConfig,
  options?: Options
): Promise<NameplatePollLike> {
  const { line } = await open<null>('pollOpen', { server }, options);
  return { list: () => line.call('pollList'), close: () => line.drop() };
}

/** What nobody has closed yet: for tests, which expect nothing at their end. */
export function whatIsOpen(): Promise<{ running: number; kept: string[] }> {
  return new Line().call('whatIsOpen');
}

// PortalGems desktop: Electron main process. Owns the Rust engine (via the
// napi addon) and exposes a narrow IPC surface to the sandboxed renderer.
// Transfer ids are allocated by the renderer; events stream back on 'pg:event'.

import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Notification,
  safeStorage,
} from 'electron';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { baseFingerprint, candidateCodes, currentBucket, deriveCode } from '@portalgems/core';
import {
  engine,
  type NativeTransferEvent,
  type RotationHello,
  type ServerConfig,
} from './engine';
import { dedupPath, landBundle, moveEntry, type BundleLanding } from './landing';
import { describeSelection, walkStats } from './selection';

let win: BrowserWindow | null = null;

// ---- Profile isolation ----

// The packaged app keeps the default userData dir; unpackaged runs must not
// share it. They used to: `app.getName()` is `portalgems-desktop` in both, so
// a smoke run that persisted a scratchpad `pg-download-dir` into
// ~/.config/portalgems-desktop became the *installed* app's download folder,
// and received files really did land in a temp directory. Dev and smoke runs
// now get their own profiles, so no automated run can reach the real one.
// Packaged users are untouched - no settings or pairings migrate.
// The smoke harness below is driven by PG_SMOKE_* variables, and several of
// its modes act for the user: one receives a transfer and presses Accept.
// That belongs to a source checkout. In a packaged build the variables are
// dropped before anything reads them, so nothing that can set this app's
// environment can make the installed one transfer or accept on its own.
if (app.isPackaged) {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('PG_SMOKE_')) delete process.env[key];
  }
}

if (!app.isPackaged) {
  const smoke = Object.keys(process.env).some((k) => k.startsWith('PG_SMOKE_'));
  // Stable across runs (not per-run): the harness pairs in one run and uses
  // the pairing in the next, and verifies settings that persist.
  const dir = smoke
    ? process.env.PG_SMOKE_PROFILE ?? path.join(os.tmpdir(), 'portalgems-smoke')
    : path.join(app.getPath('appData'), 'portalgems-desktop-dev');
  fs.mkdirSync(dir, { recursive: true });
  app.setPath('userData', dir);
}

// ---- Paired-device storage: encrypted with the OS keychain when available ----

const pairsPath = () => path.join(app.getPath('userData'), 'paired-devices.bin');

// Only a list that is not there yet reads as empty. Anything else - a file
// the keychain will not decrypt (it may be locked, or not up yet), a read
// error - is thrown, so the renderer's store (devicestore.ts in core) does
// not write a new list over pairings it could not see.
function readPairs(): string {
  // A file written before it was made owner-only (see writePairs) is
  // closed up the first time it is read, not the next time it changes.
  try {
    fs.chmodSync(pairsPath(), 0o600);
  } catch {
    // Not there yet, or a platform without these bits.
  }
  let raw: Buffer;
  try {
    raw = fs.readFileSync(pairsPath());
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return '[]';
    throw e;
  }
  if (safeStorage.isEncryptionAvailable()) {
    return safeStorage.decryptString(raw);
  }
  return raw.toString('utf8');
}

// The file is readable by its owner only. Encryption is the first defence,
// but it is not always one: with no keyring on Linux there is none at all,
// and Electron's fallback there ("basic_text") reports itself as available
// while using a fixed key. In both cases the pairing secrets are as private
// as this file's permissions, which used to be the default - readable by
// every account on the machine.
//
// A new list is written whole to a file beside it, flushed to disk and then
// renamed over the old one, so a crash or a full disk mid-write leaves the
// old list or the new one, never half of either.
function writePairs(json: string): void {
  const data = safeStorage.isEncryptionAvailable()
    ? safeStorage.encryptString(json)
    : Buffer.from(json, 'utf8');
  const target = pairsPath();
  const temp = `${target}.new`;
  const fd = fs.openSync(temp, 'w', 0o600);
  try {
    // `mode` only applies to a file being created; a leftover temp file may
    // predate it.
    try {
      fs.fchmodSync(fd, 0o600);
    } catch {
      // Windows has no such bits; the profile directory is per-user there.
    }
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temp, target);
  // The rename itself is durable once the directory is flushed. Not every
  // platform lets a directory be opened for that (Windows does not).
  try {
    const dir = fs.openSync(path.dirname(target), 'r');
    try {
      fs.fsyncSync(dir);
    } finally {
      fs.closeSync(dir);
    }
  } catch {
    // Best effort.
  }
}

// ---- The pairing handshake's working directory ----

// The handshake that finishes a pairing with an older peer is a small file,
// written here before it is sent and received here before it is read. It
// used to live in the system temp directory under a fixed name, which on a
// shared machine is a place other accounts can read and can plant a link
// in. This directory is inside the profile and private to the user, and the
// three handlers that touch files on the renderer's say-so - write, read,
// delete - are confined to it, as is `pg:accept`. The renderer is trusted
// code, but none of them has a reason to reach anywhere else.
function handshakeDir(): string {
  const dir = path.join(app.getPath('userData'), 'handshake');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** `p` if it is a file directly inside the handshake directory; throws otherwise. */
function insideHandshakeDir(p: string): string {
  const dir = path.resolve(handshakeDir());
  const target = path.resolve(String(p));
  if (path.dirname(target) !== dir) throw new Error('path outside the handshake directory');
  return target;
}

const forward = (id: number) => (ev: NativeTransferEvent) => {
  win?.webContents.send('pg:event', { id, ...ev });
};

// ---- Download destination helpers ----

// Mirrors the engine's sanitize_file_name: the offered name is already
// sanitized by the engine, but the stat check receives it over IPC, so
// defend here too.
function safeFileName(name: string): string {
  const base = path.basename(name.replace(/\\/g, '/'));
  return base === '' || base === '.' || base === '..' ? 'received.bin' : base;
}

/** True when `dir` lives inside an OS temp directory. A download folder under
 * /tmp is never a legitimate user choice - it only ever comes from automated
 * test/scratchpad runs that persisted a path into the profile - and it would
 * vanish on reboot, so we treat it as unset. */
function isTempDownloadDir(dir: string): boolean {
  const target = path.resolve(dir);
  const bases = [os.tmpdir(), app.getPath('temp'), '/tmp'];
  return bases.some((base) => {
    const b = path.resolve(base);
    return target === b || target.startsWith(b + path.sep);
  });
}

/** Whether a stored download-dir choice is usable (non-blank, not a temp
 * path). The renderer calls this at startup to self-heal a stale setting. */
const isValidDownloadDir = (dir?: string | null): boolean =>
  !!dir && dir.trim() !== '' && !isTempDownloadDir(dir);

/** The folder received files should land in: the user's choice, else Downloads. */
const resolveDownloadDir = (dir?: string | null) =>
  isValidDownloadDir(dir) ? (dir as string) : app.getPath('downloads');

ipcMain.handle('pg:locale', () => app.getLocale());

// The dialog opens in `dir` when it is an existing directory; otherwise it
// falls back to the OS default (a stale/removed path is harmless).
async function pickerDefault(dir?: string | null): Promise<string | undefined> {
  if (!dir || dir.trim() === '') return undefined;
  try {
    return (await fs.promises.stat(dir)).isDirectory() ? dir : undefined;
  } catch {
    return undefined;
  }
}

// Pick what to send: one file, or several from the same folder. One comes
// back as a plain file; several as a bundle, sent in one transfer. The
// dialog is the whole selection - there is no adding to it afterwards.
ipcMain.handle('pg:pickFiles', async (_e, defaultDir?: string | null) => {
  if (!win) return null;
  const result = await dialog.showOpenDialog(win, {
    properties: ['openFile', 'multiSelections'],
    defaultPath: await pickerDefault(defaultDir),
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return describeSelection(result.filePaths);
});

// Pick a folder to send: returns its path plus the file count and total size
// shown to the user before sending.
ipcMain.handle('pg:pickFolder', async (_e, defaultDir?: string | null) => {
  if (!win) return null;
  const result = await dialog.showOpenDialog(win, {
    properties: ['openDirectory'],
    defaultPath: await pickerDefault(defaultDir),
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const folderPath = result.filePaths[0];
  const stats = await walkStats(folderPath);
  return {
    path: folderPath,
    name: path.basename(folderPath),
    fileCount: stats.fileCount,
    totalBytes: stats.totalBytes,
  };
});

// Files and folders dropped onto the window, described the way the pickers
// describe what they return: one file, one folder, or a bundle of several.
// Null for anything that cannot be sent, or that has gone by the time it is
// looked at.
ipcMain.handle('pg:statDropped', (_e, dropped: string[]) =>
  Array.isArray(dropped) ? describeSelection(dropped) : null
);

ipcMain.handle(
  'pg:send',
  (_e, id: number, filePath: string, code?: string, server?: ServerConfig) =>
    engine.sendFile(id, filePath, code ?? null, server ?? {}, forward(id))
);

ipcMain.handle(
  'pg:sendText',
  (_e, id: number, text: string, code?: string, server?: ServerConfig) =>
    engine.sendText(id, text, code ?? null, server ?? {}, forward(id))
);

// A folder or a bundle goes in two steps: pack it, then send what was packed
// under the same id. The renderer shows the packing and only then decides
// which code to send on.
ipcMain.handle('pg:prepareFolder', (_e, id: number, folderPath: string) =>
  engine.prepareFolder(id, folderPath, forward(id))
);

ipcMain.handle(
  'pg:prepareFiles',
  (_e, id: number, paths: string[], bundleName: string) =>
    engine.prepareFiles(id, paths, bundleName, forward(id))
);

ipcMain.handle(
  'pg:sendPrepared',
  (_e, id: number, code?: string, server?: ServerConfig) =>
    engine.sendPrepared(id, code ?? null, server ?? {}, forward(id))
);

// Receives whose offer was a loose bundle. `pg:acceptDownload` unpacks those
// into the download folder itself; it is decided here, from the offer the
// engine parsed, and not by anything the renderer passes back.
const looseReceives = new Set<number>();

ipcMain.handle(
  'pg:requestReceive',
  async (_e, id: number, code: string, server?: ServerConfig) => {
    const offer = await requestReceive(id, code, server);
    if (offer.folder?.loose) looseReceives.add(id);
    return offer;
  }
);

function requestReceive(id: number, code: string, server?: ServerConfig) {
  return traced('requestReceive', code, server, () =>
    engine.requestReceive(id, code, server ?? {})
  );
}

// PG_SMOKE_TRACE=1 logs every attempt to join a code - which server, which
// nameplate, how it ended and how long it took. A paired receive is a
// polling loop over many codes, and without this a stall inside it is
// invisible.
async function traced<T>(
  what: string,
  code: string,
  server: ServerConfig | undefined,
  call: () => Promise<T>
): Promise<T> {
  if (!process.env.PG_SMOKE_TRACE) return call();
  const t0 = Date.now();
  const where = `${server?.rendezvousUrl ?? '(public default)'} ${code.split('-')[0]}`;
  console.log(`TRACE:${what}:start ${where}`);
  try {
    const result = await call();
    console.log(`TRACE:${what}:met ${where} ${Date.now() - t0}ms`);
    return result;
  } catch (e) {
    console.log(`TRACE:${what}:error ${where} ${Date.now() - t0}ms ${String(e).slice(0, 80)}`);
    throw e;
  }
}

// Paired connections: connect stops after the handshake and parks the
// connection under the id; one of the calls after it finishes the transfer.
ipcMain.handle(
  'pg:pairedConnectSend',
  (_e, id: number, code: string, server: ServerConfig | undefined, hello: RotationHello) =>
    traced('pairedConnectSend', code, server, () =>
      engine.pairedConnectSend(id, code, server ?? {}, hello)
    )
);

ipcMain.handle(
  'pg:pairedConnectReceive',
  (_e, id: number, code: string, server: ServerConfig | undefined, hello: RotationHello) =>
    traced('pairedConnectReceive', code, server, () =>
      engine.pairedConnectReceive(id, code, server ?? {}, hello)
    )
);

ipcMain.handle('pg:pairedSendFile', (_e, id: number, filePath: string) =>
  engine.pairedSendFile(id, filePath, forward(id))
);

ipcMain.handle('pg:pairedSendPrepared', (_e, id: number) =>
  engine.pairedSendPrepared(id, forward(id))
);

ipcMain.handle('pg:pairedSendText', (_e, id: number, text: string) =>
  engine.pairedSendText(id, text)
);

// Parks the offer like `pg:requestReceive`, and notes a loose bundle the
// same way, from the offer the engine parsed.
ipcMain.handle('pg:pairedRequest', async (_e, id: number) => {
  const offer = await engine.pairedRequest(id);
  if (offer.folder?.loose) looseReceives.add(id);
  return offer;
});

ipcMain.handle('pg:pairedClose', (_e, id: number) => engine.pairedClose(id));

// A chat message: read, then acknowledged or refused once the renderer has
// looked at it.
ipcMain.handle('pg:pairedReadText', (_e, id: number) => engine.pairedReadText(id));
ipcMain.handle('pg:pairedAcknowledge', (_e, id: number) => engine.pairedAcknowledge(id));
ipcMain.handle('pg:pairedRefuse', (_e, id: number) => engine.pairedRefuse(id));

// The poll of an open chat.
ipcMain.handle('pg:pollOpen', (_e, id: number, server?: ServerConfig) =>
  engine.pollOpen(id, server ?? {})
);
ipcMain.handle('pg:pollList', (_e, id: number) => engine.pollList(id));
ipcMain.handle('pg:pollClose', (_e, id: number) => engine.pollClose(id));

// Chromium slows the timers of a window nobody sees down to one a minute. A
// chat has to go on looking for messages there.
ipcMain.handle('pg:keepRunning', (_e, on: boolean) =>
  win?.webContents.setBackgroundThrottling(!on)
);

// What to ask before the window closes, in the app's language; null while
// closing it loses nothing.
interface ClosingWords {
  title: string;
  body: string;
  close: string;
  cancel: string;
}
let closingWords: ClosingWords | null = null;
ipcMain.handle('pg:askBeforeClosing', (_e, words: ClosingWords | null) => {
  closingWords = words;
});

/** Conversations live in this window and nowhere else, so closing it asks. */
function askBeforeClosing(window: BrowserWindow): void {
  let asking = false;
  window.on('close', (event) => {
    if (!closingWords) return;
    event.preventDefault();
    if (asking) return;
    asking = true;
    const { title, body, close, cancel } = closingWords;
    dialog
      .showMessageBox(window, {
        type: 'question',
        title: 'PortalGems',
        message: title,
        detail: body,
        buttons: [close, cancel],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      })
      .then(({ response }) => {
        asking = false;
        if (response !== 0) return;
        // A message still waiting holds a slot on the server, which is given
        // back in the background: a process that ends at once would leave it.
        window.webContents.send('pg:closing');
        window.hide();
        setTimeout(() => window.destroy(), 1000);
      })
      .catch(() => window.destroy());
  });
}

ipcMain.handle('pg:listNameplates', (_e, server?: ServerConfig) =>
  engine.listNameplates(server ?? {})
);

// Plain accept, with no confirmation: only the pairing handshake uses it,
// so it writes into the handshake directory and nowhere else.
ipcMain.handle('pg:accept', async (_e, id: number, destDir: string) => {
  const dir = handshakeDir();
  if (path.resolve(String(destDir)) !== path.resolve(dir)) {
    throw new Error('path outside the handshake directory');
  }
  return engine.acceptReceive(id, dir, forward(id));
});

// Accept a user-visible download. The transfer lands in a per-transfer
// staging dir first, so the destination - including a file the user agreed
// to overwrite - is only touched after the file has fully arrived. A failed
// or cancelled transfer leaves the existing file untouched.
ipcMain.handle(
  'pg:acceptDownload',
  async (
    _e,
    id: number,
    dir: string | null,
    overwrite: boolean
  ): Promise<{ name: string; dir: string; fallback: boolean; bundle?: BundleLanding }> => {
    const loose = looseReceives.delete(id);
    const staging = path.join(app.getPath('userData'), 'incoming', String(id));
    await fs.promises.mkdir(staging, { recursive: true });
    try {
      const saved = await engine.acceptReceive(id, staging, forward(id));
      const isFolder = (await fs.promises.stat(saved)).isDirectory();
      // The user's chosen folder, unless it is unusable (blank or a temp
      // path) or cannot be (re)created - deleted since it was picked, or on
      // a drive that is no longer mounted. Either way the file lands in
      // Downloads and `fallback` says so, because the success screen must
      // never name a folder the file is not actually in.
      let destDir = resolveDownloadDir(dir);
      let fallback = !!dir && dir.trim() !== '' && destDir !== dir;
      try {
        // Recreate the folder if the user deleted it since choosing it.
        await fs.promises.mkdir(destDir, { recursive: true });
      } catch {
        destDir = app.getPath('downloads');
        fallback = true;
        await fs.promises.mkdir(destDir, { recursive: true });
      }
      if (loose) {
        // A bundle has no name of its own on this side: its contents go
        // into the download folder directly, and `overwrite` does not apply
        // - nothing was asked, so nothing is replaced.
        const bundle = await landBundle(saved, destDir);
        return { name: '', dir: destDir, fallback, bundle };
      }
      const name = path.basename(saved);
      const dest = overwrite
        ? path.join(destDir, name)
        : dedupPath(destDir, name, isFolder);
      if (overwrite) {
        // rename() replaces files but not directories; clear the target
        // explicitly. The transfer already completed, so this is the
        // "only touch the destination after full arrival" moment.
        await fs.promises.rm(dest, { recursive: true, force: true });
      }
      await moveEntry(saved, dest);
      return { name: path.basename(dest), dir: destDir, fallback };
    } finally {
      await fs.promises
        .rm(staging, { recursive: true, force: true })
        .catch(() => undefined);
    }
  }
);

// The renderer calls this at startup with its stored download-dir choice; a
// false result means the setting is stale (blank or a temp path) and should be
// cleared so the app falls back to the OS Downloads folder.
ipcMain.handle('pg:downloadDirValid', (_e, dir: string | null) =>
  isValidDownloadDir(dir)
);

ipcMain.handle('pg:pickDirectory', async () => {
  if (!win) return null;
  const result = await dialog.showOpenDialog(win, {
    properties: ['openDirectory', 'createDirectory'],
  });
  return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
});

// Does the incoming file's (or folder's) name collide in the download
// folder? Checked before accepting so the user can decide between overwrite
// and keep-both. Any occupant of the name counts - a folder offer collides
// with an existing file of that name and vice versa.
ipcMain.handle('pg:statTarget', async (_e, dir: string | null, fileName: string) => {
  const target = path.join(resolveDownloadDir(dir), safeFileName(fileName));
  try {
    const st = await fs.promises.stat(target);
    if (st.isDirectory()) {
      const stats = await walkStats(target);
      return { exists: true, size: stats.totalBytes, isFolder: true };
    }
    return { exists: st.isFile(), size: st.size, isFolder: false };
  } catch {
    return { exists: false, size: 0, isFolder: false };
  }
});

ipcMain.handle('pg:deviceName', () => os.hostname());
ipcMain.handle('pg:version', () => app.getVersion());
ipcMain.handle('pg:tempDir', () => handshakeDir());
ipcMain.handle('pg:pairs:get', () => readPairs());
ipcMain.handle('pg:pairs:set', (_e, json: string) => writePairs(json));
ipcMain.handle('pg:writeTemp', async (_e, name: string, content: string) => {
  const file = path.join(handshakeDir(), safeFileName(String(name)));
  await fs.promises.writeFile(file, content, { encoding: 'utf8', mode: 0o600 });
  return file;
});
ipcMain.handle('pg:readText', async (_e, p: string) =>
  fs.promises.readFile(insideHandshakeDir(p), 'utf8')
);
ipcMain.handle('pg:deleteFile', async (_e, p: string) =>
  fs.promises.unlink(insideHandshakeDir(p)).catch(() => undefined)
);

ipcMain.handle('pg:reject', (_e, id: number) => {
  looseReceives.delete(id);
  return engine.rejectReceive(id);
});

ipcMain.handle('pg:cancel', (_e, id: number) => engine.cancelTransfer(id));

// Windows files a notification under the app's AppUserModelID and shows none
// from a process that has not named one.
if (process.platform === 'win32') app.setAppUserModelId('com.gemstech.portalgems');

// Held until shown notifications close: one that is garbage collected takes
// its click handler with it.
const liveNotifications = new Set<Notification>();

// A transfer finished or failed. Say so only when the window is not the one
// being looked at - a transfer started and left running is the case this is
// for, and the screen itself already says it otherwise. Clicking brings the
// window forward and does nothing else: no action here opens a received file.
ipcMain.handle('pg:notify', (_e, title: string, body: string) => {
  if (process.env.PG_SMOKE_NOTIFY) console.log(`SMOKE:NOTIFY=${title}|${body}`);
  if (!win || win.isDestroyed() || win.isFocused() || !Notification.isSupported()) return;
  const note = new Notification({
    title,
    body,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
  });
  liveNotifications.add(note);
  note.on('click', () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  note.on('close', () => liveNotifications.delete(note));
  note.on('failed', () => liveNotifications.delete(note));
  note.show();
});

app.whenReady().then(async () => {
  win = new BrowserWindow({
    width: 620,
    height: 760,
    minWidth: 480,
    minHeight: 560,
    title: 'PortalGems',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      // Both are Electron's defaults; stated so that neither can change
      // under the app with an upgrade or a careless edit.
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // The window shows one local page and never goes anywhere else. Nothing in
  // the app navigates or opens a window, so anything that tries - a dropped
  // link, text that somehow became markup - is refused here.
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  askBeforeClosing(win);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  await win.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'index.html'));

  // One setting for both sides of a smoke run: PG_SMOKE_RENDEZVOUS (and
  // _TRANSIT) is also what the renderer uses, as a custom server, so the UI
  // flows meet a server the main-process ones do - the dev mailbox
  // (native/wormhole-core/examples/dev_mailbox.rs), say.
  if (process.env.PG_SMOKE_RENDEZVOUS) {
    await smokeExec(
      `localStorage.setItem('pg-server', ${JSON.stringify(
        JSON.stringify({
          choice: 'custom',
          customRendezvousUrl: process.env.PG_SMOKE_RENDEZVOUS,
          customTransitUrl: process.env.PG_SMOKE_TRANSIT ?? '',
        })
      )})`
    );
  }

  // Dev-only smoke harness: drives the real renderer UI end-to-end.
  //   PG_SMOKE_RECEIVE=<code>        receive flow incl. Accept
  //   PG_SMOKE_RECEIVE_CANCEL=<code> receive flow, Cancel while connecting
  const smokeReceive = process.env.PG_SMOKE_RECEIVE;
  const smokeCancel = process.env.PG_SMOKE_RECEIVE_CANCEL;
  if (smokeReceive || smokeCancel) {
    runSmoke(smokeReceive ?? smokeCancel!, Boolean(smokeCancel)).catch((e) => {
      console.log(`SMOKE:ERROR:${e}`);
      app.exit(1);
    });
  }
  if (process.env.PG_SMOKE_PAIR_SHOW) {
    runSmokePairShow().catch((e) => {
      console.log(`SMOKE:ERROR:${e}`);
      app.exit(1);
    });
  }
  // Pair over a code, the camera-free path. Run one instance with
  // PG_SMOKE_PAIR_HOST=1 (prints PAIR-CODE:<code>) and a second, with its own
  // PG_SMOKE_PROFILE, with PG_SMOKE_PAIR_JOIN=<that code>.
  if (process.env.PG_SMOKE_PAIR_HOST) {
    runSmokePairHost().catch((e) => {
      console.log(`SMOKE:ERROR:${e}`);
      app.exit(1);
    });
  }
  if (process.env.PG_SMOKE_PAIR_JOIN) {
    runSmokePairJoin(process.env.PG_SMOKE_PAIR_JOIN).catch((e) => {
      console.log(`SMOKE:ERROR:${e}`);
      app.exit(1);
    });
  }
  // Set what this instance calls itself, as Settings > Device name would,
  // then leave. Run it before a pairing flow to check the name crosses.
  if (process.env.PG_SMOKE_DEVICE_NAME) {
    runSmokeDeviceName(process.env.PG_SMOKE_DEVICE_NAME).catch((e) => {
      console.log(`SMOKE:ERROR:${e}`);
      app.exit(1);
    });
  }
  // Rename the first paired device locally and print what the row then says.
  if (process.env.PG_SMOKE_RENAME !== undefined) {
    runSmokeRename(process.env.PG_SMOKE_RENAME).catch((e) => {
      console.log(`SMOKE:ERROR:${e}`);
      app.exit(1);
    });
  }
  // Print the code each stored pairing derives for the current time bucket.
  // Two paired profiles must print the same one; comparing codes rather than
  // secrets keeps the secret itself out of the log. PAIR-SLOTS gives the
  // fingerprint of each secret the pairing holds (base, candidate, old; "-"
  // for none), so two profiles can be compared after a rotation too.
  if (process.env.PG_SMOKE_DUMP_PAIRCODE) {
    const devices = JSON.parse(readPairs());
    for (const d of Array.isArray(devices) ? devices : []) {
      console.log(`PAIR-DERIVED:${d.name}:${deriveCode(d.secret, currentBucket())}`);
      const fp = (secret?: string) => (secret ? baseFingerprint(secret) : '-');
      console.log(
        `PAIR-SLOTS:${d.name}:${fp(d.secret)},${fp(d.candidate)},${fp(d.old)}:` +
          `role=${d.role ?? '-'}:mt=${d.peerMaxText ?? '-'}`
      );
      // The receiver's full candidate list, in the order it polls them: every
      // bucket it tolerates, and inside each the codes a sender moves through
      // after a send that did not finish.
      candidateCodes(d.secret).forEach((code, i) => {
        console.log(`PAIR-CANDIDATE:${i}:${code}`);
      });
    }
    app.exit(0);
  }
  if (process.env.PG_SMOKE_PAIRED_RECEIVE) {
    runSmokePairedReceive().catch((e) => {
      console.log(`SMOKE:ERROR:${e}`);
      app.exit(1);
    });
  }
  if (process.env.PG_SMOKE_PAIRED_SEND) {
    runSmokePairedSend(process.env.PG_SMOKE_PAIRED_SEND).catch((e) => {
      console.log(`SMOKE:ERROR:${e}`);
      app.exit(1);
    });
  }
  if (process.env.PG_SMOKE_PAIRED_TEXT) {
    runSmokePairedText(process.env.PG_SMOKE_PAIRED_TEXT).catch((e) => {
      console.log(`SMOKE:ERROR:${e}`);
      app.exit(1);
    });
  }
  // One end of a chat with the first paired device, driven by lines on stdin.
  if (process.env.PG_SMOKE_CHAT) {
    runSmokeChat().catch((e) => {
      console.log(`SMOKE:ERROR:${e}`);
      app.exit(1);
    });
  }
  // Send a folder on a fixed code (PG_SMOKE_CODE), bypassing the picker
  // dialog (showOpenDialog cannot be scripted).
  if (process.env.PG_SMOKE_SEND_FOLDER) {
    runSmokeSendFolder(process.env.PG_SMOKE_SEND_FOLDER).catch((e) => {
      console.log(`SMOKE:ERROR:${e}`);
      app.exit(1);
    });
  }
  // Report the effective pg-download-dir after the startup self-heal has run.
  // Send several files and folders as one bundle on a fixed code
  // (PG_SMOKE_CODE), bypassing the picker: paths separated the way PATH is
  // on this platform. Goes through the same selection logic as the picker
  // and a drop, so a single path is sent as that file or folder.
  if (process.env.PG_SMOKE_SEND_FILES) {
    runSmokeSendFiles(process.env.PG_SMOKE_SEND_FILES).catch((e) => {
      console.log(`SMOKE:ERROR:${e}`);
      app.exit(1);
    });
  }
  if (process.env.PG_SMOKE_DUMP_DLDIR) {
    runSmokeDumpDlDir().catch((e) => {
      console.log(`SMOKE:ERROR:${e}`);
      app.exit(1);
    });
  }
  // Verify the send-picker remembers its last directory: stub the native
  // dialog to log the defaultPath it receives and return PG_SMOKE_PICK_FILE.
  if (process.env.PG_SMOKE_PICK_DEFAULTPATH !== undefined) {
    runSmokePickDefault(
      process.env.PG_SMOKE_PICK_DEFAULTPATH,
      process.env.PG_SMOKE_PICK_FILE ?? ''
    ).catch((e) => {
      console.log(`SMOKE:ERROR:${e}`);
      app.exit(1);
    });
  }
});

// ---- smoke helpers (dev only) ----

const smokeExec = <T>(js: string): Promise<T> => win!.webContents.executeJavaScript(js);
/* Buttons and links alike: some of the app's own navigation (Settings, How
 * it works) is an anchor, and a helper that only saw buttons made those
 * screens untestable. */
const smokeClick = (label: string) =>
  smokeExec(
    `[...document.querySelectorAll('button, a')].find(b => b.textContent === ${JSON.stringify(label)})?.click() ?? 'missing'`
  );
/* Type into an input, the way React wants it: set the value through the
 * native setter so React's own onChange sees the new value, then dispatch. */
const smokeFill = (nth: number, value: string) =>
  smokeExec<boolean>(`(() => {
    /* Text fields only: the settings screen's radios are inputs too. */
    const fields = [...document.querySelectorAll('input')].filter(
      (i) => !i.type || i.type === 'text');
    const el = fields[${nth}];
    if (!el) return false;
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    /* React's onBlur listens for focusout, and a plain blur event does not
     * bubble - without this the value is typed but never committed. */
    el.dispatchEvent(new Event('focusout', { bubbles: true }));
    return true;
  })()`);

const smokeWaitFor = async (needle: string, timeoutMs: number) => {
  const start = Date.now();
  for (;;) {
    const text = await smokeExec<string>('document.body.innerText');
    if (text.includes(needle)) return;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`timed out waiting for "${needle}"; body: ${text.slice(0, 300)}`);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
};

async function runSmokePairShow() {
  await smokeWaitFor('PortalGems', 10000);
  await smokeClick('Pair a new device');
  await smokeWaitFor('Show a QR code', 5000);
  await smokeClick('Show a QR code');
  await smokeWaitFor('Copy pairing code', 10000);
  await smokeClick('Copy pairing code');
  await new Promise((r) => setTimeout(r, 300));
  console.log(`PAIR-PAYLOAD:${clipboard.readText()}`);
  await smokeWaitFor('Paired with', 120000);
  console.log('SMOKE:PAIRED-OK');
  app.exit(0);
}

async function runSmokePairHost() {
  await smokeWaitFor('PortalGems', 10000);
  await smokeClick('Pair a new device');
  await smokeWaitFor('Pair using a code', 5000);
  await smokeClick('Pair using a code');
  // The code appears once the mailbox has allocated it.
  const start = Date.now();
  let code = '';
  while (!code) {
    const text = await smokeExec<string>('document.body.innerText');
    code = text.match(/\b\d+-[a-z]+-[a-z]+\b/)?.[0] ?? '';
    if (!code && Date.now() - start > 30000) throw new Error('no pairing code appeared');
    if (!code) await new Promise((r) => setTimeout(r, 300));
  }
  console.log(`PAIR-CODE:${code}`);
  await smokeWaitFor('Paired with', 180000);
  const text = await smokeExec<string>('document.body.innerText');
  console.log(`SMOKE:PAIRED-OK:${text.match(/Paired with [^\n]*/)?.[0] ?? ''}`);
  app.exit(0);
}

async function runSmokePairJoin(code: string) {
  await smokeWaitFor('PortalGems', 10000);
  await smokeClick('Pair a new device');
  await smokeWaitFor('Pair using a code', 5000);
  await smokeExec(`(() => {
    const input = document.querySelector('input');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(code)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await smokeClick('Pair');
  await smokeWaitFor('Paired with', 180000);
  const text = await smokeExec<string>('document.body.innerText');
  console.log(`SMOKE:PAIRED-OK:${text.match(/Paired with [^\n]*/)?.[0] ?? ''}`);
  app.exit(0);
}

async function runSmokeDeviceName(name: string) {
  await smokeWaitFor('PortalGems', 10000);
  await smokeClick('Settings');
  await smokeWaitFor('Device name', 10000);
  /* The first text field on the settings screen is the device name. */
  if (!(await smokeFill(0, name))) throw new Error('no device name field');
  const stored = await smokeExec<string>(`localStorage.getItem('pg-device-name')`);
  console.log(`SMOKE:DEVICE-NAME:${stored}`);
  app.exit(0);
}

async function runSmokeRename(label: string) {
  await smokeWaitFor('PortalGems', 10000);
  await smokeWaitFor('Remove', 10000);
  await smokeClick('Rename');
  await smokeWaitFor('Save', 5000);
  /* The rename field is the only text input on the home screen. */
  if (!(await smokeFill(0, label))) throw new Error('no rename field');
  await smokeClick('Save');
  await smokeWaitFor('Rename', 10000);
  const shown = await smokeExec<string>(`(() => {
    const spans = [...document.querySelectorAll('span')];
    const row = spans.find((x) => x.style && x.style.fontWeight === '600');
    return row ? row.textContent : '(no device row)';
  })()`);
  const stored = await smokeExec<string>(`(async () =>
    JSON.parse(await window.portalgems.pairsGet()).map(
      (d) => d.name + '|' + (d.label === undefined ? '(none)' : d.label)).join(','))()`);
  console.log(`SMOKE:RENAME-SHOWN:${shown}`);
  console.log(`SMOKE:RENAME-STORED:${stored}`);
  app.exit(0);
}

// Paired devices load asynchronously. Until they do, the only "Receive"
// button on the page is the home card's, disabled with an empty code, and
// clicking it does nothing at all - so wait for the device list (the drop
// hint shows under it once there is a device) before clicking the first
// "Receive" or "Send", which is then the first device's.
const smokeWaitForDevices = () =>
  smokeWaitFor('Drop files or folders on a device to send them there.', 10000);

/* The first paired device's row, opened, for the actions under it. */
const smokeOpenFirstDevice = () =>
  smokeExec(`document.querySelector('button[aria-expanded]')?.click() ?? 'missing'`);

/* Receive from the first paired device: a file or folder is accepted, a
 * message read. PG_SMOKE_DL_DIR as for PG_SMOKE_RECEIVE. */
async function runSmokePairedReceive() {
  await smokeWaitFor('PortalGems', 10000);
  const dlDir = process.env.PG_SMOKE_DL_DIR;
  await smokeExec(
    dlDir
      ? `localStorage.setItem('pg-download-dir', ${JSON.stringify(dlDir)})`
      : `localStorage.removeItem('pg-download-dir')`
  );
  await smokeWaitForDevices();
  await smokeClick('Receive');
  const start = Date.now();
  for (;;) {
    const text = await smokeExec<string>('document.body.innerText');
    if (text.includes('Message received')) {
      // The message is the line under the heading.
      const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
      console.log(`SMOKE:PAIRED-TEXT=${lines[lines.indexOf('Message received') + 1] ?? ''}`);
      break;
    }
    // Matches both the file and the folder question.
    if (text.includes('Do you want to receive this')) {
      console.log('SMOKE:PAIRED-CONFIRM');
      await smokeClick('Accept');
      await smokeWaitFor('Saved', 90000);
      break;
    }
    if (text.includes('Something went wrong') || text.includes('Nothing arrived')) {
      throw new Error(`receive failed: ${text.slice(0, 300)}`);
    }
    if (Date.now() - start > 90000) throw new Error(`nothing arrived; body: ${text.slice(0, 300)}`);
    await new Promise((r) => setTimeout(r, 300));
  }
  console.log('SMOKE:PAIRED-RECEIVE-OK');
  app.exit(0);
}

/// Smoke tests can target a reachable server via env (the public default is
/// often down), e.g. a locally-run mailbox + transit relay.
function smokeServer(): ServerConfig {
  return {
    rendezvousUrl: process.env.PG_SMOKE_RENDEZVOUS || undefined,
    transitUrl: process.env.PG_SMOKE_TRANSIT || undefined,
  };
}

/* Wait for a send screen to finish, and say how. */
async function smokeSendOutcome() {
  const start = Date.now();
  for (;;) {
    const text = await smokeExec<string>('document.body.innerText');
    // A file, a folder, a message, or a bundle ("... sent.").
    if (/sent successfully|Message sent\.| sent\./.test(text)) return;
    if (text.includes("doesn't seem to have PortalGems open") || text.includes('Something went wrong')) {
      throw new Error(`send failed: ${text.slice(0, 300)}`);
    }
    if (Date.now() - start > 120000) throw new Error(`send never finished; body: ${text.slice(0, 300)}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

/* Send a file to the first paired device through the UI, as its row's Send
 * button does, with the file dialog stubbed to return `filePath`. */
async function runSmokePairedSend(filePath: string) {
  await smokeWaitFor('PortalGems', 10000);
  (dialog as unknown as { showOpenDialog: unknown }).showOpenDialog = async () => ({
    canceled: false,
    filePaths: [filePath],
  });
  await smokeWaitForDevices();
  await smokeClick('Send');
  await smokeSendOutcome();
  console.log('SMOKE:PAIRED-SEND-OK');
  app.exit(0);
}

/* Send a message to the first paired device through the UI. */
async function runSmokePairedText(message: string) {
  await smokeWaitFor('PortalGems', 10000);
  await smokeWaitForDevices();
  await smokeOpenFirstDevice();
  await smokeClick('Send message');
  await smokeWaitFor('Type your message', 5000);
  await smokeExec(`(() => {
    const el = document.querySelector('textarea');
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(message)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await smokeClick('Send message');
  await smokeSendOutcome();
  console.log('SMOKE:PAIRED-TEXT-OK');
  app.exit(0);
}

/* One end of a chat with the first paired device, through its screen. Every
 * line on stdin is typed and sent; `/cancel` and `/retry` press the button of
 * the last message that has one, `/leave` goes back, `/open` comes again,
 * `/forget` forgets, and `/quit` closes the window and answers the question
 * that asks with "Close". It prints what native/wormhole-core/examples/chat.rs
 * prints, so one script can drive either: READY, SENDING:<id>:<text>,
 * SENT:<id>, FAILED:<id>:<why>, RECEIVED:<id>:<text> - and
 * NOTICE:<what>:<true|false> for what the chat says at its top. */
async function runSmokeChat() {
  await smokeWaitFor('PortalGems', 10000);
  await smokeExec(`localStorage.setItem('pg-chat', '1')`);
  const open = async () => {
    await smokeWaitForDevices();
    await smokeOpenFirstDevice();
    await smokeClick('Chat');
    await smokeWaitFor('Messages arrive only while', 5000);
  };
  // The question before closing, answered with its first button.
  (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async (
    _w: unknown,
    { message }: { message: string }
  ) => {
    console.log(`ASKED:${message}`);
    return { response: 0 };
  };
  const pressLast = (label: string) =>
    smokeExec(`[...document.querySelectorAll('[data-message] button')]
      .filter((b) => b.textContent === ${JSON.stringify(label)}).at(-1)?.click() ?? 'missing'`);
  const run = async (line: string) => {
    if (line === '/open') await open();
    else if (line === '/leave') {
      await smokeExec(`document.querySelector('button[aria-label="Back"]').click()`);
    } else if (line === '/cancel') await pressLast('Cancel');
    else if (line === '/retry') await pressLast('Try again');
    else if (line === '/forget') {
      await smokeExec(`document.querySelector('button[aria-label="More"]').click()`);
      await smokeClick('Forget this conversation');
      await smokeClick('Forget');
      await smokeWaitFor('No messages yet.', 5000);
      console.log('FORGOTTEN');
    } else if (line === '/quit') win!.close();
    else {
      await smokeExec(`(() => {
        const el = document.querySelector('textarea');
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype, 'value').set;
        setter.call(el, ${JSON.stringify(line)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      })()`);
    }
  };
  await open();
  console.log('READY');
  let doing: Promise<unknown> = Promise.resolve();
  let rest = '';
  process.stdin.setEncoding('utf8').on('data', (chunk) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      doing = doing.then(() => run(line)).catch((e) => console.log(`SMOKE:ERROR:${e}`));
    }
  });
  const said = new Map<string, string>();
  const say = (key: string, line: string) => {
    if (said.get(key) === line) return;
    said.set(key, line);
    console.log(line.replace(/\n/g, '\\n'));
  };
  const notices = ['server-trouble', 'out-of-step'];
  for (const what of notices) said.set(what, `NOTICE:${what}:false`);
  while (win && !win.isDestroyed()) {
    const shown = await smokeExec<{ messages: string[][]; notices: string[] }>(`({
      messages: [...document.querySelectorAll('[data-message]')].map((m) =>
        [m.dataset.message, m.dataset.state, m.querySelector('[data-text]').textContent]),
      notices: [...document.querySelectorAll('[data-notice]')].map((n) => n.dataset.notice),
    })`).catch(() => null);
    if (!shown) return;
    for (const [id, state, text] of shown.messages) {
      const [status, failure] = state.split(':');
      if (status === 'received' || status === 'sending') say(id, `${status.toUpperCase()}:${id}:${text}`);
      else if (status === 'sent') say(id, `SENT:${id}`);
      else if (status === 'failed') say(id, `FAILED:${id}:${failure}`);
    }
    for (const what of notices) say(what, `NOTICE:${what}:${shown.notices.includes(what)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function runSmokePickDefault(seedDir: string, fakeFile: string) {
  await smokeWaitFor('PortalGems', 10000);
  // Stub the native picker: record the defaultPath it was opened with, and
  // return the canned file so the renderer's remember-after-pick runs.
  (dialog as unknown as { showOpenDialog: unknown }).showOpenDialog = async (
    _w: unknown,
    opts: { defaultPath?: string }
  ) => {
    console.log(`SMOKE:PICK-DEFAULTPATH=${opts.defaultPath ?? ''}`);
    return { canceled: false, filePaths: [fakeFile] };
  };
  await smokeExec(
    `localStorage.setItem('pg-last-send-dir', ${JSON.stringify(seedDir)})`
  );
  await smokeClick('Choose files to send');
  await new Promise((r) => setTimeout(r, 600));
  const remembered = await smokeExec<string | null>(
    "localStorage.getItem('pg-last-send-dir')"
  );
  console.log(`SMOKE:REMEMBERED=${remembered}`);
  app.exit(0);
}

async function runSmokeDumpDlDir() {
  await smokeWaitFor('PortalGems', 10000);
  // Let the App-mount self-heal effect (validate + clear) settle.
  await new Promise((r) => setTimeout(r, 1500));
  const v = await smokeExec<string | null>(
    "localStorage.getItem('pg-download-dir')"
  );
  console.log(`SMOKE:DLDIR=${v}`);
  app.exit(0);
}

async function runSmokeSendFolder(folderPath: string) {
  const code = process.env.PG_SMOKE_CODE;
  if (!code) throw new Error('PG_SMOKE_SEND_FOLDER needs PG_SMOKE_CODE');
  await engine.sendFolder(991, folderPath, code, smokeServer(), (ev) =>
    console.log(`SMOKE-EV:${ev.event}:${ev.info ?? ''}`)
  );
  console.log('SMOKE:SEND-FOLDER-OK');
  app.exit(0);
}

async function runSmokeSendFiles(joined: string) {
  const code = process.env.PG_SMOKE_CODE;
  if (!code) throw new Error('PG_SMOKE_SEND_FILES needs PG_SMOKE_CODE');
  const picked = await describeSelection(joined.split(path.delimiter).filter(Boolean));
  if (!picked) throw new Error('nothing sendable in PG_SMOKE_SEND_FILES');
  const log = (ev: NativeTransferEvent) =>
    console.log(`SMOKE-EV:${ev.event}:${ev.info ?? ''}`);
  console.log(`SMOKE:SELECTION=${JSON.stringify(picked)}`);
  if (picked.kind === 'bundle') {
    // The renderer names a bundle in the user's language; a fixed name
    // here keeps the smoke's output the same everywhere.
    await engine.sendFiles(991, picked.paths, 'smoke bundle', code, smokeServer(), log);
  } else if (picked.kind === 'folder') {
    await engine.sendFolder(991, picked.path, code, smokeServer(), log);
  } else {
    await engine.sendFile(991, picked.path, code, smokeServer(), log);
  }
  console.log('SMOKE:SEND-FILES-OK');
  app.exit(0);
}

async function runSmoke(code: string, cancelInstead: boolean) {
  const exec = <T>(js: string): Promise<T> => win!.webContents.executeJavaScript(js);
  const bodyText = () => exec<string>('document.body.innerText');
  const clickButton = (label: string) =>
    exec(
      `[...document.querySelectorAll('button')].find(b => b.textContent === ${JSON.stringify(label)})?.click() ?? 'missing'`
    );
  const waitFor = async (needle: string, timeoutMs: number) => {
    const start = Date.now();
    for (;;) {
      const text = await bodyText();
      if (text.includes(needle)) return;
      if (Date.now() - start > timeoutMs) {
        throw new Error(`timed out waiting for "${needle}"; body: ${text.slice(0, 300)}`);
      }
      await new Promise((r) => setTimeout(r, 300));
    }
  };

  await waitFor('PortalGems', 10000);
  // Optional: receive into a custom download folder instead of Downloads.
  // Always clear otherwise - the smoke profile persists across runs.
  const dlDir = process.env.PG_SMOKE_DL_DIR;
  await exec(
    dlDir
      ? `localStorage.setItem('pg-download-dir', ${JSON.stringify(dlDir)})`
      : `localStorage.removeItem('pg-download-dir')`
  );
  await exec(`(() => {
    const input = document.querySelector('input');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(code)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await clickButton('Receive');
  if (cancelInstead) {
    await new Promise((r) => setTimeout(r, 500));
    await clickButton('Cancel');
    await waitFor('Transfer cancelled', 15000);
    console.log('SMOKE:CANCELLED-OK');
  } else {
    // matches both the file and the folder confirmation question
    await waitFor('Do you want to receive this', 45000);
    console.log('SMOKE:CONFIRM-VISIBLE');
    await clickButton('Accept');
    // Optional: expect the same-name warning and resolve it.
    //   PG_SMOKE_CONFLICT=overwrite | keepboth
    const conflict = process.env.PG_SMOKE_CONFLICT;
    if (conflict) {
      await waitFor('already exists', 15000);
      console.log('SMOKE:CONFLICT-VISIBLE');
      await clickButton(conflict === 'overwrite' ? 'Overwrite' : 'Keep both');
    }
    await waitFor('Saved', 90000);
    // Echo the destination line the user actually sees. A chosen folder the
    // main process rejected (blank/temp) or could not use reports the
    // Downloads fallback here, so callers can assert on the real outcome
    // rather than on what was requested.
    const saved = await exec<string>(
      "document.body.innerText.split('\\n').find((l) => l.startsWith('Saved')) ?? ''"
    );
    console.log(`SMOKE:SAVED=${saved}`);
    console.log('SMOKE:RECEIVE-OK');
  }
  app.exit(0);
}

app.on('window-all-closed', () => app.quit());

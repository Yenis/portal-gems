import { DeviceEventEmitter, NativeModules, PermissionsAndroid, Platform } from 'react-native';

export interface PickedFile {
  path: string;
  name: string;
  size: number;
}

export interface PickedDirectory {
  uri: string;
  label: string;
}

/** A folder picked for sending (SAF tree; zipped app-side before the engine
 * sees it, because Rust cannot read content:// URIs). */
export interface PickedSendFolder {
  uri: string;
  name: string;
}

/** The staged zip of a picked folder, with the stats counted while zipping. */
export interface ZippedFolder {
  path: string;
  name: string;
  fileCount: number;
  totalBytes: number;
}

/** One file shared into the app from another one. `name` is what its source
 * calls it, when the source says. */
export interface SharedFile {
  uri: string;
  name: string | null;
}

/** Several files picked or shared together, sent as one transfer. They are
 * still `content://` URIs here: they are zipped straight from their sources
 * once the send starts, not copied first. `names` are the entry names the
 * archive will use - distinct, one per URI (`bundleEntryNames` in core). */
export interface PickedBundle {
  uris: string[];
  names: string[];
}

/** The staged zip of a bundle, with the stats counted while zipping. */
export interface ZippedBundle {
  path: string;
  fileCount: number;
  totalBytes: number;
}

/** What the user chose to send: a file, a whole folder, several files as one
 * bundle, or a typed message. */
export type SendItem =
  | ({ kind: 'file' } & PickedFile)
  | ({ kind: 'folder' } & PickedSendFolder)
  | ({ kind: 'bundle' } & PickedBundle)
  | { kind: 'text'; text: string };

export interface DownloadTargetStat {
  dirOk: boolean;
  exists: boolean;
  size: number;
  /** True when the existing occupant of the name is a folder. */
  isFolder: boolean;
}

/** A top-level item of an unpacked bundle, still in the app's staging area. */
export interface StagedItem {
  name: string;
  path: string;
  isFolder: boolean;
}

export interface SavedToDir {
  name: string;
  /** True when the chosen folder was gone and the file went to Downloads. */
  fallback: boolean;
}

interface PortalGemsNativeSpec {
  appVersion: string;
  incomingDir: string;
  outgoingDir: string;
  deviceName: string;
  locale: string;
  getSetting(key: string): Promise<string | null>;
  setSetting(key: string, value: string): Promise<void>;
  copyToStaging(uri: string): Promise<PickedFile>;
  saveToDownloads(srcPath: string, fileName: string): Promise<string>;
  pickDownloadDirectory(): Promise<PickedDirectory | null>;
  releaseDownloadDirectory(uri: string): Promise<void>;
  statDownloadTarget(dirUri: string, fileName: string): Promise<DownloadTargetStat>;
  saveToDownloadDir(
    srcPath: string,
    dirUri: string,
    fileName: string,
    overwrite: boolean
  ): Promise<SavedToDir>;
  pickSendFolder(): Promise<PickedSendFolder | null>;
  zipTreeToStaging(uri: string): Promise<ZippedFolder>;
  zipUrisToStaging(uris: string[], names: string[]): Promise<ZippedBundle>;
  saveFolderToDownloads(srcDirPath: string, folderName: string): Promise<string>;
  saveFolderToDownloadDir(
    srcDirPath: string,
    dirUri: string,
    folderName: string,
    overwrite: boolean
  ): Promise<SavedToDir>;
  consumePendingShare(): Promise<SharedFile[]>;
  startTransferService(title: string): Promise<void>;
  stopTransferService(): Promise<void>;
  notifyFinished(title: string, body: string): Promise<void>;
  getPairedDevices(): Promise<string>;
  setPairedDevices(json: string): Promise<void>;
  scanQr(): Promise<string | null>;
  writeTextFile(dir: string, name: string, content: string): Promise<string>;
  readTextFile(path: string): Promise<string>;
  deleteFile(path: string): Promise<void>;
  listStaged(path: string): Promise<StagedItem[]>;
  removeStaged(path: string): Promise<void>;
  clearStaging(): Promise<void>;
  setScreenPrivate(on: boolean): Promise<void>;
  keepFromKeyboard(tag: number): Promise<void>;
  startChatService(open: string, close: string): Promise<void>;
  chatMessageArrived(text: string): Promise<void>;
  stopChatService(unread: boolean): Promise<void>;
  chatSeen(): Promise<void>;
  startWait(id: number, ms: number): Promise<boolean>;
  endWait(id: number): void;
}

const native = NativeModules.PortalGemsNative as PortalGemsNativeSpec;

export const appVersion: string = native.appVersion;
export const incomingDir: string = native.incomingDir;
export const outgoingDir: string = native.outgoingDir;
export const deviceName: string = native.deviceName;
export const deviceLocale: string = native.locale;
export const getSetting = (key: string) => native.getSetting(key);
export const notifyFinished = (title: string, body: string) =>
  native.notifyFinished(title, body);
export const setSetting = (key: string, value: string) =>
  native.setSetting(key, value);
export const copyToStaging = (uri: string) => native.copyToStaging(uri);
export const consumePendingShare = () => native.consumePendingShare();
export const getPairedDevicesJson = () => native.getPairedDevices();
export const setPairedDevicesJson = (json: string) => native.setPairedDevices(json);
export const scanQr = () => native.scanQr();
export const writeTextFile = (dir: string, name: string, content: string) =>
  native.writeTextFile(dir, name, content);
export const readTextFile = (path: string) => native.readTextFile(path);
export const deleteFile = (path: string) => native.deleteFile(path);
export const clearStaging = () => native.clearStaging();
export const listStaged = (path: string) => native.listStaged(path);
export const removeStaged = (path: string) => native.removeStaged(path);
/** While on: no screenshots, and nothing to see among the recent apps. */
export const setScreenPrivate = (on: boolean) => native.setScreenPrivate(on);
/** Ask the keyboard to learn nothing from a text field that has the focus. */
export const keepFromKeyboard = (tag: number) => native.keepFromKeyboard(tag);
/** Lets a chat go on while the app is not on screen, and says so. */
export const startChatService = (open: string, close: string) =>
  native.startChatService(open, close);
export const chatMessageArrived = (text: string) => native.chatMessageArrived(text);
/** `unread`: a notification that a message has come stays, until `chatSeen`. */
export const stopChatService = (unread: boolean) => native.stopChatService(unread);
export const chatSeen = () => native.chatSeen();
/** A chat was closed from its notification, or, if true, with the whole app. */
export const onChatClosed = (cb: (appClosed: boolean) => void) => {
  const sub = DeviceEventEmitter.addListener('pgChatClosed', cb);
  return () => sub.remove();
};
let waits = 0;
/** `setTimeout`, but one that goes on while the app is not on screen. */
export const afterEvenHidden = (ms: number, run: () => void) => {
  const id = ++waits;
  let calledOff = false;
  native.startWait(id, ms).then((over) => {
    if (over && !calledOff) run();
  });
  return () => {
    calledOff = true;
    native.endWait(id);
  };
};
/** Android 13 on asks the user. Without it a service runs unannounced. */
export async function askToNotify(): Promise<void> {
  if (Platform.OS !== 'android' || Platform.Version < 33) return;
  await PermissionsAndroid.request(
    PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
  ).catch(() => undefined);
}
export const saveToDownloads = (srcPath: string, fileName: string) =>
  native.saveToDownloads(srcPath, fileName);
export const pickDownloadDirectory = () => native.pickDownloadDirectory();
export const releaseDownloadDirectory = (uri: string) =>
  native.releaseDownloadDirectory(uri);
export const statDownloadTarget = (dirUri: string, fileName: string) =>
  native.statDownloadTarget(dirUri, fileName);
export const saveToDownloadDir = (
  srcPath: string,
  dirUri: string,
  fileName: string,
  overwrite: boolean
) => native.saveToDownloadDir(srcPath, dirUri, fileName, overwrite);
export const pickSendFolder = () => native.pickSendFolder();
export const zipTreeToStaging = (uri: string) => native.zipTreeToStaging(uri);
export const zipUrisToStaging = (uris: string[], names: string[]) =>
  native.zipUrisToStaging(uris, names);
/** Bytes packed of the total while `zipTreeToStaging` or `zipUrisToStaging`
 * runs, every half percent. A bundle whose files' sizes are not all known
 * reports nothing. Returns the unsubscribe. */
export const onPackProgress = (cb: (done: number, total: number) => void) => {
  const sub = DeviceEventEmitter.addListener(
    'pgPackProgress',
    (ev: { done: number; total: number }) => cb(ev.done, ev.total)
  );
  return () => sub.remove();
};
export const saveFolderToDownloads = (srcDirPath: string, folderName: string) =>
  native.saveFolderToDownloads(srcDirPath, folderName);
export const saveFolderToDownloadDir = (
  srcDirPath: string,
  dirUri: string,
  folderName: string,
  overwrite: boolean
) => native.saveFolderToDownloadDir(srcDirPath, dirUri, folderName, overwrite);

/** The persisted download-folder choice; null means default Downloads. */
export async function loadDownloadDir(): Promise<PickedDirectory | null> {
  const [uri, label] = await Promise.all([
    getSetting('pg-download-dir'),
    getSetting('pg-download-dir-label'),
  ]);
  return uri ? { uri, label: label || uri } : null;
}

export async function saveDownloadDir(dir: PickedDirectory | null): Promise<void> {
  await setSetting('pg-download-dir', dir?.uri ?? '');
  await setSetting('pg-download-dir-label', dir?.label ?? '');
}

/** Hold the foreground service for the duration of `work`. */
export async function withTransferService<T>(
  title: string,
  work: () => Promise<T>
): Promise<T> {
  await askToNotify();
  await native.startTransferService(title).catch(() => undefined);
  try {
    return await work();
  } finally {
    await native.stopTransferService().catch(() => undefined);
  }
}

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

import React, {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useTranslation } from 'react-i18next';
import QRCodeLib from 'qrcode';
import {
  CHAT_EXPLAINED,
  CHAT_WARNINGS,
  chatState,
  deviceLabel,
  componentLine,
  COMPONENTS,
  SOURCE_URL,
  itemsText,
  classifyPairingInput,
  createPairingPayload,
  currentBucket,
  deriveCode,
  encodePairingPayload,
  fontSize,
  friendlyError,
  bundleName,
  bundleText,
  isServerUnreachableError,
  nextSendAttempt,
  parsePairingPayload,
  parseSendAttempts,
  savedBundleText,
  radius,
  spacing,
  withSendFinished,
  withSendStarted,
  type PairingPayload,
  type SendAttempts,
  PAIRED_SEND_TIMEOUT_MS,
  PAIRING_SHOW_TIMEOUT_MS,
  PAIRING_TIMED_OUT,
  shouldSuggestPairingAgain,
  SEND_ATTEMPTS_KEY,
  availableServerChoices,
  isCustomServerUsable,
  type BundleCounts,
  type PairedDevice,
  type PairedHandshakeInfo,
  type Palette,
  type RotationHello,
  type ServerChoice,
  type ServerConfig,
  type ServerSettings,
} from '@portalgems/core';
import {
  setLanguage,
  themes,
  SUPPORTED_LANGUAGES,
  THEME_NAMES,
  type ThemeName,
} from '@portalgems/core';
import {
  completePairingAsScanner,
  earlierPairingFor,
  replaceEarlierPairing,
  loadDevices,
  notePairedMiss,
  receivePaired,
  removeDevice,
  renameDevice,
  sendPaired,
  waitForPairingAsDisplayer,
  type PairedOffer,
} from './pairing';
import {
  defaultDeviceName,
  loadDeviceNameOverride,
  myDeviceName,
  saveDeviceNameOverride,
} from './devicename';
import { loadThemeName, saveThemeName } from './theme';
import { currentServer, loadServerSettings, saveServerSettings } from './server';
import { loadDownloadDir, saveDownloadDir } from './downloads';
import { loadLastSendDir, rememberSendLocation } from './sendlocation';
import { ChatScreen } from './ChatScreen';
import { chats } from './chat';
import { loadChatEnabled, saveChatEnabled } from './chatsetting';
import { newId } from './ids';
import { loadNotificationsEnabled, notify, saveNotificationsEnabled } from './notifications';
import {
  Card,
  CodeBox,
  Dropdown,
  GhostButton,
  MessageBox,
  Muted,
  pressable,
  PrimaryButton,
  ProgressBar,
  Subtitle,
  TextArea,
  TextInput,
  Title,
} from './components';
import { formatSize, usePalette } from './theme';
import type { PgEvent } from '../preload';
import type { Selection } from '../selection';

declare global {
  interface Window {
    portalgems: {
      locale(): Promise<string>;
      pickFiles(defaultDir?: string | null): Promise<Selection | null>;
      dropped(files: File[]): Promise<Selection | null>;
      pickFolder(defaultDir?: string | null): Promise<{
        path: string;
        name: string;
        fileCount: number;
        totalBytes: number;
      } | null>;
      send(
        id: number,
        path: string,
        code?: string,
        server?: ServerConfig
      ): Promise<void>;
      prepareFolder(id: number, path: string): Promise<Prepared>;
      prepareFiles(
        id: number,
        paths: string[],
        bundleName: string
      ): Promise<Prepared>;
      sendPrepared(id: number, code?: string, server?: ServerConfig): Promise<void>;
      sendText(
        id: number,
        text: string,
        code?: string,
        server?: ServerConfig
      ): Promise<void>;
      requestReceive(
        id: number,
        code: string,
        server?: ServerConfig
      ): Promise<ReceiveOffer>;
      pairedConnectSend(
        id: number,
        code: string,
        server: ServerConfig | undefined,
        hello: RotationHello
      ): Promise<PairedHandshakeInfo>;
      pairedConnectReceive(
        id: number,
        code: string,
        server: ServerConfig | undefined,
        hello: RotationHello
      ): Promise<PairedHandshakeInfo>;
      pairedSendFile(id: number, path: string): Promise<void>;
      pairedSendPrepared(id: number): Promise<void>;
      pairedSendText(id: number, text: string): Promise<void>;
      pairedRequest(id: number): Promise<ReceiveOffer>;
      pairedClose(id: number): Promise<void>;
      pairedReadText(id: number): Promise<string>;
      pairedAcknowledge(id: number): Promise<void>;
      pairedRefuse(id: number): Promise<void>;
      pollOpen(id: number, server?: ServerConfig): Promise<void>;
      pollList(id: number): Promise<string[]>;
      pollClose(id: number): Promise<void>;
      keepRunning(on: boolean): Promise<void>;
      askBeforeClosing(
        words: { title: string; body: string; close: string; cancel: string } | null
      ): Promise<void>;
      onClosing(cb: () => void): () => void;
      listNameplates(server?: ServerConfig): Promise<string[]>;
      accept(id: number, destDir: string): Promise<string>;
      acceptDownload(
        id: number,
        dir: string | null,
        overwrite: boolean
      ): Promise<{
        name: string;
        dir: string;
        fallback: boolean;
        bundle?: { files: number; folders: number; expected: number };
      }>;
      pickDirectory(): Promise<string | null>;
      downloadDirValid(dir: string | null): Promise<boolean>;
      statTarget(
        dir: string | null,
        fileName: string
      ): Promise<{ exists: boolean; size: number; isFolder: boolean }>;
      reject(id: number): Promise<void>;
      cancel(id: number): Promise<void>;
      deviceName(): Promise<string>;
      version(): Promise<string>;
      tempDir(): Promise<string>;
      pairsGet(): Promise<string>;
      pairsSet(json: string): Promise<void>;
      writeTemp(name: string, content: string): Promise<string>;
      readText(path: string): Promise<string>;
      deleteFile(path: string): Promise<void>;
      notify(title: string, body: string): Promise<void>;
      onEvent(cb: (ev: PgEvent) => void): void;
    };
  }
}

/** A packed folder or bundle: what it will be offered as, and the symbolic
 *  links packing left out. */
interface Prepared {
  numFiles: number;
  numBytes: number;
  skippedLinks: number;
}

/** What the user chose to send: a file, a whole folder, or a typed message. */
type SendItem =
  // A file, a folder, or a bundle of several sent as one transfer.
  | Selection
  | { kind: 'text'; text: string };

/** The sender's offer: `folder` for directory offers, `text` for a message.
 *  A text offer is already complete when it arrives - the engine has
 *  acknowledged it - so there is nothing to accept or decline. */
interface ReceiveOffer {
  fileName: string;
  fileSize: number;
  folder?: {
    dirName: string;
    numFiles: number;
    numBytes: number;
    /** A selection of loose items rather than one folder - see `files.ts`. */
    loose?: BundleCounts | null;
  } | null;
  text?: string | null;
}

const CODE_RE = /^\d+(-[a-zA-Z0-9]+)+$/;

// Per-transfer event fan-out: screens register a handler for their id.
const handlers = new Map<number, (ev: PgEvent) => void>();
window.portalgems.onEvent((ev) => handlers.get(ev.id)?.(ev));

type Route =
  | { name: 'home' }
  | { name: 'send'; item: SendItem; device?: PairedDevice }
  | { name: 'compose'; device?: PairedDevice }
  | { name: 'receive'; code?: string; device?: PairedDevice }
  | { name: 'chat'; device: PairedDevice }
  | { name: 'pair' }
  | { name: 'settings'; section?: 'server' | 'chat' }
  | { name: 'explain'; chat?: boolean }
  | { name: 'guide' }
  | { name: 'about' };

export default function App() {
  const [themeName, setThemeNameState] = useState<ThemeName>(loadThemeName());
  const c = usePalette(themeName);
  // Self-heal a stale download-folder setting: a path that no longer makes
  // sense as a download location (e.g. a temp/scratchpad dir left by an
  // automated run) is cleared so receives fall back to the OS Downloads
  // folder. Runs once at startup, before any receive screen mounts.
  useEffect(() => {
    const stored = loadDownloadDir();
    if (!stored) return;
    window.portalgems.downloadDirValid(stored).then((valid) => {
      if (!valid) saveDownloadDir(null);
    });
  }, []);
  // A file dropped anywhere that does not ask for it would otherwise be opened
  // by the window, replacing the app with the file. Places that do take a
  // drop (a paired device's row) have already claimed the event by the time
  // it gets here.
  useEffect(() => {
    const refuse = (e: DragEvent) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
    };
    window.addEventListener('dragover', refuse);
    window.addEventListener('drop', refuse);
    return () => {
      window.removeEventListener('dragover', refuse);
      window.removeEventListener('drop', refuse);
    };
  }, []);
  // History stack so the back arrow pops one page at a time.
  const [stack, setStack] = useState<Route[]>([{ name: 'home' }]);
  const route = stack[stack.length - 1];
  const navigate = (r: Route) => setStack((s) => [...s, r]);
  const goBack = () => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s));
  // Every page starts at its top. The window is one scrolling document
  // shared by all of them, so without this a page opened from a button at
  // the bottom of the last one began wherever that one had been scrolled
  // to. A layout effect, so it runs before a page's own effects - Settings
  // scrolling to its server section still gets the last word.
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [route]);
  // Escape goes back from a page that is only for reading or adjusting.
  // Not from a transfer, a pairing in progress or a chat: leaving those
  // cancels what is on its way, which is too much to hang on one key.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (['settings', 'explain', 'guide', 'about'].includes(route.name)) goBack();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [route.name]);
  // Closing the app forgets every conversation, so the main process asks
  // first, in words it is given here: it has none of its own. Told ahead,
  // so that a window that hangs can still be closed.
  const { t } = useTranslation();
  const holdsChats = useSyncExternalStore(
    (changed) => chats.subscribe(changed),
    () => chats.holdsAnything()
  );
  useEffect(() => {
    window.portalgems.askBeforeClosing(
      holdsChats
        ? {
            title: t('chat.quit.title'),
            body: t('chat.quit.body'),
            close: t('chat.quit.close'),
            cancel: t('common.cancel'),
          }
        : null
    );
  }, [holdsChats, t]);
  // The user said yes: give back the slot of a message still waiting.
  useEffect(() => window.portalgems.onClosing(() => chats.forgetAll()), []);
  const setThemeName = (name: ThemeName) => {
    setThemeNameState(name);
    saveThemeName(name);
  };

  return (
    <div
      style={{
        background: c.background,
        minHeight: '100vh',
        padding: spacing(6),
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: spacing(5),
      }}>
      {route.name === 'home' ? (
        <Home
          c={c}
          onSend={(item, device) => navigate({ name: 'send', item, device })}
          onCompose={(device) => navigate({ name: 'compose', device })}
          onReceive={(code) => navigate({ name: 'receive', code })}
          onReceiveFrom={(device) => navigate({ name: 'receive', device })}
          onChat={(device) => navigate({ name: 'chat', device })}
          onPair={() => navigate({ name: 'pair' })}
          onSettings={() => navigate({ name: 'settings' })}
          onExplain={() => navigate({ name: 'explain' })}
          onGuide={() => navigate({ name: 'guide' })}
          onAbout={() => navigate({ name: 'about' })}
        />
      ) : route.name === 'send' ? (
        <Send
          c={c}
          item={route.item}
          device={route.device}
          onHome={goBack}
          onServerSettings={() => navigate({ name: 'settings', section: 'server' })}
        />
      ) : route.name === 'compose' ? (
        <Compose
          c={c}
          onHome={goBack}
          onSend={(text) =>
            navigate({ name: 'send', item: { kind: 'text', text }, device: route.device })
          }
        />
      ) : route.name === 'receive' ? (
        <Receive c={c} code={route.code} device={route.device} onHome={goBack} />
      ) : route.name === 'chat' ? (
        <ChatScreen
          c={c}
          device={route.device}
          onHome={goBack}
          onSettings={(section) => navigate({ name: 'settings', section })}
        />
      ) : route.name === 'settings' ? (
        <Settings
          c={c}
          themeName={themeName}
          onTheme={setThemeName}
          onHome={goBack}
          section={route.section}
          // Coming back leads to where this was read from.
          onExplainChat={() =>
            setStack((st) => [
              ...st.slice(0, -1),
              { name: 'settings', section: 'chat' },
              { name: 'explain', chat: true },
            ])
          }
        />
      ) : route.name === 'explain' ? (
        <Explain
          c={c}
          chat={route.chat}
          onHome={goBack}
          onChat={route.chat ? undefined : () => navigate({ name: 'explain', chat: true })}
        />
      ) : route.name === 'guide' ? (
        <Guide c={c} onHome={goBack} />
      ) : route.name === 'about' ? (
        <About c={c} onHome={goBack} />
      ) : (
        <Pair
          c={c}
          onHome={goBack}
          // A first transfer started from the "paired" card takes that
          // screen's place, so leaving it lands on home.
          onSend={(item, device) =>
            setStack((st) => [...st.slice(0, -1), { name: 'send', item, device }])
          }
          onReceiveFrom={(device) =>
            setStack((st) => [...st.slice(0, -1), { name: 'receive', device }])
          }
        />
      )}
    </div>
  );
}

const SERVER_CHOICE_KEYS = {
  public: 'choicePublic',
  portalgems: 'choicePortalgems',
  custom: 'choiceCustom',
} as const;

/** The line under a transfer screen's title: which server the two sides meet
 *  on, and once the data connection is up, whether it is direct or relayed. */
function TransferRoute({
  c,
  kind,
  direct,
}: {
  c: Palette;
  kind: 'send' | 'receive';
  direct: boolean | null;
}) {
  const { t } = useTranslation();
  const [choice] = useState(() => loadServerSettings().choice);
  if (direct) return <Muted c={c}>{t(`transfer.${kind}Direct`)}</Muted>;
  return (
    <Muted c={c}>
      {t(direct === false ? `transfer.${kind}ViaRelay` : `transfer.${kind}Via`, {
        server: t(`settings.server.${SERVER_CHOICE_KEYS[choice]}`),
      })}
    </Muted>
  );
}

function Home({
  c,
  onSend,
  onCompose,
  onReceive,
  onReceiveFrom,
  onChat,
  onPair,
  onSettings,
  onExplain,
  onGuide,
  onAbout,
}: {
  c: Palette;
  onSend: (item: SendItem, device?: PairedDevice) => void;
  onCompose: (device?: PairedDevice) => void;
  onReceive: (code: string) => void;
  onReceiveFrom: (device: PairedDevice) => void;
  onChat: (device: PairedDevice) => void;
  onPair: () => void;
  onSettings: () => void;
  onExplain: () => void;
  onGuide: () => void;
  onAbout: () => void;
}) {
  const { t } = useTranslation();
  const [code, setCode] = useState('');
  const [devices, setDevices] = useState<PairedDevice[]>([]);
  // A code only connects when both sides meet on the same server, so the
  // receive card names the one in use.
  const [serverChoice] = useState(() => loadServerSettings().choice);

  useEffect(() => {
    loadDevices().then(setDevices);
  }, []);

  // The picker is the whole selection: one file is sent as a file, several
  // as one bundle, and there is no adding to it afterwards.
  const pick = async (device?: PairedDevice) => {
    const picked = await window.portalgems.pickFiles(loadLastSendDir());
    if (picked) {
      rememberSendLocation(picked.kind === 'bundle' ? picked.paths[0] : picked.path);
      onSend(picked, device);
    }
  };

  const pickFolder = async (device?: PairedDevice) => {
    const folder = await window.portalgems.pickFolder(loadLastSendDir());
    if (folder) {
      rememberSendLocation(folder.path);
      onSend({ kind: 'folder', ...folder }, device);
    }
  };

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  // Removing is confirmed in the row itself, like a rename is edited there:
  // the question sits next to the device it is about, in the app's own
  // words, where window.confirm gave a bare system box.
  const [removingId, setRemovingId] = useState<string | null>(null);
  const remove = (device: PairedDevice) => {
    setRemovingId(null);
    chats.remove(device.id);
    removeDevice(device.id).then(() => loadDevices().then(setDevices));
  };

  // A local rename, edited in place: Electron has no window.prompt, and a
  // row that turns into a field is less abrupt than a dialog anyway. Saving
  // an empty field clears the rename and the device goes back to the name it
  // gave when pairing.
  const startRename = (device: PairedDevice) => {
    setRenamingId(device.id);
    setRenameValue(device.label ?? '');
  };
  const commitRename = (device: PairedDevice) => {
    renameDevice(device.id, renameValue).then(() => {
      setRenamingId(null);
      loadDevices().then(setDevices);
    });
  };

  // Dropping on a device's row sends there - the desktop's answer to a
  // phone's share sheet. One file or folder goes as it is; several, files and
  // folders mixed, go as one bundle.
  const [dropId, setDropId] = useState<string | null>(null);
  const [dropError, setDropError] = useState<string | null>(null);
  const carriesFiles = (e: React.DragEvent) => e.dataTransfer.types.includes('Files');
  const dropOn = async (e: React.DragEvent, device: PairedDevice) => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    setDropId(null);
    const files = Array.from(e.dataTransfer.files);
    const item =
      files.length > 0 ? await window.portalgems.dropped(files).catch(() => null) : null;
    if (!item) {
      setDropError(t('devices.dropFailed'));
      return;
    }
    setDropError(null);
    onSend(item, device);
  };

  // One device open at a time, and none on launch: Send and Receive on the
  // closed row are the common case, so there is nothing worth restoring.
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // What a device's row reveals when opened. A new per-device action is one
  // more entry here; they line up under Send and Receive and wrap from there.
  const moreActions = (
    device: PairedDevice,
  ): { key: string; label: string; danger?: boolean; onClick: () => void }[] => [
    // There whenever chat is switched on. If it cannot run - on the public
    // server, or with an older pairing - its page says why.
    ...(loadChatEnabled()
      ? [{ key: 'chat', label: t('chat.open'), onClick: () => onChat(device) }]
      : []),
    {
      key: 'sendFolder',
      label: t('devices.sendFolder'),
      onClick: () => pickFolder(device),
    },
    {
      key: 'sendText',
      label: t('devices.sendText'),
      onClick: () => onCompose(device),
    },
    {
      key: 'rename',
      label: t('devices.rename'),
      onClick: () => startRename(device),
    },
    {
      key: 'remove',
      label: t('devices.remove'),
      danger: true,
      onClick: () => setRemovingId(device.id),
    },
  ];

  return (
    <>
      <Title c={c}>{t('app.name')}</Title>
      <Muted c={c}>{t('home.tagline')}</Muted>
      <Card c={c}>
        <Subtitle c={c}>{t('home.devicesTitle')}</Subtitle>
        {devices.length === 0 ? <Muted c={c}>{t('home.devicesEmpty')}</Muted> : null}
        {devices.map((device) => (
          <div
            key={device.id}
            onDragOver={(e) => {
              if (!carriesFiles(e)) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
              setDropId(device.id);
            }}
            onDragLeave={(e) => {
              // Crossing onto a child fires this too; only leaving the row
              // itself ends the highlight.
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setDropId(null);
              }
            }}
            onDrop={(e) => dropOn(e, device)}
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: spacing(2),
              alignItems: 'center',
              borderRadius: radius.md,
              outline: dropId === device.id ? `2px dashed ${c.primary}` : 'none',
              outlineOffset: spacing(1),
            }}>
            {removingId === device.id ? (
              <>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    style={{
                      color: c.text,
                      fontWeight: 600,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}>
                    {deviceLabel(device)}
                  </div>
                  <Muted c={c}>{t('devices.removeConfirm')}</Muted>
                </div>
                <div style={{ width: 110 }}>
                  <GhostButton
                    c={c}
                    label={t('devices.remove')}
                    danger
                    onClick={() => remove(device)}
                  />
                </div>
                <div style={{ width: 110 }}>
                  <GhostButton
                    c={c}
                    label={t('common.cancel')}
                    onClick={() => setRemovingId(null)}
                  />
                </div>
              </>
            ) : renamingId === device.id ? (
              <>
                <div style={{ flex: 1 }}>
                  <TextInput
                    c={c}
                    value={renameValue}
                    onChange={setRenameValue}
                    onEnter={() => commitRename(device)}
                    autoFocus
                    placeholder={device.name}
                    monospace={false}
                  />
                </div>
                <div style={{ width: 110 }}>
                  <PrimaryButton
                    c={c}
                    label={t('common.save')}
                    onClick={() => commitRename(device)}
                  />
                </div>
                <div style={{ width: 110 }}>
                  <GhostButton
                    c={c}
                    label={t('common.cancel')}
                    onClick={() => setRenamingId(null)}
                  />
                </div>
              </>
            ) : (
              <>
                <button
                  onClick={() =>
                    setExpandedId(expandedId === device.id ? null : device.id)
                  }
                  aria-expanded={expandedId === device.id}
                  title={device.label ? device.name : undefined}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    display: 'flex',
                    alignItems: 'center',
                    gap: spacing(1),
                    alignSelf: 'stretch',
                    background: 'transparent',
                    border: 'none',
                    padding: 0,
                    font: 'inherit',
                    fontWeight: 600,
                    color: c.text,
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}>
                  <svg
                    width={18}
                    height={18}
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke={c.textMuted}
                    strokeWidth={2.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    style={{
                      flexShrink: 0,
                      transform: expandedId === device.id ? 'rotate(90deg)' : undefined,
                    }}>
                    <path d="M9 6l6 6-6 6" />
                  </svg>
                  <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}>
                      {deviceLabel(device)}
                    </span>
                  </span>
                </button>
                <div style={{ width: 110 }}>
                  <PrimaryButton
                    c={c}
                    label={t('devices.send')}
                    onClick={() => pick(device)}
                  />
                </div>
                <div style={{ width: 110 }}>
                  <GhostButton
                    c={c}
                    label={t('devices.receive')}
                    onClick={() => onReceiveFrom(device)}
                  />
                </div>
                {expandedId === device.id ? (
                  <div
                    style={{
                      flexBasis: '100%',
                      display: 'flex',
                      flexWrap: 'wrap',
                      justifyContent: 'flex-end',
                      gap: spacing(2),
                    }}>
                    {moreActions(device).map((action) => (
                      <div key={action.key} style={{ minWidth: 110 }}>
                        <GhostButton
                          c={c}
                          label={action.label}
                          danger={action.danger}
                          onClick={action.onClick}
                        />
                      </div>
                    ))}
                  </div>
                ) : null}
              </>
            )}
          </div>
        ))}
        {devices.length > 0 ? <Muted c={c}>{t('devices.dropHint')}</Muted> : null}
        {dropError ? (
          <span style={{ color: c.danger, fontSize: fontSize.small }}>{dropError}</span>
        ) : null}
        <GhostButton c={c} label={t('home.pairNew')} onClick={onPair} />
      </Card>
      <Card c={c}>
        <Subtitle c={c}>{t('home.sendTitle')}</Subtitle>
        <Muted c={c}>{t('home.sendHint')}</Muted>
        <PrimaryButton c={c} label={t('home.sendFilesButton')} onClick={() => pick()} />
        <GhostButton
          c={c}
          label={t('home.sendFolderButton')}
          onClick={() => pickFolder()}
        />
        <GhostButton
          c={c}
          label={t('home.sendTextButton')}
          onClick={() => onCompose()}
        />
      </Card>
      <Card c={c}>
        <Subtitle c={c}>{t('home.receiveTitle')}</Subtitle>
        <Muted c={c}>{t('home.receiveHint')}</Muted>
        <TextInput
          c={c}
          value={code}
          onChange={setCode}
          onEnter={() => {
            if (CODE_RE.test(code.trim())) onReceive(code.trim());
          }}
          placeholder={t('home.receivePlaceholder')}
        />
        <Muted c={c}>
          {t('home.receiveServer', {
            server: t(`settings.server.${SERVER_CHOICE_KEYS[serverChoice]}`),
          })}
        </Muted>
        <PrimaryButton
          c={c}
          label={t('home.receiveButton')}
          onClick={() => onReceive(code.trim())}
          disabled={!CODE_RE.test(code.trim())}
        />
      </Card>
      <Card c={c}>
        <Subtitle c={c}>{t('home.moreTitle')}</Subtitle>
        <GhostButton c={c} label={t('home.explainLink')} onClick={onExplain} />
        <GhostButton c={c} label={t('home.guideLink')} onClick={onGuide} />
        <GhostButton c={c} label={t('home.settingsLink')} onClick={onSettings} />
        <GhostButton c={c} label={t('home.aboutLink')} onClick={onAbout} />
      </Card>
    </>
  );
}

/** Write a message, then hand it to the ordinary send flow. Nothing touches
 *  the network here - the code is only allocated once there is something to
 *  send, so an abandoned draft never claims a nameplate. */
function Compose({
  c,
  onHome,
  onSend,
}: {
  c: Palette;
  onHome: () => void;
  onSend: (text: string) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const ready = text.trim().length > 0;

  return (
    <>
      <Title c={c} onBack={onHome}>{t('text.title')}</Title>
      <Card c={c}>
        <Subtitle c={c}>{t('text.compose')}</Subtitle>
        <TextArea
          c={c}
          value={text}
          onChange={setText}
          placeholder={t('text.placeholder')}
          autoFocus
          onSubmit={() => {
            if (ready) onSend(text);
          }}
        />
        <PrimaryButton
          c={c}
          label={t('text.sendButton')}
          onClick={() => onSend(text)}
          disabled={!ready}
        />
        {!ready ? <Muted c={c}>{t('text.empty')}</Muted> : null}
      </Card>
    </>
  );
}

type SendPhase =
  | 'starting'
  | 'preparing'
  | 'waiting'
  | 'transferring'
  | 'done'
  | 'error'
  | 'cancelled'
  | 'peerNotOpen';

function Send({
  c,
  item,
  device,
  onHome,
  onServerSettings,
}: {
  c: Palette;
  item: SendItem;
  device?: PairedDevice;
  onHome: () => void;
  onServerSettings: () => void;
}) {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<SendPhase>('starting');
  const [code, setCode] = useState('');
  const [direct, setDirect] = useState<boolean | null>(null);
  const [pct, setPct] = useState(0);
  const [packPct, setPackPct] = useState(0);
  const [skippedLinks, setSkippedLinks] = useState(0);
  const [error, setError] = useState('');
  const [serverErr, setServerErr] = useState(false);
  // From the third paired transfer in a row that never met (see
  // shouldSuggestPairingAgain): two devices out of step look exactly like
  // one that is not open.
  const [pairAgain, setPairAgain] = useState(false);
  const [copied, setCopied] = useState(false);
  const idRef = useRef(0);
  const cancelledRef = useRef(false);

  useEffect(() => {
    const id = newId();
    idRef.current = id;
    // What a notification calls this transfer.
    const what =
      item.kind === 'text'
        ? t('text.title')
        : item.kind === 'bundle'
          ? itemsText(t as any, item.counts)
          : item.name;
    let connected = false;
    let timedOut = false;
    // Packing a large folder takes long enough to look elsewhere - at the
    // other device, say, where Receive must be tapped only now that there is
    // something to receive. Shown only while the window is not focused, like
    // every notification.
    const notifyReady = () => {
      if (item.kind === 'folder' || item.kind === 'bundle') {
        notify(
          t('notify.ready'),
          device
            ? t('paired.sendWaiting', { name: deviceLabel(device) })
            : t('notify.readyCode')
        );
      }
    };
    handlers.set(id, (ev) => {
      // Only a send on a fresh code reports one; a paired send knows its
      // code, and says it is waiting through `onWaiting` below.
      if (ev.event === 'code') {
        setCode(ev.code ?? '');
        setPhase('waiting');
        notifyReady();
      } else if (ev.event === 'transit') {
        connected = true;
        setDirect((ev.info ?? '').startsWith('Direct'));
        setPhase('transferring');
      } else if (ev.event === 'progress') {
        setPct(ev.total ? Math.floor(((ev.done ?? 0) / ev.total) * 100) : 100);
      } else if (ev.event === 'packing') {
        setPackPct(ev.total ? Math.floor(((ev.done ?? 0) / ev.total) * 100) : 100);
      }
    });
    // A send that does not finish leaves its claim on the nameplate until the
    // bucket rolls over, so the code it used is spent. The marker written here
    // says which one that is; it is cleared only when the send completes, so a
    // crash, a cancel and a timeout all push the next send on to the following
    // code.
    let attempts: SendAttempts = {};
    // The code is chosen just before it is claimed - after packing, for a
    // folder or a bundle, and in the pairing's turn - and not when the
    // screen opens. A paired code belongs to a five-minute bucket and a
    // receiver looks one bucket back at most, so a code chosen before a long
    // packing could be one nobody looks for any more by the time it is
    // claimed. And it comes from the secret as stored then, which the last
    // transfer may have moved on.
    const choosePairedCode = (now: PairedDevice): string => {
      attempts = parseSendAttempts(localStorage.getItem(SEND_ATTEMPTS_KEY));
      const attempt = nextSendAttempt(attempts, now.id);
      attempts = withSendStarted(attempts, now.id, attempt);
      localStorage.setItem(SEND_ATTEMPTS_KEY, JSON.stringify(attempts));
      return deriveCode(now.secret, currentBucket(), attempt);
    };
    // The wait for a paired device starts when there is something for it to
    // pick up - when the code is claimed - and not before. A folder or a
    // bundle is zipped first, and for a large one that alone can outlast the
    // timeout: counting it would blame the other device for our own work.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const armPairedTimeout = () => {
      if (timer) return;
      timer = setTimeout(() => {
        if (!connected) {
          timedOut = true;
          window.portalgems.cancel(id);
        }
      }, PAIRED_SEND_TIMEOUT_MS);
    };
    // A folder or a bundle is packed first - for a large one that takes
    // minutes, so it is a phase of its own with its own progress - and then
    // sent from the archive.
    const prepare =
      item.kind === 'bundle'
        ? () =>
            window.portalgems.prepareFiles(
              id,
              item.paths,
              // The folder name for a client that does not unpack it loose.
              bundleName(t as any, item.counts)
            )
        : item.kind === 'folder'
          ? () => window.portalgems.prepareFolder(id, item.path)
          : null;
    const prepared = async () => {
      if (!prepare) return;
      setPhase('preparing');
      setSkippedLinks((await prepare()).skippedLinks);
      if (cancelledRef.current) throw new Error('cancelled');
      setPhase('starting');
    };
    // To a paired device: connect, then deliver on the connection, with the
    // stores around it in sendPaired. A message has no transit event to mark
    // it "connected", which is why meeting does: the timeout stands for "the
    // other device never picked this up".
    const sendToDevice = async (to: PairedDevice) => {
      await prepared();
      await sendPaired(to.id, id, {
        isCancelled: () => cancelledRef.current,
        chooseCode: choosePairedCode,
        onWaiting: () => {
          setPhase('waiting');
          armPairedTimeout();
          notifyReady();
        },
        onMet: () => {
          connected = true;
        },
        deliver: () =>
          item.kind === 'text'
            ? window.portalgems.pairedSendText(id, item.text)
            : item.kind === 'file'
              ? window.portalgems.pairedSendFile(id, item.path)
              : window.portalgems.pairedSendPrepared(id),
      });
    };
    // On a fresh code, which the engine reports as it claims it.
    const sendOnCode = async () => {
      await prepared();
      if (item.kind === 'text') {
        await window.portalgems.sendText(id, item.text, undefined, currentServer());
      } else if (item.kind === 'file') {
        await window.portalgems.send(id, item.path, undefined, currentServer());
      } else {
        await window.portalgems.sendPrepared(id, undefined, currentServer());
      }
    };
    const started = device ? sendToDevice(device) : sendOnCode();
    started.then(
      () => {
        if (device) {
          localStorage.setItem(
            SEND_ATTEMPTS_KEY,
            JSON.stringify(withSendFinished(attempts, device.id))
          );
        }
        notify(t('notify.sent'), what);
        setPhase('done');
      },
      (e) => {
        if (timedOut) {
          if (device) {
            notePairedMiss(device.id).then(
              (now) => setPairAgain(shouldSuggestPairingAgain(now)),
              () => undefined
            );
          }
          notify(
            t('notify.sendFailed'),
            t('paired.notOpen', { name: device ? deviceLabel(device) : '' })
          );
          setPhase('peerNotOpen');
        } else if (cancelledRef.current) setPhase('cancelled');
        else {
          notify(t('notify.sendFailed'), friendlyError(t as any, e));
          setError(friendlyError(t as any, e));
          setServerErr(isServerUnreachableError(e));
          setPhase('error');
        }
      }
    );
    return () => {
      if (timer) clearTimeout(timer);
      handlers.delete(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cancel = () => {
    cancelledRef.current = true;
    window.portalgems.cancel(idRef.current);
  };

  const copy = () => {
    navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const busy =
    phase === 'starting' ||
    phase === 'preparing' ||
    phase === 'waiting' ||
    phase === 'transferring';
  const summary =
    item.kind === 'text'
      ? t('text.title')
      : item.kind === 'bundle'
        ? bundleText(t as any, 'summary', item.counts, {
            size: formatSize(item.totalBytes),
          })
      : item.kind === 'folder'
        ? t('folder.summary', {
            name: item.name,
            count: item.fileCount,
            size: formatSize(item.totalBytes),
          })
        : `${item.name} · ${formatSize(item.size)}`;

  return (
    <>
      <Title c={c} onBack={onHome}>{t('send.title')}</Title>
      <Muted c={c}>{summary}</Muted>
      {skippedLinks > 0 ? (
        // Said once packing is over and kept to the end: a folder that
        // arrives without its links looks complete and may not work, and
        // nothing on the receiving side can tell why.
        <Muted c={c}>{t('send.linksSkipped', { n: skippedLinks })}</Muted>
      ) : null}
      <TransferRoute c={c} kind="send" direct={direct} />
      <Card c={c}>
        {phase === 'starting' ? <Muted c={c}>{t('receive.connecting')}</Muted> : null}
        {phase === 'preparing' ? (
          <>
            <Muted c={c}>
              {item.kind === 'bundle' ? t('files.preparing') : t('send.preparingFolder')}
            </Muted>
            <ProgressBar c={c} pct={packPct} />
            <Muted c={c}>{t('transfer.progress', { pct: packPct })}</Muted>
          </>
        ) : null}
        {phase === 'waiting' ? (
          device ? (
            <Muted c={c}>{t('paired.sendWaiting', { name: deviceLabel(device) })}</Muted>
          ) : (
            <>
              <Subtitle c={c}>{t('send.waitingForReceiver')}</Subtitle>
              <CodeBox c={c} code={code} />
              <PrimaryButton
                c={c}
                label={copied ? t('send.codeCopied') : t('send.copyCode')}
                onClick={copy}
              />
            </>
          )
        ) : null}
        {phase === 'transferring' ? (
          <>
            <Subtitle c={c}>
              {item.kind === 'text'
                ? t('send.sendingText')
                : item.kind === 'bundle'
                  ? bundleText(t as any, 'sending', item.counts)
                  : item.kind === 'folder'
                    ? t('send.sendingFolder', { name: item.name })
                    : t('send.sending', { name: item.name })}
            </Subtitle>
            <ProgressBar c={c} pct={pct} />
            <Muted c={c}>{t('transfer.progress', { pct })}</Muted>
          </>
        ) : null}
        {phase === 'done' ? (
          <>
            <Subtitle c={c}>
              {item.kind === 'text'
                ? t('send.successText')
                : item.kind === 'bundle'
                  ? bundleText(t as any, 'sent', item.counts)
                  : item.kind === 'folder'
                    ? t('send.successFolder')
                    : t('send.success')}
            </Subtitle>
            <p style={{ color: c.success, margin: 0 }}>{summary}</p>
          </>
        ) : null}
        {phase === 'error' ? (
          <>
            <Subtitle c={c}>{t('errors.title')}</Subtitle>
            <p style={{ color: c.danger, margin: 0 }}>{error}</p>
          </>
        ) : null}
        {phase === 'cancelled' ? <Muted c={c}>{t('errors.cancelled')}</Muted> : null}
        {phase === 'peerNotOpen' && device ? (
          <>
            <p style={{ color: c.danger, margin: 0 }}>
              {t('paired.notOpen', { name: deviceLabel(device) })}
            </p>
            {pairAgain ? (
              <Muted c={c}>{t('paired.pairAgainHint', { name: deviceLabel(device) })}</Muted>
            ) : null}
          </>
        ) : null}
      </Card>
      {busy ? (
        <GhostButton c={c} label={t('common.cancel')} danger onClick={cancel} />
      ) : phase === 'error' && serverErr ? (
        <>
          <PrimaryButton
            c={c}
            label={t('settings.server.change')}
            onClick={onServerSettings}
          />
          <GhostButton c={c} label={t('common.done')} onClick={onHome} />
        </>
      ) : (
        <PrimaryButton c={c} label={t('common.done')} onClick={onHome} />
      )}
    </>
  );
}

type ReceivePhase =
  | 'connecting'
  | 'confirm'
  | 'message'
  | 'conflict'
  | 'transferring'
  | 'done'
  | 'declined'
  | 'error'
  | 'cancelled';

function Receive({
  c,
  code,
  device,
  onHome,
}: {
  c: Palette;
  code?: string;
  device?: PairedDevice;
  onHome: () => void;
}) {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<ReceivePhase>('connecting');
  const [offer, setOffer] = useState<ReceiveOffer | null>(null);
  const [direct, setDirect] = useState<boolean | null>(null);
  const [pct, setPct] = useState(0);
  const [savedName, setSavedName] = useState('');
  // Where the file really landed, reported by main - the chosen folder can be
  // rejected (blank/temp path) or unavailable, in which case it is Downloads.
  const [savedDir, setSavedDir] = useState('');
  const [usedFallback, setUsedFallback] = useState(false);
  // For a loose bundle: what reached the download folder, counted there.
  const [landed, setLanded] = useState<{ saved: BundleCounts; expected: number } | null>(null);
  const [existingSize, setExistingSize] = useState(0);
  const [copiedText, setCopiedText] = useState(false);
  const [error, setError] = useState('');
  // As on the Send screen: from the third paired receive in a row that found
  // nothing.
  const [pairAgain, setPairAgain] = useState(false);
  const idRef = useRef(0);
  const cancelledRef = useRef(false);
  // Where this transfer will be saved; read once - changing the setting
  // mid-receive should not affect a transfer already on screen.
  const downloadDirRef = useRef<string | null>(loadDownloadDir());
  // A paired offer holds the pairing's turn from the moment it is found to
  // the moment it is saved, declined or abandoned (see receivePaired).
  // `undecided` is true while a file offer waits for Accept or Decline.
  const pairedRef = useRef<PairedOffer | null>(null);
  const undecidedRef = useRef(false);
  const finishPaired = () => {
    const held = pairedRef.current;
    pairedRef.current = null;
    held?.finish().catch(() => undefined);
  };
  const endPaired = () => {
    const held = pairedRef.current;
    pairedRef.current = null;
    held?.end();
  };

  useEffect(() => {
    const id = newId();
    idRef.current = id;
    handlers.set(id, (ev) => {
      if (ev.event === 'transit') {
        setDirect((ev.info ?? '').startsWith('Direct'));
      } else if (ev.event === 'progress') {
        setPct(ev.total ? Math.floor(((ev.done ?? 0) / ev.total) * 100) : 100);
      }
    });
    const gotOffer = (o: ReceiveOffer) => {
      setOffer(o);
      // Text is delivered by the time the offer reaches us - the engine
      // acknowledged it - so there is nothing to accept and no reason to ask,
      // and the exchange is complete.
      if (o.text != null) finishPaired();
      else undecidedRef.current = true;
      // The words of a message stay out of the notification: it can be read
      // over a shoulder, or on a lock screen.
      if (o.text != null) notify(t('notify.received'), t('text.title'));
      setPhase(o.text != null ? 'message' : 'confirm');
    };
    const failed = (e: unknown) => {
      if (cancelledRef.current) setPhase('cancelled');
      else {
        notify(t('notify.receiveFailed'), friendlyError(t as any, e));
        setError(friendlyError(t as any, e));
        setPhase('error');
      }
    };
    let left = false;
    if (device) {
      receivePaired(device.id, id, () => cancelledRef.current || left).then(
        (found) => {
          if (left) {
            // The screen was left while the offer was read. A message has
            // been acknowledged by then, so the exchange is complete; a file
            // is declined.
            if (found.offer.text != null) {
              found.finish().catch(() => undefined);
            } else {
              window.portalgems.reject(id).catch(() => undefined);
              found.end();
            }
            return;
          }
          pairedRef.current = found;
          gotOffer(found.offer);
        },
        (e) => {
          if (e instanceof Error && e.message === PAIRING_TIMED_OUT && !cancelledRef.current) {
            notePairedMiss(device.id).then(
              (now) => setPairAgain(shouldSuggestPairingAgain(now)),
              () => undefined
            );
            failed(new Error(t('paired.nothingFound', { name: deviceLabel(device) })));
          } else failed(e);
        }
      );
    } else if (code) {
      window.portalgems
        .requestReceive(id, code, currentServer())
        .then(gotOffer, failed);
    }
    return () => {
      left = true;
      handlers.delete(id);
      // Leaving with a paired offer still undecided declines it, so the
      // sender hears at once and the pairing's turn is free for the next
      // exchange. A file already being saved carries on, and stores its
      // completion when it is done.
      if (undecidedRef.current && pairedRef.current) {
        undecidedRef.current = false;
        window.portalgems.reject(id).catch(() => undefined);
        endPaired();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startTransfer = (overwrite: boolean) => {
    undecidedRef.current = false;
    setPhase('transferring');
    window.portalgems.acceptDownload(idRef.current, downloadDirRef.current, overwrite).then(
      ({ name, dir, fallback, bundle }) => {
        setSavedName(name);
        setSavedDir(dir);
        setUsedFallback(fallback);
        if (bundle) {
          setLanded({
            saved: { files: bundle.files, folders: bundle.folders },
            expected: bundle.expected,
          });
        }
        finishPaired();
        notify(
          t('notify.received'),
          bundle ? itemsText(t as any, { files: bundle.files, folders: bundle.folders }) : name
        );
        setPhase('done');
      },
      (e) => {
        endPaired();
        if (cancelledRef.current) setPhase('cancelled');
        else {
          notify(t('notify.receiveFailed'), friendlyError(t as any, e));
          setError(friendlyError(t as any, e));
          setPhase('error');
        }
      }
    );
  };

  // The name this offer will occupy in the download folder: the folder name
  // for directory offers, the file name otherwise (both engine-sanitized).
  const targetName = offer ? offer.folder?.dirName ?? offer.fileName : '';

  // Several files and folders sent as one: they land in the download folder
  // themselves, under their own names, so there is no single name to show
  // and none to check for a clash before accepting.
  const loose = offer?.folder?.loose ?? null;

  // A same-named entry in the download folder gets a warning first; the
  // engine sanitizes the offered name, so it is exactly the name saved.
  const accept = async () => {
    if (!offer) return;
    if (loose) {
      // Names inside a bundle are only known once it has arrived, and by
      // then nothing is asked: a taken name is kept beside, never replaced.
      startTransfer(false);
      return;
    }
    const target = await window.portalgems
      .statTarget(downloadDirRef.current, targetName)
      .catch(() => ({ exists: false, size: 0, isFolder: false }));
    if (target.exists) {
      setExistingSize(target.size);
      setPhase('conflict');
      return;
    }
    startTransfer(false);
  };

  const decline = () => {
    undecidedRef.current = false;
    window.portalgems.reject(idRef.current).catch(() => undefined);
    endPaired();
    setPhase('declined');
  };

  const cancel = () => {
    cancelledRef.current = true;
    window.portalgems.cancel(idRef.current);
  };

  const busy = phase === 'connecting' || phase === 'transferring';

  return (
    <>
      <Title c={c} onBack={onHome}>{t('receive.title')}</Title>
      <Muted c={c}>{device ? deviceLabel(device) : code}</Muted>
      <TransferRoute c={c} kind="receive" direct={direct} />
      <Card c={c}>
        {phase === 'connecting' ? (
          <Muted c={c}>
            {device
              ? t('paired.receiveWaiting', { name: deviceLabel(device) })
              : t('receive.connecting')}
          </Muted>
        ) : null}
        {phase === 'message' && offer?.text != null ? (
          <>
            <Subtitle c={c}>{t('text.received')}</Subtitle>
            <MessageBox c={c} text={offer.text} />
            <PrimaryButton
              c={c}
              label={copiedText ? t('text.copied') : t('text.copy')}
              onClick={() => {
                navigator.clipboard.writeText(offer.text ?? '');
                setCopiedText(true);
                setTimeout(() => setCopiedText(false), 1500);
              }}
            />
          </>
        ) : null}
        {phase === 'confirm' && offer ? (
          <>
            <Subtitle c={c}>
              {loose
                ? t('files.incoming')
                : offer.folder
                  ? t('receive.incomingFolder')
                  : t('receive.incoming')}
            </Subtitle>
            <p style={{ color: c.text, margin: 0 }}>
              {loose
                ? bundleText(t as any, 'summary', loose, {
                    size: formatSize(offer.folder?.numBytes ?? 0),
                  })
                : offer.folder
                ? t('folder.summary', {
                    name: offer.folder.dirName,
                    count: offer.folder.numFiles,
                    size: formatSize(offer.folder.numBytes),
                  })
                : `${offer.fileName} · ${formatSize(offer.fileSize)}`}
            </p>
            <Muted c={c}>
              {loose
                ? t('files.acceptQuestion')
                : offer.folder
                  ? t('receive.acceptQuestionFolder')
                  : t('receive.acceptQuestion')}
            </Muted>
            <PrimaryButton c={c} label={t('common.accept')} onClick={accept} />
            <GhostButton c={c} label={t('common.decline')} danger onClick={decline} />
          </>
        ) : null}
        {phase === 'conflict' && offer ? (
          <>
            <Subtitle c={c}>
              {offer.folder ? t('receive.existsTitleFolder') : t('receive.existsTitle')}
            </Subtitle>
            <p style={{ color: c.text, margin: 0 }}>
              {t(offer.folder ? 'receive.existsBodyFolder' : 'receive.existsBody', {
                name: targetName,
                size: formatSize(existingSize),
              })}
            </p>
            <PrimaryButton
              c={c}
              label={t('receive.keepBoth')}
              onClick={() => startTransfer(false)}
            />
            <GhostButton
              c={c}
              label={t('receive.overwrite')}
              danger
              onClick={() => startTransfer(true)}
            />
            <GhostButton c={c} label={t('common.decline')} onClick={decline} />
          </>
        ) : null}
        {phase === 'transferring' ? (
          <>
            <Subtitle c={c}>
              {loose
                ? bundleText(t as any, 'receiving', loose)
                : offer?.folder
                  ? t('receive.receivingFolder')
                  : t('receive.receiving')}
            </Subtitle>
            <ProgressBar c={c} pct={pct} />
            <Muted c={c}>{t('transfer.progress', { pct })}</Muted>
          </>
        ) : null}
        {phase === 'done' && landed ? (
          <>
            {/* One line says it all for a bundle: what was saved, and where.
                If the disk filled during the last step it says how many made
                it, in the colour of a problem and not of a success. */}
            <p
              style={{
                color:
                  landed.saved.files + landed.saved.folders < landed.expected
                    ? c.danger
                    : c.success,
                margin: 0,
              }}>
              {savedBundleText(t as any, {
                saved: landed.saved,
                expected: landed.expected,
                folder: downloadDirRef.current && !usedFallback ? savedDir : null,
              })}
            </p>
            {usedFallback ? <Muted c={c}>{t('files.folderFallback')}</Muted> : null}
          </>
        ) : null}
        {phase === 'done' && !landed ? (
          <>
            <Subtitle c={c}>
              {offer?.folder ? t('receive.successFolder') : t('receive.success')}
            </Subtitle>
            <p style={{ color: c.success, margin: 0 }}>
              {downloadDirRef.current && !usedFallback
                ? t('receive.savedAsIn', { name: savedName, folder: savedDir })
                : t('receive.savedAs', { name: savedName })}
            </p>
            {usedFallback ? <Muted c={c}>{t('receive.folderFallback')}</Muted> : null}
          </>
        ) : null}
        {phase === 'declined' ? <Muted c={c}>{t('receive.declined')}</Muted> : null}
        {phase === 'error' ? (
          <>
            <Subtitle c={c}>{t('errors.title')}</Subtitle>
            <p style={{ color: c.danger, margin: 0 }}>{error}</p>
            {pairAgain && device ? (
              <Muted c={c}>{t('paired.pairAgainHint', { name: deviceLabel(device) })}</Muted>
            ) : null}
          </>
        ) : null}
        {phase === 'cancelled' ? <Muted c={c}>{t('errors.cancelled')}</Muted> : null}
      </Card>
      {busy ? (
        <GhostButton c={c} label={t('common.cancel')} danger onClick={cancel} />
      ) : phase === 'confirm' || phase === 'conflict' ? null : (
        <PrimaryButton c={c} label={t('common.done')} onClick={onHome} />
      )}
    </>
  );
}

type PairPhase = 'menu' | 'hosting' | 'showing' | 'working' | 'done' | 'error';

function Pair({
  c,
  onHome,
  onSend,
  onReceiveFrom,
}: {
  c: Palette;
  onHome: () => void;
  onSend: (item: SendItem, device: PairedDevice) => void;
  onReceiveFrom: (device: PairedDevice) => void;
}) {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<PairPhase>('menu');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [payloadText, setPayloadText] = useState('');
  const [pairCode, setPairCode] = useState('');
  const [entry, setEntry] = useState('');
  const [peer, setPeer] = useState<PairedDevice | null>(null);
  const [label, setLabel] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const cancelledRef = useRef(false);
  const idRef = useRef(0);

  useEffect(
    () => () => {
      handlers.delete(idRef.current);
    },
    []
  );

  // An earlier pairing that may be this same device, paired again: asked
  // about on the success card, since only the user can tell.
  const [earlier, setEarlier] = useState<PairedDevice | null>(null);
  const succeed = (device: PairedDevice) => {
    setPeer(device);
    setPhase('done');
    earlierPairingFor(device).then(setEarlier, () => undefined);
  };

  // The rename offered on the success card is saved as it is typed, so every
  // way off this screen - Done, the back arrow, straight into a first
  // transfer - keeps it. The saves are chained because each one rewrites the
  // whole device list.
  const saving = useRef<Promise<void>>(Promise.resolve());
  const rename = (value: string) => {
    setLabel(value);
    if (!peer) return;
    const id = peer.id;
    saving.current = saving.current
      .then(() => renameDevice(id, value))
      .catch(() => undefined);
  };
  // The device as stored, rename included, for a transfer started from here.
  const storedPeer = async (device: PairedDevice) => {
    await saving.current;
    return (await loadDevices()).find((d) => d.id === device.id) ?? device;
  };
  const shownName = peer ? label.trim() || peer.name : '';

  // Chained behind the renames, so a name typed a moment ago is stored
  // before the earlier entry is dropped - and wins over the one it carried.
  const replaceEarlier = () => {
    if (!peer || !earlier) return;
    const { id } = peer;
    const carried = earlier.label?.trim() ?? '';
    setEarlier(null);
    saving.current = saving.current
      .then(() => replaceEarlierPairing(id, earlier.id))
      .then(() => chats.remove(earlier.id))
      .catch(() => undefined);
    if (label.trim().length === 0 && carried.length > 0) setLabel(carried);
  };

  const sendFirst = async (device: PairedDevice) => {
    const picked = await window.portalgems.pickFiles(loadLastSendDir());
    if (!picked) return;
    rememberSendLocation(picked.kind === 'bundle' ? picked.paths[0] : picked.path);
    onSend(picked, await storedPeer(device));
  };
  const fail = (e: unknown) => {
    setError(friendlyError(t as any, e));
    setPhase('error');
  };
  const failWith = (message: string) => {
    setError(message);
    setPhase('error');
  };

  // Once the other device holds the payload - however it got there - this
  // side waits for its handshake on the codes derived from the secret. The
  // same wait serves the QR path and the code path; only how long it lasts
  // differs (see PAIRING_SHOW_TIMEOUT_MS).
  const awaitHandshake = (payload: PairingPayload, timeoutMs?: number) => {
    const id = newId();
    idRef.current = id;
    waitForPairingAsDisplayer(payload, id, () => cancelledRef.current, timeoutMs).then(
      (device) => succeed(device),
      (e) => {
        if (!cancelledRef.current) fail(e);
      }
    );
  };

  // Pair over a code: allocate an ordinary wormhole code and send the encoded
  // payload through it as a text message. When that send completes the other
  // device has the payload, exactly as if it had scanned the QR code.
  const hostWithCode = async () => {
    const myName = await myDeviceName();
    const payload = createPairingPayload(myName);
    const id = newId();
    idRef.current = id;
    setPairCode('');
    setPhase('hosting');
    handlers.set(id, (ev) => {
      if (ev.event === 'code') setPairCode(ev.code ?? '');
    });
    try {
      await window.portalgems.sendText(
        id,
        encodePairingPayload(payload),
        undefined,
        currentServer()
      );
    } catch (e) {
      handlers.delete(id);
      if (!cancelledRef.current) fail(e);
      return;
    }
    handlers.delete(id);
    setPhase('working');
    awaitHandshake(payload);
  };

  const show = async () => {
    const myName = await myDeviceName();
    const payload = createPairingPayload(myName);
    const encoded = encodePairingPayload(payload);
    setPayloadText(encoded);
    setQrDataUrl(await QRCodeLib.toDataURL(encoded, { margin: 1, width: 260 }));
    setPhase('showing');
    // The wait starts as the invitation appears, so it has to allow for the
    // other device taking its time to scan it, or to get the text across.
    awaitHandshake(payload, PAIRING_SHOW_TIMEOUT_MS);
  };

  // The payload is in hand - pasted, or received over a code. Send our name
  // back over the derived code and store the pairing.
  const completeWith = async (payload: PairingPayload) => {
    const myName = await myDeviceName();
    const id = newId();
    idRef.current = id;
    // Don't wait forever if the other side stopped listening.
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      window.portalgems.cancel(id);
    }, 60_000);
    completePairingAsScanner(payload, myName, id)
      .then(
        (device) => succeed(device),
        (e) => {
          if (timedOut) failWith(t('pair.peerStoppedWaiting', { name: payload.name }));
          else if (!cancelledRef.current) fail(e);
        }
      )
      .finally(() => clearTimeout(timer));
  };

  // One field takes either a wormhole code or a pasted payload.
  const join = async () => {
    const input = classifyPairingInput(entry);
    if (!input) {
      failWith(t('pair.invalidPayload'));
      return;
    }
    setPhase('working');
    if (input.kind === 'payload') {
      completeWith(input.payload);
      return;
    }
    const id = newId();
    idRef.current = id;
    let offer;
    try {
      offer = await window.portalgems.requestReceive(id, input.code, currentServer());
    } catch (e) {
      if (!cancelledRef.current) fail(e);
      return;
    }
    // Someone offered a file on this code. Decline it so their side fails
    // cleanly instead of waiting, and say what went wrong here.
    if (offer.text == null) {
      window.portalgems.reject(id).catch(() => undefined);
      failWith(t('pair.notAnInvitation'));
      return;
    }
    const payload = parsePairingPayload(offer.text);
    if (!payload) {
      failWith(t('pair.notAnInvitation'));
      return;
    }
    completeWith(payload);
  };

  const copy = (value: string) => {
    navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const cancelAndBack = () => {
    cancelledRef.current = true;
    window.portalgems.cancel(idRef.current);
    onHome();
  };

  return (
    <>
      <Title c={c} onBack={onHome}>{t('pair.title')}</Title>
      {phase === 'menu' ? (
        <>
          <Card c={c}>
            <PrimaryButton c={c} label={t('pair.codeButton')} onClick={hostWithCode} />
            <GhostButton c={c} label={t('pair.showButton')} onClick={show} />
          </Card>
          <Card c={c}>
            <TextInput
              c={c}
              value={entry}
              onChange={setEntry}
              onEnter={() => {
                if (classifyPairingInput(entry) !== null) void join();
              }}
              placeholder={t('pair.entryPlaceholder')}
            />
            <PrimaryButton
              c={c}
              label={t('pair.entryButton')}
              onClick={join}
              disabled={classifyPairingInput(entry) === null}
            />
          </Card>
        </>
      ) : null}
      {phase === 'hosting' ? (
        <Card c={c}>
          {pairCode ? (
            <>
              <Muted c={c}>{t('pair.codeHint')}</Muted>
              <CodeBox c={c} code={pairCode} />
              <PrimaryButton
                c={c}
                label={copied ? t('send.codeCopied') : t('send.copyCode')}
                onClick={() => copy(pairCode)}
              />
              <Muted c={c}>{t('pair.hostWaiting')}</Muted>
            </>
          ) : (
            <Muted c={c}>{t('receive.connecting')}</Muted>
          )}
        </Card>
      ) : null}
      {phase === 'showing' ? (
        <Card c={c}>
          <Muted c={c}>{t('pair.showHint')}</Muted>
          <div style={{ textAlign: 'center' }}>
            <img
              src={qrDataUrl}
              alt="pairing QR"
              style={{ background: '#fff', borderRadius: 8, padding: 8 }}
            />
          </div>
          <PrimaryButton
            c={c}
            label={copied ? t('pair.copied') : t('pair.copyPayload')}
            onClick={() => copy(payloadText)}
          />
          <Muted c={c}>{t('pair.waiting')}</Muted>
        </Card>
      ) : null}
      {phase === 'working' ? (
        <Card c={c}>
          <Muted c={c}>{t('pair.waiting')}</Muted>
        </Card>
      ) : null}
      {phase === 'done' && peer ? (
        <>
          <Card c={c}>
            <Subtitle c={c}>{t('pair.success', { name: shownName })}</Subtitle>
            <Muted c={c}>{t('pair.successHint')}</Muted>
            <Muted c={c}>{t('pair.renamePrompt')}</Muted>
            <TextInput
              c={c}
              value={label}
              onChange={rename}
              placeholder={peer.name}
              monospace={false}
            />
          </Card>
          {earlier ? (
            <Card c={c}>
              <Muted c={c}>{t('pair.sameName', { name: deviceLabel(earlier) })}</Muted>
              <GhostButton c={c} label={t('pair.sameNameReplace')} onClick={replaceEarlier} />
              <GhostButton c={c} label={t('pair.sameNameKeep')} onClick={() => setEarlier(null)} />
            </Card>
          ) : null}
          <Card c={c}>
            <Muted c={c}>{t('pair.firstHint')}</Muted>
            <PrimaryButton
              c={c}
              label={t('pair.sendFirst', { name: shownName })}
              onClick={() => void sendFirst(peer)}
            />
            <GhostButton
              c={c}
              label={t('pair.receiveFirst', { name: shownName })}
              onClick={() => void storedPeer(peer).then(onReceiveFrom)}
            />
          </Card>
        </>
      ) : null}
      {phase === 'error' ? (
        <Card c={c}>
          <Subtitle c={c}>{t('errors.title')}</Subtitle>
          <p style={{ color: c.danger, margin: 0 }}>{error}</p>
        </Card>
      ) : null}
      {phase === 'done' ? (
        <GhostButton c={c} label={t('common.done')} onClick={onHome} />
      ) : phase === 'error' ? (
        <PrimaryButton c={c} label={t('common.done')} onClick={onHome} />
      ) : (
        <GhostButton c={c} label={t('common.cancel')} danger onClick={cancelAndBack} />
      )}
    </>
  );
}

const LANGUAGE_LABELS: Record<string, string> = {
  en: 'English',
  de: 'Deutsch',
  bs: 'Bosanski',
  ru: 'Русский',
  fr: 'Français',
  es: 'Español',
};

function Settings({
  c,
  themeName,
  onTheme,
  onHome,
  onExplainChat,
  section,
}: {
  c: Palette;
  themeName: ThemeName;
  onTheme: (name: ThemeName) => void;
  onHome: () => void;
  onExplainChat: () => void;
  /** What to show first. `chat` also opens what is said before switching it
   *  on, if it is off. */
  section?: 'server' | 'chat';
}) {
  const { t, i18n } = useTranslation();
  const [server, setServer] = useState<ServerSettings>(() => loadServerSettings());
  const [downloadDir, setDownloadDir] = useState<string | null>(() => loadDownloadDir());
  // The typed value, kept as typed while editing; what gets stored is
  // sanitized on the way out, so the field never fights the user mid-word.
  const [deviceName, setDeviceName] = useState<string>(() => loadDeviceNameOverride());
  const [hostName, setHostName] = useState<string>('');

  useEffect(() => {
    defaultDeviceName().then(setHostName);
  }, []);

  const chooseDownloadDir = async () => {
    const dir = await window.portalgems.pickDirectory();
    if (!dir) return;
    saveDownloadDir(dir);
    setDownloadDir(dir);
  };
  const resetDownloadDir = () => {
    saveDownloadDir(null);
    setDownloadDir(null);
  };

  // Deep-link target: scroll to the server section when arriving from the
  // send-screen "Change server" shortcut, and to the chat section from a chat
  // that is switched off or from the page about it.
  const serverRef = useRef<HTMLDivElement>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target = section === 'server' ? serverRef : section === 'chat' ? chatRef : null;
    target?.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [section]);

  const updateServer = (next: ServerSettings) => {
    setServer(next);
    saveServerSettings(next);
  };
  const chooseServer = (choice: ServerChoice) =>
    updateServer({ ...server, choice });

  // First-visit helper: shown once until dismissed; reopenable via the info button.
  const [helpSeen, setHelpSeen] = useState(
    () => localStorage.getItem('pg-server-help-seen') === '1'
  );
  const [helpOpen, setHelpOpen] = useState(false);
  const dismissHelp = () => {
    setHelpSeen(true);
    setHelpOpen(false);
    localStorage.setItem('pg-server-help-seen', '1');
  };
  const showHelp = !helpSeen || helpOpen;

  const chooseLanguage = (lng: string) => {
    setLanguage(lng);
    localStorage.setItem('pg-language', lng);
  };

  const [notifications, setNotifications] = useState(loadNotificationsEnabled);
  const toggleNotifications = () => {
    saveNotificationsEnabled(!notifications);
    setNotifications(!notifications);
  };

  // Follows the server as it is changed further down.
  const [chatEnabled, setChatEnabled] = useState(loadChatEnabled);
  const [chatWarning, setChatWarning] = useState(section === 'chat');
  const chat = chatState(chatEnabled, server);
  const switchChat = (enabled: boolean) => {
    saveChatEnabled(enabled);
    setChatEnabled(enabled);
    if (!enabled) chats.forgetAll();
    setChatWarning(false);
  };

  const row = (selected: boolean): React.CSSProperties => ({
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    border: `1px solid ${selected ? c.primary : c.border}`,
    background: selected ? c.codeBg : 'transparent',
    borderRadius: 10,
    padding: `${spacing(2.5)}px ${spacing(3)}px`,
    cursor: 'pointer',
  });

  return (
    <>
      <Title c={c} onBack={onHome}>{t('settings.title')}</Title>
      <Card c={c}>
        <Subtitle c={c}>{t('settings.language')}</Subtitle>
        <Dropdown
          c={c}
          value={i18n.language}
          onChange={chooseLanguage}
          options={SUPPORTED_LANGUAGES.map((lng) => ({
            value: lng,
            label: LANGUAGE_LABELS[lng],
          }))}
        />
      </Card>
      <Card c={c}>
        <Subtitle c={c}>{t('settings.theme')}</Subtitle>
        {THEME_NAMES.map((name) => (
          <div key={name} style={row(themeName === name)} {...pressable(() => onTheme(name))}>
            <span style={{ display: 'flex', alignItems: 'center', gap: spacing(2.5) }}>
              <span
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: 9,
                  background: themes[name].light.primary,
                }}
              />
              <span style={{ color: c.text }}>{t(`settings.themes.${name}`)}</span>
            </span>
            {themeName === name ? (
              <span style={{ color: c.primary, fontWeight: 700 }}>✓</span>
            ) : null}
          </div>
        ))}
      </Card>
      <Card c={c}>
        <Subtitle c={c}>{t('settings.deviceName.title')}</Subtitle>
        <Muted c={c}>{t('settings.deviceName.hint')}</Muted>
        <TextInput
          c={c}
          value={deviceName}
          /* Saved as it is typed rather than only on blur, so a window closed
           * or a screen left mid-edit keeps the name. The field keeps what
           * was typed; what is stored is the sanitized form. */
          onChange={(v) => {
            setDeviceName(v);
            saveDeviceNameOverride(v);
          }}
          onBlur={() => setDeviceName(saveDeviceNameOverride(deviceName))}
          placeholder={hostName || t('settings.deviceName.placeholder')}
          monospace={false}
        />
        {deviceName.trim().length === 0 && hostName ? (
          <Muted c={c}>{t('settings.deviceName.defaultLabel', { name: hostName })}</Muted>
        ) : null}
        {deviceName.trim().length > 0 ? (
          <GhostButton
            c={c}
            label={t('settings.deviceName.reset')}
            onClick={() => {
              saveDeviceNameOverride('');
              setDeviceName('');
            }}
          />
        ) : null}
      </Card>
      <Card c={c}>
        <Subtitle c={c}>{t('settings.downloads.title')}</Subtitle>
        <Muted c={c}>{t('settings.downloads.hint')}</Muted>
        <div style={{ ...row(false), cursor: 'default' }}>
          <span
            style={{
              color: c.text,
              fontFamily: downloadDir ? 'monospace' : undefined,
              fontSize: downloadDir ? fontSize.small : undefined,
              overflowWrap: 'anywhere',
            }}>
            {downloadDir ?? t('settings.downloads.defaultLabel')}
          </span>
        </div>
        <PrimaryButton
          c={c}
          label={t('settings.downloads.choose')}
          onClick={chooseDownloadDir}
        />
        {downloadDir ? (
          <GhostButton
            c={c}
            label={t('settings.downloads.reset')}
            onClick={resetDownloadDir}
          />
        ) : null}
      </Card>
      <Card c={c}>
        <Subtitle c={c}>{t('settings.notifications.title')}</Subtitle>
        <Muted c={c}>{t('settings.notifications.hint')}</Muted>
        <div
          aria-checked={notifications}
          style={row(notifications)}
          {...pressable(toggleNotifications, 'switch')}>
          <span style={{ color: c.text }}>{t('settings.notifications.title')}</span>
          <span style={{ color: notifications ? c.primary : c.textMuted }}>
            {t(notifications ? 'settings.notifications.on' : 'settings.notifications.off')}
          </span>
        </div>
      </Card>
      <div ref={chatRef} style={{ scrollMarginTop: spacing(16) }}>
      <Card c={c}>
        <Subtitle c={c}>{t('settings.chat.title')}</Subtitle>
        <Muted c={c}>{t('settings.chat.hint')}</Muted>
        {chat === 'public-server' ? (
          <>
            <div
              role="switch"
              aria-checked={false}
              aria-disabled
              style={{ ...row(false), cursor: 'default' }}>
              <span style={{ color: c.textMuted }}>{t('settings.chat.title')}</span>
              <span style={{ color: c.textMuted }}>{t('settings.chat.unavailable')}</span>
            </div>
            <Muted c={c}>{t('settings.chat.publicServer')}</Muted>
          </>
        ) : chat === 'off' && chatWarning ? (
          <div
            style={{
              border: `1px solid ${c.primary}`,
              background: c.codeBg,
              borderRadius: 10,
              padding: spacing(3),
              display: 'flex',
              flexDirection: 'column',
              gap: spacing(3),
            }}>
            <div style={{ color: c.text, fontWeight: 700 }}>{t('settings.chat.before')}</div>
            {CHAT_WARNINGS.map((key) => (
              <div key={key} style={{ color: c.text, fontSize: fontSize.small, lineHeight: 1.5 }}>
                <div style={{ fontWeight: 700 }}>{t(`settings.chat.warnings.${key}.title`)}</div>
                {t(`settings.chat.warnings.${key}.body`)}
              </div>
            ))}
            <PrimaryButton c={c} label={t('settings.chat.enable')} onClick={() => switchChat(true)} />
            <GhostButton c={c} label={t('explainChat.title')} onClick={onExplainChat} />
            <GhostButton c={c} label={t('common.cancel')} onClick={() => setChatWarning(false)} />
          </div>
        ) : (
          <div
            aria-checked={chat === 'on'}
            style={row(chat === 'on')}
            {...pressable(
              () => (chat === 'on' ? switchChat(false) : setChatWarning(true)),
              'switch'
            )}>
            <span style={{ color: c.text }}>{t('settings.chat.title')}</span>
            <span style={{ color: chat === 'on' ? c.primary : c.textMuted }}>
              {t(chat === 'on' ? 'settings.chat.on' : 'settings.chat.off')}
            </span>
          </div>
        )}
        {chat === 'off' ? null : (
          <GhostButton c={c} label={t('explainChat.title')} onClick={onExplainChat} />
        )}
      </Card>
      </div>
      <div ref={serverRef} style={{ scrollMarginTop: spacing(16) }}>
      <Card c={c}>
        <div
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <Subtitle c={c}>{t('settings.server.title')}</Subtitle>
          <span
            {...pressable(() => setHelpOpen(true))}
            aria-label={t('explain.choosingTitle')}
            title={t('explain.choosingTitle')}
            style={{ color: c.primary, fontWeight: 700, cursor: 'pointer', fontSize: fontSize.subtitle }}>
            ⓘ
          </span>
        </div>
        <Muted c={c}>{t('settings.server.hint')}</Muted>
        {showHelp ? (
          <div
            style={{
              border: `1px solid ${c.primary}`,
              background: c.codeBg,
              borderRadius: 10,
              padding: spacing(3),
              marginTop: spacing(1),
            }}>
            <div style={{ color: c.text, fontWeight: 700, marginBottom: spacing(1.5) }}>
              {t('explain.choosingTitle')}
            </div>
            <div style={{ color: c.text, fontSize: fontSize.small, lineHeight: 1.5 }}>
              {t('explain.choosingBody')}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: spacing(2) }}>
              <span
                {...pressable(dismissHelp)}
                style={{ color: c.primary, fontWeight: 700, cursor: 'pointer' }}>
                {t('common.gotIt')}
              </span>
            </div>
          </div>
        ) : null}
        {availableServerChoices().map((choice) => {
          const key =
            choice === 'public'
              ? 'choicePublic'
              : choice === 'portalgems'
                ? 'choicePortalgems'
                : 'choiceCustom';
          return (
            <div
              key={choice}
              style={row(server.choice === choice)}
              {...pressable(() => chooseServer(choice))}
            >
              <span style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ color: c.text }}>{t(`settings.server.${key}`)}</span>
                <span style={{ color: c.textMuted, fontSize: fontSize.small }}>
                  {t(`settings.server.${key}Hint`)}
                </span>
              </span>
              {server.choice === choice ? (
                <span style={{ color: c.primary, fontWeight: 700 }}>✓</span>
              ) : null}
            </div>
          );
        })}
        {server.choice === 'custom' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing(2) }}>
            <Muted c={c}>{t('settings.server.leaveBlankHint')}</Muted>
            <span style={{ color: c.textMuted, fontSize: fontSize.small }}>
              {t('settings.server.rendezvousLabel')}
            </span>
            <TextInput
              c={c}
              value={server.customRendezvousUrl ?? ''}
              onChange={(v) => updateServer({ ...server, customRendezvousUrl: v })}
              placeholder="wss://relay.example/v1"
            />
            <span style={{ color: c.textMuted, fontSize: fontSize.small }}>
              {t('settings.server.transitLabel')}
            </span>
            <TextInput
              c={c}
              value={server.customTransitUrl ?? ''}
              onChange={(v) => updateServer({ ...server, customTransitUrl: v })}
              placeholder="tcp://transit.example:4001"
            />
            {!isCustomServerUsable(server) ? (
              <span style={{ color: c.danger, fontSize: fontSize.small }}>
                {t('settings.server.invalidUrl')}
              </span>
            ) : null}
          </div>
        ) : null}
      </Card>
      </div>
      <PrimaryButton c={c} label={t('common.done')} onClick={onHome} />
    </>
  );
}

const EXPLAIN_SECTIONS = ['codes', 'e2e', 'direct', 'servers', 'choosing', 'pairing', 'limits'] as const;

// What the app can do, as opposed to Explain's how and why. A feature a user
// could miss belongs here; 'drop' is this platform's own entry, where the
// phone has 'share'.
const GUIDE_SECTIONS = [
  'send',
  'multi',
  'receive',
  'pair',
  'devices',
  'chat',
  'drop',
  'settings',
  'server',
  'wormhole',
  'trouble',
] as const;

function Guide({ c, onHome }: { c: Palette; onHome: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <Title c={c} onBack={onHome}>{t('guide.title')}</Title>
      <Muted c={c}>{t('guide.intro')}</Muted>
      {GUIDE_SECTIONS.map((key) => (
        <Card key={key} c={c}>
          <Subtitle c={c}>{t(`guide.${key}Title`)}</Subtitle>
          <Muted c={c}>{t(`guide.${key}Body`)}</Muted>
        </Card>
      ))}
      <PrimaryButton c={c} label={t('common.done')} onClick={onHome} />
    </>
  );
}

// The license notice the GPL asks for, where the source is, and what the app
// is built on. The address is shown as text to select and copy, not as a
// link: this window never navigates anywhere (see main.ts).
function About({ c, onHome }: { c: Palette; onHome: () => void }) {
  const { t } = useTranslation();
  const [version, setVersion] = useState('');
  useEffect(() => {
    window.portalgems.version().then(setVersion, () => undefined);
  }, []);
  const selectable: React.CSSProperties = {
    color: c.text,
    fontFamily: 'monospace',
    fontSize: fontSize.small,
    overflowWrap: 'anywhere',
    userSelect: 'text',
  };
  return (
    <>
      <Title c={c} onBack={onHome}>{t('about.title')}</Title>
      {version ? <Muted c={c}>{t('about.version', { version })}</Muted> : null}
      <Card c={c}>
        <Subtitle c={c}>{t('about.licenseTitle')}</Subtitle>
        <Muted c={c}>{t('about.licenseBody')}</Muted>
      </Card>
      <Card c={c}>
        <Subtitle c={c}>{t('about.sourceTitle')}</Subtitle>
        <Muted c={c}>{t('about.sourceBody')}</Muted>
        <div style={selectable}>{SOURCE_URL}</div>
      </Card>
      <Card c={c}>
        <Subtitle c={c}>{t('about.privacyTitle')}</Subtitle>
        <Muted c={c}>{t('about.privacyBody')}</Muted>
      </Card>
      <Card c={c}>
        <Subtitle c={c}>{t('about.termsTitle')}</Subtitle>
        <Muted c={c}>{t('about.termsBody')}</Muted>
      </Card>
      <Card c={c}>
        <Subtitle c={c}>{t('about.componentsTitle')}</Subtitle>
        <Muted c={c}>{t('about.componentsBody')}</Muted>
        <div style={{ ...selectable, color: c.textMuted, whiteSpace: 'pre-wrap' }}>
          {COMPONENTS.desktop.map(componentLine).join('\n')}
        </div>
      </Card>
      <PrimaryButton c={c} label={t('common.done')} onClick={onHome} />
    </>
  );
}

/** How transfers work, or how chat does: two pages of the same kind. */
function Explain({
  c,
  chat,
  onHome,
  onChat,
}: {
  c: Palette;
  chat?: boolean;
  onHome: () => void;
  /** To the page about chat, from the other one. */
  onChat?: () => void;
}) {
  const { t } = useTranslation();
  const page = chat ? 'explainChat' : 'explain';
  return (
    <>
      <Title c={c} onBack={onHome}>{t(`${page}.title`)}</Title>
      <Muted c={c}>{t(`${page}.intro`)}</Muted>
      {(chat ? CHAT_EXPLAINED : EXPLAIN_SECTIONS).map((key) => (
        <Card key={key} c={c}>
          <Subtitle c={c}>{t(`${page}.${key}Title`)}</Subtitle>
          <Muted c={c}>{t(`${page}.${key}Body`)}</Muted>
        </Card>
      ))}
      {onChat ? <GhostButton c={c} label={t('explainChat.title')} onClick={onChat} /> : null}
      <PrimaryButton c={c} label={t('common.done')} onClick={onHome} />
    </>
  );
}

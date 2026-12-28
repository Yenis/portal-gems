import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import Clipboard from '@react-native-clipboard/clipboard';
import { sendFile, sendText, sendZipAsFolder } from 'wormhole-rn';
import {
  bundleName,
  bundleText,
  deviceLabel,
  itemsText,
  currentBucket,
  deriveCode,
  fontSize,
  nextSendAttempt,
  parseSendAttempts,
  spacing,
  withSendFinished,
  withSendStarted,
  PAIRED_SEND_TIMEOUT_MS,
  SEND_ATTEMPTS_KEY,
  type BundleCounts,
  type PairedDevice,
  shouldSuggestPairingAgain,
  type SendAttempts,
} from '@portalgems/core';
import {
  Card,
  CodeBox,
  GhostButton,
  Muted,
  PrimaryButton,
  ProgressBar,
  Subtitle,
  Title,
  TransferRoute,
} from '../components';
import { friendlyError, isServerUnreachableError } from '../errors';
import { notify } from '../notify';
import {
  deleteFile,
  formatSize,
  getSetting,
  onPackProgress,
  setSetting,
  withTransferService,
  zipTreeToStaging,
  zipUrisToStaging,
  type SendItem,
  type ZippedBundle,
  type ZippedFolder,
} from '../native';
import { currentServer } from '../server';
import { notePairedMiss, sendPaired } from '../pairing';
import { useTheme } from '../theme';

type Phase =
  | 'starting'
  | 'preparing'
  | 'waiting'
  | 'transferring'
  | 'done'
  | 'error'
  | 'cancelled'
  | 'peerNotOpen';

export default function SendScreen({
  item,
  device,
  onHome,
  onServerSettings,
}: {
  item: SendItem;
  device?: PairedDevice;
  onHome: () => void;
  onServerSettings: () => void;
}) {
  const { t } = useTranslation();
  const c = useTheme();
  // A bundle from this phone is files only: the picker and the share sheet
  // hand over files, never folders.
  const bundleCounts: BundleCounts = {
    files: item.kind === 'bundle' ? item.uris.length : 0,
    folders: 0,
  };
  const itemsLabel = itemsText(t as any, bundleCounts);
  // What a notification calls this transfer.
  const what =
    item.kind === 'text' ? t('text.title') : item.kind === 'bundle' ? itemsLabel : item.name;
  const [phase, setPhase] = useState<Phase>('starting');
  const [code, setCode] = useState('');
  const [direct, setDirect] = useState<boolean | null>(null);
  const [pct, setPct] = useState(0);
  // Null until packing has said how far it has got - a bundle whose sizes
  // are unknown never does, and then shows no bar.
  const [packPct, setPackPct] = useState<number | null>(null);
  const [folderStats, setFolderStats] = useState<ZippedFolder | null>(null);
  const [bundleStats, setBundleStats] = useState<ZippedBundle | null>(null);
  const [error, setError] = useState('');
  // From the third paired transfer in a row that never met (see
  // shouldSuggestPairingAgain): two devices out of step look exactly like
  // one that is not open.
  const [pairAgain, setPairAgain] = useState(false);
  const [serverErr, setServerErr] = useState(false);
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    abortRef.current = controller;
    let cancelled = false;
    let timedOut = false;
    let connected = false;

    // Paired sends: the code is derived, never typed. If the peer doesn't
    // pick up within the timeout, give up with a "device not open" message.
    // The timer is armed when the wormhole work starts - for folders that is
    // AFTER zipping, so a slow zip cannot eat into the peer's window.
    //
    // Which of the bucket's codes to use is decided in `choosePairedCode`,
    // once the marker left by the previous send has been read. The wait
    // ends when the two meet, at the handshake.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const armPairedTimeout = () => {
      if (timer) return;
      timer = setTimeout(() => {
        if (!connected) {
          timedOut = true;
          controller.abort();
        }
      }, PAIRED_SEND_TIMEOUT_MS);
    };

    // Packing a large folder takes long enough to switch to another app -
    // or to the other device, where Receive must be tapped only now that
    // there is something to receive. Shown only while this app is in the
    // background, like every notification.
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
    const listener = {
      // Only a send on a fresh code reports one; a paired send knows its
      // code, and says it is waiting through `onWaiting` below.
      onCode: (value: string) => {
        setCode(value);
        setPhase('waiting');
        notifyReady();
      },
      onTransit: (info: string) => {
        connected = true;
        setDirect(info.startsWith('Direct'));
        setPhase('transferring');
      },
      onProgress: (done: bigint, total: bigint) => {
        setPct(total === 0n ? 100 : Number((done * 100n) / total));
      },
    };

    const stopPackProgress = onPackProgress((done, total) =>
      setPackPct(total > 0 ? Math.floor((done / total) * 100) : 100)
    );

    void (async () => {
    const server = await currentServer();
    // A send that does not finish leaves its claim on the nameplate until the
    // bucket rolls over, so the code it used is spent. The marker written
    // here says which one that is; it is cleared only when the send
    // completes, so a crash, a cancel and a timeout all push the next send on
    // to the following code.
    let attempts: SendAttempts = {};
    // The code is chosen just before it is claimed - after zipping, for a
    // folder or a bundle, and in the pairing's turn - and not when the
    // screen opens. A paired code belongs to a five-minute bucket and a
    // receiver looks one bucket back at most, so a code chosen before a long
    // zip could be one nobody looks for any more by the time it is claimed.
    // And it comes from the secret as stored then, which the last transfer
    // may have moved on.
    const choosePairedCode = async (now: PairedDevice): Promise<string> => {
      attempts = parseSendAttempts(await getSetting(SEND_ATTEMPTS_KEY).catch(() => null));
      const attempt = nextSendAttempt(attempts, now.id);
      attempts = withSendStarted(attempts, now.id, attempt);
      await setSetting(SEND_ATTEMPTS_KEY, JSON.stringify(attempts)).catch(
        () => undefined
      );
      return deriveCode(now.secret, currentBucket(), attempt);
    };
    // A folder or a bundle is zipped into app storage first (Rust cannot read
    // content:// URIs), then sent as a protocol-v1 directory offer with the
    // stats counted while zipping. A bundle's offer is marked loose, so a
    // PortalGems receiver puts its files in its receive folder and any other
    // client saves a folder under the bundle's name; one real folder has no
    // marker, so it arrives as a folder.
    const zipItem = async () => {
      if (item.kind === 'bundle') {
        setPhase('preparing');
        const zipped = await zipUrisToStaging(item.uris, item.names);
        setBundleStats(zipped);
        return {
          path: zipped.path,
          dirName: bundleName(t as any, bundleCounts),
          numFiles: BigInt(zipped.fileCount),
          numBytes: BigInt(zipped.totalBytes),
          loose: { files: BigInt(bundleCounts.files), folders: BigInt(bundleCounts.folders) },
        };
      }
      if (item.kind === 'folder') {
        setPhase('preparing');
        const zipped = await zipTreeToStaging(item.uri);
        setFolderStats(zipped);
        return {
          path: zipped.path,
          dirName: zipped.name,
          numFiles: BigInt(zipped.fileCount),
          numBytes: BigInt(zipped.totalBytes),
          loose: undefined,
        };
      }
      return null;
    };
    const signal = controller.signal;
    const work = async () => {
      const zip = await zipItem();
      try {
        if (signal.aborted) throw new Error('cancelled');
        if (device) {
          // To a paired device: connect, then deliver on the connection,
          // with the stores around it in sendPaired. Text rides inside the
          // offer - no transit, no progress - which is why meeting marks a
          // send "connected": the timeout stands for "the other device never
          // picked this up".
          await sendPaired(device.id, signal, {
            chooseCode: choosePairedCode,
            onWaiting: () => {
              setPhase('waiting');
              armPairedTimeout();
              notifyReady();
            },
            onMet: () => {
              connected = true;
            },
            deliver: (connection) =>
              item.kind === 'text'
                ? connection.sendText(item.text, { signal })
                : zip
                  ? connection.sendZipAsFolder(
                      zip.path,
                      zip.dirName,
                      zip.numFiles,
                      zip.numBytes,
                      zip.loose,
                      listener,
                      { signal }
                    )
                  : item.kind === 'file'
                    ? connection.sendFile(item.path, listener, { signal })
                    : Promise.reject(new Error('nothing to send')),
          });
        } else if (item.kind === 'text') {
          await sendText(item.text, undefined, server, listener, { signal });
        } else if (zip) {
          await sendZipAsFolder(
            zip.path,
            zip.dirName,
            zip.numFiles,
            zip.numBytes,
            zip.loose,
            undefined,
            server,
            listener,
            { signal }
          );
        } else if (item.kind === 'file') {
          await sendFile(item.path, undefined, server, listener, { signal });
        }
      } finally {
        if (zip) await deleteFile(zip.path).catch(() => undefined);
      }
    };
    withTransferService(t('send.title'), work).then(
      async () => {
        if (device) {
          await setSetting(
            SEND_ATTEMPTS_KEY,
            JSON.stringify(withSendFinished(attempts, device.id))
          ).catch(() => undefined);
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
        } else if (cancelled || controller.signal.aborted) {
          setPhase('cancelled');
        } else {
          notify(t('notify.sendFailed'), friendlyError(t, e));
          setError(friendlyError(t, e));
          setServerErr(isServerUnreachableError(e));
          setPhase('error');
        }
      }
    ).finally(() => {
      if (timer) clearTimeout(timer);
    });
    })();

    return () => {
      cancelled = true;
      controller.abort();
      stopPackProgress();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const copy = () => {
    Clipboard.setString(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const summary =
    item.kind === 'text'
      ? t('text.title')
      : item.kind === 'bundle'
      ? bundleStats
        ? bundleText(t as any, 'summary', bundleCounts, {
            size: formatSize(bundleStats.totalBytes),
          })
        : // The size is only known once the files have been read.
          itemsLabel
      : item.kind === 'folder'
      ? folderStats
        ? t('folder.summary', {
            name: item.name,
            count: folderStats.fileCount,
            size: formatSize(folderStats.totalBytes),
          })
        : item.name
      : `${item.name} · ${formatSize(item.size)}`;

  return (
    <View style={[styles.container, { backgroundColor: c.background }]}>
      <Title onBack={onHome}>{t('send.title')}</Title>
      <Muted>{summary}</Muted>
      <TransferRoute kind="send" direct={direct} />

      <Card>
        {phase === 'starting' ? <Muted>{t('receive.connecting')}</Muted> : null}
        {phase === 'preparing' ? (
          <>
            <Muted>
              {item.kind === 'bundle' ? t('files.preparing') : t('send.preparingFolder')}
            </Muted>
            {packPct !== null ? (
              <>
                <ProgressBar pct={packPct} />
                <Muted>{t('transfer.progress', { pct: packPct })}</Muted>
              </>
            ) : null}
          </>
        ) : null}

        {phase === 'waiting' ? (
          device ? (
            <Muted>{t('paired.sendWaiting', { name: deviceLabel(device) })}</Muted>
          ) : (
            <>
              <Subtitle>{t('send.waitingForReceiver')}</Subtitle>
              <CodeBox code={code} />
              <PrimaryButton
                label={copied ? t('send.codeCopied') : t('send.copyCode')}
                onPress={copy}
              />
            </>
          )
        ) : null}

        {phase === 'transferring' ? (
          <>
            <Subtitle>
              {item.kind === 'text'
                ? t('send.sendingText')
                : item.kind === 'bundle'
                ? bundleText(t as any, 'sending', bundleCounts)
                : item.kind === 'folder'
                ? t('send.sendingFolder', { name: item.name })
                : t('send.sending', { name: item.name })}
            </Subtitle>
            <ProgressBar pct={pct} />
            <Muted>{t('transfer.progress', { pct })}</Muted>
          </>
        ) : null}

        {phase === 'done' ? (
          <>
            <Subtitle>
              {item.kind === 'text'
                ? t('send.successText')
                : item.kind === 'bundle'
                ? bundleText(t as any, 'sent', bundleCounts)
                : item.kind === 'folder'
                ? t('send.successFolder')
                : t('send.success')}
            </Subtitle>
            <Text style={{ color: c.success, fontSize: fontSize.body }}>
              {summary}
            </Text>
          </>
        ) : null}

        {phase === 'error' ? (
          <>
            <Subtitle>{t('errors.title')}</Subtitle>
            <Text style={{ color: c.danger, fontSize: fontSize.body }}>
              {error}
            </Text>
          </>
        ) : null}

        {phase === 'cancelled' ? <Muted>{t('errors.cancelled')}</Muted> : null}

        {phase === 'peerNotOpen' && device ? (
          <>
            <Text style={{ color: c.danger, fontSize: fontSize.body }}>
              {t('paired.notOpen', { name: deviceLabel(device) })}
            </Text>
            {pairAgain ? (
              <Muted>{t('paired.pairAgainHint', { name: deviceLabel(device) })}</Muted>
            ) : null}
          </>
        ) : null}
      </Card>

      {phase === 'waiting' ||
      phase === 'transferring' ||
      phase === 'starting' ||
      phase === 'preparing' ? (
        <GhostButton
          label={t('common.cancel')}
          danger
          onPress={() => abortRef.current?.abort()}
        />
      ) : phase === 'error' && serverErr ? (
        <>
          <PrimaryButton
            label={t('settings.server.change')}
            onPress={onServerSettings}
          />
          <GhostButton label={t('common.done')} onPress={onHome} />
        </>
      ) : (
        <PrimaryButton label={t('common.done')} onPress={onHome} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    padding: spacing(5),
    paddingTop: spacing(14),
    gap: spacing(5),
  },
});

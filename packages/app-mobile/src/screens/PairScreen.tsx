import React, { useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import Clipboard from '@react-native-clipboard/clipboard';
import QRCode from 'react-native-qrcode-svg';
import { sendText } from 'wormhole-rn';
import {
  classifyPairingInput,
  createPairingPayload,
  deviceLabel,
  PAIRING_SHOW_TIMEOUT_MS,
  encodePairingPayload,
  fontSize,
  isOldPairingPayload,
  parsePairingPayload,
  radius,
  spacing,
  type PairedDevice,
  type PairingPayload,
} from '@portalgems/core';
import {
  Card,
  CodeBox,
  GhostButton,
  Muted,
  PrimaryButton,
  Subtitle,
  Title,
} from '../components';
import { chats } from '../chat';
import { friendlyError } from '../errors';
import { scanQr, type SendItem } from '../native';
import { myDeviceName } from '../devicename';
import {
  completePairingAsScanner,
  earlierPairingFor,
  loadDevices,
  NotAnInvitationError,
  OldInvitationError,
  receivePairingInvitation,
  renameDevice,
  replaceEarlierPairing,
  waitForPairingAsDisplayer,
} from '../pairing';
import { currentServer } from '../server';
import { pickFilesToSend } from '../picking';
import { useTheme } from '../theme';

type Phase =
  | 'menu'
  | 'hosting'
  | 'showing'
  | 'scanning'
  | 'working'
  | 'done'
  | 'error';

export default function PairScreen({
  onHome,
  onSend,
  onReceiveFrom,
}: {
  onHome: () => void;
  onSend: (item: SendItem, device: PairedDevice) => void;
  onReceiveFrom: (device: PairedDevice) => void;
}) {
  const { t } = useTranslation();
  const c = useTheme();
  const [phase, setPhase] = useState<Phase>('menu');
  const [payload, setPayload] = useState<PairingPayload | null>(null);
  const [entry, setEntry] = useState('');
  const [pairCode, setPairCode] = useState('');
  const [peer, setPeer] = useState<PairedDevice | null>(null);
  const [label, setLabel] = useState('');
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // An earlier pairing that may be this same device, paired again: asked
  // about on the success card, since only the user can tell.
  const [earlier, setEarlier] = useState<PairedDevice | null>(null);
  const succeed = (device: PairedDevice) => {
    setPeer(device);
    setPhase('done');
    earlierPairingFor(device).then(setEarlier, () => undefined);
  };

  // The rename offered on the success card is saved as it is typed, so every
  // way off this screen - Done, the back arrow, the hardware back button,
  // straight into a first transfer - keeps it. The saves are chained because
  // each one rewrites the whole device list.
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
    chats.remove(earlier.id);
    saving.current = saving.current
      .then(() => replaceEarlierPairing(id, earlier.id))
      .catch(() => undefined);
    if (label.trim().length === 0 && carried.length > 0) setLabel(carried);
  };

  const sendFirst = async (device: PairedDevice) => {
    setPicking(true);
    try {
      onSend(await pickFilesToSend(), await storedPeer(device));
    } catch {
      // Closing the picker, or a file that cannot be read: stay here, the
      // pairing itself is done and the button can simply be tapped again.
    } finally {
      setPicking(false);
    }
  };
  const fail = (e: unknown) => {
    setError(friendlyError(t, e));
    setPhase('error');
  };

  // Once the other device holds the payload - scanned, pasted or received
  // over a code - this side waits for its handshake on the derived codes.
  // How long it lasts differs between the two ways the invitation travels
  // (see PAIRING_SHOW_TIMEOUT_MS).
  const awaitHandshake = (
    p: PairingPayload,
    controller: AbortController,
    timeoutMs?: number
  ) => {
    waitForPairingAsDisplayer(p, controller.signal, timeoutMs).then(
      (device) => succeed(device),
      (e) => {
        if (!controller.signal.aborted) fail(e);
      }
    );
  };

  const show = async () => {
    const p = createPairingPayload(await myDeviceName());
    setPayload(p);
    setPhase('showing');
    const controller = new AbortController();
    abortRef.current = controller;
    // The wait starts as the QR code appears, so it has to allow for the
    // other device taking its time to scan it, or to get the text across.
    awaitHandshake(p, controller, PAIRING_SHOW_TIMEOUT_MS);
  };

  // The alternative for a peer without a camera: allocate an ordinary
  // wormhole code and send the encoded payload through it as a text message.
  // When the send completes the other device has the payload, exactly as if
  // it had scanned the QR code.
  const hostWithCode = async () => {
    const p = createPairingPayload(await myDeviceName());
    const controller = new AbortController();
    abortRef.current = controller;
    setPairCode('');
    setPhase('hosting');
    try {
      const server = await currentServer();
      await sendText(
        encodePairingPayload(p),
        undefined,
        server,
        { onCode: setPairCode, onTransit: () => {}, onProgress: () => {} },
        { signal: controller.signal }
      );
    } catch (e) {
      if (!controller.signal.aborted) fail(e);
      return;
    }
    setPhase('working');
    awaitHandshake(p, controller);
  };

  const pairFromPayload = async (p: PairingPayload) => {
    const myName = await myDeviceName();
    setPhase('working');
    const controller = new AbortController();
    abortRef.current = controller;
    // Don't wait forever if the other side stopped listening.
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 60_000);
    completePairingAsScanner(p, myName, controller.signal)
      .then(
        (device) => succeed(device),
        (e) => {
          if (timedOut) {
            setError(t('pair.peerStoppedWaiting', { name: p.name }));
            setPhase('error');
          } else if (!controller.signal.aborted) fail(e);
        }
      )
      .finally(() => clearTimeout(timer));
  };

  const scan = async () => {
    setPhase('scanning');
    const raw = await scanQr().catch(() => null);
    if (raw == null) {
      setPhase('menu');
      return;
    }
    const p = parsePairingPayload(raw);
    if (!p) {
      setError(t(isOldPairingPayload(raw) ? 'pair.oldPayload' : 'pair.invalidPayload'));
      setPhase('error');
      return;
    }
    void pairFromPayload(p);
  };

  // One field takes either the code from the other device or a pasted
  // payload.
  const join = async () => {
    const input = classifyPairingInput(entry);
    if (!input) {
      setError(t('pair.invalidPayload'));
      setPhase('error');
      return;
    }
    if (input.kind === 'old-payload') {
      setError(t('pair.oldPayload'));
      setPhase('error');
      return;
    }
    if (input.kind === 'payload') {
      void pairFromPayload(input.payload);
      return;
    }
    setPhase('working');
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await pairFromPayload(await receivePairingInvitation(input.code, controller.signal));
    } catch (e) {
      if (controller.signal.aborted) return;
      if (e instanceof NotAnInvitationError) {
        setError(t('pair.notAnInvitation'));
        setPhase('error');
      } else if (e instanceof OldInvitationError) {
        setError(t('pair.oldPayload'));
        setPhase('error');
      } else {
        fail(e);
      }
    }
  };

  const copy = (value: string) => {
    Clipboard.setString(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const cancelAndBack = () => {
    abortRef.current?.abort();
    onHome();
  };

  return (
    <ScrollView
      style={{ backgroundColor: c.background }}
      contentContainerStyle={styles.container}
      keyboardShouldPersistTaps="handled">
      <Title onBack={onHome}>{t('pair.title')}</Title>

      {phase === 'menu' || phase === 'scanning' ? (
        <>
          <Card>
            <PrimaryButton label={t('pair.showButton')} onPress={() => void show()} />
            <PrimaryButton label={t('pair.scanButton')} onPress={scan} />
          </Card>
          <Card>
            <Muted>{t('pair.codeSectionHint')}</Muted>
            <GhostButton label={t('pair.codeButton')} onPress={hostWithCode} />
            <TextInput
              style={[
                styles.input,
                {
                  borderColor: c.border,
                  color: c.text,
                  backgroundColor: c.background,
                },
              ]}
              value={entry}
              onChangeText={setEntry}
              placeholder={t('pair.entryPlaceholder')}
              placeholderTextColor={c.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <GhostButton
              label={t('pair.entryButton')}
              onPress={join}
              disabled={classifyPairingInput(entry) === null}
            />
          </Card>
        </>
      ) : null}

      {phase === 'hosting' ? (
        <Card>
          {pairCode ? (
            <>
              <Muted>{t('pair.codeHint')}</Muted>
              <CodeBox code={pairCode} />
              <PrimaryButton
                label={copied ? t('send.codeCopied') : t('send.copyCode')}
                onPress={() => copy(pairCode)}
              />
              <Muted>{t('pair.hostWaiting')}</Muted>
            </>
          ) : (
            <Muted>{t('receive.connecting')}</Muted>
          )}
        </Card>
      ) : null}

      {phase === 'showing' && payload ? (
        <Card>
          <Muted>{t('pair.showHint')}</Muted>
          <View style={styles.qrWrap}>
            <View style={styles.qrBox}>
              <QRCode value={encodePairingPayload(payload)} size={220} />
            </View>
          </View>
          <PrimaryButton
            label={copied ? t('pair.copied') : t('pair.copyPayload')}
            onPress={() => copy(encodePairingPayload(payload))}
          />
          <Muted>{t('pair.waiting')}</Muted>
        </Card>
      ) : null}

      {phase === 'working' ? (
        <Card>
          <Muted>{t('pair.waiting')}</Muted>
        </Card>
      ) : null}

      {phase === 'done' && peer ? (
        <>
          <Card>
            <Subtitle>{t('pair.success', { name: shownName })}</Subtitle>
            <Muted>{t('pair.successHint')}</Muted>
            <Muted>{t('pair.renamePrompt')}</Muted>
            <TextInput
              style={[
                styles.nameInput,
                {
                  borderColor: c.border,
                  color: c.text,
                  backgroundColor: c.background,
                },
              ]}
              value={label}
              onChangeText={rename}
              placeholder={peer.name}
              placeholderTextColor={c.textMuted}
              autoCapitalize="words"
              autoCorrect={false}
            />
          </Card>
          {earlier ? (
            <Card>
              <Muted>{t('pair.sameName', { name: deviceLabel(earlier) })}</Muted>
              <GhostButton label={t('pair.sameNameReplace')} onPress={replaceEarlier} />
              <GhostButton label={t('pair.sameNameKeep')} onPress={() => setEarlier(null)} />
            </Card>
          ) : null}
          <Card>
            <Muted>{t('pair.firstHint')}</Muted>
            <PrimaryButton
              label={t('pair.sendFirst', { name: shownName })}
              onPress={() => void sendFirst(peer)}
              busy={picking}
            />
            <GhostButton
              label={t('pair.receiveFirst', { name: shownName })}
              onPress={() => void storedPeer(peer).then(onReceiveFrom)}
              disabled={picking}
            />
          </Card>
        </>
      ) : null}

      {phase === 'error' ? (
        <Card>
          <Subtitle>{t('errors.title')}</Subtitle>
          <Text style={{ color: c.danger, fontSize: fontSize.body }}>{error}</Text>
        </Card>
      ) : null}

      {phase === 'done' ? (
        <GhostButton label={t('common.done')} onPress={onHome} />
      ) : phase === 'error' ? (
        <PrimaryButton label={t('common.done')} onPress={onHome} />
      ) : (
        <GhostButton label={t('common.cancel')} danger onPress={cancelAndBack} />
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    padding: spacing(5),
    paddingTop: spacing(14),
    gap: spacing(5),
  },
  input: {
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: spacing(3),
    paddingVertical: spacing(3),
    fontSize: fontSize.small,
    fontFamily: 'monospace',
  },
  nameInput: {
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: spacing(3),
    paddingVertical: spacing(2),
    fontSize: fontSize.body,
  },
  qrWrap: { alignItems: 'center' },
  qrBox: { backgroundColor: '#FFFFFF', padding: spacing(3), borderRadius: radius.md },
});

// The chat with one paired device (docs/MESSAGING-DESIGN-REVISION-3.md,
// sections 3 and 7). What it shows and does is `Chats` in @portalgems/core;
// this draws it. Nothing here may write any of it anywhere.

import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  Alert,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Circle } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import {
  canChat,
  chatLength,
  chatState,
  checkTyped,
  cleanChatText,
  CHAT_KEEPS,
  CHAT_MAX_CHARS,
  deviceLabel,
  fontSize,
  radius,
  spacing,
  type ChatDevice,
  type ChatEntry,
  type ChatFailure,
  type ChatState,
  type OpenChat,
  type PairedDevice,
} from '@portalgems/core';
import { chats } from '../chat';
import { loadChatEnabled } from '../chatsetting';
import { Card, GhostButton, Muted, PrimaryButton, Title } from '../components';
import { keepFromKeyboard, setScreenAwake, setScreenPrivate } from '../native';
import { removeDevice } from '../pairing';
import { loadServerSettings } from '../server';
import { useTheme } from '../theme';

/** Characters from which the count is shown. */
const COUNT_FROM = CHAT_MAX_CHARS - 50;

/**
 * How long the screen is kept from going off after the last message or key.
 * When it goes off the chat is left, and nothing can arrive: phones do that
 * after half a minute, which is shorter than it takes to write an answer.
 */
const AWAKE_MS = 5 * 60_000;

const FAILURE_KEYS: Record<ChatFailure, string> = {
  unanswered: 'unanswered',
  cancelled: 'cancelled',
  'out-of-step': 'outOfStep',
  error: 'error',
};

export default function ChatScreen({
  device,
  onHome,
  onSettings,
}: {
  device: PairedDevice;
  onHome: () => void;
  onSettings: (section: 'server' | 'chat') => void;
}) {
  const { t } = useTranslation();
  const c = useTheme();
  // Asked once per visit: both can only change on another page.
  const [state, setState] = useState<ChatState | null>(null);
  useEffect(() => {
    Promise.all([loadChatEnabled(), loadServerSettings()]).then(([enabled, server]) =>
      setState(chatState(enabled, server))
    );
  }, []);

  if (state === 'on' && canChat(device)) {
    return <Conversation device={device} onHome={onHome} />;
  }
  const why =
    state === 'public-server'
      ? t('settings.chat.publicServer')
      : state === 'off'
        ? t('chat.off')
        : t('chat.oldPairing');
  return (
    <ScrollView
      style={{ backgroundColor: c.background }}
      contentContainerStyle={styles.explained}>
      <Title onBack={onHome}>{deviceLabel(device)}</Title>
      {state === null ? null : (
        <Card>
          <Muted>{why}</Muted>
          {state === 'on' ? null : (
            <PrimaryButton
              label={t('chat.openSettings')}
              onPress={() => onSettings(state === 'public-server' ? 'server' : 'chat')}
            />
          )}
        </Card>
      )}
    </ScrollView>
  );
}

function Conversation({ device, onHome }: { device: ChatDevice; onHome: () => void }) {
  const { t } = useTranslation();
  const c = useTheme();
  const name = deviceLabel(device);
  const view = useSyncExternalStore(
    useCallback((changed: () => void) => chats.subscribe(changed), []),
    () => chats.view(device.id)
  );
  const { conversation, draft } = view;

  // On screen means open: looking for messages from here until it is left.
  // Leaving the app is leaving the chat, and coming back opens it again.
  const chat = useRef<OpenChat | null>(null);
  useEffect(() => {
    const leave = () => {
      chat.current?.leave();
      chat.current = null;
    };
    const follow = (state: string) => {
      if (state !== 'active') leave();
      else chat.current ??= chats.open(device);
    };
    follow(AppState.currentState ?? 'active');
    const sub = AppState.addEventListener('change', follow);
    return () => {
      sub.remove();
      leave();
    };
  }, [device]);

  useEffect(() => {
    setScreenPrivate(true).catch(() => undefined);
    return () => {
      setScreenPrivate(false).catch(() => undefined);
      setScreenAwake(false).catch(() => undefined);
    };
  }, []);
  useEffect(() => {
    setScreenAwake(true).catch(() => undefined);
    const timer = setTimeout(() => {
      setScreenAwake(false).catch(() => undefined);
    }, AWAKE_MS);
    return () => clearTimeout(timer);
  }, [conversation, draft]);

  const [more, setMore] = useState(false);
  const confirm = (question: string, action: string, run: () => void) => {
    setMore(false);
    Alert.alert(name, question, [
      { text: t('common.cancel'), style: 'cancel' },
      { text: action, style: 'destructive', onPress: run },
    ]);
  };
  const forget = () => chats.forget(device.id);
  const remove = () => {
    chats.remove(device.id);
    removeDevice(device.id).then(onHome, onHome);
  };

  // The newest message stays in view, unless the user has scrolled up to
  // read: then nothing moves until they come back down, or write something.
  const list = useRef<ScrollView>(null);
  const atEnd = useRef(true);
  const toEnd = () => {
    if (atEnd.current) list.current?.scrollToEnd({ animated: false });
  };

  const typed = checkTyped(draft, device);
  const length = chatLength(cleanChatText(draft).trim());
  const say = () => {
    if (!chat.current || !typed.ok) return;
    atEnd.current = true;
    chat.current.say(draft);
  };
  const cancel = useCallback((id: string) => chat.current?.cancel(id), []);
  const retry = useCallback((id: string) => {
    atEnd.current = true;
    chat.current?.retry(id);
  }, []);

  // A chat can hold hundreds, and every key pressed draws this screen again:
  // neither the list nor a row that did not change is made anew for that.
  const rows = useMemo(
    () =>
      conversation.entries.map((entry) => (
        <Message key={entry.id} entry={entry} name={name} onCancel={cancel} onRetry={retry} />
      )),
    [conversation.entries, name, cancel, retry]
  );

  return (
    // The other screens scroll as a whole; here only the messages do, between
    // a heading and a field that stay. So this one has to keep clear of the
    // navigation bar by itself, which on newer phones lies over the app.
    <SafeAreaProvider>
      <SafeAreaView
        edges={['bottom', 'left', 'right']}
        style={[styles.screen, { backgroundColor: c.background }]}>
        <View style={styles.content}>
          <Title
            onBack={onHome}
            right={
              <Pressable
                onPress={() => setMore(!more)}
                hitSlop={12}
                accessibilityRole="button"
                accessibilityLabel={t('chat.more')}
                accessibilityState={{ expanded: more }}
                style={[styles.more, more && { backgroundColor: c.codeBg }]}>
                <Svg width={24} height={24} viewBox="0 0 24 24" fill={c.text}>
                  <Circle cx="12" cy="5" r="2" />
                  <Circle cx="12" cy="12" r="2" />
                  <Circle cx="12" cy="19" r="2" />
                </Svg>
              </Pressable>
            }>
            {name}
          </Title>
          {more ? (
            <Card>
              <GhostButton
                compact
                label={t('chat.forget')}
                onPress={() => confirm(t('chat.forgetConfirm', { name }), t('chat.forgetNow'), forget)}
              />
              <GhostButton
                compact
                danger
                label={t('chat.remove')}
                onPress={() => confirm(t('chat.removeConfirm'), t('devices.remove'), remove)}
              />
            </Card>
          ) : null}
          <Text style={[styles.small, { color: c.textMuted }]}>{t('chat.bothOpen')}</Text>
          {view.outOfStep ? <Notice text={t('chat.pairAgain')} /> : null}
          {view.serverTrouble ? <Notice text={t('chat.serverTrouble')} /> : null}
          <View style={[styles.messages, { backgroundColor: c.surface, borderColor: c.border }]}>
            <ScrollView
              ref={list}
              contentContainerStyle={styles.messagesContent}
              keyboardShouldPersistTaps="handled"
              onContentSizeChange={toEnd}
              onLayout={toEnd}
              scrollEventThrottle={50}
              onScroll={({ nativeEvent: { contentSize, contentOffset, layoutMeasurement } }) => {
                atEnd.current =
                  contentSize.height - contentOffset.y - layoutMeasurement.height < 40;
              }}>
              {conversation.droppedOlder ? (
                <Aside>{t('chat.dropped', { max: CHAT_KEEPS })}</Aside>
              ) : null}
              {conversation.entries.length === 0 ? (
                <Aside>{t('chat.empty')}</Aside>
              ) : (
                rows
              )}
            </ScrollView>
          </View>
          <View style={styles.writing}>
            <TextInput
              style={[
                styles.input,
                { borderColor: c.border, color: c.text, backgroundColor: c.surface },
              ]}
              value={draft}
              onChangeText={(text) => chats.setDraft(device.id, text)}
              placeholder={t('chat.placeholder')}
              placeholderTextColor={c.textMuted}
              accessibilityLabel={t('chat.placeholder')}
              multiline
              // A keyboard remembers what is typed, to suggest it later.
              onFocus={(e) => {
                keepFromKeyboard(e.nativeEvent.target).catch(() => undefined);
              }}
              // Nothing typed here is for a password manager.
              autoComplete="off"
              importantForAutofill="no"
            />
            <PrimaryButton
              compact
              label={t('devices.send')}
              onPress={say}
              disabled={!typed.ok}
            />
          </View>
          {length >= COUNT_FROM || (!typed.ok && typed.reason === 'bytes') ? (
            <View style={styles.count}>
              <Text style={[styles.small, styles.tooLong, { color: c.danger }]}>
                {typed.ok
                  ? null
                  : typed.reason === 'bytes'
                    ? t('chat.tooLongFor', { name })
                    : t('chat.tooLong', { max: CHAT_MAX_CHARS })}
              </Text>
              <Text style={[styles.small, { color: typed.ok ? c.textMuted : c.danger }]}>
                {length} / {CHAT_MAX_CHARS}
              </Text>
            </View>
          ) : null}
        </View>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function Aside({ children }: { children: React.ReactNode }) {
  const c = useTheme();
  return <Text style={[styles.small, styles.aside, { color: c.textMuted }]}>{children}</Text>;
}

function Notice({ text }: { text: string }) {
  const c = useTheme();
  return (
    <Text
      accessibilityLiveRegion="polite"
      style={[styles.small, styles.notice, { color: c.danger, borderColor: c.danger }]}>
      {text}
    </Text>
  );
}

/** The time, and the day as well once that is not today. */
function when(atMs: number, language: string): string {
  const at = new Date(atMs);
  const today = at.toDateString() === new Date().toDateString();
  return at.toLocaleString(language, {
    ...(today ? {} : { day: 'numeric', month: 'short' }),
    hour: '2-digit',
    minute: '2-digit',
  });
}

const Message = memo(function MessageRow({
  entry,
  name,
  onCancel,
  onRetry,
}: {
  entry: ChatEntry;
  name: string;
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const c = useTheme();
  const mine = entry.from === 'me';
  const failure = mine && entry.status === 'failed' ? (entry.failure ?? 'error') : null;
  const underneath = !mine
    ? null
    : failure
      ? t(`chat.failed.${FAILURE_KEYS[failure]}`, { name })
      : entry.status === 'queued'
        ? t('chat.queued')
        : entry.status === 'sending'
          ? t('chat.waiting', { name })
          : t('chat.sent');
  const action = failure
    ? { label: t('common.retry'), run: onRetry }
    : mine && entry.status !== 'sent'
      ? { label: t('common.cancel'), run: onCancel }
      : null;
  return (
    <View style={[styles.message, mine ? styles.mine : styles.theirs]}>
      <View style={[styles.bubble, { backgroundColor: mine ? c.primary : c.codeBg }]}>
        <Text selectable style={[styles.text, { color: mine ? c.onPrimary : c.text }]}>
          {entry.text}
        </Text>
      </View>
      <View style={[styles.under, mine && styles.underMine]}>
        <Text style={[styles.small, { color: c.textMuted }]}>
          {when(entry.atMs, i18n.language)}
        </Text>
        {underneath ? (
          <Text
            style={[
              styles.small,
              { color: failure && failure !== 'cancelled' ? c.danger : c.textMuted },
            ]}>
            {underneath}
          </Text>
        ) : null}
        {action ? (
          <Pressable onPress={() => action.run(entry.id)} hitSlop={10} accessibilityRole="button">
            <Text style={[styles.small, styles.action, { color: c.primary }]}>{action.label}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  explained: {
    padding: spacing(5),
    paddingTop: spacing(14),
    gap: spacing(5),
  },
  screen: { flex: 1 },
  content: {
    flex: 1,
    padding: spacing(4),
    paddingTop: spacing(14),
    gap: spacing(3),
  },
  more: { padding: spacing(1), borderRadius: radius.md },
  small: { fontSize: fontSize.small, lineHeight: 18 },
  aside: { textAlign: 'center' },
  notice: {
    borderWidth: 1,
    borderRadius: radius.md,
    paddingVertical: spacing(2),
    paddingHorizontal: spacing(3),
  },
  messages: {
    flex: 1,
    borderWidth: 1,
    borderRadius: radius.lg,
    overflow: 'hidden',
  },
  messagesContent: { padding: spacing(3), gap: spacing(3) },
  message: { maxWidth: '85%', gap: spacing(1) },
  mine: { alignSelf: 'flex-end', alignItems: 'flex-end' },
  theirs: { alignSelf: 'flex-start', alignItems: 'flex-start' },
  bubble: {
    borderRadius: radius.md,
    paddingVertical: spacing(2),
    paddingHorizontal: spacing(3),
  },
  text: { fontSize: fontSize.body, lineHeight: 21 },
  under: { flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing(2) },
  underMine: { justifyContent: 'flex-end' },
  action: { fontWeight: '600' },
  writing: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing(2) },
  input: {
    flex: 1,
    // About five lines, then it scrolls.
    maxHeight: 130,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: spacing(3),
    paddingVertical: spacing(2.5),
    fontSize: fontSize.body,
  },
  count: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing(3) },
  tooLong: { flex: 1 },
});

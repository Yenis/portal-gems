// The chat with one paired device (docs/MESSAGING-DESIGN-REVISION-3.md,
// sections 3 and 7). What it shows and does is `Chats` in @portalgems/core;
// this draws it. Nothing here may write any of it anywhere.

import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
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
  type OpenChat,
  type PairedDevice,
  type Palette,
} from '@portalgems/core';
import { Card, GhostButton, Muted, PrimaryButton, Title } from './components';
import { chats, openChat } from './chat';
import { loadChatEnabled } from './chatsetting';
import { removeDevice } from './pairing';
import { loadServerSettings } from './server';

/** Characters from which the count is shown. */
const COUNT_FROM = CHAT_MAX_CHARS - 50;

const FAILURE_KEYS: Record<ChatFailure, string> = {
  unanswered: 'unanswered',
  cancelled: 'cancelled',
  'out-of-step': 'outOfStep',
  error: 'error',
};

export function ChatScreen({
  c,
  device,
  onHome,
  onSettings,
}: {
  c: Palette;
  device: PairedDevice;
  onHome: () => void;
  onSettings: (section: 'server' | 'chat') => void;
}) {
  const { t } = useTranslation();
  // Asked once per visit: both can only change on another page.
  const [state] = useState(() => chatState(loadChatEnabled(), loadServerSettings()));

  if (state === 'on' && canChat(device)) {
    return <Conversation c={c} device={device} onHome={onHome} />;
  }
  const why =
    state === 'public-server'
      ? t('settings.chat.publicServer')
      : state === 'off'
        ? t('chat.off')
        : t('chat.oldPairing');
  return (
    <>
      <Title c={c} onBack={onHome}>
        {deviceLabel(device)}
      </Title>
      <Card c={c}>
        <Muted c={c}>{why}</Muted>
        {state === 'on' ? null : (
          <PrimaryButton
            c={c}
            label={t('chat.openSettings')}
            onClick={() => onSettings(state === 'public-server' ? 'server' : 'chat')}
          />
        )}
      </Card>
    </>
  );
}

function Conversation({
  c,
  device,
  onHome,
}: {
  c: Palette;
  device: ChatDevice;
  onHome: () => void;
}) {
  const { t } = useTranslation();
  const name = deviceLabel(device);
  const view = useSyncExternalStore(
    (changed) => chats.subscribe(changed),
    () => chats.view(device.id)
  );
  const { conversation, draft } = view;

  // On screen means open: looking for messages from here until it is left.
  const chat = useRef<OpenChat | null>(null);
  useEffect(() => {
    const opened = openChat(device);
    chat.current = opened;
    return () => {
      chat.current = null;
      opened.leave();
    };
  }, [device]);

  const [more, setMore] = useState(false);
  const [asking, setAsking] = useState<'forget' | 'remove' | null>(null);
  const closeMore = () => {
    setMore(false);
    setAsking(null);
  };
  const remove = () => {
    chats.remove(device.id);
    removeDevice(device.id).then(onHome, onHome);
  };

  // The newest message stays in view, unless the user has scrolled up to
  // read: then nothing moves until they come back down, or write something.
  const list = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const toEnd = () => {
    if (atEnd.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  };
  useLayoutEffect(toEnd);
  useEffect(() => {
    const resized = new ResizeObserver(toEnd);
    resized.observe(list.current!);
    return () => resized.disconnect();
  }, []);

  const typed = checkTyped(draft, device);
  const length = chatLength(cleanChatText(draft).trim());
  const say = () => {
    if (!chat.current || !typed.ok) return;
    atEnd.current = true;
    chat.current.say(draft);
  };

  const entries = useMemo(
    () =>
      conversation.entries.map((entry) => (
        <Message
          key={entry.id}
          c={c}
          entry={entry}
          name={name}
          onCancel={() => chat.current?.cancel(entry.id)}
          onRetry={() => {
            atEnd.current = true;
            chat.current?.retry(entry.id);
          }}
        />
      )),
    [conversation, c, name, t]
  );

  return (
    // The window is one page that scrolls; here only the messages do, between
    // a heading and a field that stay. The page's padding is spacing(6).
    <div
      style={{
        height: `calc(100vh - ${spacing(12)}px)`,
        display: 'flex',
        flexDirection: 'column',
        gap: spacing(3),
      }}>
      <Title
        c={c}
        onBack={onHome}
        right={
          <button
            type="button"
            onClick={() => (more ? closeMore() : setMore(true))}
            title={t('chat.more')}
            aria-label={t('chat.more')}
            aria-expanded={more}
            style={{
              cursor: 'pointer',
              display: 'inline-flex',
              color: c.text,
              background: more ? c.codeBg : 'transparent',
              border: 'none',
              padding: spacing(1),
              borderRadius: radius.md,
            }}>
            <svg width={22} height={22} viewBox="0 0 24 24" fill="currentColor">
              <circle cx="12" cy="5" r="2" />
              <circle cx="12" cy="12" r="2" />
              <circle cx="12" cy="19" r="2" />
            </svg>
          </button>
        }>
        {name}
      </Title>
      {more ? (
        <Card c={c}>
          {asking ? (
            <Muted c={c}>
              {asking === 'forget' ? t('chat.forgetConfirm', { name }) : t('chat.removeConfirm')}
            </Muted>
          ) : null}
          <div style={{ display: 'flex', gap: spacing(2) }}>
            {asking ? (
              <>
                <GhostButton
                  c={c}
                  danger
                  label={asking === 'forget' ? t('chat.forgetNow') : t('devices.remove')}
                  onClick={() => {
                    if (asking === 'remove') return remove();
                    chats.forget(device.id);
                    closeMore();
                  }}
                />
                <GhostButton c={c} label={t('common.cancel')} onClick={closeMore} />
              </>
            ) : (
              <>
                <GhostButton c={c} label={t('chat.forget')} onClick={() => setAsking('forget')} />
                <GhostButton
                  c={c}
                  danger
                  label={t('chat.remove')}
                  onClick={() => setAsking('remove')}
                />
              </>
            )}
          </div>
        </Card>
      ) : null}
      <span style={{ color: c.textMuted, fontSize: fontSize.small }}>{t('chat.bothOpen')}</span>
      {view.outOfStep ? <Notice c={c} what="out-of-step" text={t('chat.pairAgain')} /> : null}
      {view.serverTrouble ? (
        <Notice c={c} what="server-trouble" text={t('chat.serverTrouble')} />
      ) : null}
      <div
        // Around the part that scrolls, so its scrollbar keeps inside the
        // rounded corners.
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          overflow: 'hidden',
          background: c.surface,
          border: `1px solid ${c.border}`,
          borderRadius: radius.lg,
        }}>
        <div
          ref={list}
          role="log"
          tabIndex={0}
          onScroll={(e) => {
            const { scrollHeight, scrollTop, clientHeight } = e.currentTarget;
            atEnd.current = scrollHeight - scrollTop - clientHeight < 40;
          }}
          style={{
            flex: 1,
            minWidth: 0,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: spacing(3),
            padding: spacing(3),
          }}>
          {conversation.droppedOlder ? (
            <Aside c={c}>{t('chat.dropped', { max: CHAT_KEEPS })}</Aside>
          ) : null}
          {entries.length === 0 ? <Aside c={c}>{t('chat.empty')}</Aside> : entries}
        </div>
      </div>
      <div style={{ display: 'flex', gap: spacing(2), alignItems: 'flex-end' }}>
        <textarea
          value={draft}
          onChange={(e) => chats.setDraft(device.id, e.target.value)}
          onKeyDown={(e) => {
            // Enter that picks a word from an input method is not for us.
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            say();
          }}
          placeholder={t('chat.placeholder')}
          aria-label={t('chat.placeholder')}
          autoFocus
          rows={Math.min(5, Math.max(1, draft.split('\n').length, Math.ceil(draft.length / 55)))}
          style={{
            flex: 1,
            minWidth: 0,
            boxSizing: 'border-box',
            resize: 'none',
            border: `1px solid ${c.border}`,
            borderRadius: radius.md,
            padding: spacing(3),
            fontSize: fontSize.body,
            fontFamily: 'inherit',
            background: c.surface,
            color: c.text,
          }}
        />
        <div style={{ width: 110 }}>
          <PrimaryButton c={c} label={t('devices.send')} onClick={say} disabled={!typed.ok} />
        </div>
      </div>
      {length >= COUNT_FROM || (!typed.ok && typed.reason === 'bytes') ? (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            gap: spacing(3),
            fontSize: fontSize.small,
            color: typed.ok ? c.textMuted : c.danger,
          }}>
          <span>
            {typed.ok
              ? null
              : typed.reason === 'bytes'
                ? t('chat.tooLongFor', { name })
                : t('chat.tooLong', { max: CHAT_MAX_CHARS })}
          </span>
          <span style={{ flexShrink: 0 }}>
            {length} / {CHAT_MAX_CHARS}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function Aside({ c, children }: { c: Palette; children: React.ReactNode }) {
  return (
    <span style={{ color: c.textMuted, fontSize: fontSize.small, textAlign: 'center' }}>
      {children}
    </span>
  );
}

function Notice({ c, what, text }: { c: Palette; what: string; text: string }) {
  return (
    <div
      role="status"
      data-notice={what}
      style={{
        color: c.danger,
        border: `1px solid ${c.danger}`,
        borderRadius: radius.md,
        padding: `${spacing(2)}px ${spacing(3)}px`,
        fontSize: fontSize.small,
        lineHeight: 1.4,
      }}>
      {text}
    </div>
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

function Message({
  c,
  entry,
  name,
  onCancel,
  onRetry,
}: {
  c: Palette;
  entry: ChatEntry;
  name: string;
  onCancel: () => void;
  onRetry: () => void;
}) {
  const { t, i18n } = useTranslation();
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
    <div
      // Read by the smoke run in main.ts, which prints what is on screen.
      data-message={entry.id}
      data-state={mine ? (failure ? `failed:${failure}` : entry.status) : 'received'}
      style={{
        alignSelf: mine ? 'flex-end' : 'flex-start',
        maxWidth: '82%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: mine ? 'flex-end' : 'flex-start',
        gap: spacing(1),
      }}>
      <div
        data-text
        // Each message finds its own direction, for Arabic or Hebrew.
        dir="auto"
        style={{
          background: mine ? c.primary : c.codeBg,
          color: mine ? c.onPrimary : c.text,
          borderRadius: radius.md,
          padding: `${spacing(2)}px ${spacing(3)}px`,
          fontSize: fontSize.body,
          lineHeight: 1.4,
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
          userSelect: 'text',
        }}>
        {entry.text}
      </div>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: mine ? 'flex-end' : 'flex-start',
          columnGap: spacing(2),
          color: c.textMuted,
          fontSize: fontSize.small,
        }}>
        <span>{when(entry.atMs, i18n.language)}</span>
        {underneath ? (
          <span
            style={{
              color: failure && failure !== 'cancelled' ? c.danger : undefined,
              overflowWrap: 'anywhere',
            }}>
            {underneath}
          </span>
        ) : null}
        {action ? (
          <button
            type="button"
            onClick={action.run}
            style={{
              cursor: 'pointer',
              background: 'transparent',
              border: 'none',
              padding: 0,
              font: 'inherit',
              fontWeight: 600,
              color: c.primary,
            }}>
            {action.label}
          </button>
        ) : null}
      </div>
    </div>
  );
}

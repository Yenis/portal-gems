import React, { useEffect, useRef, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import {
  CHAT_WARNINGS,
  DEFAULT_SERVER_SETTINGS,
  availableServerChoices,
  chatState,
  fontSize,
  isCustomServerUsable,
  radius,
  setLanguage,
  spacing,
  themes,
  SUPPORTED_LANGUAGES,
  THEME_NAMES,
  type ServerChoice,
  type ServerSettings,
} from '@portalgems/core';
import { chats } from '../chat';
import { loadChatEnabled, saveChatEnabled } from '../chatsetting';
import { Card, GhostButton, PrimaryButton, Subtitle, Title } from '../components';
import {
  defaultDeviceName,
  loadDeviceNameOverride,
  saveDeviceNameOverride,
} from '../devicename';
import {
  getSetting,
  loadDownloadDir,
  pickDownloadDirectory,
  releaseDownloadDirectory,
  saveDownloadDir,
  setSetting,
  type PickedDirectory,
} from '../native';
import { loadNotificationsEnabled, saveNotificationsEnabled } from '../notify';
import { loadServerSettings, saveServerSettings } from '../server';
import { useTheme, useThemeControl } from '../theme';

const LANGUAGE_LABELS: Record<string, string> = {
  en: 'English',
  de: 'Deutsch',
  bs: 'Bosanski',
  ru: 'Русский',
  fr: 'Français',
  es: 'Español',
};

export default function SettingsScreen({
  onHome,
  onExplainChat,
  section,
}: {
  onHome: () => void;
  onExplainChat: () => void;
  /** What to show first. `chat` also opens what is said before switching it
   *  on, if it is off. */
  section?: 'server' | 'chat';
}) {
  const { t, i18n } = useTranslation();
  const c = useTheme();
  const { themeName, setThemeName } = useThemeControl();
  const [langOpen, setLangOpen] = useState(false);

  // The typed value is kept as typed while editing; what gets stored is
  // sanitized when the field is committed, so it never fights the user
  // mid-word. Blank means "use the name Android reports".
  const [deviceName, setDeviceName] = useState('');
  const phoneName = defaultDeviceName();

  useEffect(() => {
    loadDeviceNameOverride().then(setDeviceName);
  }, []);

  // Deep-link target: scroll to the server section when arriving from the
  // send-screen "Change server" shortcut, and to the chat section from a chat
  // that is switched off or from the page about it.
  const scrollRef = useRef<ScrollView>(null);
  const [sectionY, setSectionY] = useState(0);
  useEffect(() => {
    if (sectionY > 0) {
      scrollRef.current?.scrollTo({ y: sectionY - spacing(3), animated: true });
    }
  }, [sectionY]);
  const sectionShown = (e: LayoutChangeEvent) => setSectionY(e.nativeEvent.layout.y);

  const [server, setServer] = useState<ServerSettings>(DEFAULT_SERVER_SETTINGS);
  useEffect(() => {
    loadServerSettings().then(setServer);
  }, []);
  const updateServer = (next: ServerSettings) => {
    setServer(next);
    saveServerSettings(next).catch(() => undefined);
  };

  // First-visit helper: shown once until dismissed; reopenable via the info button.
  const [helpSeen, setHelpSeen] = useState(true); // assume seen until loaded (no flash)
  const [helpOpen, setHelpOpen] = useState(false);
  useEffect(() => {
    getSetting('pg-server-help-seen').then((v) => setHelpSeen(v === '1'));
  }, []);
  const dismissHelp = () => {
    setHelpSeen(true);
    setHelpOpen(false);
    setSetting('pg-server-help-seen', '1').catch(() => undefined);
  };
  const showHelp = !helpSeen || helpOpen;

  const chooseLanguage = (lng: string) => {
    setLanguage(lng);
    setSetting('language', lng).catch(() => undefined);
  };

  const [notifications, setNotifications] = useState(true);
  useEffect(() => {
    loadNotificationsEnabled().then(setNotifications);
  }, []);
  const toggleNotifications = () => {
    saveNotificationsEnabled(!notifications).catch(() => undefined);
    setNotifications(!notifications);
  };

  // Follows the server as it is changed further down.
  const [chatEnabled, setChatEnabled] = useState(false);
  const [chatWarning, setChatWarning] = useState(section === 'chat');
  useEffect(() => {
    loadChatEnabled().then(setChatEnabled);
  }, []);
  const chat = chatState(chatEnabled, server);
  const switchChat = (enabled: boolean) => {
    saveChatEnabled(enabled).catch(() => undefined);
    setChatEnabled(enabled);
    setChatWarning(false);
    if (!enabled) chats.forgetAll();
  };

  const [downloadDir, setDownloadDir] = useState<PickedDirectory | null>(null);
  useEffect(() => {
    loadDownloadDir().then(setDownloadDir);
  }, []);
  const chooseDownloadDir = async () => {
    const picked = await pickDownloadDirectory().catch(() => null);
    if (!picked) return; // user backed out
    if (downloadDir && downloadDir.uri !== picked.uri) {
      releaseDownloadDirectory(downloadDir.uri).catch(() => undefined);
    }
    setDownloadDir(picked);
    saveDownloadDir(picked).catch(() => undefined);
  };
  const resetDownloadDir = () => {
    if (downloadDir) releaseDownloadDirectory(downloadDir.uri).catch(() => undefined);
    setDownloadDir(null);
    saveDownloadDir(null).catch(() => undefined);
  };

  const serverKey = (choice: ServerChoice) =>
    choice === 'public'
      ? 'choicePublic'
      : choice === 'portalgems'
        ? 'choicePortalgems'
        : 'choiceCustom';

  return (
    <ScrollView
      ref={scrollRef}
      style={{ backgroundColor: c.background }}
      contentContainerStyle={styles.container}>
      <Title onBack={onHome}>{t('settings.title')}</Title>

      <Card>
        <Subtitle>{t('settings.language')}</Subtitle>
        <Pressable
          onPress={() => setLangOpen(true)}
          accessibilityRole="button"
          style={[styles.row, { borderColor: c.border }]}>
          <Text style={{ color: c.text, fontSize: fontSize.body }}>
            {LANGUAGE_LABELS[i18n.language] ?? i18n.language}
          </Text>
          <Svg
            width={20}
            height={20}
            viewBox="0 0 24 24"
            fill="none"
            stroke={c.textMuted}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round">
            <Path d="M6 9l6 6 6-6" />
          </Svg>
        </Pressable>
      </Card>

      <Modal
        visible={langOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setLangOpen(false)}>
        <Pressable
          style={styles.modalOverlay}
          onPress={() => setLangOpen(false)}>
          <View
            style={[
              styles.modalSheet,
              { backgroundColor: c.surface, borderColor: c.border },
            ]}>
            {SUPPORTED_LANGUAGES.map((lng) => (
              <Pressable
                key={lng}
                onPress={() => {
                  chooseLanguage(lng);
                  setLangOpen(false);
                }}
                style={[
                  styles.row,
                  {
                    borderColor: i18n.language === lng ? c.primary : c.border,
                    backgroundColor:
                      i18n.language === lng ? c.codeBg : 'transparent',
                  },
                ]}>
                <Text style={{ color: c.text, fontSize: fontSize.body }}>
                  {LANGUAGE_LABELS[lng]}
                </Text>
                {i18n.language === lng ? (
                  <Text style={{ color: c.primary, fontWeight: '700' }}>✓</Text>
                ) : null}
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>

      <Card>
        <Subtitle>{t('settings.theme')}</Subtitle>
        <Text style={{ color: c.textMuted, fontSize: fontSize.small }}>
          {t('settings.currentTheme')}: {t(`settings.themes.${themeName}`)}
        </Text>
        <View style={styles.swatchButtons}>
          {THEME_NAMES.map((name) => {
            const selected = themeName === name;
            return (
              <Pressable
                key={name}
                onPress={() => setThemeName(name)}
                accessibilityRole="button"
                accessibilityLabel={t(`settings.themes.${name}`)}
                accessibilityState={{ selected }}
                style={[
                  styles.swatchButton,
                  { borderColor: selected ? c.text : 'transparent' },
                ]}>
                <View
                  style={[
                    styles.swatchLarge,
                    { backgroundColor: themes[name].light.primary },
                  ]}
                />
              </Pressable>
            );
          })}
        </View>
      </Card>

      <Card>
        <Subtitle>{t('settings.deviceName.title')}</Subtitle>
        <Text style={{ color: c.textMuted, fontSize: fontSize.small }}>
          {t('settings.deviceName.hint')}
        </Text>
        <TextInput
          style={[
            styles.nameInput,
            { borderColor: c.border, color: c.text, backgroundColor: c.background },
          ]}
          value={deviceName}
          /* Saved as it is typed, not on blur: dismissing the keyboard with
           * Back does not blur the field, so a name typed and left behind
           * would be lost. The field keeps what was typed; what is stored is
           * the sanitized form. */
          onChangeText={(v) => {
            setDeviceName(v);
            void saveDeviceNameOverride(v);
          }}
          onBlur={() => {
            void saveDeviceNameOverride(deviceName).then(setDeviceName);
          }}
          placeholder={phoneName}
          placeholderTextColor={c.textMuted}
          autoCapitalize="words"
          autoCorrect={false}
        />
        {deviceName.trim().length === 0 ? (
          <Text style={{ color: c.textMuted, fontSize: fontSize.small }}>
            {t('settings.deviceName.defaultLabel', { name: phoneName })}
          </Text>
        ) : (
          <GhostButton
            label={t('settings.deviceName.reset')}
            onPress={() => {
              void saveDeviceNameOverride('').then(() => setDeviceName(''));
            }}
          />
        )}
      </Card>
      <Card>
        <Subtitle>{t('settings.downloads.title')}</Subtitle>
        <Text style={{ color: c.textMuted, fontSize: fontSize.small }}>
          {t('settings.downloads.hint')}
        </Text>
        <View style={[styles.row, { borderColor: c.border }]}>
          <Text style={{ color: c.text, fontSize: fontSize.body, flex: 1 }}>
            {downloadDir ? downloadDir.label : t('settings.downloads.defaultLabel')}
          </Text>
        </View>
        <PrimaryButton
          label={t('settings.downloads.choose')}
          onPress={chooseDownloadDir}
        />
        {downloadDir ? (
          <GhostButton
            label={t('settings.downloads.reset')}
            onPress={resetDownloadDir}
          />
        ) : null}
      </Card>

      <Card>
        <Subtitle>{t('settings.notifications.title')}</Subtitle>
        <Text style={{ color: c.textMuted, fontSize: fontSize.small }}>
          {t('settings.notifications.hint')} {t('settings.notifications.chatHint')}
        </Text>
        <Pressable
          onPress={toggleNotifications}
          accessibilityRole="switch"
          accessibilityState={{ checked: notifications }}
          style={[styles.row, { borderColor: notifications ? c.primary : c.border }]}>
          <Text style={{ color: c.text, fontSize: fontSize.body }}>
            {t('settings.notifications.title')}
          </Text>
          <Text
            style={{ color: notifications ? c.primary : c.textMuted, fontSize: fontSize.body }}>
            {t(notifications ? 'settings.notifications.on' : 'settings.notifications.off')}
          </Text>
        </Pressable>
      </Card>

      <View onLayout={section === 'chat' ? sectionShown : undefined}>
      <Card>
        <Subtitle>{t('settings.chat.title')}</Subtitle>
        <Text style={{ color: c.textMuted, fontSize: fontSize.small }}>
          {t('settings.chat.hint')}
        </Text>
        {chat === 'off' && chatWarning ? (
          <View
            style={[
              styles.helpCard,
              { backgroundColor: c.codeBg, borderColor: c.primary, gap: spacing(3) },
            ]}>
            <Text style={{ color: c.text, fontSize: fontSize.body, fontWeight: '700' }}>
              {t('settings.chat.before')}
            </Text>
            {CHAT_WARNINGS.map((key) => (
              <View key={key}>
                <Text style={{ color: c.text, fontSize: fontSize.small, fontWeight: '700' }}>
                  {t(`settings.chat.warnings.${key}.title`)}
                </Text>
                <Text
                  style={{
                    color: c.text,
                    fontSize: fontSize.small,
                    lineHeight: fontSize.body * 1.4,
                  }}>
                  {t(`settings.chat.warnings.${key}.body`)}
                </Text>
              </View>
            ))}
            <PrimaryButton label={t('settings.chat.enable')} onPress={() => switchChat(true)} />
            <GhostButton label={t('explainChat.title')} onPress={onExplainChat} />
            <GhostButton label={t('common.cancel')} onPress={() => setChatWarning(false)} />
          </View>
        ) : (
          <Pressable
            onPress={() => (chat === 'on' ? switchChat(false) : setChatWarning(true))}
            disabled={chat === 'public-server'}
            accessibilityRole="switch"
            accessibilityState={{ checked: chat === 'on', disabled: chat === 'public-server' }}
            style={[styles.row, { borderColor: chat === 'on' ? c.primary : c.border }]}>
            <Text
              style={{
                color: chat === 'public-server' ? c.textMuted : c.text,
                fontSize: fontSize.body,
              }}>
              {t('settings.chat.title')}
            </Text>
            <Text
              style={{ color: chat === 'on' ? c.primary : c.textMuted, fontSize: fontSize.body }}>
              {t(
                chat === 'on'
                  ? 'settings.chat.on'
                  : chat === 'off'
                    ? 'settings.chat.off'
                    : 'settings.chat.unavailable'
              )}
            </Text>
          </Pressable>
        )}
        {chat === 'public-server' ? (
          <Text style={{ color: c.textMuted, fontSize: fontSize.small }}>
            {t('settings.chat.publicServer')}
          </Text>
        ) : null}
        {chat === 'off' ? null : (
          <GhostButton label={t('explainChat.title')} onPress={onExplainChat} />
        )}
      </Card>
      </View>

      <View onLayout={section === 'server' ? sectionShown : undefined}>
      <Card>
        <View style={styles.serverHeader}>
          <Subtitle>{t('settings.server.title')}</Subtitle>
          <Pressable onPress={() => setHelpOpen(true)} hitSlop={10}>
            <Text style={{ color: c.primary, fontSize: fontSize.subtitle, fontWeight: '700' }}>
              ⓘ
            </Text>
          </Pressable>
        </View>
        <Text style={{ color: c.textMuted, fontSize: fontSize.small }}>
          {t('settings.server.hint')}
        </Text>
        {showHelp ? (
          <View style={[styles.helpCard, { backgroundColor: c.codeBg, borderColor: c.primary }]}>
            <Text
              style={{
                color: c.text,
                fontSize: fontSize.body,
                fontWeight: '700',
                marginBottom: spacing(1.5),
              }}>
              {t('explain.choosingTitle')}
            </Text>
            <Text style={{ color: c.text, fontSize: fontSize.small, lineHeight: fontSize.body * 1.4 }}>
              {t('explain.choosingBody')}
            </Text>
            <Pressable onPress={dismissHelp} style={styles.helpDismiss}>
              <Text style={{ color: c.primary, fontWeight: '700', fontSize: fontSize.body }}>
                {t('common.gotIt')}
              </Text>
            </Pressable>
          </View>
        ) : null}
        {availableServerChoices().map((choice) => {
          const selected = server.choice === choice;
          return (
            <Pressable
              key={choice}
              onPress={() => updateServer({ ...server, choice })}
              style={[
                styles.row,
                {
                  borderColor: selected ? c.primary : c.border,
                  backgroundColor: selected ? c.codeBg : 'transparent',
                },
              ]}>
              <View style={{ flex: 1, paddingRight: spacing(2) }}>
                <Text style={{ color: c.text, fontSize: fontSize.body }}>
                  {t(`settings.server.${serverKey(choice)}`)}
                </Text>
                <Text style={{ color: c.textMuted, fontSize: fontSize.small }}>
                  {t(`settings.server.${serverKey(choice)}Hint`)}
                </Text>
              </View>
              {selected ? (
                <Text style={{ color: c.primary, fontWeight: '700' }}>✓</Text>
              ) : null}
            </Pressable>
          );
        })}
        {server.choice === 'custom' ? (
          <View style={{ gap: spacing(2) }}>
            <Text style={{ color: c.textMuted, fontSize: fontSize.small }}>
              {t('settings.server.leaveBlankHint')}
            </Text>
            <Text style={{ color: c.textMuted, fontSize: fontSize.small }}>
              {t('settings.server.rendezvousLabel')}
            </Text>
            <TextInput
              style={[
                styles.input,
                { borderColor: c.border, color: c.text, backgroundColor: c.background },
              ]}
              value={server.customRendezvousUrl ?? ''}
              onChangeText={(v) => updateServer({ ...server, customRendezvousUrl: v })}
              placeholder="wss://relay.example/v1"
              placeholderTextColor={c.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <Text style={{ color: c.textMuted, fontSize: fontSize.small }}>
              {t('settings.server.transitLabel')}
            </Text>
            <TextInput
              style={[
                styles.input,
                { borderColor: c.border, color: c.text, backgroundColor: c.background },
              ]}
              value={server.customTransitUrl ?? ''}
              onChangeText={(v) => updateServer({ ...server, customTransitUrl: v })}
              placeholder="tcp://transit.example:4001"
              placeholderTextColor={c.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
            />
            {!isCustomServerUsable(server) ? (
              <Text style={{ color: c.danger, fontSize: fontSize.small }}>
                {t('settings.server.invalidUrl')}
              </Text>
            ) : null}
          </View>
        ) : null}
      </Card>
      </View>

      <PrimaryButton label={t('common.done')} onPress={onHome} />
      <View style={{ height: spacing(6) }} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    padding: spacing(5),
    paddingTop: spacing(14),
    gap: spacing(5),
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: spacing(3),
    paddingVertical: spacing(3),
  },
  swatchButtons: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: spacing(1),
  },
  swatchButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatchLarge: { width: 30, height: 30, borderRadius: 15 },
  modalOverlay: {
    flex: 1,
    justifyContent: 'center',
    padding: spacing(6),
    backgroundColor: 'rgba(0,0,0,0.4)',
  },
  modalSheet: {
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: spacing(4),
    gap: spacing(2),
  },
  serverHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  helpCard: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing(3),
    marginTop: spacing(1),
  },
  helpDismiss: {
    alignSelf: 'flex-end',
    marginTop: spacing(2),
    paddingVertical: spacing(1),
    paddingHorizontal: spacing(2),
  },
  nameInput: {
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: spacing(3),
    paddingVertical: spacing(3),
    fontSize: fontSize.body,
  },
  input: {
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: spacing(3),
    paddingVertical: spacing(3),
    fontSize: fontSize.small,
    fontFamily: 'monospace',
  },
});

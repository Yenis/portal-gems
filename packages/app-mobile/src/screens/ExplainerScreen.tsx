import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { CHAT_EXPLAINED, spacing } from '@portalgems/core';
import { Card, GhostButton, Muted, PrimaryButton, Subtitle, Title } from '../components';
import { useTheme } from '../theme';

const SECTIONS = [
  'codes',
  'e2e',
  'direct',
  'servers',
  'choosing',
  'pairing',
  'limits',
] as const;

/** How transfers work, or how chat does: two pages of the same kind. */
export default function ExplainerScreen({
  chat,
  onHome,
  onChat,
}: {
  chat?: boolean;
  onHome: () => void;
  /** To the page about chat, from the other one. */
  onChat?: () => void;
}) {
  const { t } = useTranslation();
  const c = useTheme();
  const page = chat ? 'explainChat' : 'explain';

  return (
    <ScrollView
      style={{ backgroundColor: c.background }}
      contentContainerStyle={styles.container}>
      <Title onBack={onHome}>{t(`${page}.title`)}</Title>
      <Muted>{t(`${page}.intro`)}</Muted>
      {(chat ? CHAT_EXPLAINED : SECTIONS).map((key) => (
        <Card key={key}>
          <Subtitle>{t(`${page}.${key}Title`)}</Subtitle>
          <Muted>{t(`${page}.${key}Body`)}</Muted>
        </Card>
      ))}
      {onChat ? <GhostButton label={t('explainChat.title')} onPress={onChat} /> : null}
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
});

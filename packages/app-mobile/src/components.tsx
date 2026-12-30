import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import { fontSize, radius, spacing, type ServerChoice } from '@portalgems/core';
import { loadServerSettings, SERVER_CHOICE_KEYS } from './server';
import { useTheme } from './theme';

export function Card({ children }: { children: React.ReactNode }) {
  const c = useTheme();
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: c.surface, borderColor: c.border },
      ]}>
      {children}
    </View>
  );
}

export function Title({
  children,
  onBack,
  right,
}: {
  children: React.ReactNode;
  onBack?: () => void;
  /** At the far end of the line, beside the back arrow's title. */
  right?: React.ReactNode;
}) {
  const c = useTheme();
  const text = (
    <Text style={[styles.title, onBack && styles.titleInRow, { color: c.text }]}>{children}</Text>
  );
  if (!onBack) return text;
  return (
    <View style={styles.titleRow}>
      <Pressable
        onPress={onBack}
        hitSlop={12}
        accessibilityRole="button"
        accessibilityLabel="Back">
        <Svg
          width={28}
          height={28}
          viewBox="0 0 24 24"
          fill="none"
          stroke={c.text}
          strokeWidth={2.5}
          strokeLinecap="round"
          strokeLinejoin="round">
          <Path d="M19 12H5" />
          <Path d="M12 19l-7-7 7-7" />
        </Svg>
      </Pressable>
      {text}
      {right}
    </View>
  );
}

export function Subtitle({ children }: { children: React.ReactNode }) {
  const c = useTheme();
  return <Text style={[styles.subtitle, { color: c.text }]}>{children}</Text>;
}

export function Muted({ children }: { children: React.ReactNode }) {
  const c = useTheme();
  return <Text style={[styles.muted, { color: c.textMuted }]}>{children}</Text>;
}

/** The line under a transfer screen's title: which server the two sides meet
 *  on, and once the data connection is up, whether it is direct or relayed. */
export function TransferRoute({
  kind,
  direct,
}: {
  kind: 'send' | 'receive';
  direct: boolean | null;
}) {
  const { t } = useTranslation();
  const [choice, setChoice] = useState<ServerChoice | null>(null);
  useEffect(() => {
    loadServerSettings().then((s) => setChoice(s.choice));
  }, []);
  if (direct) return <Muted>{t(`transfer.${kind}Direct`)}</Muted>;
  if (!choice) return null;
  return (
    <Muted>
      {t(direct === false ? `transfer.${kind}ViaRelay` : `transfer.${kind}Via`, {
        server: t(`settings.server.${SERVER_CHOICE_KEYS[choice]}`),
      })}
    </Muted>
  );
}

export function PrimaryButton({
  label,
  onPress,
  disabled,
  busy,
  compact,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  compact?: boolean;
}) {
  const c = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      style={({ pressed }) => [
        styles.button,
        compact && styles.compact,
        {
          backgroundColor: c.primary,
          opacity: disabled || busy ? 0.45 : pressed ? 0.8 : 1,
        },
      ]}>
      {busy ? (
        <ActivityIndicator color={c.onPrimary} />
      ) : (
        <Text style={[styles.buttonLabel, { color: c.onPrimary }]}>{label}</Text>
      )}
    </Pressable>
  );
}

export function GhostButton({
  label,
  onPress,
  danger,
  disabled,
  compact,
}: {
  label: string;
  onPress: () => void;
  danger?: boolean;
  disabled?: boolean;
  compact?: boolean;
}) {
  const c = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.button,
        styles.ghost,
        compact && styles.compact,
        { borderColor: c.border, opacity: disabled ? 0.45 : pressed ? 0.7 : 1 },
      ]}>
      <Text style={[styles.buttonLabel, { color: danger ? c.danger : c.text }]}>
        {label}
      </Text>
    </Pressable>
  );
}

export function ProgressBar({ pct }: { pct: number }) {
  const c = useTheme();
  const clamped = Math.max(0, Math.min(100, pct));
  return (
    <View style={[styles.progressTrack, { backgroundColor: c.codeBg }]}>
      <View
        style={[
          styles.progressFill,
          { backgroundColor: c.primary, width: `${clamped}%` },
        ]}
      />
    </View>
  );
}

export function CodeBox({ code }: { code: string }) {
  const c = useTheme();
  return (
    <View style={[styles.codeBox, { backgroundColor: c.codeBg }]}>
      <Text selectable style={[styles.code, { color: c.text }]}>
        {code}
      </Text>
    </View>
  );
}

/** A received message. Selectable and scrollable, because the whole value of a
 *  message is being able to read it and take it somewhere else. */
export function MessageBox({ text }: { text: string }) {
  const c = useTheme();
  return (
    <ScrollView
      style={[styles.messageBox, { backgroundColor: c.codeBg }]}
      contentContainerStyle={{ padding: spacing(3) }}>
      <Text selectable style={[styles.message, { color: c.text }]}>
        {text}
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.lg,
    borderWidth: 1,
    padding: spacing(5),
    gap: spacing(3),
  },
  title: { fontSize: fontSize.title, fontWeight: '700' },
  titleInRow: { flex: 1 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing(2) },
  subtitle: { fontSize: fontSize.subtitle, fontWeight: '600' },
  muted: { fontSize: fontSize.body, lineHeight: 21 },
  button: {
    borderRadius: radius.md,
    paddingVertical: spacing(3.5),
    alignItems: 'center',
    justifyContent: 'center',
  },
  ghost: { borderWidth: 1, backgroundColor: 'transparent' },
  // For buttons that share a row with other content, like a paired device's
  // quick actions.
  compact: { paddingVertical: spacing(2.5), paddingHorizontal: spacing(3.5) },
  buttonLabel: { fontSize: fontSize.body, fontWeight: '600' },
  progressTrack: {
    height: 10,
    borderRadius: 5,
    overflow: 'hidden',
  },
  progressFill: { height: '100%', borderRadius: 5 },
  codeBox: {
    borderRadius: radius.md,
    paddingVertical: spacing(4),
    paddingHorizontal: spacing(3),
    alignItems: 'center',
  },
  code: {
    fontFamily: 'monospace',
    fontSize: fontSize.code,
    fontWeight: '700',
  },
  messageBox: {
    borderRadius: radius.md,
    maxHeight: 260,
  },
  message: {
    fontSize: fontSize.body,
    lineHeight: 21,
  },
});

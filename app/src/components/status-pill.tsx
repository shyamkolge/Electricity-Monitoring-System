import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { DeviceConnectivity, WsConnectionState } from '@/types/api';

type Tone = 'success' | 'warning' | 'danger' | 'neutral' | 'accent';

function toneColors(tone: Tone, theme: ReturnType<typeof useTheme>) {
  switch (tone) {
    case 'success':
      return { backgroundColor: theme.successSoft, color: theme.success };
    case 'warning':
      return { backgroundColor: theme.warningSoft, color: theme.warning };
    case 'danger':
      return { backgroundColor: theme.dangerSoft, color: theme.danger };
    case 'accent':
      return { backgroundColor: theme.accentSoft, color: theme.accent };
    default:
      return { backgroundColor: theme.backgroundSelected, color: theme.textSecondary };
  }
}

const connectivityMeta: Record<
  DeviceConnectivity['status'],
  { label: string; tone: Tone }
> = {
  online: { label: 'Live', tone: 'success' },
  stale: { label: 'Stale', tone: 'warning' },
  offline: { label: 'Offline', tone: 'danger' },
  never_seen: { label: 'Never seen', tone: 'neutral' },
  disabled: { label: 'Disabled', tone: 'neutral' },
};

export function connectivityMetaFor(status: DeviceConnectivity['status']) {
  return connectivityMeta[status] ?? connectivityMeta.never_seen;
}

export function StatusPill({ status }: { status: DeviceConnectivity['status'] }) {
  const theme = useTheme();
  const meta = connectivityMetaFor(status);
  const colors = toneColors(meta.tone, theme);

  return (
    <View style={[styles.pill, { backgroundColor: colors.backgroundColor }]}>
      <View style={[styles.dot, { backgroundColor: colors.color }]} />
      <ThemedText type="smallBold" style={{ color: colors.color }}>
        {meta.label}
      </ThemedText>
    </View>
  );
}

export function TonePill({
  label,
  tone = 'neutral',
}: {
  label: string;
  tone?: Tone;
}) {
  const theme = useTheme();
  const colors = toneColors(tone, theme);
  return (
    <View style={[styles.pill, { backgroundColor: colors.backgroundColor }]}>
      <ThemedText type="small" style={{ color: colors.color }}>
        {label}
      </ThemedText>
    </View>
  );
}

const wsMeta: Record<WsConnectionState, { label: string; tone: Tone }> = {
  connected: { label: 'Connected', tone: 'success' },
  connecting: { label: 'Connecting', tone: 'warning' },
  reconnecting: { label: 'Reconnecting', tone: 'warning' },
  disconnected: { label: 'Disconnected', tone: 'danger' },
  idle: { label: 'Idle', tone: 'neutral' },
};

export function wsLabel(state: WsConnectionState) {
  return wsMeta[state]?.label ?? 'Unknown';
}

export function wsTone(state: WsConnectionState): Tone {
  return wsMeta[state]?.tone ?? 'neutral';
}

export function wsColor(state: WsConnectionState, theme: ReturnType<typeof useTheme>) {
  return toneColors(wsTone(state), theme).color;
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one + 2,
    borderRadius: 999,
    paddingHorizontal: Spacing.two + 2,
    paddingVertical: Spacing.one + 1,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 999,
  },
});

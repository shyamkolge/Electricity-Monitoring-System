import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export type MessageTone = 'info' | 'success' | 'warning' | 'error';

export function InlineMessage({ tone, children }: { tone: MessageTone; children: ReactNode }) {
  const theme = useTheme();

  const palette =
    tone === 'error'
      ? { backgroundColor: theme.dangerSoft, color: theme.danger }
      : tone === 'success'
        ? { backgroundColor: theme.successSoft, color: theme.success }
        : tone === 'warning'
          ? { backgroundColor: theme.warningSoft, color: theme.warning }
          : { backgroundColor: theme.accentSoft, color: theme.accent };

  return (
    <View style={[styles.box, { backgroundColor: palette.backgroundColor }]}>
      <ThemedText type="small" style={{ color: palette.color }}>
        {children}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    borderRadius: 12,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 2,
  },
});

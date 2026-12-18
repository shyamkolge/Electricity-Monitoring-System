import type { ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';

export function ScreenHeader({
  title,
  subtitle,
  right,
}: {
  title: string;
  subtitle?: string;
  right?: ReactNode;
}) {
  const { width } = useWindowDimensions();
  const stackActions = width < 390 && right !== undefined;

  return (
    <View style={[styles.row, stackActions && styles.stackedRow]}>
      <View style={styles.text}>
        <ThemedText numberOfLines={2} style={styles.title}>
          {title}
        </ThemedText>
        {subtitle ? (
          <ThemedText numberOfLines={2} type="small" themeColor="textSecondary">
            {subtitle}
          </ThemedText>
        ) : null}
      </View>
      {right ? <View style={[styles.right, stackActions && styles.stackedRight]}>{right}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.three,
  },
  text: {
    flex: 1,
    minWidth: 0,
    gap: Spacing.half,
  },
  stackedRow: {
    alignItems: 'flex-start',
    flexDirection: 'column',
  },
  title: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  right: {
    paddingTop: Spacing.one,
  },
  stackedRight: {
    paddingTop: 0,
  },
});

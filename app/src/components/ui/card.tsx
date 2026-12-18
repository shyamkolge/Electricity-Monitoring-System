import { StyleSheet, View, type ViewProps } from 'react-native';

import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type CardProps = ViewProps & {
  tone?: 'default' | 'accent' | 'success' | 'danger' | 'warning';
};

export function Card({ style, tone = 'default', ...rest }: CardProps) {
  const theme = useTheme();

  const backgroundColor =
    tone === 'accent'
      ? theme.accentSoft
      : tone === 'success'
        ? theme.successSoft
        : tone === 'danger'
          ? theme.dangerSoft
          : tone === 'warning'
            ? theme.warningSoft
            : theme.backgroundElement;
  const borderColor =
    tone === 'accent'
      ? theme.accent
      : tone === 'success'
        ? theme.success
        : tone === 'danger'
          ? theme.danger
          : tone === 'warning'
            ? theme.warning
            : theme.border;

  return (
    <View
      style={[styles.card, { backgroundColor, borderColor, opacity: tone === 'default' ? 1 : 0.95 }, style]}
      {...rest}
    />
  );
}

export function Divider() {
  const theme = useTheme();
  return <View style={[styles.divider, { backgroundColor: theme.border }]} />;
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    padding: Spacing.three,
    gap: Spacing.two,
    overflow: 'hidden',
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    width: '100%',
    marginVertical: Spacing.two,
  },
});

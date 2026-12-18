import { StyleSheet, useWindowDimensions, View, type ViewProps } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type SummaryTileProps = ViewProps & {
  label: string;
  value: string;
  hint?: string;
  valueColor?: string;
};

export function SummaryTile({ label, value, hint, valueColor, style, ...rest }: SummaryTileProps) {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const compact = width < 360;

  return (
    <View
      style={[
        styles.tile,
        {
          backgroundColor: theme.backgroundElement,
          borderColor: theme.border,
        },
        style,
      ]}
      {...rest}>
      <ThemedText type="small" themeColor="textSecondary">
        {label}
      </ThemedText>
      <ThemedText
        type="subtitle"
        maxFontSizeMultiplier={1.25}
        style={[
          styles.value,
          compact && styles.compactValue,
          valueColor ? { color: valueColor } : null,
        ]}>
        {value}
      </ThemedText>
      {hint ? (
        <ThemedText type="small" themeColor="textSecondary">
          {hint}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    flexBasis: '47%',
    flexGrow: 1,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: Spacing.three,
    gap: Spacing.half,
  },
  value: {
    fontSize: 24,
    lineHeight: 30,
  },
  compactValue: {
    fontSize: 21,
    lineHeight: 27,
  },
});

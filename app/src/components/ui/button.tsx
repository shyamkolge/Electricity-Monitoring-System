import { Pressable, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type ButtonVariant = 'primary' | 'secondary' | 'subtle';

type ButtonProps = {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  compact?: boolean;
  fullWidth?: boolean;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
};

export function Button({
  label,
  onPress,
  variant = 'primary',
  disabled = false,
  compact = false,
  fullWidth = false,
  accessibilityLabel,
  style,
}: ButtonProps) {
  const theme = useTheme();

  const backgroundColor =
    variant === 'primary'
      ? theme.accent
      : variant === 'subtle'
        ? theme.accentSoft
        : theme.backgroundElement;
  const borderColor = variant === 'secondary' ? theme.border : backgroundColor;
  const textColor =
    variant === 'primary' ? theme.onAccent : variant === 'subtle' ? theme.accent : theme.text;

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.button,
        compact ? styles.compact : styles.regular,
        fullWidth && styles.fullWidth,
        {
          backgroundColor,
          borderColor,
          opacity: disabled ? 0.5 : pressed ? 0.7 : 1,
        },
        style,
      ]}>
      <ThemedText
        type="smallBold"
        style={[styles.label, compact ? styles.compactLabel : null, { color: textColor }]}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start',
  },
  regular: {
    minHeight: 46,
    paddingHorizontal: Spacing.three + 2,
    paddingVertical: Spacing.two + 4,
  },
  compact: {
    minHeight: 38,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  fullWidth: {
    alignSelf: 'stretch',
  },
  label: {
    flexShrink: 1,
    fontSize: 15,
    textAlign: 'center',
  },
  compactLabel: {
    fontSize: 14,
  },
});

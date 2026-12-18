import { useState } from 'react';
import {
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type TextFieldProps = {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  hint?: string;
  secure?: boolean;
  editable?: boolean;
  accessibilityLabel?: string;
} & Pick<
  TextInputProps,
  'autoCapitalize' | 'autoCorrect' | 'autoComplete' | 'inputMode' | 'returnKeyType' | 'onSubmitEditing'
>;

export function TextField({
  label,
  value,
  onChangeText,
  placeholder,
  hint,
  secure = false,
  editable = true,
  accessibilityLabel,
  autoCapitalize = 'none',
  autoCorrect = false,
  autoComplete = 'off',
  inputMode,
  returnKeyType,
  onSubmitEditing,
}: TextFieldProps) {
  const theme = useTheme();
  const [focused, setFocused] = useState(false);
  const [revealed, setRevealed] = useState(false);

  return (
    <View style={styles.field}>
      <ThemedText type="small" themeColor="textSecondary" style={styles.label}>
        {label}
      </ThemedText>
      <View
        style={[
          styles.inputRow,
          {
            backgroundColor: theme.background,
            borderColor: focused ? theme.accent : theme.border,
            opacity: editable ? 1 : 0.6,
          },
        ]}>
        <TextInput
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={theme.textSecondary}
          secureTextEntry={secure && !revealed}
          editable={editable}
          autoCapitalize={autoCapitalize}
          autoCorrect={autoCorrect}
          autoComplete={autoComplete}
          inputMode={inputMode}
          returnKeyType={returnKeyType}
          onSubmitEditing={onSubmitEditing}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          accessibilityLabel={accessibilityLabel ?? label}
          style={[styles.input, { color: theme.text }]}
        />
        {secure ? (
          <Pressable
            onPress={() => setRevealed((current) => !current)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={revealed ? 'Hide password' : 'Show password'}
            style={({ pressed }) => [styles.toggle, { opacity: pressed ? 0.6 : 1 }]}>
            <ThemedText type="smallBold" themeColor="accent">
              {revealed ? 'Hide' : 'Show'}
            </ThemedText>
          </Pressable>
        ) : null}
      </View>
      {hint ? (
        <ThemedText type="small" themeColor="textSecondary">
          {hint}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: {
    gap: Spacing.one + 2,
  },
  label: {
    fontWeight: '600',
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: Spacing.three,
    minHeight: 48,
  },
  input: {
    flex: 1,
    minWidth: 0,
    paddingVertical: Spacing.two + 2,
    fontSize: 16,
  },
  toggle: {
    paddingVertical: Spacing.one,
  },
});

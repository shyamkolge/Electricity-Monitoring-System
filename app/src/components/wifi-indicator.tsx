import { SymbolView } from 'expo-symbols';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export function WifiIndicator({
  ssid,
  connected,
}: {
  ssid: string | null;
  connected: boolean;
}) {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const networkName = ssid?.trim();

  if (!connected) {
    return (
      <View
        accessibilityLabel="Wi-Fi disconnected"
        accessibilityRole="image"
        style={[styles.disconnected, { backgroundColor: theme.dangerSoft }]}
      >
        <SymbolView
          name={{ ios: 'wifi.slash', android: 'wifi_off', web: 'wifi_off' }}
          size={18}
          weight="semibold"
          tintColor={theme.danger}
        />
      </View>
    );
  }

  return (
    <View
      accessibilityLabel={networkName ? `Wi-Fi connected to ${networkName}` : 'Wi-Fi connected'}
      accessibilityRole="text"
      style={[
        styles.container,
        {
          backgroundColor: theme.successSoft,
          maxWidth:
            width < 390
              ? Math.min(180, Math.max(144, width - 32))
              : Math.min(160, Math.max(120, width - 260)),
        },
      ]}
    >
      <SymbolView
        name={{ ios: 'wifi', android: 'wifi', web: 'wifi' }}
        size={17}
        weight="semibold"
        tintColor={theme.success}
      />
      <ThemedText numberOfLines={1} type="smallBold" style={[styles.name, { color: theme.success }]}>
        {networkName ?? 'Wi-Fi'}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    borderRadius: 999,
    flexDirection: 'row',
    gap: Spacing.one,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.one,
  },
  disconnected: {
    alignItems: 'center',
    borderRadius: 999,
    height: 32,
    justifyContent: 'center',
    width: 32,
  },
  name: {
    flexShrink: 1,
  },
});

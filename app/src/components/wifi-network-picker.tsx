import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { InlineMessage } from '@/components/ui/inline-message';
import { LOCAL_SETUP_API_URL } from '@/constants/config';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { ApiClient } from '@/services/api';
import type { LocalWifiNetwork } from '@/types/api';

const SCAN_TIMEOUT_MS = 20_000;

function signalLabel(rssi: number) {
  if (rssi >= -60) return 'Strong signal';
  if (rssi >= -75) return 'Good signal';
  return 'Weak signal';
}

/**
 * Lists nearby Wi-Fi networks reported by the monitor's setup hotspot so the
 * customer can pick the exact network instead of typing it.
 */
export function WifiNetworkPicker({
  onSelect,
  disabled,
}: {
  onSelect: (ssid: string) => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  const scanApi = useMemo(() => new ApiClient(LOCAL_SETUP_API_URL, SCAN_TIMEOUT_MS), []);
  const [scanning, setScanning] = useState(false);
  const [networks, setNetworks] = useState<LocalWifiNetwork[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function scan() {
    if (scanning || disabled) return;
    setScanning(true);
    setError(null);
    try {
      const result = await scanApi.scanSetupNetworks();
      const sorted = [...(result.networks ?? [])].sort((a, b) => b.rssi - a.rssi);
      setNetworks(sorted);
    } catch {
      setNetworks(null);
      setError(
        "Couldn't scan nearby networks. Make sure this phone is still connected to the setup hotspot, then try again.",
      );
    } finally {
      setScanning(false);
    }
  }

  return (
    <View style={styles.container}>
      <Button
        label={scanning ? 'Scanning...' : 'Scan nearby networks'}
        variant="subtle"
        compact
        onPress={() => void scan()}
        disabled={scanning || disabled}
        accessibilityLabel="Scan nearby Wi-Fi networks"
      />

      {error ? <InlineMessage tone="error">{error}</InlineMessage> : null}

      {networks && networks.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          No networks found nearby. You can still type the name above.
        </ThemedText>
      ) : null}

      {networks?.map((network) => (
        <Pressable
          key={network.ssid}
          onPress={() => onSelect(network.ssid)}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={`Use network ${network.ssid}`}
          style={({ pressed }) => [
            styles.item,
            {
              backgroundColor: theme.background,
              borderColor: theme.border,
              opacity: pressed || disabled ? 0.6 : 1,
            },
          ]}>
          <ThemedText type="smallBold" numberOfLines={1} style={styles.ssid}>
            {network.ssid}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {signalLabel(network.rssi)} · {network.secure ? 'Secured' : 'Open'}
          </ThemedText>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: Spacing.one + 2,
  },
  item: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 2,
    gap: 2,
  },
  ssid: {
    flexShrink: 1,
  },
});

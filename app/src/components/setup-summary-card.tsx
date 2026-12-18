import { StyleSheet, View } from 'react-native';

import { TonePill, connectivityMetaFor } from '@/components/status-pill';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Spacing } from '@/constants/theme';
import { useApp } from '@/providers/app-provider';

/**
 * Compact Wi-Fi and setup card on the Dashboard. Change Wi-Fi sends a new
 * network to an online monitor through the backend; the guided setup flow
 * remains available for first-time setup and hotspot recovery.
 */
export function SetupSummaryCard() {
  const { selectedDevice, openWifiSetup, restartOnboarding } = useApp();
  const device = selectedDevice;
  const meta = device ? connectivityMetaFor(device.connectivity.status) : null;

  return (
    <Card>
      <View style={styles.titleRow}>
        <ThemedText type="smallBold" style={styles.cardTitle}>
          Wi-Fi &amp; setup
        </ThemedText>
        {meta ? <TonePill label={meta.label} tone={meta.tone} /> : null}
      </View>
      <ThemedText type="small" themeColor="textSecondary">
        {device
          ? 'Change networks without joining a hotspot. Use the setup guide for first-time setup or recovery.'
          : 'Connect your monitor to Wi-Fi to start monitoring.'}
      </ThemedText>
      <View style={styles.buttonRow}>
        <Button label="Change Wi-Fi" onPress={openWifiSetup} />
        <Button
          label="Setup guide"
          variant="secondary"
          onPress={() => void restartOnboarding()}
        />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  cardTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 17,
  },
  buttonRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two,
    marginTop: Spacing.one,
  },
});

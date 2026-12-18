import { useState, type ReactNode } from 'react';
import { Linking, StyleSheet, View } from 'react-native';

import { OnlineWifiChangeCard } from '@/components/online-wifi-change-card';
import { TonePill } from '@/components/status-pill';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InlineMessage, type MessageTone } from '@/components/ui/inline-message';
import { ScreenHeader } from '@/components/ui/screen-header';
import { TextField } from '@/components/ui/text-field';
import { WifiNetworkPicker } from '@/components/wifi-network-picker';
import { Spacing } from '@/constants/theme';
import { useLocalWifiSetup, type SetupNotice } from '@/hooks/use-local-wifi-setup';
import { useTheme } from '@/hooks/use-theme';
import { openPhoneWifiSettings } from '@/lib/wifi';
import { useApp } from '@/providers/app-provider';

function noticeTone(kind: SetupNotice['kind']): MessageTone {
  if (kind === 'error') return 'error';
  if (kind === 'success') return 'success';
  return 'info';
}

async function openWifiSettings() {
  try {
    await openPhoneWifiSettings();
  } catch {
    try {
      await Linking.openSettings();
    } catch {
      // The card copy already tells the customer where to join the hotspot.
    }
  }
}

/**
 * Shared Wi-Fi setup content used by both the first-run guide and the
 * full-screen Wi-Fi screen opened from the dashboard.
 *
 * - If the monitor is known and not currently reachable on its setup hotspot,
 *   it offers a direct update through the backend (no hotspot to join).
 * - If the phone is on the monitor's setup hotspot (or no monitor exists yet),
 *   it walks through joining the hotspot and entering the home Wi-Fi details.
 */
export function WifiSetupFlow({
  showHeader = true,
  onClose,
  headerRight,
}: {
  showHeader?: boolean;
  onClose?: () => void;
  headerRight?: ReactNode;
}) {
  const theme = useTheme();
  const { devices, selectedDevice } = useApp();
  const device = selectedDevice ?? devices[0] ?? null;
  const {
    status,
    reachable,
    checking,
    notice,
    sending,
    confirmed,
    submitting,
    requestingSetup,
    submittedSsid,
    hotspotName,
    sendCredentials,
    requestSetupHotspot,
  } = useLocalWifiSetup();

  const [ssid, setSsid] = useState('');
  const [password, setPassword] = useState('');

  async function submitCredentials() {
    const accepted = await sendCredentials(ssid, password);
    if (accepted) setPassword('');
  }

  const directMode = !confirmed && !reachable && !submittedSsid && device !== null;

  return (
    <>
      {showHeader ? (
        <ScreenHeader
          title={directMode ? 'Change Wi-Fi' : 'Set up Wi-Fi'}
          subtitle={
            directMode && device
              ? `Send a new network to ${device.name} without joining a hotspot.`
              : 'Connect your monitor to your home Wi-Fi.'
          }
          right={headerRight}
        />
      ) : null}

      {confirmed && notice ? (
        <Card tone="success">
          <ThemedText type="smallBold" style={[styles.successTitle, { color: theme.success }]}>
            Wi-Fi connected
          </ThemedText>
          <ThemedText type="small" style={{ color: theme.success }}>
            {notice.text}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Rejoin your normal Wi-Fi on this phone to see live readings on the dashboard.
          </ThemedText>
          <Button
            label="Open Wi-Fi settings"
            variant="secondary"
            onPress={() => void openWifiSettings()}
            fullWidth
          />
          {onClose ? <Button label="Done" onPress={onClose} fullWidth /> : null}
        </Card>
      ) : directMode && device ? (
        <OnlineWifiChangeCard
          device={device}
          hotspotName={hotspotName}
          onClose={onClose}
          onRequestSetupHotspot={() => void requestSetupHotspot()}
          requestingSetup={requestingSetup}
          remoteNotice={notice}
        />
      ) : submittedSsid && !confirmed ? (
        <Card>
          <View style={styles.titleRow}>
            <ThemedText type="smallBold" style={styles.cardTitle}>
              Connecting to {submittedSsid}
            </ThemedText>
            <TonePill label="Connecting" tone="accent" />
          </View>
          <ThemedText type="small" themeColor="textSecondary">
            Keep this phone nearby while the monitor joins the network and checks the connection.
          </ThemedText>
          {notice ? <InlineMessage tone={noticeTone(notice.kind)}>{notice.text}</InlineMessage> : null}
          {!reachable ? (
            <Button
              label="Open Wi-Fi settings"
              variant="secondary"
              onPress={() => void openWifiSettings()}
              fullWidth
            />
          ) : null}
        </Card>
      ) : (
        <>
          <Card>
            <View style={styles.titleRow}>
              <ThemedText type="smallBold" style={styles.cardTitle}>
                Join the setup hotspot
              </ThemedText>
              <TonePill
                label={reachable ? 'Connected' : checking ? 'Checking' : 'Not connected'}
                tone={reachable ? 'success' : checking ? 'neutral' : 'warning'}
              />
            </View>
            <ThemedText type="small" themeColor="textSecondary">
              {reachable
                ? `This phone is connected to ${status?.setupApSsid || hotspotName}. Enter your home Wi-Fi below.`
                : `On your phone's Wi-Fi settings, join ${hotspotName}. This screen will detect it automatically.`}
            </ThemedText>
            {!reachable ? (
              <Button
                label="Open Wi-Fi settings"
                variant="secondary"
                onPress={() => void openWifiSettings()}
                disabled={submitting}
                fullWidth
              />
            ) : null}
          </Card>

          <Card>
            <ThemedText type="smallBold" style={styles.cardTitle}>
              Enter your home Wi-Fi
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              The monitor will use this network for live readings.
            </ThemedText>

            <TextField
              label="Wi-Fi name"
              value={ssid}
              onChangeText={setSsid}
              placeholder="Network name"
              editable={!submitting}
              accessibilityLabel="Wi-Fi network name"
            />
            <WifiNetworkPicker onSelect={setSsid} disabled={submitting || !reachable} />
            <TextField
              label="Password"
              value={password}
              onChangeText={setPassword}
              placeholder="Password"
              secure
              hint="Leave blank if the network has no password."
              editable={!submitting}
              accessibilityLabel="Wi-Fi password"
              returnKeyType="done"
              onSubmitEditing={() => {
                if (reachable) void submitCredentials();
              }}
            />

            <Button
              label={sending ? 'Sending...' : 'Connect monitor'}
              onPress={() => void submitCredentials()}
              disabled={submitting || !reachable}
              fullWidth
            />
            {!reachable ? (
              <ThemedText type="small" themeColor="textSecondary">
                Join {hotspotName} first to enable this button.
              </ThemedText>
            ) : null}
            {notice && reachable && notice.kind === 'error' ? (
              <InlineMessage tone="error">{notice.text}</InlineMessage>
            ) : null}
          </Card>
        </>
      )}
    </>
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
  successTitle: {
    fontSize: 18,
  },
});

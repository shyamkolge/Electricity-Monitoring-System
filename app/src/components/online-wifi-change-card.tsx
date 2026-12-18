import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { StatusPill } from '@/components/status-pill';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InlineMessage, type MessageTone } from '@/components/ui/inline-message';
import { TextField } from '@/components/ui/text-field';
import { Spacing } from '@/constants/theme';
import type { SetupNotice } from '@/hooks/use-local-wifi-setup';
import { useOnlineWifiChange } from '@/hooks/use-online-wifi-change';
import { useTheme } from '@/hooks/use-theme';
import type { DeviceView } from '@/types/api';

function noticeTone(kind: SetupNotice['kind']): MessageTone {
  if (kind === 'error') return 'error';
  if (kind === 'success') return 'success';
  return 'info';
}

/**
 * Changes the Wi-Fi network of a known monitor directly through the backend
 * while the phone stays on its normal internet Wi-Fi. The setup-hotspot
 * fallback remains available as a secondary action.
 */
export function OnlineWifiChangeCard({
  device,
  hotspotName,
  onClose,
  onRequestSetupHotspot,
  requestingSetup,
  remoteNotice,
}: {
  device: DeviceView;
  hotspotName: string;
  onClose?: () => void;
  onRequestSetupHotspot: () => void;
  requestingSetup: boolean;
  remoteNotice: SetupNotice | null;
}) {
  const theme = useTheme();
  const { notice, submitting, busy, confirmed, sendWifi } = useOnlineWifiChange(device);

  const [ssid, setSsid] = useState('');
  const [password, setPassword] = useState('');
  const online = device.connectivity.status === 'online';

  async function submit() {
    const accepted = await sendWifi(ssid, password);
    if (accepted) setPassword('');
  }

  if (confirmed && notice) {
    return (
      <Card tone="success">
        <ThemedText type="smallBold" style={[styles.successTitle, { color: theme.success }]}>
          Wi-Fi updated
        </ThemedText>
        <ThemedText type="small" style={{ color: theme.success }}>
          {notice.text}
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Your monitor will reconnect automatically and live readings will resume.
        </ThemedText>
        {onClose ? <Button label="Done" onPress={onClose} fullWidth /> : null}
      </Card>
    );
  }

  return (
    <>
      <Card>
        <View style={styles.titleRow}>
          <ThemedText type="smallBold" style={styles.cardTitle}>
            New Wi-Fi details
          </ThemedText>
          <StatusPill status={device.connectivity.status} />
        </View>
        <ThemedText type="small" themeColor="textSecondary">
          Enter the network your monitor should use. It keeps its current Wi-Fi if the new network
          doesn&apos;t work.
        </ThemedText>

        {!online ? (
          <InlineMessage tone="warning">
            {device.name} is offline right now. Wait for it to reconnect, or use the setup hotspot
            below.
          </InlineMessage>
        ) : null}

        <TextField
          label="Wi-Fi name"
          value={ssid}
          onChangeText={setSsid}
          placeholder="Network name"
          accessibilityLabel="Wi-Fi network name"
        />
        <TextField
          label="Password"
          value={password}
          onChangeText={setPassword}
          placeholder="Password"
          secure
          hint="Leave blank if the network has no password."
          accessibilityLabel="Wi-Fi password"
          returnKeyType="done"
          onSubmitEditing={() => void submit()}
        />

        <Button
          label={
            submitting
              ? 'Sending...'
              : busy
                ? 'Waiting for monitor...'
                : 'Update Wi-Fi'
          }
          onPress={() => void submit()}
          disabled={busy || !online}
          fullWidth
        />

        {notice && notice.kind !== 'success' ? (
          <InlineMessage tone={noticeTone(notice.kind)}>{notice.text}</InlineMessage>
        ) : null}
      </Card>

      <Card>
        <ThemedText type="smallBold">Can&apos;t update right now?</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Ask the monitor to open its temporary {hotspotName} hotspot, then join it from your
          phone&apos;s Wi-Fi settings.
        </ThemedText>
        <Button
          label={requestingSetup ? 'Requesting hotspot...' : 'Use setup hotspot'}
          variant="secondary"
          onPress={onRequestSetupHotspot}
          disabled={busy || requestingSetup || !online}
          fullWidth
        />
        {remoteNotice ? (
          <InlineMessage tone={noticeTone(remoteNotice.kind)}>{remoteNotice.text}</InlineMessage>
        ) : null}
      </Card>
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

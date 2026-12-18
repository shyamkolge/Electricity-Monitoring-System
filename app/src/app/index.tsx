import { RefreshControl, StyleSheet, useWindowDimensions, View } from 'react-native';

import { DevicePicker } from '@/components/device-picker';
import { LineChart } from '@/components/line-chart';
import { Screen } from '@/components/screen';
import { SetupSummaryCard } from '@/components/setup-summary-card';
import { StatusPill } from '@/components/status-pill';
import { ThemedText } from '@/components/themed-text';
import { WifiIndicator } from '@/components/wifi-indicator';
import { Button } from '@/components/ui/button';
import { Card, Divider } from '@/components/ui/card';
import { Collapsible } from '@/components/ui/collapsible';
import { KeyValueRow } from '@/components/ui/key-value-row';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  formatAgeMs,
  formatBytes,
  formatDateTime,
  formatInteger,
  formatVolts,
} from '@/lib/format';
import { useApp } from '@/providers/app-provider';

const ISSUE_COPY: Record<string, string> = {
  'Device has not reported to the backend yet.': "Waiting for the monitor's first reading.",
  'Device is offline. Live data is not current.': 'The monitor is offline. Readings are not live.',
  'Live readings are stale.': 'Readings are out of date.',
  'Device reports that its RTC timestamp is not valid.': "The monitor's clock is not set correctly.",
  'Device SD card is not available.': "The monitor's SD card is unavailable. History sync may not work.",
  'Device SD card free space is below 5 MB.': 'The SD card is almost full (less than 5 MB free).',
  'CT1 (GPIO 34) is not reporting a current. Check the sensor and its burden circuit.':
    'Channel 1 is not reporting a reading. Check the sensor connection.',
  'CT2 (GPIO 35) is not reporting a current. Check the sensor and its burden circuit.':
    'Channel 2 is not reporting a reading. Check the sensor connection.',
};

function friendlyIssue(message: string) {
  const normalized = message.trim();
  const waiting = /^(\d+) historical records are waiting to be synchronized\.$/.exec(normalized);
  if (waiting) {
    return `${Number(waiting[1]).toLocaleString()} readings are waiting to be synced.`;
  }
  return ISSUE_COPY[normalized] ?? normalized;
}

function CurrentChannel({
  label,
  value,
  showFault,
}: {
  label: string;
  value: number | null | undefined;
  showFault: boolean;
}) {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const compact = width < 360;
  const unavailable = value === null || value === undefined;

  return (
    <View style={styles.channelBlock}>
      <ThemedText type="small" themeColor="textSecondary" style={styles.channelLabel}>
        {label}
      </ThemedText>
      <View style={styles.currentValueRow}>
        <ThemedText
          maxFontSizeMultiplier={1.1}
          style={[styles.currentValue, compact && styles.compactCurrentValue]}>
          {unavailable ? '--' : value.toFixed(2)}
        </ThemedText>
        <ThemedText type="subtitle" themeColor="textSecondary" style={styles.unit}>
          A
        </ThemedText>
      </View>
      {unavailable && showFault ? (
        <ThemedText type="small" style={{ color: theme.warning }}>
          Sensor unavailable
        </ThemedText>
      ) : null}
    </View>
  );
}

export default function DashboardScreen() {
  const theme = useTheme();
  const {
    devices,
    devicesError,
    devicesLoading,
    refreshDevices,
    selectedDeviceId,
    selectedDevice: device,
    selectDevice,
    openWifiSetup,
    lastLiveMessageAt,
    now,
  } = useApp();

  const live = device?.live ?? null;
  const latest = live?.latest ?? null;
  const lastReadingAt = latest?.receivedAt ?? lastLiveMessageAt;
  const ageMs =
    lastReadingAt && now
      ? Math.max(0, now - new Date(lastReadingAt).getTime())
      : (live?.ageMs ?? null);
  const ageLabel =
    ageMs === null ? null : ageMs < 1000 ? 'just now' : `${formatAgeMs(ageMs)} ago`;
  const history = live?.history ?? [];
  const channel1ChartPoints = history.map((point) => ({
    label: point.timestamp,
    value: point.current,
    timestamp: point.timestamp,
  }));
  const channel2ChartPoints = history.map((point) => ({
    label: point.timestamp,
    value: point.current2,
    timestamp: point.timestamp,
  }));
  const issues = device?.health.issues ?? [];

  return (
    <Screen
      refreshControl={
        <RefreshControl
          refreshing={devicesLoading}
          onRefresh={() => void refreshDevices()}
          tintColor={theme.accent}
        />
      }>
      <ScreenHeader
        title={device?.name ?? 'Your monitor'}
        subtitle={device?.location ?? (device ? 'Live current readings' : 'Not connected yet')}
        right={
          device ? (
            <WifiIndicator
              ssid={device.wifiSsid}
              connected={device.connectivity.status === 'online'}
            />
          ) : undefined
        }
      />

      <DevicePicker
        devices={devices}
        selectedDeviceId={selectedDeviceId}
        onSelect={selectDevice}
      />

      {devicesError ? (
        <Card tone="warning">
          <ThemedText type="smallBold" style={{ color: theme.warning }}>
            Can&apos;t reach the monitoring service
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Check your internet connection, then pull down to try again.
          </ThemedText>
        </Card>
      ) : null}

      {!device ? (
        <Card>
          <ThemedText type="smallBold" style={styles.cardTitle}>
            No monitor connected yet
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Power on your monitor and connect it to Wi-Fi. It will appear here automatically.
          </ThemedText>
          <View style={styles.buttonRow}>
            <Button label="Set up Wi-Fi" onPress={openWifiSetup} />
            <Button
              label="Check again"
              variant="secondary"
              onPress={() => void refreshDevices()}
            />
          </View>
        </Card>
      ) : (
        <>
          {device.disabled ? (
            <Card tone="danger">
              <ThemedText type="smallBold" style={{ color: theme.danger }}>
                Monitoring paused
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                This monitor has been disabled. Contact your administrator to turn it back on.
              </ThemedText>
            </Card>
          ) : null}

          {issues.length > 0 ? (
            <Card tone="warning">
              <ThemedText type="smallBold" style={{ color: theme.warning }}>
                Alerts
              </ThemedText>
              {issues.map((issue, index) => (
                <ThemedText
                  key={`${issue.message}-${index}`}
                  type="small"
                  style={{
                    color: issue.severity === 'critical' ? theme.danger : theme.warning,
                  }}>
                  • {friendlyIssue(issue.message)}
                </ThemedText>
              ))}
            </Card>
          ) : null}

          <Card>
            <View style={styles.readingHeader}>
              <ThemedText type="smallBold" style={styles.cardTitle}>
                Live current
              </ThemedText>
              <StatusPill status={device.connectivity.status} />
            </View>

            <View style={styles.currentRow}>
              <CurrentChannel
                label="Channel 1"
                value={latest?.current}
                showFault={latest !== null}
              />
              <CurrentChannel
                label="Channel 2"
                value={latest?.current2}
                showFault={latest !== null}
              />
            </View>

            <ThemedText type="small" themeColor="textSecondary">
              {latest
                ? ageLabel
                  ? `Updated ${ageLabel}`
                  : 'Reading received'
                : 'Waiting for the first reading...'}
            </ThemedText>

            {latest && device.connectivity.status !== 'online' ? (
              <ThemedText type="small" style={{ color: theme.warning }}>
                Showing the last known reading. It is not live.
              </ThemedText>
            ) : null}

          </Card>

          <Card>
            <ThemedText type="smallBold" style={styles.cardTitle}>
              Channel 1 trend
            </ThemedText>
            <LineChart
              points={channel1ChartPoints}
              height={170}
              primaryLabel="Channel 1"
              emptyLabel="Channel 1 trend will appear as readings come in."
            />
          </Card>

          <Card>
            <ThemedText type="smallBold" style={styles.cardTitle}>
              Channel 2 trend
            </ThemedText>
            <LineChart
              points={channel2ChartPoints}
              height={170}
              primaryColor={theme.warning}
              primaryLabel="Channel 2"
              emptyLabel="Channel 2 trend will appear as readings come in."
            />
          </Card>

          <Collapsible title="Device info">
            <View style={styles.details}>
              <ThemedText type="smallBold">Last reading</ThemedText>
              <KeyValueRow
                label="Time"
                value={latest ? formatDateTime(latest.timestamp) : 'No reading yet'}
              />
              <KeyValueRow
                label="Channel 1 RMS"
                value={formatVolts(latest?.measuredRmsVoltage)}
              />
              <KeyValueRow
                label="Channel 1 corrected RMS"
                value={formatVolts(latest?.correctedRmsVoltage)}
              />
              <KeyValueRow
                label="Channel 2 RMS"
                value={formatVolts(latest?.measuredRmsVoltage2)}
              />
              <KeyValueRow
                label="Channel 2 corrected RMS"
                value={formatVolts(latest?.correctedRmsVoltage2)}
              />
              <ThemedText type="small" themeColor="textSecondary">
                Power, energy, and power factor are not measured.
              </ThemedText>

              <Divider />
              <ThemedText type="smallBold">Monitor</ThemedText>
              <KeyValueRow label="Monitor ID" value={device.id} />
              <KeyValueRow label="Firmware" value={device.firmwareVersion ?? 'Not reported'} />
              <KeyValueRow label="Last seen" value={formatDateTime(device.connectivity.lastSeenAt)} />

              {device.storage ? (
                <>
                  <Divider />
                  <ThemedText type="smallBold">Storage</ThemedText>
                  <KeyValueRow
                    label="SD card"
                    value={
                      device.storage.sdReady === false
                        ? 'Unavailable'
                        : device.storage.sdReady === true
                          ? 'Ready'
                          : 'Not reported'
                    }
                    valueColor={
                      device.storage.sdReady === false
                        ? theme.danger
                        : device.storage.sdReady === true
                          ? theme.success
                          : undefined
                    }
                  />
                  <KeyValueRow
                    label="Saved readings"
                    value={formatInteger(device.storage.totalRecords)}
                  />
                  <KeyValueRow label="Free space" value={formatBytes(device.storage.freeBytes)} />
                </>
              ) : null}
            </View>
          </Collapsible>
        </>
      )}

      <SetupSummaryCard />
    </Screen>
  );
}

const styles = StyleSheet.create({
  cardTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 17,
  },
  readingHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  currentRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-end',
    gap: Spacing.three,
    marginTop: Spacing.one,
  },
  channelBlock: {
    flexGrow: 1,
    flexBasis: 132,
    gap: 2,
  },
  channelLabel: {
    fontWeight: '600',
  },
  currentValueRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: Spacing.one,
  },
  currentValue: {
    fontSize: 44,
    lineHeight: 48,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  compactCurrentValue: {
    fontSize: 38,
    lineHeight: 42,
  },
  unit: {
    marginBottom: 6,
  },
  details: {
    gap: Spacing.one,
  },
  buttonRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
    marginTop: Spacing.one,
  },
});

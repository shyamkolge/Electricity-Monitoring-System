import { useCallback } from 'react';
import {
  RefreshControl,
  StyleSheet,
  Switch,
  View,
  type DimensionValue,
} from 'react-native';
import { useFocusEffect } from 'expo-router';

import { DevicePicker } from '@/components/device-picker';
import { Screen } from '@/components/screen';
import { TonePill } from '@/components/status-pill';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Collapsible } from '@/components/ui/collapsible';
import { KeyValueRow } from '@/components/ui/key-value-row';
import { ScreenHeader } from '@/components/ui/screen-header';
import { SummaryTile } from '@/components/ui/summary-tile';
import { Spacing } from '@/constants/theme';
import { useDeviceSync } from '@/hooks/use-device-sync';
import { useTheme } from '@/hooks/use-theme';
import { formatBytes, formatInteger, formatRelative } from '@/lib/format';
import { useApp } from '@/providers/app-provider';
import type { SyncPhase } from '@/types/api';

const phaseMeta: Record<
  SyncPhase,
  { label: string; tone: 'success' | 'warning' | 'danger' | 'accent' | 'neutral'; hint: string }
> = {
  idle: {
    label: 'Ready',
    tone: 'neutral',
    hint: "Readings on the monitor's SD card can be copied to this phone.",
  },
  starting: { label: 'Starting', tone: 'accent', hint: 'Starting sync...' },
  waiting_for_device: {
    label: 'Waiting',
    tone: 'warning',
    hint: 'Waiting for the monitor to send readings...',
  },
  receiving: { label: 'Receiving', tone: 'accent', hint: 'Downloading readings from the monitor...' },
  inserting: { label: 'Saving', tone: 'accent', hint: 'Saving readings to this phone...' },
  acknowledging: { label: 'Finishing', tone: 'accent', hint: 'Finishing up...' },
  complete: { label: 'Synced', tone: 'success', hint: 'Everything is up to date.' },
  waiting: {
    label: 'Waiting',
    tone: 'warning',
    hint: "The monitor didn't finish in time. Make sure it's online, then try again.",
  },
  failed: {
    label: 'Needs retry',
    tone: 'danger',
    hint: "Sync didn't finish. Check your connection and try again.",
  },
};

export default function SyncScreen() {
  const theme = useTheme();
  const {
    devices,
    selectedDeviceId,
    selectedDevice: device,
    selectDevice,
  } = useApp();

  const {
    metadata,
    totals,
    serverStatus,
    deviceStatus,
    progress,
    running,
    loading,
    error,
    serverError,
    autoSync,
    updateAutoSync,
    syncNow,
    refresh,
    backlog,
    devicePending,
  } = useDeviceSync(device?.id ?? null);

  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );

  if (!device) {
    return (
      <Screen>
        <ScreenHeader title="Sync" subtitle="Download readings from your monitor" />
        <Card>
          <ThemedText type="smallBold" style={styles.cardTitle}>
            No monitor connected yet
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            When your monitor connects, you can copy its historical readings to this phone.
          </ThemedText>
        </Card>
      </Screen>
    );
  }

  const phase = phaseMeta[progress.phase] ?? phaseMeta.idle;
  const hint =
    progress.phase === 'complete' && progress.recordsThisRun > 0
      ? `Saved ${formatInteger(progress.recordsThisRun)} new readings.`
      : phase.hint;
  const percent = progress.percent;
  const barWidth: DimensionValue = `${
    percent === null ? (running ? 12 : 0) : Math.max(2, Math.min(100, percent))
  }%` as DimensionValue;

  const syncMeta =
    metadata?.syncStatus === 'synced'
      ? { label: 'Up to date', tone: 'success' as const }
      : metadata?.syncStatus === 'syncing'
        ? { label: 'Syncing', tone: 'accent' as const }
        : metadata?.syncStatus === 'waiting'
          ? { label: 'Waiting', tone: 'warning' as const }
          : metadata?.syncStatus === 'failed'
            ? { label: 'Needs retry', tone: 'danger' as const }
            : { label: 'Never synced', tone: 'neutral' as const };

  const pendingCount =
    devicePending ?? serverStatus?.deviceReportedPendingRecords ?? backlog ?? 0;
  const sdReady = deviceStatus?.storage?.sdReady ?? device.storage?.sdReady;
  const freeBytes = deviceStatus?.storage?.freeBytes ?? device.storage?.freeBytes;

  return (
    <Screen
      refreshControl={
        <RefreshControl
          refreshing={loading}
          onRefresh={() => void refresh()}
          tintColor={theme.accent}
        />
      }>
      <ScreenHeader
        title="Sync"
        subtitle={`Download readings from ${device.name}`}
        right={<TonePill label={syncMeta.label} tone={syncMeta.tone} />}
      />

      <DevicePicker
        devices={devices}
        selectedDeviceId={selectedDeviceId}
        onSelect={selectDevice}
      />

      {serverError ? (
        <Card tone="warning">
          <ThemedText type="smallBold" style={{ color: theme.warning }}>
            Can&apos;t reach the monitoring service
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Check your internet connection, then pull down to try again.
          </ThemedText>
        </Card>
      ) : null}

      {metadata?.lastError && progress.phase === 'idle' ? (
        <Card tone="warning">
          <ThemedText type="smallBold" style={{ color: theme.warning }}>
            Last sync didn&apos;t finish
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Try syncing again. Progress is saved, so it will continue where it stopped.
          </ThemedText>
        </Card>
      ) : null}

      <Card>
        <View style={styles.cardTitleRow}>
          <ThemedText type="smallBold" style={styles.cardTitle}>
            Download history
          </ThemedText>
          <TonePill label={phase.label} tone={phase.tone} />
        </View>

        <View style={styles.progressHeader}>
          <ThemedText type="small" themeColor="textSecondary" style={styles.progressHint}>
            {hint}
          </ThemedText>
          {percent !== null ? (
            <ThemedText type="smallBold" themeColor="textSecondary">
              {percent}%
            </ThemedText>
          ) : null}
        </View>

        <View style={[styles.progressTrack, { backgroundColor: theme.backgroundSelected }]}>
          <View
            style={[
              styles.progressFill,
              {
                width: barWidth,
                backgroundColor:
                  progress.phase === 'failed'
                    ? theme.danger
                    : progress.phase === 'complete'
                      ? theme.success
                      : theme.accent,
                opacity: percent === null && running ? 0.45 : 1,
              },
            ]}
          />
        </View>

        <View style={styles.actionRow}>
          <Button
            label={running ? 'Syncing...' : error ? 'Try again' : 'Sync now'}
            onPress={() => void syncNow()}
            disabled={running}
            fullWidth
          />

          <View style={styles.autoRow}>
            <View style={styles.autoText}>
              <ThemedText type="smallBold">Resume automatically</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Continue an interrupted sync next time.
              </ThemedText>
            </View>
            <Switch
              value={autoSync}
              onValueChange={updateAutoSync}
              accessibilityLabel="Resume interrupted sync automatically"
              trackColor={{ false: theme.backgroundSelected, true: theme.accent }}
              thumbColor={theme.backgroundElement}
            />
          </View>
        </View>
      </Card>

      <View style={styles.metricGrid}>
        <SummaryTile
          label="Saved on this phone"
          value={formatInteger(totals?.count)}
          hint={totals?.lastTimestamp ? `Latest ${formatRelative(totals.lastTimestamp)}` : 'No readings yet'}
        />
        <SummaryTile
          label="On the monitor"
          value={formatInteger(pendingCount)}
          hint={pendingCount > 0 ? 'Waiting to be synced' : 'Nothing waiting'}
          valueColor={pendingCount > 0 ? theme.warning : theme.success}
        />
      </View>

      <Collapsible title="Sync details">
        <View style={styles.details}>
          <KeyValueRow
            label="Last sync"
            value={
              metadata?.lastSyncTimestamp
                ? formatRelative(metadata.lastSyncTimestamp)
                : 'Never'
            }
          />
          <KeyValueRow
            label="Latest reading"
            value={totals?.lastTimestamp ? formatRelative(totals.lastTimestamp) : 'None yet'}
          />
          <KeyValueRow
            label="SD card"
            value={
              sdReady === undefined ? 'Not reported' : sdReady ? 'Ready' : 'Unavailable'
            }
            valueColor={
              sdReady === false ? theme.danger : sdReady === true ? theme.success : undefined
            }
          />
          <KeyValueRow label="Free space" value={formatBytes(freeBytes)} />
          <ThemedText type="small" themeColor="textSecondary">
            Readings are copied from the monitor&apos;s SD card to this phone. Nothing is stored on
            the server.
          </ThemedText>
        </View>
      </Collapsible>
    </Screen>
  );
}

const styles = StyleSheet.create({
  cardTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 17,
  },
  cardTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  progressHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  progressHint: {
    flex: 1,
  },
  progressTrack: {
    height: 8,
    borderRadius: 999,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 999,
  },
  actionRow: {
    gap: Spacing.three,
    marginTop: Spacing.one,
  },
  autoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
  },
  autoText: {
    flex: 1,
    gap: 2,
  },
  metricGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  details: {
    gap: Spacing.one,
  },
});

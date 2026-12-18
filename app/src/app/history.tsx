import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';

import { DevicePicker } from '@/components/device-picker';
import { LineChart } from '@/components/line-chart';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Card, Divider } from '@/components/ui/card';
import { Collapsible } from '@/components/ui/collapsible';
import { InlineMessage } from '@/components/ui/inline-message';
import { ScreenHeader } from '@/components/ui/screen-header';
import { SummaryTile } from '@/components/ui/summary-tile';
import { TextField } from '@/components/ui/text-field';
import { Spacing } from '@/constants/theme';
import {
  buildCsv,
  getAllReadingsForRange,
  getChartBuckets,
  getPeriodSummaries,
  getReadingSummary,
  listReadings,
  type ChartGranularity,
  type PeriodSummary,
  type ReadingView,
  type ReadingSummary,
  type SummaryBucket,
} from '@/db/readings';
import { useTheme } from '@/hooks/use-theme';
import {
  addDays,
  downloadFileName,
  formatAmps,
  formatDate,
  formatInteger,
  formatTime,
  fromDateInput,
  toDateInputValue,
} from '@/lib/format';
import { useApp } from '@/providers/app-provider';

type Preset = '24h' | '7d' | '30d' | 'custom';

const RANGE_OPTIONS: { value: Preset; label: string }[] = [
  { value: '24h', label: '24 hours' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'custom', label: 'Custom' },
];

function presetRange(preset: Exclude<Preset, 'custom'>) {
  const to = new Date();
  const from = new Date(to);
  if (preset === '24h') from.setDate(from.getDate() - 1);
  if (preset === '7d') from.setDate(from.getDate() - 7);
  if (preset === '30d') from.setDate(from.getDate() - 30);
  return { from, to };
}

function bucketLabel(bucket: string) {
  if (/^\d{4}-W\d{2}$/.test(bucket)) {
    const [year, week] = bucket.split('-W');
    return `Week ${Number(week)} · ${year}`;
  }
  return bucket;
}

export default function HistoryScreen() {
  const theme = useTheme();
  const db = useSQLiteContext();
  const {
    devices,
    selectedDeviceId,
    selectedDevice: device,
    selectDevice,
  } = useApp();

  const [preset, setPreset] = useState<Preset>('24h');
  const [range, setRange] = useState(() => presetRange('24h'));
  const [customFrom, setCustomFrom] = useState(() =>
    toDateInputValue(addDays(new Date(), -7)),
  );
  const [customTo, setCustomTo] = useState(() => toDateInputValue(new Date()));
  const [customError, setCustomError] = useState<string | null>(null);

  const [summary, setSummary] = useState<ReadingSummary | null>(null);
  const [buckets, setBuckets] = useState<SummaryBucket[]>([]);
  const [rows, setRows] = useState<ReadingView[]>([]);
  const [daily, setDaily] = useState<PeriodSummary[]>([]);
  const [weekly, setWeekly] = useState<PeriodSummary[]>([]);
  const [grouping, setGrouping] = useState<'daily' | 'weekly'>('daily');
  const [limit, setLimit] = useState(200);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  const requestRef = useRef(0);
  const deviceId = device?.id ?? null;
  const fromIso = range.from.toISOString();
  const toIso = range.to.toISOString();
  const durationMs = Math.max(1, range.to.getTime() - range.from.getTime());
  const granularity: ChartGranularity = durationMs > 2.5 * 24 * 60 * 60 * 1000 ? 'day' : 'hour';

  const channel1ChartPoints = useMemo(
    () =>
      buckets.map((bucket) => ({
        label: bucket.bucket,
        value: bucket.avgCurrent,
        timestamp: bucket.bucket,
      })),
    [buckets],
  );

  const channel2ChartPoints = useMemo(
    () =>
      buckets.map((bucket) => ({
        label: bucket.bucket,
        value: bucket.avgCurrent2,
        timestamp: bucket.bucket,
      })),
    [buckets],
  );

  const loadData = useCallback(async () => {
    const requestId = ++requestRef.current;
    await Promise.resolve();

    if (!deviceId) {
      setSummary(null);
      setBuckets([]);
      setRows([]);
      setDaily([]);
      setWeekly([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const [nextSummary, nextBuckets, nextRows, nextDaily, nextWeekly] = await Promise.all([
        getReadingSummary(db, { deviceId, fromIso, toIso }),
        getChartBuckets(db, { deviceId, fromIso, toIso, granularity }),
        listReadings(db, { deviceId, fromIso, toIso, limit }),
        getPeriodSummaries(db, { deviceId, fromIso, toIso, grouping: 'daily' }),
        getPeriodSummaries(db, { deviceId, fromIso, toIso, grouping: 'weekly' }),
      ]);

      if (requestId !== requestRef.current) return;
      setSummary(nextSummary);
      setBuckets(nextBuckets);
      setRows(nextRows);
      setDaily(nextDaily);
      setWeekly(nextWeekly);
    } catch {
      if (requestId !== requestRef.current) return;
      setError('Could not load saved history.');
    } finally {
      if (requestId === requestRef.current) setLoading(false);
    }
  }, [db, deviceId, fromIso, granularity, limit, toIso]);

  useEffect(() => {
    // Loads external SQLite data when the device or filters change.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadData();
  }, [loadData, reloadToken]);

  function applyPreset(next: Preset) {
    setPreset(next);
    setCustomError(null);
    setLimit(200);
    if (next !== 'custom') setRange(presetRange(next));
  }

  function applyCustomRange() {
    const from = fromDateInput(customFrom, 'start');
    const to = fromDateInput(customTo, 'end');
    if (!from || !to) {
      setCustomError('Enter dates as YYYY-MM-DD.');
      return;
    }
    if (from.getTime() > to.getTime()) {
      setCustomError('The start date must be on or before the end date.');
      return;
    }
    setCustomError(null);
    setLimit(200);
    setRange({ from, to });
  }

  async function exportCsv() {
    if (!device || exporting) return;
    setExporting(true);
    try {
      const allRows = await getAllReadingsForRange(db, { deviceId: device.id, fromIso, toIso });
      if (allRows.length === 0) {
        Alert.alert('Nothing to export', 'There are no saved readings in this range.');
        return;
      }

      const csv = buildCsv(device.id, allRows);
      const file = new File(Paths.cache, downloadFileName(device.name, fromIso, toIso));
      file.create({ overwrite: true, intermediates: true });
      await file.write(csv);

      if (Platform.OS === 'web' || !(await Sharing.isAvailableAsync())) {
        Alert.alert('CSV created', `Saved to:\n${file.uri}`);
        return;
      }

      await Sharing.shareAsync(file.uri, {
        mimeType: 'text/csv',
        dialogTitle: `Export ${device.name} readings`,
        UTI: 'public.comma-separated-values-text',
      });
    } catch {
      Alert.alert('Export failed', 'Could not create the CSV file. Please try again.');
    } finally {
      setExporting(false);
    }
  }

  if (!device) {
    return (
      <Screen>
        <ScreenHeader title="History" subtitle="Readings saved on this phone" />
        <Card>
          <ThemedText type="smallBold" style={styles.cardTitle}>
            No monitor connected yet
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Connect a monitor and sync its history to see readings here.
          </ThemedText>
        </Card>
      </Screen>
    );
  }

  const activeSummaries = grouping === 'daily' ? daily : weekly;
  const chartEmptyLabel =
    summary?.count === 0
      ? 'No readings in this range. Sync history to download readings from the monitor.'
      : 'No readings in this range.';

  return (
    <Screen
      refreshControl={
        <RefreshControl
          refreshing={loading}
          onRefresh={() => setReloadToken((value) => value + 1)}
          tintColor={theme.accent}
        />
      }>
      <ScreenHeader
        title="History"
        subtitle={`${device.name} · saved on this phone`}
        right={
          <Button
            label={exporting ? 'Exporting...' : 'Export'}
            variant="subtle"
            compact
            onPress={() => void exportCsv()}
            disabled={exporting}
            accessibilityLabel="Export readings as CSV"
          />
        }
      />

      <DevicePicker
        devices={devices}
        selectedDeviceId={selectedDeviceId}
        onSelect={(deviceIdValue) => {
          setLimit(200);
          selectDevice(deviceIdValue);
        }}
      />

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chipRow}>
        {RANGE_OPTIONS.map((option) => {
          const active = preset === option.value;
          return (
            <Pressable
              key={option.value}
              onPress={() => applyPreset(option.value)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={[
                styles.chip,
                {
                  backgroundColor: active ? theme.accentSoft : theme.backgroundElement,
                  borderColor: active ? theme.accent : theme.border,
                },
              ]}>
              <ThemedText type="smallBold" themeColor={active ? 'accent' : 'textSecondary'}>
                {option.label}
              </ThemedText>
            </Pressable>
          );
        })}
      </ScrollView>

      {preset === 'custom' ? (
        <Card>
          <View style={styles.customRow}>
            <View style={styles.customField}>
              <TextField
                label="From"
                value={customFrom}
                onChangeText={setCustomFrom}
                placeholder="YYYY-MM-DD"
                inputMode="text"
                accessibilityLabel="Start date"
              />
            </View>
            <View style={styles.customField}>
              <TextField
                label="To"
                value={customTo}
                onChangeText={setCustomTo}
                placeholder="YYYY-MM-DD"
                inputMode="text"
                accessibilityLabel="End date"
              />
            </View>
          </View>
          {customError ? <InlineMessage tone="error">{customError}</InlineMessage> : null}
          <Button label="Apply dates" onPress={applyCustomRange} />
        </Card>
      ) : null}

      {error ? (
        <Card tone="danger">
          <ThemedText type="smallBold" style={{ color: theme.danger }}>
            Couldn&apos;t load history
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Pull down to try again.
          </ThemedText>
        </Card>
      ) : null}

      <Card>
        <View style={styles.cardTitleRow}>
          <ThemedText type="smallBold" style={styles.cardTitle}>
            Channel 1 current trend
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {granularity === 'hour' ? 'Hourly average' : 'Daily average'}
          </ThemedText>
        </View>
        <LineChart
          points={channel1ChartPoints}
          height={190}
          xLabelMode={granularity === 'hour' ? 'time' : 'date'}
          primaryLabel="Channel 1"
          emptyLabel={chartEmptyLabel}
        />
        <ThemedText type="small" themeColor="textSecondary">
          {formatDate(fromIso)} – {formatDate(toIso)}
          {summary ? ` · ${formatInteger(summary.count)} readings` : ''}
        </ThemedText>
      </Card>

      <Card>
        <View style={styles.cardTitleRow}>
          <ThemedText type="smallBold" style={styles.cardTitle}>
            Channel 2 current trend
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {granularity === 'hour' ? 'Hourly average' : 'Daily average'}
          </ThemedText>
        </View>
        <LineChart
          points={channel2ChartPoints}
          height={190}
          xLabelMode={granularity === 'hour' ? 'time' : 'date'}
          primaryColor={theme.warning}
          primaryLabel="Channel 2"
          emptyLabel={chartEmptyLabel}
        />
        <ThemedText type="small" themeColor="textSecondary">
          {formatDate(fromIso)} – {formatDate(toIso)}
          {summary ? ` · ${formatInteger(summary.count)} readings` : ''}
        </ThemedText>
      </Card>

      <View style={styles.metricGrid}>
        <SummaryTile
          label="Channel 1 average"
          value={formatAmps(summary?.avgCurrent)}
          hint={`Min ${formatAmps(summary?.minCurrent)} · Max ${formatAmps(summary?.maxCurrent)}`}
          valueColor={theme.accent}
        />
        <SummaryTile
          label="Channel 2 average"
          value={formatAmps(summary?.avgCurrent2)}
          hint={`Min ${formatAmps(summary?.minCurrent2)} · Max ${formatAmps(summary?.maxCurrent2)}`}
          valueColor={theme.warning}
        />
      </View>

      <Collapsible title="Daily & weekly averages">
        <View style={styles.collapsibleBody}>
          <View style={[styles.toggle, { backgroundColor: theme.backgroundSelected }]}>
            {(['daily', 'weekly'] as const).map((option) => {
              const active = grouping === option;
              return (
                <Pressable
                  key={option}
                  onPress={() => setGrouping(option)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={[
                    styles.toggleButton,
                    {
                      backgroundColor: active ? theme.backgroundElement : 'transparent',
                      borderColor: active ? theme.border : 'transparent',
                    },
                  ]}>
                  <ThemedText type="smallBold" themeColor={active ? 'text' : 'textSecondary'}>
                    {option === 'daily' ? 'Daily' : 'Weekly'}
                  </ThemedText>
                </Pressable>
              );
            })}
          </View>

          {activeSummaries.length === 0 ? (
            <ThemedText type="small" themeColor="textSecondary">
              No averages in this range.
            </ThemedText>
          ) : (
            activeSummaries
              .slice(-12)
              .reverse()
              .map((entry) => (
                <View key={entry.bucket} style={styles.summaryRow}>
                  <View style={styles.summaryLabel}>
                    <ThemedText type="smallBold">{bucketLabel(entry.bucket)}</ThemedText>
                    <ThemedText type="small" themeColor="textSecondary">
                      {formatInteger(entry.count)} readings
                    </ThemedText>
                  </View>
                  <View style={styles.summaryValues}>
                    <ThemedText type="smallBold" style={{ color: theme.accent }}>
                      Channel 1 {formatAmps(entry.avgCurrent)}
                    </ThemedText>
                    <ThemedText type="smallBold" style={{ color: theme.warning }}>
                      Channel 2 {formatAmps(entry.avgCurrent2)}
                    </ThemedText>
                  </View>
                </View>
              ))
          )}
        </View>
      </Collapsible>

      <Collapsible title="Saved readings">
        <View style={styles.collapsibleBody}>
          {rows.length === 0 ? (
            <ThemedText type="small" themeColor="textSecondary">
              No readings saved for this range. Sync history to download readings from the monitor.
            </ThemedText>
          ) : (
            <>
              <ThemedText type="small" themeColor="textSecondary">
                Showing the newest {formatInteger(rows.length)} readings
              </ThemedText>
              {rows.map((row, index) => (
                <View key={row.id}>
                  {index > 0 ? <Divider /> : null}
                  <View style={styles.readingRow}>
                    <View style={styles.readingWhen}>
                      <ThemedText type="smallBold">{formatDate(row.timestamp)}</ThemedText>
                      <ThemedText type="small" themeColor="textSecondary">
                        {formatTime(row.timestamp)}
                      </ThemedText>
                    </View>
                    <View style={styles.readingValues}>
                      <ThemedText type="smallBold" style={{ color: theme.accent }}>
                        Channel 1 {formatAmps(row.current)}
                      </ThemedText>
                      <ThemedText type="smallBold" style={{ color: theme.warning }}>
                        Channel 2 {formatAmps(row.current2)}
                      </ThemedText>
                    </View>
                  </View>
                </View>
              ))}
            </>
          )}

          {rows.length >= limit ? (
            <Button
              label="Load 200 more"
              variant="subtle"
              compact
              onPress={() => setLimit((value) => value + 200)}
            />
          ) : null}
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
  chipRow: {
    gap: Spacing.two,
    paddingVertical: Spacing.half,
  },
  chip: {
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  customRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  customField: {
    flexBasis: 150,
    flexGrow: 1,
    minWidth: 0,
  },
  metricGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  cardTitleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  collapsibleBody: {
    gap: Spacing.two,
  },
  toggle: {
    flexDirection: 'row',
    alignSelf: 'flex-start',
    borderRadius: 10,
    padding: 2,
    gap: 2,
  },
  toggleButton: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.one + 2,
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: Spacing.three,
    paddingVertical: Spacing.two,
  },
  summaryLabel: {
    flex: 1,
    gap: 2,
  },
  summaryValues: {
    alignItems: 'flex-end',
    flexShrink: 1,
    gap: 2,
  },
  readingRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: Spacing.three,
    paddingVertical: Spacing.two,
  },
  readingWhen: {
    flex: 1,
    gap: 2,
  },
  readingValues: {
    alignItems: 'flex-end',
    flexShrink: 1,
    gap: 2,
  },
});

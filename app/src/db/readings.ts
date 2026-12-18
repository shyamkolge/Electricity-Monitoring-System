import type { SQLiteDatabase } from 'expo-sqlite';

import type { SyncBatch } from '@/types/api';

export type SensorReadingRecord = SyncBatch['records'][number];

export type SensorReadingRow = {
  id: number;
  device_id: string;
  sequence_number: number;
  timestamp: string;
  measured_rms_voltage: number | null;
  corrected_rms_voltage: number | null;
  current: number | null;
  measured_rms_voltage_2: number | null;
  corrected_rms_voltage_2: number | null;
  current_2: number | null;
  created_at: string;
};

export type ReadingView = {
  id: number;
  deviceId: string;
  sequenceNumber: number;
  timestamp: string;
  measuredRmsVoltage: number | null;
  correctedRmsVoltage: number | null;
  current: number | null;
  measuredRmsVoltage2: number | null;
  correctedRmsVoltage2: number | null;
  current2: number | null;
  createdAt: string;
};

function mapReading(row: SensorReadingRow): ReadingView {
  return {
    id: row.id,
    deviceId: row.device_id,
    sequenceNumber: row.sequence_number,
    timestamp: row.timestamp,
    measuredRmsVoltage: row.measured_rms_voltage,
    correctedRmsVoltage: row.corrected_rms_voltage,
    current: row.current,
    measuredRmsVoltage2: row.measured_rms_voltage_2,
    correctedRmsVoltage2: row.corrected_rms_voltage_2,
    current2: row.current_2,
    createdAt: row.created_at,
  };
}

export type InsertBatchResult = {
  inserted: number;
  duplicates: number;
  maxSequence: number | null;
};

function channelValues(
  record: SensorReadingRecord,
  channel: 1 | 2,
): (number | null | undefined)[] {
  return channel === 2
    ? [record.measuredRmsVoltage2, record.correctedRmsVoltage2, record.current2]
    : [record.measuredRmsVoltage, record.correctedRmsVoltage, record.current];
}

/** Returns true when the channel has data; throws when it is only partly filled. */
function validateChannel(
  record: SensorReadingRecord,
  channel: 1 | 2,
): boolean {
  const values = channelValues(record, channel);
  const present = values.filter((value) => value !== null && value !== undefined).length;

  if (present === 0) return false;

  if (
    present !== 3 ||
    !values.every((value) => typeof value === 'number' && Number.isFinite(value))
  ) {
    throw new Error(
      `Invalid CT${channel} values in historical record (sequence ${String(record.sequence)}).`,
    );
  }

  return true;
}

/**
 * Idempotent batch insertion. The UNIQUE(device_id, sequence_number) constraint
 * plus INSERT OR IGNORE makes retries and overlapping batches safe.
 */
export async function insertReadingBatch(
  db: SQLiteDatabase,
  deviceId: string,
  records: SensorReadingRecord[],
): Promise<InsertBatchResult> {
  if (records.length === 0) return { inserted: 0, duplicates: 0, maxSequence: null };

  for (const record of records) {
    if (
      !Number.isSafeInteger(record.sequence) ||
      record.sequence < 1 ||
      typeof record.timestamp !== 'string'
    ) {
      throw new Error(`Invalid historical record (sequence ${String(record.sequence)}).`);
    }

    const hasChannel1 = validateChannel(record, 1);
    const hasChannel2 = validateChannel(record, 2);
    if (!hasChannel1 && !hasChannel2) {
      throw new Error(
        `Historical record ${record.sequence} has no CT channel values.`,
      );
    }
  }

  const createdAt = new Date().toISOString();
  let inserted = 0;

  await db.withTransactionAsync(async () => {
    const statement = await db.prepareAsync(`
      INSERT OR IGNORE INTO sensor_readings (
        device_id, sequence_number, timestamp,
        measured_rms_voltage, corrected_rms_voltage, current,
        measured_rms_voltage_2, corrected_rms_voltage_2, current_2,
        created_at
      ) VALUES (
        $deviceId, $sequence, $timestamp,
        $measuredRmsVoltage, $correctedRmsVoltage, $current,
        $measuredRmsVoltage2, $correctedRmsVoltage2, $current2,
        $createdAt
      )
    `);

    try {
      for (const record of records) {
        const result = await statement.executeAsync({
          $deviceId: deviceId,
          $sequence: record.sequence,
          $timestamp: record.timestamp,
          $measuredRmsVoltage: record.measuredRmsVoltage ?? null,
          $correctedRmsVoltage: record.correctedRmsVoltage ?? null,
          $current: record.current ?? null,
          $measuredRmsVoltage2: record.measuredRmsVoltage2 ?? null,
          $correctedRmsVoltage2: record.correctedRmsVoltage2 ?? null,
          $current2: record.current2 ?? null,
          $createdAt: createdAt,
        });
        inserted += result.changes;
      }
    } finally {
      await statement.finalizeAsync();
    }
  });

  return {
    inserted,
    duplicates: records.length - inserted,
    maxSequence: Math.max(...records.map((record) => record.sequence)),
  };
}

export async function getMaxSequence(db: SQLiteDatabase, deviceId: string): Promise<number> {
  const row = await db.getFirstAsync<{ max_sequence: number | null }>(
    'SELECT MAX(sequence_number) AS max_sequence FROM sensor_readings WHERE device_id = ?',
    deviceId,
  );
  return row?.max_sequence ?? 0;
}

export async function getReadingCount(db: SQLiteDatabase, deviceId: string): Promise<number> {
  const row = await db.getFirstAsync<{ count: number }>(
    'SELECT COUNT(*) AS count FROM sensor_readings WHERE device_id = ?',
    deviceId,
  );
  return row?.count ?? 0;
}

export type RangeQuery = {
  deviceId: string;
  fromIso: string;
  toIso: string;
};

export async function listReadings(
  db: SQLiteDatabase,
  { deviceId, fromIso, toIso, limit = 200, offset = 0 }: RangeQuery & { limit?: number; offset?: number },
): Promise<ReadingView[]> {
  const rows = await db.getAllAsync<SensorReadingRow>(
    `SELECT * FROM sensor_readings
     WHERE device_id = ? AND timestamp >= ? AND timestamp <= ?
     ORDER BY timestamp DESC, sequence_number DESC
     LIMIT ? OFFSET ?`,
    deviceId,
    fromIso,
    toIso,
    limit,
    offset,
  );
  return rows.map(mapReading);
}

export async function getAllReadingsForRange(
  db: SQLiteDatabase,
  { deviceId, fromIso, toIso }: RangeQuery,
): Promise<ReadingView[]> {
  const rows = await db.getAllAsync<SensorReadingRow>(
    `SELECT * FROM sensor_readings
     WHERE device_id = ? AND timestamp >= ? AND timestamp <= ?
     ORDER BY timestamp ASC, sequence_number ASC`,
    deviceId,
    fromIso,
    toIso,
  );
  return rows.map(mapReading);
}

export type ReadingSummary = {
  count: number;
  avgCurrent: number | null;
  minCurrent: number | null;
  maxCurrent: number | null;
  avgMeasuredRmsVoltage: number | null;
  avgCorrectedRmsVoltage: number | null;
  avgCurrent2: number | null;
  minCurrent2: number | null;
  maxCurrent2: number | null;
  avgMeasuredRmsVoltage2: number | null;
  avgCorrectedRmsVoltage2: number | null;
  firstTimestamp: string | null;
  lastTimestamp: string | null;
};

export async function getReadingSummary(
  db: SQLiteDatabase,
  { deviceId, fromIso, toIso }: RangeQuery,
): Promise<ReadingSummary> {
  const row = await db.getFirstAsync<{
    count: number;
    avg_current: number | null;
    min_current: number | null;
    max_current: number | null;
    avg_measured: number | null;
    avg_corrected: number | null;
    avg_current_2: number | null;
    min_current_2: number | null;
    max_current_2: number | null;
    avg_measured_2: number | null;
    avg_corrected_2: number | null;
    first_timestamp: string | null;
    last_timestamp: string | null;
  }>(
    `SELECT
       COUNT(*) AS count,
       AVG(current) AS avg_current,
       MIN(current) AS min_current,
       MAX(current) AS max_current,
       AVG(measured_rms_voltage) AS avg_measured,
       AVG(corrected_rms_voltage) AS avg_corrected,
       AVG(current_2) AS avg_current_2,
       MIN(current_2) AS min_current_2,
       MAX(current_2) AS max_current_2,
       AVG(measured_rms_voltage_2) AS avg_measured_2,
       AVG(corrected_rms_voltage_2) AS avg_corrected_2,
       MIN(timestamp) AS first_timestamp,
       MAX(timestamp) AS last_timestamp
     FROM sensor_readings
     WHERE device_id = ? AND timestamp >= ? AND timestamp <= ?`,
    deviceId,
    fromIso,
    toIso,
  );

  return {
    count: row?.count ?? 0,
    avgCurrent: row?.avg_current ?? null,
    minCurrent: row?.min_current ?? null,
    maxCurrent: row?.max_current ?? null,
    avgMeasuredRmsVoltage: row?.avg_measured ?? null,
    avgCorrectedRmsVoltage: row?.avg_corrected ?? null,
    avgCurrent2: row?.avg_current_2 ?? null,
    minCurrent2: row?.min_current_2 ?? null,
    maxCurrent2: row?.max_current_2 ?? null,
    avgMeasuredRmsVoltage2: row?.avg_measured_2 ?? null,
    avgCorrectedRmsVoltage2: row?.avg_corrected_2 ?? null,
    firstTimestamp: row?.first_timestamp ?? null,
    lastTimestamp: row?.last_timestamp ?? null,
  };
}

export type ChartGranularity = 'hour' | 'day';

export type SummaryBucket = {
  bucket: string;
  count: number;
  avgCurrent: number | null;
  minCurrent: number | null;
  maxCurrent: number | null;
  avgMeasuredRmsVoltage: number | null;
  avgCurrent2: number | null;
  minCurrent2: number | null;
  maxCurrent2: number | null;
  avgMeasuredRmsVoltage2: number | null;
};

export async function getChartBuckets(
  db: SQLiteDatabase,
  { deviceId, fromIso, toIso, granularity }: RangeQuery & { granularity: ChartGranularity },
): Promise<SummaryBucket[]> {
  const format = granularity === 'hour' ? '%Y-%m-%dT%H:00:00Z' : '%Y-%m-%dT00:00:00Z';
  const rows = await db.getAllAsync<{
    bucket: string;
    count: number;
    avg_current: number | null;
    min_current: number | null;
    max_current: number | null;
    avg_measured: number | null;
    avg_current_2: number | null;
    min_current_2: number | null;
    max_current_2: number | null;
    avg_measured_2: number | null;
  }>(
    `SELECT
       strftime('${format}', timestamp) AS bucket,
       COUNT(*) AS count,
       AVG(current) AS avg_current,
       MIN(current) AS min_current,
       MAX(current) AS max_current,
       AVG(measured_rms_voltage) AS avg_measured,
       AVG(current_2) AS avg_current_2,
       MIN(current_2) AS min_current_2,
       MAX(current_2) AS max_current_2,
       AVG(measured_rms_voltage_2) AS avg_measured_2
     FROM sensor_readings
     WHERE device_id = ? AND timestamp >= ? AND timestamp <= ?
     GROUP BY bucket
     ORDER BY bucket ASC`,
    deviceId,
    fromIso,
    toIso,
  );

  return rows
    .filter((row) => row.bucket !== null)
    .map((row) => ({
      bucket: row.bucket,
      count: row.count,
      avgCurrent: row.avg_current,
      minCurrent: row.min_current,
      maxCurrent: row.max_current,
      avgMeasuredRmsVoltage: row.avg_measured,
      avgCurrent2: row.avg_current_2,
      minCurrent2: row.min_current_2,
      maxCurrent2: row.max_current_2,
      avgMeasuredRmsVoltage2: row.avg_measured_2,
    }));
}

export type SummaryGrouping = 'daily' | 'weekly';

export type PeriodSummary = {
  bucket: string;
  count: number;
  avgCurrent: number | null;
  minCurrent: number | null;
  maxCurrent: number | null;
  avgMeasuredRmsVoltage: number | null;
  avgCurrent2: number | null;
  minCurrent2: number | null;
  maxCurrent2: number | null;
  avgMeasuredRmsVoltage2: number | null;
};

export async function getPeriodSummaries(
  db: SQLiteDatabase,
  { deviceId, fromIso, toIso, grouping }: RangeQuery & { grouping: SummaryGrouping },
): Promise<PeriodSummary[]> {
  const format = grouping === 'weekly' ? '%Y-W%W' : '%Y-%m-%d';
  const rows = await db.getAllAsync<{
    bucket: string;
    count: number;
    avg_current: number | null;
    min_current: number | null;
    max_current: number | null;
    avg_measured: number | null;
    avg_current_2: number | null;
    min_current_2: number | null;
    max_current_2: number | null;
    avg_measured_2: number | null;
  }>(
    `SELECT
       strftime('${format}', timestamp) AS bucket,
       COUNT(*) AS count,
       AVG(current) AS avg_current,
       MIN(current) AS min_current,
       MAX(current) AS max_current,
       AVG(measured_rms_voltage) AS avg_measured,
       AVG(current_2) AS avg_current_2,
       MIN(current_2) AS min_current_2,
       MAX(current_2) AS max_current_2,
       AVG(measured_rms_voltage_2) AS avg_measured_2
     FROM sensor_readings
     WHERE device_id = ? AND timestamp >= ? AND timestamp <= ?
     GROUP BY bucket
     ORDER BY bucket ASC`,
    deviceId,
    fromIso,
    toIso,
  );

  return rows.map((row) => ({
    bucket: row.bucket,
    count: row.count,
    avgCurrent: row.avg_current,
    minCurrent: row.min_current,
    maxCurrent: row.max_current,
    avgMeasuredRmsVoltage: row.avg_measured,
    avgCurrent2: row.avg_current_2,
    minCurrent2: row.min_current_2,
    maxCurrent2: row.max_current_2,
    avgMeasuredRmsVoltage2: row.avg_measured_2,
  }));
}

export function buildCsv(deviceId: string, rows: ReadingView[]) {
  const escape = (value: string) =>
    /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  const number = (value: number | null, digits: number) =>
    value === null || !Number.isFinite(value) ? '' : value.toFixed(digits);

  const lines = [
    'Device_ID,Sequence,Date,Time,' +
      'CT1_Measured_RMS_V,CT1_Corrected_RMS_V,CT1_Current_A,' +
      'CT2_Measured_RMS_V,CT2_Corrected_RMS_V,CT2_Current_A',
  ];
  for (const row of rows) {
    lines.push(
      [
        escape(deviceId),
        String(row.sequenceNumber),
        row.timestamp.slice(0, 10),
        row.timestamp.slice(11, 19),
        number(row.measuredRmsVoltage, 5),
        number(row.correctedRmsVoltage, 5),
        number(row.current, 2),
        number(row.measuredRmsVoltage2, 5),
        number(row.correctedRmsVoltage2, 5),
        number(row.current2, 2),
      ].join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}

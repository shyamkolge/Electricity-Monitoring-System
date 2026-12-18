import type { SQLiteDatabase } from 'expo-sqlite';

export type SyncStatus = 'idle' | 'syncing' | 'waiting' | 'synced' | 'failed';

export type SyncMetadata = {
  deviceId: string;
  lastReceivedSequence: number;
  lastAcknowledgedSequence: number;
  lastSyncTimestamp: string | null;
  syncStatus: SyncStatus;
  failedAttempts: number;
  lastError: string | null;
  updatedAt: string | null;
};

type SyncMetadataRow = {
  device_id: string;
  last_received_sequence: number;
  last_acknowledged_sequence: number;
  last_sync_timestamp: string | null;
  sync_status: SyncStatus;
  failed_attempts: number;
  last_error: string | null;
  updated_at: string | null;
};

function mapMetadata(row: SyncMetadataRow): SyncMetadata {
  return {
    deviceId: row.device_id,
    lastReceivedSequence: row.last_received_sequence,
    lastAcknowledgedSequence: row.last_acknowledged_sequence,
    lastSyncTimestamp: row.last_sync_timestamp,
    syncStatus: row.sync_status,
    failedAttempts: row.failed_attempts,
    lastError: row.last_error,
    updatedAt: row.updated_at,
  };
}

export async function getSyncMetadata(
  db: SQLiteDatabase,
  deviceId: string,
): Promise<SyncMetadata> {
  const now = new Date().toISOString();
  await db.runAsync(
    `INSERT OR IGNORE INTO sync_metadata (
       device_id, last_received_sequence, last_acknowledged_sequence,
       last_sync_timestamp, sync_status, failed_attempts, last_error, updated_at
     ) VALUES (?, 0, 0, NULL, 'idle', 0, NULL, ?)`,
    deviceId,
    now,
  );

  const row = await db.getFirstAsync<SyncMetadataRow>(
    'SELECT * FROM sync_metadata WHERE device_id = ?',
    deviceId,
  );

  if (!row) {
    return {
      deviceId,
      lastReceivedSequence: 0,
      lastAcknowledgedSequence: 0,
      lastSyncTimestamp: null,
      syncStatus: 'idle',
      failedAttempts: 0,
      lastError: null,
      updatedAt: null,
    };
  }

  return mapMetadata(row);
}

export async function recordReceivedSequence(
  db: SQLiteDatabase,
  deviceId: string,
  throughSequence: number,
) {
  await db.runAsync(
    `UPDATE sync_metadata
       SET last_received_sequence = MAX(last_received_sequence, ?),
           sync_status = 'syncing',
           updated_at = ?
     WHERE device_id = ?`,
    throughSequence,
    new Date().toISOString(),
    deviceId,
  );
}

export async function recordAcknowledgedSequence(
  db: SQLiteDatabase,
  deviceId: string,
  throughSequence: number,
  status: SyncStatus,
  lastSyncTimestamp: string | null,
) {
  const now = new Date().toISOString();
  await db.runAsync(
    `UPDATE sync_metadata
       SET last_acknowledged_sequence = MAX(last_acknowledged_sequence, ?),
           last_received_sequence = MAX(last_received_sequence, ?),
           last_sync_timestamp = COALESCE(?, last_sync_timestamp),
           sync_status = ?,
           failed_attempts = CASE WHEN ? = 'synced' THEN 0 ELSE failed_attempts END,
           last_error = CASE WHEN ? = 'synced' THEN NULL ELSE last_error END,
           updated_at = ?
     WHERE device_id = ?`,
    throughSequence,
    throughSequence,
    lastSyncTimestamp,
    status,
    status,
    status,
    now,
    deviceId,
  );
}

export async function setSyncStatus(
  db: SQLiteDatabase,
  deviceId: string,
  status: SyncStatus,
  options: { error?: string | null; incrementFailures?: boolean } = {},
) {
  const now = new Date().toISOString();
  await db.runAsync(
    `UPDATE sync_metadata
       SET sync_status = ?,
           failed_attempts = failed_attempts + ?,
           last_error = ?,
           updated_at = ?
     WHERE device_id = ?`,
    status,
    options.incrementFailures ? 1 : 0,
    options.error ?? null,
    now,
    deviceId,
  );
}

export type LocalReadingTotals = {
  count: number;
  minSequence: number | null;
  maxSequence: number | null;
  firstTimestamp: string | null;
  lastTimestamp: string | null;
};

export async function getLocalReadingTotals(
  db: SQLiteDatabase,
  deviceId: string,
): Promise<LocalReadingTotals> {
  const row = await db.getFirstAsync<{
    count: number;
    min_sequence: number | null;
    max_sequence: number | null;
    first_timestamp: string | null;
    last_timestamp: string | null;
  }>(
    `SELECT
       COUNT(*) AS count,
       MIN(sequence_number) AS min_sequence,
       MAX(sequence_number) AS max_sequence,
       MIN(timestamp) AS first_timestamp,
       MAX(timestamp) AS last_timestamp
     FROM sensor_readings
     WHERE device_id = ?`,
    deviceId,
  );

  return {
    count: row?.count ?? 0,
    minSequence: row?.min_sequence ?? null,
    maxSequence: row?.max_sequence ?? null,
    firstTimestamp: row?.first_timestamp ?? null,
    lastTimestamp: row?.last_timestamp ?? null,
  };
}

export async function clearDeviceHistory(db: SQLiteDatabase, deviceId: string) {
  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM sensor_readings WHERE device_id = ?', deviceId);
    await db.runAsync(
      `UPDATE sync_metadata
         SET last_received_sequence = 0,
             last_acknowledged_sequence = 0,
             last_sync_timestamp = NULL,
             sync_status = 'idle',
             failed_attempts = 0,
             last_error = NULL,
             updated_at = ?
       WHERE device_id = ?`,
      new Date().toISOString(),
      deviceId,
    );
  });
}

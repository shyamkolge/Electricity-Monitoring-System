import type { SQLiteDatabase } from 'expo-sqlite';

export const DATABASE_NAME = 'compressor.db';

const DATABASE_VERSION = 3;

export async function migrateDatabase(db: SQLiteDatabase) {
  await db.execAsync('PRAGMA journal_mode = WAL;');

  const result = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  let version = result?.user_version ?? 0;

  if (version < 1) {
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS sensor_readings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id TEXT NOT NULL,
        sequence_number INTEGER NOT NULL,
        timestamp TEXT NOT NULL,
        measured_rms_voltage REAL NOT NULL,
        corrected_rms_voltage REAL NOT NULL,
        current REAL NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (device_id, sequence_number)
      );

      CREATE INDEX IF NOT EXISTS idx_sensor_readings_device_timestamp
        ON sensor_readings (device_id, timestamp DESC);

      CREATE INDEX IF NOT EXISTS idx_sensor_readings_device_sequence
        ON sensor_readings (device_id, sequence_number DESC);

      CREATE TABLE IF NOT EXISTS sync_metadata (
        device_id TEXT PRIMARY KEY NOT NULL,
        last_received_sequence INTEGER NOT NULL DEFAULT 0,
        last_acknowledged_sequence INTEGER NOT NULL DEFAULT 0,
        last_sync_timestamp TEXT,
        sync_status TEXT NOT NULL DEFAULT 'idle'
      );
    `);
    version = 1;
  }

  if (version < 2) {
    const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(sync_metadata)');
    const names = new Set(columns.map((column) => column.name));

    if (!names.has('failed_attempts')) {
      await db.execAsync(
        'ALTER TABLE sync_metadata ADD COLUMN failed_attempts INTEGER NOT NULL DEFAULT 0;',
      );
    }
    if (!names.has('last_error')) {
      await db.execAsync('ALTER TABLE sync_metadata ADD COLUMN last_error TEXT;');
    }
    if (!names.has('updated_at')) {
      await db.execAsync('ALTER TABLE sync_metadata ADD COLUMN updated_at TEXT;');
    }

    await db.execAsync(`
      CREATE INDEX IF NOT EXISTS idx_sensor_readings_device_timestamp
        ON sensor_readings (device_id, timestamp DESC);
      CREATE INDEX IF NOT EXISTS idx_sensor_readings_device_sequence
        ON sensor_readings (device_id, sequence_number DESC);
    `);
    version = 2;
  }

  if (version < 3) {
    // Two independent CT channels: channel 1 keeps the original column names,
    // channel 2 is added, and both channels are nullable so a faulty sensor can
    // be recorded as unavailable instead of fabricating a zero reading.
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS sensor_readings_v3 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id TEXT NOT NULL,
        sequence_number INTEGER NOT NULL,
        timestamp TEXT NOT NULL,
        measured_rms_voltage REAL,
        corrected_rms_voltage REAL,
        current REAL,
        measured_rms_voltage_2 REAL,
        corrected_rms_voltage_2 REAL,
        current_2 REAL,
        created_at TEXT NOT NULL,
        UNIQUE (device_id, sequence_number)
      );

      INSERT OR IGNORE INTO sensor_readings_v3 (
        id, device_id, sequence_number, timestamp,
        measured_rms_voltage, corrected_rms_voltage, current,
        measured_rms_voltage_2, corrected_rms_voltage_2, current_2,
        created_at
      )
      SELECT
        id, device_id, sequence_number, timestamp,
        measured_rms_voltage, corrected_rms_voltage, current,
        NULL, NULL, NULL,
        created_at
      FROM sensor_readings;

      DROP TABLE sensor_readings;
      ALTER TABLE sensor_readings_v3 RENAME TO sensor_readings;

      CREATE INDEX IF NOT EXISTS idx_sensor_readings_device_timestamp
        ON sensor_readings (device_id, timestamp DESC);
      CREATE INDEX IF NOT EXISTS idx_sensor_readings_device_sequence
        ON sensor_readings (device_id, sequence_number DESC);
    `);
    version = 3;
  }

  if (version !== DATABASE_VERSION) {
    version = DATABASE_VERSION;
  }

  await db.execAsync(`PRAGMA user_version = ${version};`);
}

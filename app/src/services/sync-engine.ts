import type { SQLiteDatabase } from 'expo-sqlite';

import { insertReadingBatch } from '@/db/readings';
import {
  getSyncMetadata,
  recordAcknowledgedSequence,
  recordReceivedSequence,
  setSyncStatus,
} from '@/db/sync-metadata';
import type { SyncPhase, SyncProgress } from '@/types/api';

import { ApiClient, ApiError } from './api';

const POLL_INTERVAL_MS = 1_500;
const EMPTY_SESSION_GRACE_MS = 8_000;

export class SyncAlreadyRunningError extends Error {
  constructor() {
    super('A synchronization is already running.');
    this.name = 'SyncAlreadyRunningError';
  }
}

export type SyncRunResult = {
  sessionId: string | null;
  completed: boolean;
  upToDate: boolean;
  timedOut: boolean;
  recordsInserted: number;
  duplicatesSkipped: number;
  batchesProcessed: number;
  ackThroughSequence: number;
  latestAvailableSequence: number;
};

type SyncEngineOptions = {
  api: ApiClient;
  db: SQLiteDatabase;
  timeoutMs?: number;
  batchSize?: number;
};

type ProgressHandler = (progress: SyncProgress) => void;

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 404) return `${error.message} The backend may have restarted; retry the sync.`;
    return error.message;
  }
  return error instanceof Error ? error.message : 'Synchronization failed.';
}

/**
 * Drives the historical sync protocol.
 *
 * Order is strict: fetch batch -> INSERT OR IGNORE into SQLite -> wait for the
 * transaction -> ACK the backend -> persist the ACK. A crash after insertion
 * but before the ACK simply re-delivers the batch, and the UNIQUE constraint
 * makes that retry idempotent.
 */
export class SyncEngine {
  private readonly api: ApiClient;
  private readonly db: SQLiteDatabase;
  private readonly timeoutMs: number;
  private readonly batchSize: number;
  private running = false;

  constructor({ api, db, timeoutMs = 75_000, batchSize = 100 }: SyncEngineOptions) {
    this.api = api;
    this.db = db;
    this.timeoutMs = timeoutMs;
    this.batchSize = batchSize;
  }

  isRunning() {
    return this.running;
  }

  async run(deviceId: string, onProgress: ProgressHandler): Promise<SyncRunResult> {
    if (this.running) throw new SyncAlreadyRunningError();
    this.running = true;

    const startedAt = Date.now();
    const metadata = await getSyncMetadata(this.db, deviceId);
    const startFrom = metadata.lastAcknowledgedSequence;

    let sessionId: string | null = null;
    let latestAvailable = Math.max(startFrom, metadata.lastReceivedSequence);
    let ackThrough = startFrom;
    let recordsInserted = 0;
    let duplicatesSkipped = 0;
    let batchesProcessed = 0;
    let lastActivityAt = Date.now();

    const report = (
      phase: SyncPhase,
      message: string,
      percent: number | null,
      extra: Partial<SyncProgress> = {},
    ) => {
      onProgress({
        phase,
        message,
        percent,
        recordsThisRun: recordsInserted,
        batchesThisRun: batchesProcessed,
        ...extra,
      });
    };

    try {
      await setSyncStatus(this.db, deviceId, 'syncing', { error: null });
      report('starting', 'Requesting historical records from the device…', 0);

      const started = await this.api.startSync(deviceId, startFrom, this.batchSize);
      sessionId = started.session.id;
      latestAvailable = Math.max(
        latestAvailable,
        started.sync.latestAvailableSequence,
        started.session.deviceLastSequence ?? 0,
      );

      report(
        'waiting_for_device',
        started.resumed
          ? 'Resuming the interrupted sync from the last confirmed sequence…'
          : 'Waiting for the device to upload records from its SD card…',
        0,
      );

      for (;;) {
        if (Date.now() - startedAt > this.timeoutMs) {
          throw new Error(
            'Timed out waiting for the device. The device may be offline; the unacknowledged records stay on the SD card and the sync can be retried.',
          );
        }

        const delivered = await this.api.getSyncBatches(deviceId, { sessionId });
        latestAvailable = Math.max(latestAvailable, delivered.session?.deviceLastSequence ?? 0);

        if (delivered.batches.length > 0) {
          lastActivityAt = Date.now();

          for (const batch of delivered.batches) {
            const range = `${batch.fromSequence}–${batch.toSequence}`;
            report('inserting', `Saving records ${range} to the phone database…`, null);

            const insertion = await insertReadingBatch(this.db, deviceId, batch.records);
            recordsInserted += insertion.inserted;
            duplicatesSkipped += insertion.duplicates;
            await recordReceivedSequence(this.db, deviceId, batch.toSequence);

            report(
              'acknowledging',
              `Saved ${batch.records.length} record(s). Confirming persistence…`,
              null,
            );

            // Only reached after the SQLite transaction has committed.
            const ack = await this.api.ackSync(deviceId, sessionId, batch.toSequence);
            ackThrough = ack.ackThroughSequence;
            batchesProcessed += 1;
            await recordAcknowledgedSequence(
              this.db,
              deviceId,
              ack.ackThroughSequence,
              ack.completed ? 'synced' : 'syncing',
              ack.completed ? new Date().toISOString() : null,
            );

            const total = Math.max(1, latestAvailable - startFrom + 1);
            const progress = Math.min(
              99,
              Math.round(((ack.ackThroughSequence - startFrom + 1) / total) * 100),
            );

            if (ack.completed) {
              report(
                'complete',
                `Sync complete. ${recordsInserted} record(s) stored on this phone.`,
                100,
              );
              return {
                sessionId,
                completed: true,
                upToDate: false,
                timedOut: false,
                recordsInserted,
                duplicatesSkipped,
                batchesProcessed,
                ackThroughSequence: ackThrough,
                latestAvailableSequence: latestAvailable,
              };
            }

            report('receiving', `Acknowledged through sequence ${ackThrough}.`, progress);
          }

          continue;
        }

        const status = await this.api.getSyncStatus(deviceId, sessionId);
        const session = status.sync.session;
        latestAvailable = Math.max(latestAvailable, status.sync.latestAvailableSequence);

        if (session?.status === 'complete') {
          const finalThrough = Math.max(ackThrough, session.lastAckedSequence);
          await recordAcknowledgedSequence(
            this.db,
            deviceId,
            finalThrough,
            'synced',
            status.sync.lastSyncTimestamp ?? new Date().toISOString(),
          );
          report(
            'complete',
            `Sync complete. ${recordsInserted} new record(s) stored on this phone.`,
            100,
          );
          return {
            sessionId,
            completed: true,
            upToDate: false,
            timedOut: false,
            recordsInserted,
            duplicatesSkipped,
            batchesProcessed,
            ackThroughSequence: finalThrough,
            latestAvailableSequence: latestAvailable,
          };
        }

        if (session?.status === 'failed' || session?.status === 'cancelled') {
          throw new Error(
            session.status === 'cancelled'
              ? 'The sync session was cancelled on the backend.'
              : status.sync.lastError || 'The backend reported that this sync session failed.',
          );
        }

        const serverBacklog = Math.max(0, status.sync.latestAvailableSequence - startFrom);
        const devicePending = status.sync.deviceReportedPendingRecords ?? null;
        const nothingWaiting = serverBacklog === 0 && (devicePending === null || devicePending === 0);

        if (nothingWaiting && Date.now() - lastActivityAt > EMPTY_SESSION_GRACE_MS) {
          await setSyncStatus(this.db, deviceId, 'synced', { error: null });
          report('complete', 'No new records were waiting on the device.', 100);
          return {
            sessionId,
            completed: true,
            upToDate: true,
            timedOut: false,
            recordsInserted,
            duplicatesSkipped,
            batchesProcessed,
            ackThroughSequence: ackThrough,
            latestAvailableSequence: latestAvailable,
          };
        }

        report(
          'waiting_for_device',
          devicePending !== null
            ? `Waiting for the device to upload ${devicePending} pending record(s) from its SD card…`
            : 'Waiting for the device to upload the next batch…',
          null,
        );
        await delay(POLL_INTERVAL_MS);
      }
    } catch (error) {
      const message = errorMessage(error);
      const isTimeout = message.startsWith('Timed out');
      await setSyncStatus(this.db, deviceId, isTimeout ? 'waiting' : 'failed', {
        error: message,
        incrementFailures: !isTimeout,
      });

      if (isTimeout) {
        report('waiting', message, null);
        return {
          sessionId,
          completed: false,
          upToDate: false,
          timedOut: true,
          recordsInserted,
          duplicatesSkipped,
          batchesProcessed,
          ackThroughSequence: ackThrough,
          latestAvailableSequence: latestAvailable,
        };
      }

      report('failed', message, null);
      throw error;
    } finally {
      this.running = false;
    }
  }
}

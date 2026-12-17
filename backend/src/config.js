import 'dotenv/config';

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function numberFromEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

export const config = {
  env: process.env.NODE_ENV || 'development',
  port: numberFromEnv('PORT', 3000),

  dataDir: process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(backendRoot, 'data'),

  corsOrigin: process.env.CORS_ORIGIN?.trim() || '*',

  // Live readings are kept only in process memory. Nothing in this section is persisted.
  liveStaleMs: numberFromEnv('LIVE_STALE_MS', 15_000),
  deviceOfflineMs: numberFromEnv('DEVICE_OFFLINE_MS', 60_000),
  liveMinIntervalMs: numberFromEnv('LIVE_MIN_INTERVAL_MS', 100),
  liveHistoryLimit: numberFromEnv('LIVE_HISTORY_LIMIT', 90),
  statusSweepIntervalMs: numberFromEnv('STATUS_SWEEP_INTERVAL_MS', 5_000),

  sync: {
    defaultBatchSize: numberFromEnv('SYNC_BATCH_SIZE', 100),
    maxBatchSize: numberFromEnv('SYNC_MAX_BATCH_SIZE', 500),
    maxRecordsPerBatch: numberFromEnv('SYNC_MAX_RECORDS_PER_BATCH', 500),
    maxPendingRecords: numberFromEnv('SYNC_MAX_PENDING_RECORDS', 5_000),
    maxPendingBatches: numberFromEnv('SYNC_MAX_PENDING_BATCHES', 50),
    sessionStaleMs: numberFromEnv('SYNC_SESSION_STALE_MS', 30 * 60 * 1000),
  },

  ws: {
    path: '/ws',
    heartbeatMs: numberFromEnv('WS_HEARTBEAT_MS', 30_000),
    maxSubscriptions: numberFromEnv('WS_MAX_SUBSCRIPTIONS', 50),
  },
};

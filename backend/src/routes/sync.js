import { Router } from 'express';

import { asyncHandler, badRequest } from '../lib/errors.js';
import {
  optionalInteger,
  requireNumber,
  requireObject,
  requireString,
} from '../lib/validation.js';
import { requireDeviceRecord } from '../store/registry.js';
import { deviceView } from '../store/runtime.js';
import {
  acknowledge,
  pendingBatches,
  recordFailure,
  sessionView,
  startOrResumeSession,
  syncStatusForDevice,
} from '../store/sync.js';
import {
  broadcastSyncAck,
  broadcastSyncStatus,
} from '../ws/hub.js';

export const syncRouter = Router();

syncRouter.post(
  '/:deviceId/sync/start',
  asyncHandler(async (req, res) => {
    requireObject(req.body ?? {});
    const device = requireDeviceRecord(req.params.deviceId);

    const lastAckedSequence = requireNumber(
      req.body.lastAckedSequence ?? req.body.last_acknowledged_sequence ?? 0,
      'lastAckedSequence',
      { min: 0, integer: true, max: Number.MAX_SAFE_INTEGER },
    );
    const batchSize = optionalInteger(req.body.batchSize, 'batchSize', {
      min: 1,
      max: 500,
    });

    const result = startOrResumeSession(device, {
      lastAckedSequence,
      batchSize: batchSize ?? undefined,
    });
    const status = syncStatusForDevice(device);
    broadcastSyncStatus(device, status);

    res.status(result.resumed ? 200 : 201).json({
      session: sessionView(result.session),
      resumed: result.resumed,
      requestedFromSequence: status.session?.nextExpectedSequence ?? null,
      sync: status,
      serverTime: new Date().toISOString(),
    });
  }),
);

syncRouter.get(
  '/:deviceId/sync/status',
  asyncHandler(async (req, res) => {
    const device = requireDeviceRecord(req.params.deviceId);
    const view = deviceView(device);
    const status = syncStatusForDevice(device);
    const sessionId = req.query.sessionId;

    if (sessionId && typeof sessionId === 'string') {
      const specific = syncStatusForDevice(device, sessionId);
      return res.json({
        device: {
          id: view.id,
          name: view.name,
          connectivity: view.connectivity,
          health: view.health,
          storage: view.storage,
          latestSequence: view.latestSequence,
        },
        sync: specific,
        serverTime: new Date().toISOString(),
      });
    }

    return res.json({
      device: {
        id: view.id,
        name: view.name,
        connectivity: view.connectivity,
        health: view.health,
        storage: view.storage,
        latestSequence: view.latestSequence,
      },
      sync: status,
      serverTime: new Date().toISOString(),
    });
  }),
);

syncRouter.get(
  '/:deviceId/sync/batches',
  asyncHandler(async (req, res) => {
    const device = requireDeviceRecord(req.params.deviceId);
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : undefined;
    const maxRecords = req.query.maxRecords
      ? requireNumber(req.query.maxRecords, 'maxRecords', { min: 1, max: 5000, integer: true })
      : 800;

    const result = pendingBatches(device, { sessionId, maxRecords });

    if (!result.session) {
      return res.json({
        session: null,
        batches: [],
        hasMore: false,
        message: 'No active synchronization session. Start one to request records from the device.',
      });
    }

    return res.json({
      session: sessionView(result.session),
      sessionId: result.session.id,
      status: result.session.status,
      ackThroughSequence: result.session.lastAckedSequence,
      batches: result.batches.map((batch) => ({
        batchId: batch.id,
        fromSequence: batch.fromSequence,
        toSequence: batch.toSequence,
        isFinalBatch: batch.isFinalBatch,
        receivedAt: batch.receivedAt,
        records: batch.records,
      })),
      hasMore: result.hasMore,
      reminder:
        'Insert records into SQLite before calling POST /sync/ack. The backend only forwards your ACK to the device after you confirm persistence.',
    });
  }),
);

syncRouter.post(
  '/:deviceId/sync/ack',
  asyncHandler(async (req, res) => {
    requireObject(req.body);
    const device = requireDeviceRecord(req.params.deviceId);
    const sessionId = requireString(req.body.sessionId, 'sessionId', { max: 100 });
    const throughSequence = requireNumber(req.body.throughSequence, 'throughSequence', {
      min: 1,
      integer: true,
      max: Number.MAX_SAFE_INTEGER,
    });

    const result = acknowledge(device, { sessionId, throughSequence });
    const status = syncStatusForDevice(device);

    broadcastSyncAck(device, {
      sessionId,
      ackThroughSequence: result.ackThroughSequence,
      completed: result.completed,
      syncStatus: status,
    });
    broadcastSyncStatus(device, status);

    res.json({
      acknowledged: true,
      sessionId,
      ackThroughSequence: result.ackThroughSequence,
      newlyAcknowledged: result.newlyAcknowledged,
      completed: result.completed,
      session: sessionView(result.session),
      sync: status,
      note: result.completed
        ? 'Synchronization complete. The device will learn the acknowledged sequence on its next sync poll.'
        : 'ACK recorded. The device will learn the acknowledged sequence on its next sync poll.',
    });
  }),
);

syncRouter.post(
  '/:deviceId/sync/fail',
  asyncHandler(async (req, res) => {
    requireObject(req.body);
    const device = requireDeviceRecord(req.params.deviceId);
    const sessionId = requireString(req.body.sessionId, 'sessionId', { max: 100 });
    const batchId = req.body.batchId ? requireString(req.body.batchId, 'batchId', { max: 100 }) : null;
    const reason = requireString(req.body.reason ?? 'Mobile insertion failed.', 'reason', {
      max: 500,
    });

    if (batchId && !/^batch_[A-Za-z0-9_-]+$/.test(batchId)) {
      throw badRequest('batchId format is invalid.');
    }

    const session = recordFailure(device, { sessionId, batchId, reason });
    const status = syncStatusForDevice(device);
    broadcastSyncStatus(device, status);

    res.json({
      recorded: true,
      session: sessionView(session),
      sync: status,
      note: 'The unacknowledged batch is retained for retry. No ACK is sent to the device.',
    });
  }),
);

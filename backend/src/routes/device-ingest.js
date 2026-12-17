import { Router } from 'express';

import { config } from '../config.js';
import { asyncHandler, tooManyRequests } from '../lib/errors.js';
import {
  normalizeBatch,
  normalizeReading,
  normalizeStorage,
  optionalBoolean,
  optionalInteger,
  optionalString,
  requireObject,
} from '../lib/validation.js';
import { resolveActiveDevice } from '../store/registry.js';
import { deviceView, lastAcceptedLiveAt, recordActivity, recordHeartbeat, recordLive } from '../store/runtime.js';
import { acceptBatch, requestForDevice, syncStatusForDevice } from '../store/sync.js';
import {
  broadcastDeviceAnnouncement,
  broadcastDeviceStatus,
  broadcastReading,
  broadcastSyncBatch,
  broadcastSyncStatus,
} from '../ws/hub.js';

export const deviceIngestRouter = Router();

function announceIfNew(created, device) {
  if (created) broadcastDeviceAnnouncement(deviceView(device));
}

deviceIngestRouter.post(
  '/:deviceId/live',
  asyncHandler(async (req, res) => {
    const { device, created } = resolveActiveDevice(req.params.deviceId);
    announceIfNew(created, device);

    const elapsed = Date.now() - lastAcceptedLiveAt(device.id);
    if (elapsed < config.liveMinIntervalMs) {
      throw tooManyRequests('Live readings are arriving too quickly for this device.', {
        retryAfterMs: config.liveMinIntervalMs - elapsed,
        minIntervalMs: config.liveMinIntervalMs,
      });
    }

    const reading = normalizeReading(req.body, {
      requireSequence: false,
      allowEmptyChannels: true,
    });
    const result = recordLive(device, reading);

    broadcastReading(device, {
      reading: result.reading,
      live: result.live,
      connectivity: result.device.connectivity,
      health: result.device.health,
    });

    res.status(202).json({
      accepted: true,
      receivedAt: result.reading.receivedAt,
      sequence: result.reading.sequence,
      sync: requestForDevice(device),
    });
  }),
);

deviceIngestRouter.post(
  '/:deviceId/heartbeat',
  asyncHandler(async (req, res) => {
    requireObject(req.body);
    const { device, created } = resolveActiveDevice(req.params.deviceId);
    announceIfNew(created, device);

    const heartbeat = {
      storage: normalizeStorage(req.body.storage ?? req.body.sd),
      rtcValid: optionalBoolean(req.body.rtcValid ?? req.body.rtc_valid, 'rtcValid'),
      firmwareVersion: optionalString(
        req.body.firmwareVersion ?? req.body.firmware_version,
        'firmwareVersion',
        { max: 64 },
      ),
      latestSequence: optionalInteger(
        req.body.latestSequence ?? req.body.latest_sequence ?? req.body.logLastSequence,
        'latestSequence',
        { min: 1, max: Number.MAX_SAFE_INTEGER },
      ),
    };

    const view = recordHeartbeat(device, heartbeat);
    broadcastDeviceStatus(view);

    res.json({
      accepted: true,
      deviceId: device.id,
      connectivity: view.connectivity,
      health: view.health,
      sync: requestForDevice(device),
      serverTime: view.serverTime,
    });
  }),
);

deviceIngestRouter.get(
  '/:deviceId/sync/request',
  asyncHandler(async (req, res) => {
    const { device, created } = resolveActiveDevice(req.params.deviceId);
    announceIfNew(created, device);
    recordActivity(device);
    broadcastDeviceStatus(deviceView(device));

    const request = requestForDevice(device);
    res.json({
      ...request,
      instructions:
        'Send records from fromSequence to fromSequence + batchSize - 1 from the SD card, including the latestSequence. Records are acknowledged only after the mobile app confirms SQLite insertion.',
      serverTime: new Date().toISOString(),
    });
  }),
);

deviceIngestRouter.post(
  '/:deviceId/sync/batch',
  asyncHandler(async (req, res) => {
    const { device, created } = resolveActiveDevice(req.params.deviceId);
    announceIfNew(created, device);
    recordActivity(device);

    const payload = normalizeBatch(req.body);
    const result = acceptBatch(device, payload);

    if (result.batch) {
      broadcastSyncBatch(device, result.session, result.batch);
    }
    broadcastSyncStatus(device, syncStatusForDevice(device));

    res.status(result.duplicate ? 200 : 202).json({
      accepted: true,
      duplicate: result.duplicate,
      sessionId: result.session.id,
      batchId: result.batch?.id ?? null,
      fromSequence: result.batch?.fromSequence ?? null,
      toSequence: result.batch?.toSequence ?? null,
      ackThroughSequence: result.ackThroughSequence,
      awaitingMobileAck: true,
      note: result.batch
        ? 'Batch is relayed to the mobile app. It is not acknowledged to the device until SQLite insertion is confirmed.'
        : 'Batch contained no new records.',
    });
  }),
);

deviceIngestRouter.get(
  '/:deviceId/sync/acknowledgement',
  asyncHandler(async (req, res) => {
    const { device, created } = resolveActiveDevice(req.params.deviceId);
    announceIfNew(created, device);
    recordActivity(device);

    const request = requestForDevice(device);
    res.json({
      sessionId: request.sessionId,
      ackThroughSequence: request.ackThroughSequence,
      complete: request.complete,
      status: request.status,
      latestSequence: request.latestSequence,
      note: 'Persist ackThroughSequence as synchronized. Do not delete the SD card log unless a separate retention policy requires it.',
      serverTime: new Date().toISOString(),
    });
  }),
);

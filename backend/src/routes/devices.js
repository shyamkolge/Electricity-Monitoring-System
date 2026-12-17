import { Router } from 'express';

import { asyncHandler, badRequest } from '../lib/errors.js';
import { optionalBoolean, optionalString, requireObject, requireString } from '../lib/validation.js';
import {
  createDevice,
  requireDeviceRecord,
  updateDevice,
} from '../store/registry.js';
import { deviceView, listDeviceViews } from '../store/runtime.js';

export const devicesRouter = Router();

devicesRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const devices = listDeviceViews();
    res.json({ devices, count: devices.length, serverTime: new Date().toISOString() });
  }),
);

devicesRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    requireObject(req.body);
    const name = requireString(req.body.name, 'name', { max: 120 });
    const location = optionalString(req.body.location, 'location', { max: 200 });
    const externalId = optionalString(req.body.externalId, 'externalId', { max: 120 });

    const device = createDevice({ name, location, externalId });
    res.status(201).json({ device: deviceView(device) });
  }),
);

devicesRouter.get(
  '/:deviceId',
  asyncHandler(async (req, res) => {
    const device = requireDeviceRecord(req.params.deviceId);
    res.json({ device: deviceView(device) });
  }),
);

devicesRouter.patch(
  '/:deviceId',
  asyncHandler(async (req, res) => {
    requireObject(req.body);
    const device = requireDeviceRecord(req.params.deviceId);
    const patch = {};

    if (Object.hasOwn(req.body, 'name')) {
      patch.name = requireString(req.body.name, 'name', { max: 120 });
    }
    if (Object.hasOwn(req.body, 'location')) {
      patch.location = optionalString(req.body.location, 'location', { max: 200 });
    }
    if (Object.hasOwn(req.body, 'externalId')) {
      patch.externalId = optionalString(req.body.externalId, 'externalId', { max: 120 });
    }
    if (Object.hasOwn(req.body, 'disabled')) {
      const disabled = optionalBoolean(req.body.disabled, 'disabled');
      if (disabled === null) throw badRequest('disabled must be a boolean.');
      patch.disabled = disabled;
    }

    const updated = updateDevice(device.id, patch);
    res.json({ device: deviceView(updated) });
  }),
);

devicesRouter.get(
  '/:deviceId/live',
  asyncHandler(async (req, res) => {
    const device = requireDeviceRecord(req.params.deviceId);
    const view = deviceView(device);
    res.json({
      device: {
        id: view.id,
        name: view.name,
        location: view.location,
        connectivity: view.connectivity,
        health: view.health,
        capabilities: view.capabilities,
      },
      live: view.live,
      storage: view.storage,
      firmwareVersion: view.firmwareVersion,
      serverTime: view.serverTime,
    });
  }),
);

devicesRouter.get(
  '/:deviceId/live-history',
  asyncHandler(async (req, res) => {
    const device = requireDeviceRecord(req.params.deviceId);
    const view = deviceView(device);
    res.json({ deviceId: device.id, history: view.live.history, live: view.live });
  }),
);

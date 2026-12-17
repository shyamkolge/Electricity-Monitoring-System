import { Router } from 'express';

import { asyncHandler, badRequest, forbidden } from '../lib/errors.js';
import {
  normalizeWifiCredentials,
  optionalString,
  requireObject,
  requireString,
} from '../lib/validation.js';
import { requireDeviceRecord, resolveActiveDevice } from '../store/registry.js';
import { deviceView, recordActivity } from '../store/runtime.js';
import {
  acknowledgeWifiProvisioning,
  queueWifiProvisioning,
  queueWifiSetupMode,
  wifiConfigForDevice,
  wifiView,
} from '../store/wifi.js';
import { broadcastDeviceAnnouncement } from '../ws/hub.js';

export const wifiRouter = Router();

function requireProvisionableDevice(deviceId) {
  const device = requireDeviceRecord(deviceId);
  if (device.disabled) throw forbidden('This device has been disabled.');
  return device;
}

// App-facing status. Never includes the password.
wifiRouter.get(
  '/:deviceId/wifi',
  asyncHandler(async (req, res) => {
    const device = requireProvisionableDevice(req.params.deviceId);
    res.json({ wifi: wifiView(device.id), serverTime: new Date().toISOString() });
  }),
);

// App-facing queue request. The backend only holds the password in RAM until
// the ESP32 acknowledges the result. `{ action: 'setup' }` asks an online
// device to open its local setup hotspot for reconfiguration.
wifiRouter.post(
  '/:deviceId/wifi',
  asyncHandler(async (req, res) => {
    const device = requireProvisionableDevice(req.params.deviceId);
    requireObject(req.body);

    if (req.body.action !== undefined) {
      const action = requireString(req.body.action, 'action', { max: 20 });
      if (action !== 'setup') {
        throw badRequest('action must be setup.');
      }
      const wifi = queueWifiSetupMode(device.id);
      console.log(`[wifi] Queued setup mode ${wifi.requestId} for ${device.id}.`);
      res.status(201).json({
        wifi,
        serverTime: new Date().toISOString(),
        note: 'The ESP32 opens its local setup hotspot on its next Wi-Fi config poll.',
      });
      return;
    }

    const credentials = normalizeWifiCredentials(req.body);
    const wifi = queueWifiProvisioning(device.id, credentials);
    console.log(`[wifi] Queued provisioning ${wifi.requestId} for ${device.id} (SSID length ${wifi.ssid.length}).`);

    res.status(201).json({
      wifi,
      serverTime: new Date().toISOString(),
      note: 'The ESP32 picks this up on its next Wi-Fi config poll. The password is not stored in the registry or returned again.',
    });
  }),
);

// Device-facing config fetch. Returns the pending password only to the device
// endpoint and keeps returning it until the device acknowledges a result.
wifiRouter.get(
  '/:deviceId/wifi-config',
  asyncHandler(async (req, res) => {
    const { device, created } = resolveActiveDevice(req.params.deviceId);
    recordActivity(device);
    if (created) broadcastDeviceAnnouncement(deviceView(device));

    res.json({
      request: wifiConfigForDevice(device.id),
      serverTime: new Date().toISOString(),
    });
  }),
);

// Device-facing result acknowledgement. The request ID makes lost responses
// and retries idempotent without re-exposing the password.
wifiRouter.post(
  '/:deviceId/wifi-ack',
  asyncHandler(async (req, res) => {
    requireObject(req.body);
    const { device, created } = resolveActiveDevice(req.params.deviceId);
    recordActivity(device);
    if (created) broadcastDeviceAnnouncement(deviceView(device));

    const requestId = requireString(req.body.requestId, 'requestId', { max: 100 });
    const status = requireString(req.body.status, 'status', { max: 16 });
    if (status !== 'applied' && status !== 'failed') {
      throw badRequest('status must be applied or failed.');
    }
    const message = optionalString(req.body.message, 'message', { max: 300 });

    const result = acknowledgeWifiProvisioning(device.id, { requestId, status, message });
    console.log(`[wifi] Device ${device.id} acknowledged ${requestId} as ${status}.`);

    res.json({
      accepted: true,
      duplicate: result.duplicate,
      wifi: result.wifi,
      serverTime: new Date().toISOString(),
    });
  }),
);

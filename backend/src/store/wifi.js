import { conflict } from '../lib/errors.js';
import { randomId } from '../lib/ids.js';

/**
 * Pending Wi-Fi provisioning state is kept only in process memory and only
 * until the ESP32 reports that it applied or rejected it. Passwords are never
 * written to data/registry.json, logs, WebSocket broadcasts, or app-facing
 * responses.
 */
const provisioningByDevice = new Map();

const TERMINAL_STATUSES = new Set(['applied', 'failed']);

function nowIso() {
  return new Date().toISOString();
}

function viewOf(record) {
  if (!record) return null;
  return {
    deviceId: record.deviceId,
    requestId: record.requestId,
    action: record.action,
    ssid: record.ssid,
    status: record.status,
    message: record.message,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    deliveredAt: record.deliveredAt,
    appliedAt: record.appliedAt,
  };
}

/**
 * App-facing status. The password is intentionally absent from this view.
 */
export function wifiView(deviceId) {
  return viewOf(provisioningByDevice.get(deviceId));
}

/**
 * Replace any previous request for the device with a new pending one. The old
 * request ID stops being accepted by the acknowledgement endpoint.
 */
export function queueWifiProvisioning(deviceId, { ssid, password }) {
  const now = nowIso();
  const record = {
    deviceId,
    requestId: randomId('wifi', 12),
    action: 'configure',
    ssid,
    status: 'pending',
    message: null,
    createdAt: now,
    updatedAt: now,
    deliveredAt: null,
    appliedAt: null,
    // Kept separate from the metadata view so accidental serialization of the
    // status object cannot expose it.
    secret: { password },
  };
  provisioningByDevice.set(deviceId, record);
  return viewOf(record);
}

/**
 * Ask an online device to enter setup-hotspot configuration mode. Replaces
 * any previous request for the device. No secret is involved.
 */
export function queueWifiSetupMode(deviceId) {
  const now = nowIso();
  const record = {
    deviceId,
    requestId: randomId('wifi', 12),
    action: 'setup',
    ssid: null,
    status: 'pending',
    message: null,
    createdAt: now,
    updatedAt: now,
    deliveredAt: null,
    appliedAt: null,
    secret: null,
  };
  provisioningByDevice.set(deviceId, record);
  return viewOf(record);
}

/**
 * Device-facing fetch. Delivery is idempotent until the device acknowledges:
 * a lost response or reboot cannot lose the credentials.
 */
export function wifiConfigForDevice(deviceId) {
  const record = provisioningByDevice.get(deviceId);
  if (!record || TERMINAL_STATUSES.has(record.status)) return null;
  if (record.action === 'configure' && !record.secret) return null;

  if (record.status === 'pending') {
    record.status = 'delivered';
    record.deliveredAt = nowIso();
    record.updatedAt = record.deliveredAt;
  }

  if (record.action === 'setup') {
    return { requestId: record.requestId, action: 'setup' };
  }

  return {
    requestId: record.requestId,
    action: 'configure',
    ssid: record.ssid,
    password: record.secret.password,
  };
}

/**
 * Record the device's result. Repeating the same result for the same request
 * is idempotent (for example when an ACK response was lost). The pending
 * password is erased as soon as a terminal result is recorded.
 */
export function acknowledgeWifiProvisioning(deviceId, { requestId, status, message }) {
  const record = provisioningByDevice.get(deviceId);
  if (!record) {
    throw conflict('No Wi-Fi provisioning request exists for this device.');
  }
  if (record.requestId !== requestId) {
    throw conflict('This Wi-Fi provisioning request is no longer current for the device.', {
      currentRequestId: record.requestId,
    });
  }

  if (TERMINAL_STATUSES.has(record.status)) {
    if (record.status !== status) {
      throw conflict('This Wi-Fi provisioning request already has a different result.', {
        status: record.status,
      });
    }
    return { wifi: viewOf(record), duplicate: true };
  }

  const now = nowIso();
  let safeMessage = null;
  if (status === 'failed') {
    safeMessage =
      message ||
      (record.action === 'setup'
        ? 'The device could not enter setup mode.'
        : 'The device could not apply those Wi-Fi settings.');
    const secret = record.secret?.password;
    if (secret) {
      safeMessage = safeMessage.split(secret).join('[redacted]');
    }
  }
  record.status = status;
  record.appliedAt = status === 'applied' ? now : null;
  record.message = safeMessage;
  record.updatedAt = now;
  record.secret = null;

  return { wifi: viewOf(record), duplicate: false };
}

export function resetWifiProvisioningForTests() {
  provisioningByDevice.clear();
}

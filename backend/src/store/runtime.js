import { config } from '../config.js';
import { publicDevice, listAllDevices } from './registry.js';

/**
 * Live state is intentionally memory-only. If the backend restarts, devices
 * re-establish their live feed and historical sync resumes from SQLite.
 */
const runtimeByDevice = new Map();
const lastKnownStatus = new Map();
let sweepTimer = null;

function stateFor(deviceId) {
  let state = runtimeByDevice.get(deviceId);
  if (!state) {
    state = {
      lastSeenAt: null,
      lastReadingAt: null,
      latestReading: null,
      latestSequence: null,
      history: [],
      storage: null,
      rtcValid: null,
      firmwareVersion: null,
      lastLiveAcceptedAt: 0,
      status: 'never_seen',
    };
    runtimeByDevice.set(deviceId, state);
  }
  return state;
}

function nowIso() {
  return new Date().toISOString();
}

export function deviceStatus(device) {
  if (device.disabled) return 'disabled';
  const state = stateFor(device.id);
  if (!state.lastSeenAt) return 'never_seen';

  const age = Date.now() - new Date(state.lastSeenAt).getTime();
  if (age <= config.liveStaleMs) return 'online';
  if (age <= config.deviceOfflineMs) return 'stale';
  return 'offline';
}

export function deviceHealth(device) {
  const state = stateFor(device.id);
  const status = deviceStatus(device);
  const issues = [];

  if (status === 'never_seen') {
    issues.push({ severity: 'critical', message: 'Device has not reported to the backend yet.' });
  } else if (status === 'offline') {
    issues.push({ severity: 'critical', message: 'Device is offline. Live data is not current.' });
  } else if (status === 'stale') {
    issues.push({ severity: 'warning', message: 'Live readings are stale.' });
  }

  if (state.rtcValid === false) {
    issues.push({
      severity: 'warning',
      message: 'Device reports that its RTC timestamp is not valid.',
    });
  }

  if (state.storage) {
    if (state.storage.sdReady === false) {
      issues.push({ severity: 'critical', message: 'Device SD card is not available.' });
    }
    if (typeof state.storage.pendingRecords === 'number' && state.storage.pendingRecords > 0) {
      issues.push({
        severity: 'warning',
        message: `${state.storage.pendingRecords} historical records are waiting to be synchronized.`,
      });
    }
    if (typeof state.storage.freeBytes === 'number' && state.storage.freeBytes < 5 * 1024 * 1024) {
      issues.push({ severity: 'warning', message: 'Device SD card free space is below 5 MB.' });
    }
  }

  if (state.latestReading) {
    if (state.latestReading.current === null) {
      issues.push({
        severity: 'warning',
        message: 'CT1 (GPIO 34) is not reporting a current. Check the sensor and its burden circuit.',
      });
    }
    if (state.latestReading.current2 === null) {
      issues.push({
        severity: 'warning',
        message: 'CT2 (GPIO 35) is not reporting a current. Check the sensor and its burden circuit.',
      });
    }
  }

  const criticalCount = issues.filter((issue) => issue.severity === 'critical').length;
  const warningCount = issues.filter((issue) => issue.severity === 'warning').length;

  return {
    status: criticalCount > 0 ? 'critical' : warningCount > 0 ? 'warning' : 'ok',
    issues,
  };
}

export function connectivity(device) {
  const state = stateFor(device.id);
  const status = deviceStatus(device);
  const ageMs = state.lastSeenAt ? Math.max(0, Date.now() - new Date(state.lastSeenAt).getTime()) : null;

  return {
    status,
    lastSeenAt: state.lastSeenAt,
    lastReadingAt: state.lastReadingAt,
    ageSeconds: ageMs === null ? null : Math.floor(ageMs / 1000),
    staleAfterSeconds: Math.floor(config.liveStaleMs / 1000),
    offlineAfterSeconds: Math.floor(config.deviceOfflineMs / 1000),
  };
}

export function liveSnapshot(device) {
  const state = stateFor(device.id);
  const status = deviceStatus(device);
  const ageMs = state.lastReadingAt
    ? Math.max(0, Date.now() - new Date(state.lastReadingAt).getTime())
    : null;

  return {
    latest: state.latestReading,
    history: [...state.history],
    latestSequence: state.latestSequence,
    storage: state.storage,
    rtcValid: state.rtcValid,
    firmwareVersion: state.firmwareVersion,
    receivedAt: state.lastReadingAt,
    ageMs,
    isStale: ageMs === null ? true : ageMs > config.liveStaleMs,
    status,
  };
}

export function deviceView(device) {
  const state = stateFor(device.id);
  return {
    ...publicDevice(device),
    connectivity: connectivity(device),
    health: deviceHealth(device),
    live: liveSnapshot(device),
    latestSequence: state.latestSequence,
    storage: state.storage,
    firmwareVersion: state.firmwareVersion,
    capabilities: {
      current: true,
      measuredRmsVoltage: true,
      correctedRmsVoltage: true,
      current2: true,
      measuredRmsVoltage2: true,
      correctedRmsVoltage2: true,
      power: false,
      energy: false,
      powerFactor: false,
      note: 'Two independent CT channels (GPIO 34 and GPIO 35). Each channel measures RMS voltage at its burden resistor and the derived current only.',
    },
    supportedMeasurements: [
      'current',
      'measuredRmsVoltage',
      'correctedRmsVoltage',
      'current2',
      'measuredRmsVoltage2',
      'correctedRmsVoltage2',
    ],
    serverTime: nowIso(),
  };
}

export function listDeviceViews() {
  return listAllDevices().map(deviceView);
}

export function getLiveState(device) {
  return stateFor(device.id);
}

export function recordLive(device, reading) {
  const state = stateFor(device.id);
  const now = Date.now();
  const receivedAt = new Date(now).toISOString();

  state.lastSeenAt = receivedAt;
  state.lastReadingAt = receivedAt;
  state.lastLiveAcceptedAt = now;

  if (reading.sequence !== null) state.latestSequence = reading.sequence;
  if (reading.latestSequence !== null) {
    state.latestSequence = Math.max(state.latestSequence ?? 0, reading.latestSequence);
  }

  state.latestReading = {
    sequence: reading.sequence,
    timestamp: reading.timestamp,
    measuredRmsVoltage: reading.measuredRmsVoltage,
    correctedRmsVoltage: reading.correctedRmsVoltage,
    current: reading.current,
    measuredRmsVoltage2: reading.measuredRmsVoltage2,
    correctedRmsVoltage2: reading.correctedRmsVoltage2,
    current2: reading.current2,
    receivedAt,
  };

  state.history.push({
    timestamp: reading.timestamp,
    current: reading.current,
    measuredRmsVoltage: reading.measuredRmsVoltage,
    correctedRmsVoltage: reading.correctedRmsVoltage,
    current2: reading.current2,
    measuredRmsVoltage2: reading.measuredRmsVoltage2,
    correctedRmsVoltage2: reading.correctedRmsVoltage2,
    receivedAt,
  });
  if (state.history.length > config.liveHistoryLimit) {
    state.history.splice(0, state.history.length - config.liveHistoryLimit);
  }

  if (reading.rtcValid !== null) state.rtcValid = reading.rtcValid;
  if (reading.storage) state.storage = { ...(state.storage ?? {}), ...reading.storage };
  if (reading.firmwareVersion) state.firmwareVersion = reading.firmwareVersion;
  if (reading.latestSequence !== null) {
    state.storage = {
      ...(state.storage ?? {}),
      lastKnownSequence: Math.max(state.storage?.lastKnownSequence ?? 0, reading.latestSequence),
    };
  }

  state.status = deviceStatus(device);
  return {
    reading: state.latestReading,
    live: liveSnapshot(device),
    device: deviceView(device),
  };
}

export function recordHeartbeat(device, payload) {
  const state = stateFor(device.id);
  const receivedAt = new Date().toISOString();
  state.lastSeenAt = receivedAt;

  if (payload.storage) state.storage = { ...(state.storage ?? {}), ...payload.storage };
  if (payload.rtcValid !== null) state.rtcValid = payload.rtcValid;
  if (payload.firmwareVersion) state.firmwareVersion = payload.firmwareVersion;
  if (payload.latestSequence !== null) {
    state.latestSequence = Math.max(state.latestSequence ?? 0, payload.latestSequence);
  }

  state.status = deviceStatus(device);
  return deviceView(device);
}

export function recordActivity(device) {
  const state = stateFor(device.id);
  state.lastSeenAt = new Date().toISOString();
  state.status = deviceStatus(device);
  return state;
}

export function lastAcceptedLiveAt(deviceId) {
  return runtimeByDevice.get(deviceId)?.lastLiveAcceptedAt ?? 0;
}

export function startStatusSweeper(onStatusChange) {
  if (sweepTimer) return () => {};

  const tick = () => {
    for (const device of listAllDevices()) {
      const status = deviceStatus(device);
      const previous = lastKnownStatus.get(device.id);
      lastKnownStatus.set(device.id, status);
      if (previous !== undefined && previous !== status && typeof onStatusChange === 'function') {
        try {
          onStatusChange(deviceView(device));
        } catch (error) {
          console.error('[runtime] Status change listener failed:', error);
        }
      }
    }
  };

  sweepTimer = setInterval(tick, config.statusSweepIntervalMs);
  sweepTimer.unref?.();
  tick();

  return () => {
    if (sweepTimer) clearInterval(sweepTimer);
    sweepTimer = null;
  };
}

export function resetRuntimeForTests() {
  runtimeByDevice.clear();
  lastKnownStatus.clear();
}

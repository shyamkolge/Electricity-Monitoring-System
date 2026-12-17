import fs from 'node:fs';
import path from 'node:path';

import { config } from '../config.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { randomId } from '../lib/ids.js';

const REGISTRY_FILE = path.join(config.dataDir, 'registry.json');
const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{3,64}$/;

function emptyRegistry() {
  return { version: 2, devices: [] };
}

function migrateDevice(device) {
  return {
    id: device.id,
    name: device.name ?? device.id,
    location: device.location ?? null,
    externalId: device.externalId ?? null,
    createdAt: device.createdAt ?? nowIso(),
    updatedAt: device.updatedAt ?? device.createdAt ?? nowIso(),
    disabled: Boolean(device.disabled),
  };
}

function loadRegistry() {
  try {
    const raw = fs.readFileSync(REGISTRY_FILE, 'utf8');
    const parsed = JSON.parse(raw);

    if (parsed?.version === 2 && Array.isArray(parsed.devices)) {
      return { version: 2, devices: parsed.devices.map(migrateDevice) };
    }

    // Version 1 stored organizations, users, and device token hashes. Keep
    // only the static device metadata; authentication is no longer used.
    if (parsed && Array.isArray(parsed.devices)) {
      const migrated = { version: 2, devices: parsed.devices.map(migrateDevice) };
      console.log('[registry] Migrated registry.json to version 2 (single-user, no auth).');
      return migrated;
    }

    throw new Error('Registry file has an unexpected shape.');
  } catch (error) {
    if (error.code === 'ENOENT') return emptyRegistry();
    console.error('[registry] Could not read registry file:', error.message);
    throw error;
  }
}

const state = loadRegistry();

function persist() {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const temporaryFile = `${REGISTRY_FILE}.tmp`;
  fs.writeFileSync(temporaryFile, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  try {
    fs.renameSync(temporaryFile, REGISTRY_FILE);
  } catch {
    fs.copyFileSync(temporaryFile, REGISTRY_FILE);
    fs.unlinkSync(temporaryFile);
  }
}

// Save the migrated shape once so the file on disk stays clean.
if (
  fs.existsSync(REGISTRY_FILE) &&
  !fs.readFileSync(REGISTRY_FILE, 'utf8').includes('"version": 2')
) {
  persist();
}

function nowIso() {
  return new Date().toISOString();
}

export function publicDevice(device) {
  if (!device) return null;
  return {
    id: device.id,
    name: device.name,
    location: device.location,
    externalId: device.externalId,
    createdAt: device.createdAt,
    updatedAt: device.updatedAt,
    disabled: Boolean(device.disabled),
  };
}

export function findDeviceById(deviceId) {
  return state.devices.find((device) => device.id === deviceId) ?? null;
}

export function listAllDevices() {
  return [...state.devices];
}

function nextDefaultName() {
  const base = 'Compressor';
  let name = base;
  let suffix = 2;
  while (state.devices.some((device) => device.name === name)) {
    name = `${base} ${suffix}`;
    suffix += 1;
  }
  return name;
}

/**
 * Return the device for a firmware-supplied ID, registering it on first
 * contact. This removes the need to create devices or exchange tokens.
 */
export function ensureDevice(deviceId) {
  if (typeof deviceId !== 'string' || !DEVICE_ID_PATTERN.test(deviceId)) {
    throw badRequest('Device ID must be 3-64 letters, digits, "-" or "_".');
  }

  const existing = findDeviceById(deviceId);
  if (existing) return { device: existing, created: false };

  const device = {
    id: deviceId,
    name: nextDefaultName(),
    location: null,
    externalId: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    disabled: false,
  };
  state.devices.push(device);
  persist();
  console.log(`[registry] Auto-registered device ${device.id} (${device.name}).`);
  return { device, created: true };
}

export function resolveActiveDevice(deviceId) {
  const result = ensureDevice(deviceId);
  if (result.device.disabled) {
    throw forbidden('This device has been disabled.');
  }
  return result;
}

export function requireDeviceRecord(deviceId) {
  const device = findDeviceById(deviceId);
  if (!device) throw notFound('Device not found.');
  return device;
}

export function createDevice({ name, location = null, externalId = null }) {
  const device = {
    id: randomId('cmp', 8),
    name,
    location,
    externalId,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    disabled: false,
  };
  state.devices.push(device);
  persist();
  return device;
}

export function updateDevice(deviceId, patch) {
  const device = findDeviceById(deviceId);
  if (!device) return null;

  for (const key of ['name', 'location', 'externalId']) {
    if (patch[key] !== undefined) device[key] = patch[key];
  }
  if (patch.disabled !== undefined) device.disabled = Boolean(patch.disabled);

  device.updatedAt = nowIso();
  persist();
  return device;
}

export function registrySummary() {
  return {
    devices: state.devices.length,
    file: REGISTRY_FILE,
  };
}

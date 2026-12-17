#!/usr/bin/env node
/**
 * Development-only ESP32 simulator.
 *
 * It mimics the minimum device interface described in docs/ESP32_INTEGRATION.md:
 *  - POST /api/devices/:id/live
 *  - GET  /api/devices/:id/sync/request
 *  - GET  /api/devices/:id/wifi-config
 *  - POST /api/devices/:id/wifi-ack
 *  - POST /api/devices/:id/sync/batch
 *  - GET  /api/devices/:id/sync/acknowledgement
 *
 * No authentication or device registration is needed: the backend
 * auto-registers the device on first contact.
 *
 * It is NOT firmware. Its "SD card" is a JSON file for local testing only.
 */
import fs from 'node:fs';
import path from 'node:path';

import { config } from '../src/config.js';

const API_URL = (process.env.API_URL || `http://localhost:${config.port}`).replace(/\/$/, '');
const DEVICE_ID = process.env.DEVICE_ID || 'cmp_simulator';
const LIVE_INTERVAL_MS = Number(process.env.LIVE_INTERVAL_MS || 3000);
const BATCH_SIZE = Number(process.env.SYNC_BATCH_SIZE || 50);
const BACKLOG = Number(process.env.SIM_BACKLOG || 25);
const LOG_FILE = path.join(config.dataDir, 'simulator-log.json');

function loadJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function saveJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function api(pathname, { method = 'GET', body } = {}) {
  const response = await fetch(`${API_URL}${pathname}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }

  if (!response.ok) {
    const error = new Error(`${method} ${pathname} -> ${response.status}: ${data?.error?.message ?? text}`);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

function nextSequenceFrom(log) {
  return log.reduce((max, record) => Math.max(max, record.sequence), 0) + 1;
}

function makeRecord(sequence) {
  const measured = 0.42 + Math.random() * 0.02;
  const corrected = measured * (0.97 + Math.random() * 0.02);
  const measured2 = 0.38 + Math.random() * 0.02;
  const corrected2 = measured2 * (0.97 + Math.random() * 0.02);
  return {
    sequence,
    timestamp: new Date().toISOString(),
    measuredRmsVoltage: Number(measured.toFixed(5)),
    correctedRmsVoltage: Number(corrected.toFixed(5)),
    current: Number((6 + Math.random() * 22).toFixed(2)),
    measuredRmsVoltage2: Number(measured2.toFixed(5)),
    correctedRmsVoltage2: Number(corrected2.toFixed(5)),
    current2: Number((4 + Math.random() * 16).toFixed(2)),
  };
}

async function main() {
  const stored = loadJson(LOG_FILE);
  const log = Array.isArray(stored?.records) ? stored.records : [];
  let nextSequence = nextSequenceFrom(log);
  let ackedThrough = Number(stored?.ackedThrough || 0);

  for (let index = 0; index < BACKLOG; index += 1) {
    log.push(makeRecord(nextSequence));
    nextSequence += 1;
  }
  console.log(`[sim] Backend ${API_URL}`);
  console.log(`[sim] Simulated device ${DEVICE_ID} (auto-registered on first live call).`);
  console.log(`[sim] Simulated SD log contains ${log.length} record(s), latest sequence ${nextSequence - 1}.`);

  function persist() {
    saveJson(LOG_FILE, { records: log.slice(-10000), ackedThrough });
  }
  persist();

  let sendingLive = false;
  let sendingSync = false;

  async function sendLive() {
    if (sendingLive) return;
    sendingLive = true;
    try {
      const latest = log.at(-1);
      if (!latest) return;
      const pendingRecords = log.filter((record) => record.sequence > ackedThrough).length;
      await api(`/api/devices/${DEVICE_ID}/live`, {
        method: 'POST',
        body: {
          ...latest,
          latestSequence: latest.sequence,
          rtcValid: true,
          firmwareVersion: 'simulator-1.0',
          storage: {
            sdReady: true,
            pendingRecords,
            totalRecords: log.length,
            freeBytes: 30 * 1024 * 1024 * 1024,
          },
        },
      });
    } catch (error) {
      if (error.status !== 429) console.error(`[sim] live: ${error.message}`);
    } finally {
      sendingLive = false;
    }
  }

  async function pollWifiConfig() {
    try {
      const data = await api(`/api/devices/${DEVICE_ID}/wifi-config`);
      const request = data?.request;
      if (!request) return;

      // A real ESP32 tries the credentials or opens its setup hotspot before
      // acknowledging. The simulator accepts immediately so the app flow can
      // be exercised locally.
      if (request.action === 'setup') {
        await api(`/api/devices/${DEVICE_ID}/wifi-ack`, {
          method: 'POST',
          body: { requestId: request.requestId, status: 'applied' },
        });
        console.log('[sim] Simulated setup mode requested; join Compressor_Monitor_Setup.');
        return;
      }

      await api(`/api/devices/${DEVICE_ID}/wifi-ack`, {
        method: 'POST',
        body: { requestId: request.requestId, status: 'applied' },
      });
      console.log(`[sim] Simulated Wi-Fi provisioning applied for SSID "${request.ssid}".`);
    } catch (error) {
      if (error.status !== 429) console.error(`[sim] wifi: ${error.message}`);
    }
  }

  async function pollSync() {
    if (sendingSync) return;
    sendingSync = true;
    try {
      const request = await api(`/api/devices/${DEVICE_ID}/sync/request`);

      if (request.ackThroughSequence > ackedThrough) {
        ackedThrough = request.ackThroughSequence;
        persist();
        console.log(`[sim] Device persisted ACK through sequence ${ackedThrough}.`);
      }

      if (!request.sessionId || request.fromSequence === null || request.complete) return;

      const fromSequence = request.fromSequence;
      const toSequence = fromSequence + BATCH_SIZE - 1;
      const records = log.filter(
        (record) => record.sequence >= fromSequence && record.sequence <= toSequence,
      );
      if (records.length === 0) return;

      const latestSequence = log.at(-1).sequence;
      await api(`/api/devices/${DEVICE_ID}/sync/batch`, {
        method: 'POST',
        body: {
          sessionId: request.sessionId,
          records,
          latestSequence,
          isFinalBatch: records.at(-1).sequence >= latestSequence,
        },
      });
      console.log(
        `[sim] Uploaded batch ${records[0].sequence}-${records.at(-1).sequence} (${records.length} records); awaiting mobile ACK.`,
      );
    } catch (error) {
      console.error(`[sim] sync: ${error.message}`);
    } finally {
      sendingSync = false;
    }
  }

  await sendLive();
  await pollWifiConfig();
  await pollSync();

  const liveTimer = setInterval(async () => {
    log.push(makeRecord(nextSequence));
    nextSequence += 1;
    persist();
    await sendLive();
  }, LIVE_INTERVAL_MS);

  const syncTimer = setInterval(() => {
    void pollWifiConfig();
    void pollSync();
  }, 2000);

  const stop = () => {
    clearInterval(liveTimer);
    clearInterval(syncTimer);
    persist();
    console.log('[sim] Stopped. Historical records remain in the simulated log.');
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((error) => {
  console.error('[sim] Fatal:', error.message);
  process.exit(1);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { WebSocket } from 'ws';

let server;
let baseUrl;
let app;
let wsHub;
let deviceId;

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'compressor-backend-test-'));
}

async function request(pathname, { method = 'GET', body } = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  return { response, body: text ? JSON.parse(text) : null };
}

const socketStates = new WeakMap();

function socketState(socket) {
  let state = socketStates.get(socket);
  if (state) return state;

  state = { messages: [], waiters: [] };
  socketStates.set(socket, state);
  socket.on('message', (raw) => {
    let message;
    try {
      message = JSON.parse(raw.toString('utf8'));
    } catch {
      return;
    }
    state.messages.push(message);

    for (const waiter of [...state.waiters]) {
      if (!waiter.predicate(message)) continue;
      clearTimeout(waiter.timer);
      state.waiters.splice(state.waiters.indexOf(waiter), 1);
      waiter.resolve(message);
    }
  });

  return state;
}

function waitForMessage(socket, predicate, timeoutMs = 3000) {
  const state = socketState(socket);
  const existing = state.messages.find(predicate);
  if (existing) return Promise.resolve(existing);

  return new Promise((resolve, reject) => {
    const waiter = {
      predicate,
      resolve,
      timer: setTimeout(() => {
        state.waiters.splice(state.waiters.indexOf(waiter), 1);
        reject(new Error('Timed out waiting for WebSocket message.'));
      }, timeoutMs),
    };
    state.waiters.push(waiter);
  });
}

async function openSocket() {
  const wsUrl = baseUrl.replace('http', 'ws');
  const socket = new WebSocket(`${wsUrl}/ws`);
  socketState(socket);
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  return socket;
}

before(async () => {
  process.env.DATA_DIR = tempDir();
  process.env.LIVE_STALE_MS = '300';
  process.env.DEVICE_OFFLINE_MS = '1200';
  process.env.LIVE_MIN_INTERVAL_MS = '0';
  process.env.SYNC_MAX_RECORDS_PER_BATCH = '100';

  const index = await import('../src/index.js');
  wsHub = await import('../src/ws/hub.js');
  app = index.createApp();

  server = http.createServer(app);
  wsHub.attachWebSocketServer(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const device = await request('/api/devices', {
    method: 'POST',
    body: { name: 'Test Compressor', location: 'Bench' },
  });
  assert.equal(device.response.status, 201);
  deviceId = device.body.device.id;
});

after(async () => {
  wsHub.closeWebSocketServer();
  await new Promise((resolve) => server.close(resolve));
});

test('rejects malformed live payloads', async () => {
  const malformed = await request(`/api/devices/${deviceId}/live`, {
    method: 'POST',
    body: {
      timestamp: '2026-12-16T10:00:00Z',
      measuredRmsVoltage: 0.42,
      correctedRmsVoltage: 0.41,
      current: -1,
    },
  });
  assert.equal(malformed.response.status, 400);
  assert.equal(malformed.body.error.details.field, 'body.current');
});

test('rejects a partially specified second CT channel', async () => {
  const partial = await request(`/api/devices/${deviceId}/live`, {
    method: 'POST',
    body: {
      timestamp: '2026-12-16T10:00:01Z',
      measuredRmsVoltage: 0.42,
      correctedRmsVoltage: 0.41,
      current: 1.2,
      current2: 2.4,
    },
  });
  assert.equal(partial.response.status, 400);
  assert.equal(partial.body.error.details.field, 'body.current2');
});

test('accepts a live reading where only CT2 is available', async () => {
  const live = await request(`/api/devices/${deviceId}/live`, {
    method: 'POST',
    body: {
      timestamp: '2026-12-16T10:00:02Z',
      measuredRmsVoltage2: 0.51,
      correctedRmsVoltage2: 0.49,
      current2: 4.25,
      rtcValid: true,
    },
  });
  assert.equal(live.response.status, 202);

  const view = await request(`/api/devices/${deviceId}`);
  assert.equal(view.body.device.live.latest.current, null);
  assert.equal(view.body.device.live.latest.current2, 4.25);
  assert.equal(view.body.device.capabilities.current2, true);
  assert.ok(view.body.device.supportedMeasurements.includes('current2'));
});

test('accepts a live reading where both CT channels are faulted', async () => {
  const live = await request(`/api/devices/${deviceId}/live`, {
    method: 'POST',
    body: {
      timestamp: '2026-12-16T10:00:03Z',
      rtcValid: true,
      firmwareVersion: '2.0.0',
    },
  });
  assert.equal(live.response.status, 202);

  const view = await request(`/api/devices/${deviceId}`);
  assert.equal(view.body.device.live.latest.current, null);
  assert.equal(view.body.device.live.latest.current2, null);
  assert.equal(view.body.device.live.latest.measuredRmsVoltage, null);
  assert.equal(view.body.device.live.latest.measuredRmsVoltage2, null);
  const messages = view.body.device.health.issues.map((issue) => issue.message);
  assert.ok(messages.some((message) => message.includes('CT1 (GPIO 34)')));
  assert.ok(messages.some((message) => message.includes('CT2 (GPIO 35)')));
});

test('accepts live readings and broadcasts them to a WebSocket subscriber', async () => {
  const socket = await openSocket();

  const hello = await waitForMessage(socket, (message) => message.type === 'hello');
  assert.ok(hello.clientId);

  socket.send(JSON.stringify({ type: 'subscribe', deviceIds: [deviceId] }));
  await waitForMessage(socket, (message) => message.type === 'subscribed');
  await waitForMessage(socket, (message) => message.type === 'snapshot');

  const readingPromise = waitForMessage(socket, (message) => message.type === 'reading');
  const live = await request(`/api/devices/${deviceId}/live`, {
    method: 'POST',
    body: {
      sequence: 1001,
      latestSequence: 1006,
      timestamp: '2026-12-16T10:00:00Z',
      measuredRmsVoltage: 0.4321,
      correctedRmsVoltage: 0.421,
      current: 12.34,
      measuredRmsVoltage2: 0.398,
      correctedRmsVoltage2: 0.389,
      current2: 7.75,
      rtcValid: true,
      firmwareVersion: '2.0.0',
      storage: {
        sdReady: true,
        pendingRecords: 6,
        totalRecords: 1006,
        freeBytes: 1073741824,
      },
    },
  });
  assert.equal(live.response.status, 202);

  const broadcast = await readingPromise;
  assert.equal(broadcast.deviceId, deviceId);
  assert.equal(broadcast.reading.current, 12.34);
  assert.equal(broadcast.reading.current2, 7.75);
  assert.equal(broadcast.reading.measuredRmsVoltage2, 0.398);
  assert.equal(broadcast.reading.timestamp, '2026-12-16T10:00:00.000Z');
  assert.equal(broadcast.connectivity.status, 'online');

  socket.close();
});

test('auto-registers a new device on first contact and announces it', async () => {
  const socket = await openSocket();
  await waitForMessage(socket, (message) => message.type === 'hello');

  const autoId = 'cmp_auto_test01';
  const announcementPromise = waitForMessage(
    socket,
    (message) => message.type === 'device_status' && message.device?.id === autoId,
  );

  const live = await request(`/api/devices/${autoId}/live`, {
    method: 'POST',
    body: {
      timestamp: '2026-12-16T10:00:00Z',
      measuredRmsVoltage: 0.42,
      correctedRmsVoltage: 0.41,
      current: 9.5,
    },
  });
  assert.equal(live.response.status, 202);

  const announcement = await announcementPromise;
  assert.equal(announcement.device.name, 'Compressor');

  const list = await request('/api/devices');
  assert.equal(list.response.status, 200);
  assert.ok(list.body.devices.some((device) => device.id === autoId));

  socket.close();
});

test('rejects device reports once the device is disabled', async () => {
  const autoId = 'cmp_auto_test01';
  const disable = await request(`/api/devices/${autoId}`, {
    method: 'PATCH',
    body: { disabled: true },
  });
  assert.equal(disable.response.status, 200);
  assert.equal(disable.body.device.disabled, true);

  const live = await request(`/api/devices/${autoId}/live`, {
    method: 'POST',
    body: {
      timestamp: '2026-12-16T10:00:05Z',
      measuredRmsVoltage: 0.42,
      correctedRmsVoltage: 0.41,
      current: 9.5,
    },
  });
  assert.equal(live.response.status, 403);

  const sync = await request(`/api/devices/${autoId}/sync/request`);
  assert.equal(sync.response.status, 403);
});

test('live state becomes stale and then offline without being fabricated', async () => {
  const freshLive = await request(`/api/devices/${deviceId}/live`, {
    method: 'POST',
    body: {
      sequence: 1002,
      timestamp: '2026-12-16T10:00:05Z',
      measuredRmsVoltage: 0.43,
      correctedRmsVoltage: 0.42,
      current: 12.5,
    },
  });
  assert.equal(freshLive.response.status, 202);

  const fresh = await request(`/api/devices/${deviceId}`);
  assert.equal(fresh.response.status, 200);
  assert.equal(fresh.body.device.live.latest.current, 12.5);

  await new Promise((resolve) => setTimeout(resolve, 450));
  const stale = await request(`/api/devices/${deviceId}`);
  assert.equal(stale.body.device.connectivity.status, 'stale');

  await new Promise((resolve) => setTimeout(resolve, 1000));
  const offline = await request(`/api/devices/${deviceId}`);
  assert.equal(offline.body.device.connectivity.status, 'offline');
});

test('sync relays records but only ACKs the device after the mobile ACK', async () => {
  const start = await request(`/api/devices/${deviceId}/sync/start`, {
    method: 'POST',
    body: { lastAckedSequence: 1000, batchSize: 50 },
  });
  assert.equal(start.response.status, 201);
  const sessionId = start.body.session.id;
  assert.equal(start.body.session.fromSequence, 1001);
  assert.equal(start.body.session.status, 'pending_device');

  const deviceRequest = await request(`/api/devices/${deviceId}/sync/request`);
  assert.equal(deviceRequest.body.sessionId, sessionId);
  assert.equal(deviceRequest.body.fromSequence, 1001);
  assert.equal(deviceRequest.body.ackThroughSequence, 1000);

  const records = [1001, 1002, 1003].map((sequence) => ({
    sequence,
    timestamp: `2026-12-16T10:00:0${sequence - 1000}Z`,
    measuredRmsVoltage: 0.43,
    correctedRmsVoltage: 0.42,
    current: 12 + sequence - 1001,
  }));

  const batch = await request(`/api/devices/${deviceId}/sync/batch`, {
    method: 'POST',
    body: { sessionId, records, latestSequence: 1003, isFinalBatch: true },
  });
  assert.equal(batch.response.status, 202);
  assert.equal(batch.body.awaitingMobileAck, true);

  const beforeAck = await request(`/api/devices/${deviceId}/sync/acknowledgement`);
  assert.equal(beforeAck.body.ackThroughSequence, 1000);
  assert.equal(beforeAck.body.complete, false);

  const mobileBatches = await request(`/api/devices/${deviceId}/sync/batches`);
  assert.equal(mobileBatches.body.batches.length, 1);
  assert.equal(mobileBatches.body.batches[0].records.length, 3);

  const ack = await request(`/api/devices/${deviceId}/sync/ack`, {
    method: 'POST',
    body: { sessionId, throughSequence: 1003 },
  });
  assert.equal(ack.response.status, 200);
  assert.equal(ack.body.completed, true);
  assert.equal(ack.body.ackThroughSequence, 1003);

  const afterAck = await request(`/api/devices/${deviceId}/sync/acknowledgement`);
  assert.equal(afterAck.body.ackThroughSequence, 1003);
  assert.equal(afterAck.body.complete, true);
});

test('rejects a sequence gap and an ACK for unseen data', async () => {
  const advance = await request(`/api/devices/${deviceId}/live`, {
    method: 'POST',
    body: {
      sequence: 1004,
      timestamp: '2026-12-16T10:00:09Z',
      measuredRmsVoltage: 0.43,
      correctedRmsVoltage: 0.42,
      current: 12.8,
    },
  });
  assert.equal(advance.response.status, 202);

  const start = await request(`/api/devices/${deviceId}/sync/start`, {
    method: 'POST',
    body: { lastAckedSequence: 1003, batchSize: 50 },
  });
  const sessionId = start.body.session.id;

  const gap = await request(`/api/devices/${deviceId}/sync/batch`, {
    method: 'POST',
    body: {
      sessionId,
      records: [
        {
          sequence: 1005,
          timestamp: '2026-12-16T10:00:10Z',
          measuredRmsVoltage: 0.43,
          correctedRmsVoltage: 0.42,
          current: 12,
        },
      ],
    },
  });
  assert.equal(gap.response.status, 409);
  assert.equal(gap.body.error.details.expectedSequence, 1004);

  const badAck = await request(`/api/devices/${deviceId}/sync/ack`, {
    method: 'POST',
    body: { sessionId, throughSequence: 9999 },
  });
  assert.equal(badAck.response.status, 400);
});

test('resumes an interrupted sync without losing the pending batch', async () => {
  const start = await request(`/api/devices/${deviceId}/sync/start`, {
    method: 'POST',
    body: { lastAckedSequence: 1003, batchSize: 2 },
  });
  const sessionId = start.body.session.id;

  const records = [1004, 1005].map((sequence) => ({
    sequence,
    timestamp: `2026-12-16T10:01:0${sequence - 1003}Z`,
    measuredRmsVoltage: 0.43,
    correctedRmsVoltage: 0.42,
    current: 13,
  }));
  const batch = await request(`/api/devices/${deviceId}/sync/batch`, {
    method: 'POST',
    body: { sessionId, records, latestSequence: 1006 },
  });
  assert.equal(batch.response.status, 202);

  // Simulate the app reconnecting and restarting the session from 1003.
  const resumed = await request(`/api/devices/${deviceId}/sync/start`, {
    method: 'POST',
    body: { lastAckedSequence: 1003, batchSize: 2 },
  });
  assert.equal(resumed.body.session.id, sessionId);
  assert.equal(resumed.body.resumed, true);

  const pending = await request(`/api/devices/${deviceId}/sync/batches`);
  assert.equal(pending.body.batches.length, 1);
  assert.equal(pending.body.batches[0].fromSequence, 1004);
  assert.equal(pending.body.batches[0].toSequence, 1005);

  // The destination remains behind; do not ACK the device yet.
  const deviceAck = await request(`/api/devices/${deviceId}/sync/acknowledgement`);
  assert.equal(deviceAck.body.ackThroughSequence, 1003);

  const partialAck = await request(`/api/devices/${deviceId}/sync/ack`, {
    method: 'POST',
    body: { sessionId, throughSequence: 1005 },
  });
  assert.equal(partialAck.body.completed, false);
  assert.equal(partialAck.body.ackThroughSequence, 1005);

  const finalBatchRecords = [
    {
      sequence: 1006,
      timestamp: '2026-12-16T10:01:06Z',
      measuredRmsVoltage: 0.43,
      correctedRmsVoltage: 0.42,
      current: 13.5,
    },
  ];
  const finalBatch = await request(`/api/devices/${deviceId}/sync/batch`, {
    method: 'POST',
    body: {
      sessionId,
      records: finalBatchRecords,
      latestSequence: 1006,
      isFinalBatch: true,
    },
  });
  assert.equal(finalBatch.response.status, 202);

  const complete = await request(`/api/devices/${deviceId}/sync/ack`, {
    method: 'POST',
    body: { sessionId, throughSequence: 1006 },
  });
  assert.equal(complete.body.completed, true);

  const finalDeviceAck = await request(`/api/devices/${deviceId}/sync/acknowledgement`);
  assert.equal(finalDeviceAck.body.ackThroughSequence, 1006);
});

test('duplicate device batches are idempotent after ACK', async () => {
  const advance = await request(`/api/devices/${deviceId}/live`, {
    method: 'POST',
    body: {
      sequence: 1007,
      timestamp: '2026-12-16T10:02:07Z',
      measuredRmsVoltage: 0.43,
      correctedRmsVoltage: 0.42,
      current: 14,
    },
  });
  assert.equal(advance.response.status, 202);

  const start = await request(`/api/devices/${deviceId}/sync/start`, {
    method: 'POST',
    body: { lastAckedSequence: 1006, batchSize: 10 },
  });
  const sessionId = start.body.session.id;

  const records = [1007, 1008].map((sequence) => ({
    sequence,
    timestamp: `2026-12-16T10:02:0${sequence - 1006}Z`,
    measuredRmsVoltage: 0.43,
    correctedRmsVoltage: 0.42,
    current: 14,
  }));

  const first = await request(`/api/devices/${deviceId}/sync/batch`, {
    method: 'POST',
    body: { sessionId, records, latestSequence: 1008, isFinalBatch: true },
  });
  assert.equal(first.response.status, 202);

  await request(`/api/devices/${deviceId}/sync/ack`, {
    method: 'POST',
    body: { sessionId, throughSequence: 1008 },
  });

  const duplicate = await request(`/api/devices/${deviceId}/sync/batch`, {
    method: 'POST',
    body: { sessionId, records, latestSequence: 1008, isFinalBatch: true },
  });
  assert.equal(duplicate.response.status, 200);
  assert.equal(duplicate.body.duplicate, true);
});

test('lists, renames, and returns device details without authentication', async () => {
  const renamed = await request(`/api/devices/${deviceId}`, {
    method: 'PATCH',
    body: { name: 'Compressor Bench', location: 'Plant 1' },
  });
  assert.equal(renamed.response.status, 200);
  assert.equal(renamed.body.device.name, 'Compressor Bench');

  const live = await request(`/api/devices/${deviceId}/live`);
  assert.equal(live.response.status, 200);
  assert.equal(live.body.device.name, 'Compressor Bench');
  assert.equal(live.body.live.latestSequence, 1007);

  const list = await request('/api/devices');
  assert.ok(list.body.devices.some((device) => device.name === 'Compressor Bench'));

  const missing = await request('/api/devices/cmp_missing_device');
  assert.equal(missing.response.status, 404);
});

test('relays both CT channels through historical sync, including a channel fault', async () => {
  const created = await request('/api/devices', {
    method: 'POST',
    body: { name: 'Dual Bench', location: 'Bench' },
  });
  assert.equal(created.response.status, 201);
  const dualId = created.body.device.id;

  const start = await request(`/api/devices/${dualId}/sync/start`, {
    method: 'POST',
    body: { lastAckedSequence: 0, batchSize: 50 },
  });
  assert.equal(start.response.status, 201);
  const sessionId = start.body.session.id;

  const records = [
    {
      sequence: 1,
      timestamp: '2026-12-16T11:00:00Z',
      measuredRmsVoltage: 0.431,
      correctedRmsVoltage: 0.42,
      current: 12.1,
      measuredRmsVoltage2: 0.397,
      correctedRmsVoltage2: 0.388,
      current2: 7.6,
    },
    {
      // CT1 unplugged: only channel 2 is present for this row.
      sequence: 2,
      timestamp: '2026-12-16T11:00:01Z',
      measuredRmsVoltage2: 0.399,
      correctedRmsVoltage2: 0.39,
      current2: 7.7,
    },
  ];

  const batch = await request(`/api/devices/${dualId}/sync/batch`, {
    method: 'POST',
    body: { sessionId, records, latestSequence: 2, isFinalBatch: true },
  });
  assert.equal(batch.response.status, 202);

  const delivered = await request(`/api/devices/${dualId}/sync/batches`);
  assert.equal(delivered.response.status, 200);
  const stored = delivered.body.batches[0].records;
  assert.equal(stored.length, 2);
  assert.equal(stored[0].current2, 7.6);
  assert.equal(stored[0].measuredRmsVoltage2, 0.397);
  assert.equal(stored[1].current, null);
  assert.equal(stored[1].current2, 7.7);
  assert.equal(stored[1].measuredRmsVoltage2, 0.399);

  const ack = await request(`/api/devices/${dualId}/sync/ack`, {
    method: 'POST',
    body: { sessionId, throughSequence: 2 },
  });
  assert.equal(ack.response.status, 200);
  assert.equal(ack.body.completed, true);
});

test('relays app Wi-Fi credentials only to the device and clears the secret after ACK', async () => {
  const created = await request('/api/devices', {
    method: 'POST',
    body: { name: 'Wi-Fi Bench', location: 'Bench' },
  });
  assert.equal(created.response.status, 201);
  const wifiId = created.body.device.id;

  const empty = await request(`/api/devices/${wifiId}/wifi`);
  assert.equal(empty.response.status, 200);
  assert.equal(empty.body.wifi, null);

  const badPassword = await request(`/api/devices/${wifiId}/wifi`, {
    method: 'POST',
    body: { ssid: 'Bench WiFi', password: 'short' },
  });
  assert.equal(badPassword.response.status, 400);
  assert.equal(badPassword.body.error.details.field, 'body.password');

  const missingDevice = await request('/api/devices/cmp_missing_wifi/wifi', {
    method: 'POST',
    body: { ssid: 'Bench WiFi', password: 'correct-horse-42' },
  });
  assert.equal(missingDevice.response.status, 404);

  const password = 'correct-horse-42';
  const queued = await request(`/api/devices/${wifiId}/wifi`, {
    method: 'POST',
    body: { ssid: '  Bench WiFi  ', password },
  });
  assert.equal(queued.response.status, 201);
  assert.equal(queued.body.wifi.ssid, 'Bench WiFi');
  assert.equal(queued.body.wifi.status, 'pending');
  assert.equal(Object.hasOwn(queued.body.wifi, 'password'), false);
  assert.equal(JSON.stringify(queued.body).includes(password), false);

  const registryText = fs.readFileSync(path.join(process.env.DATA_DIR, 'registry.json'), 'utf8');
  assert.equal(registryText.includes(password), false);
  assert.equal(registryText.includes('Bench WiFi'), false);

  const config = await request(`/api/devices/${wifiId}/wifi-config`);
  assert.equal(config.response.status, 200);
  assert.equal(config.body.request.requestId, queued.body.wifi.requestId);
  assert.equal(config.body.request.ssid, 'Bench WiFi');
  assert.equal(config.body.request.password, password);

  // A lost response or reboot can fetch the same request again until ACK.
  const refetched = await request(`/api/devices/${wifiId}/wifi-config`);
  assert.equal(refetched.body.request.requestId, queued.body.wifi.requestId);
  assert.equal(refetched.body.request.password, password);

  const delivered = await request(`/api/devices/${wifiId}/wifi`);
  assert.equal(delivered.body.wifi.status, 'delivered');
  assert.equal(JSON.stringify(delivered.body).includes(password), false);

  const badAck = await request(`/api/devices/${wifiId}/wifi-ack`, {
    method: 'POST',
    body: { requestId: queued.body.wifi.requestId, status: 'maybe' },
  });
  assert.equal(badAck.response.status, 400);

  const staleAck = await request(`/api/devices/${wifiId}/wifi-ack`, {
    method: 'POST',
    body: { requestId: 'wifi_not_current', status: 'applied' },
  });
  assert.equal(staleAck.response.status, 409);

  const applied = await request(`/api/devices/${wifiId}/wifi-ack`, {
    method: 'POST',
    body: { requestId: queued.body.wifi.requestId, status: 'applied' },
  });
  assert.equal(applied.response.status, 200);
  assert.equal(applied.body.wifi.status, 'applied');
  assert.equal(applied.body.duplicate, false);
  assert.equal(JSON.stringify(applied.body).includes(password), false);

  const duplicate = await request(`/api/devices/${wifiId}/wifi-ack`, {
    method: 'POST',
    body: { requestId: queued.body.wifi.requestId, status: 'applied' },
  });
  assert.equal(duplicate.response.status, 200);
  assert.equal(duplicate.body.duplicate, true);

  const consumed = await request(`/api/devices/${wifiId}/wifi-config`);
  assert.equal(consumed.body.request, null);

  const status = await request(`/api/devices/${wifiId}/wifi`);
  assert.equal(status.body.wifi.status, 'applied');
  assert.equal(JSON.stringify(status.body).includes(password), false);
});

test('reports a failed Wi-Fi attempt, replaces stale requests, and blocks disabled devices', async () => {
  const created = await request('/api/devices', {
    method: 'POST',
    body: { name: 'Wi-Fi Fault Test' },
  });
  const wifiId = created.body.device.id;

  // Open network (empty password) is allowed.
  const first = await request(`/api/devices/${wifiId}/wifi`, {
    method: 'POST',
    body: { ssid: 'Guest Network', password: '' },
  });
  assert.equal(first.response.status, 201);

  // Queueing again replaces the old request; the old ID can no longer ACK.
  const second = await request(`/api/devices/${wifiId}/wifi`, {
    method: 'POST',
    body: { ssid: 'Workshop WiFi', password: 'another-secret-9' },
  });
  assert.equal(second.response.status, 201);
  assert.notEqual(second.body.wifi.requestId, first.body.wifi.requestId);

  const config = await request(`/api/devices/${wifiId}/wifi-config`);
  assert.equal(config.body.request.requestId, second.body.wifi.requestId);
  assert.equal(config.body.request.ssid, 'Workshop WiFi');

  const oldAck = await request(`/api/devices/${wifiId}/wifi-ack`, {
    method: 'POST',
    body: { requestId: first.body.wifi.requestId, status: 'failed', message: 'old' },
  });
  assert.equal(oldAck.response.status, 409);

  const failed = await request(`/api/devices/${wifiId}/wifi-ack`, {
    method: 'POST',
    body: {
      requestId: second.body.wifi.requestId,
      status: 'failed',
      message: 'Could not join Workshop WiFi with another-secret-9.',
    },
  });
  assert.equal(failed.response.status, 200);
  assert.equal(failed.body.wifi.status, 'failed');
  assert.equal(
    failed.body.wifi.message,
    'Could not join Workshop WiFi with [redacted].',
  );
  assert.equal(JSON.stringify(failed.body).includes('another-secret-9'), false);

  const noConfig = await request(`/api/devices/${wifiId}/wifi-config`);
  assert.equal(noConfig.body.request, null);

  const conflictingAck = await request(`/api/devices/${wifiId}/wifi-ack`, {
    method: 'POST',
    body: { requestId: second.body.wifi.requestId, status: 'applied' },
  });
  assert.equal(conflictingAck.response.status, 409);

  const disable = await request(`/api/devices/${wifiId}`, {
    method: 'PATCH',
    body: { disabled: true },
  });
  assert.equal(disable.response.status, 200);

  const disabledQueue = await request(`/api/devices/${wifiId}/wifi`, {
    method: 'POST',
    body: { ssid: 'Workshop WiFi', password: 'another-secret-9' },
  });
  assert.equal(disabledQueue.response.status, 403);

  const disabledConfig = await request(`/api/devices/${wifiId}/wifi-config`);
  assert.equal(disabledConfig.response.status, 403);
});

test('relays a credential-free setup-mode request for reconfiguration', async () => {
  const created = await request('/api/devices', {
    method: 'POST',
    body: { name: 'Setup Mode Bench' },
  });
  const setupId = created.body.device.id;

  const invalidAction = await request(`/api/devices/${setupId}/wifi`, {
    method: 'POST',
    body: { action: 'restart' },
  });
  assert.equal(invalidAction.response.status, 400);

  const queued = await request(`/api/devices/${setupId}/wifi`, {
    method: 'POST',
    body: { action: 'setup', ssid: 'ignored', password: 'ignored-secret' },
  });
  assert.equal(queued.response.status, 201);
  assert.equal(queued.body.wifi.action, 'setup');
  assert.equal(queued.body.wifi.status, 'pending');
  assert.equal(queued.body.wifi.ssid, null);
  assert.equal(JSON.stringify(queued.body).includes('ignored-secret'), false);

  const config = await request(`/api/devices/${setupId}/wifi-config`);
  assert.equal(config.response.status, 200);
  assert.deepEqual(config.body.request, {
    requestId: queued.body.wifi.requestId,
    action: 'setup',
  });

  const delivered = await request(`/api/devices/${setupId}/wifi`);
  assert.equal(delivered.body.wifi.status, 'delivered');

  // Delivery is idempotent until the device acknowledges opening the hotspot.
  const refetched = await request(`/api/devices/${setupId}/wifi-config`);
  assert.deepEqual(refetched.body.request, config.body.request);

  const applied = await request(`/api/devices/${setupId}/wifi-ack`, {
    method: 'POST',
    body: { requestId: queued.body.wifi.requestId, status: 'applied' },
  });
  assert.equal(applied.response.status, 200);
  assert.equal(applied.body.wifi.status, 'applied');
  assert.equal(applied.body.wifi.action, 'setup');

  const consumed = await request(`/api/devices/${setupId}/wifi-config`);
  assert.equal(consumed.body.request, null);
});

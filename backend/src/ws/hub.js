import { WebSocket, WebSocketServer } from 'ws';

import { config } from '../config.js';
import { randomId } from '../lib/ids.js';
import { findDeviceById } from '../store/registry.js';
import { deviceView } from '../store/runtime.js';
import { syncStatusForDevice } from '../store/sync.js';

let wss = null;
let heartbeatTimer = null;
const clients = new Set();

function nowIso() {
  return new Date().toISOString();
}

function send(client, message) {
  if (client.ws.readyState !== WebSocket.OPEN) return;
  try {
    client.ws.send(JSON.stringify(message));
  } catch (error) {
    console.error('[ws] Failed to send message:', error.message);
  }
}

function subscriptionSnapshot(client, device) {
  send(client, {
    type: 'snapshot',
    device: deviceView(device),
    sync: syncStatusForDevice(device),
    serverTime: nowIso(),
  });
}

function handleSubscribe(client, message) {
  const requested = Array.isArray(message.deviceIds)
    ? message.deviceIds
    : message.deviceId
      ? [message.deviceId]
      : [];

  if (requested.length > config.ws.maxSubscriptions) {
    return send(client, {
      type: 'error',
      code: 'too_many_subscriptions',
      message: `A client may subscribe to at most ${config.ws.maxSubscriptions} devices.`,
    });
  }

  const added = [];
  const rejected = [];

  for (const deviceId of requested) {
    if (typeof deviceId !== 'string') {
      rejected.push({ deviceId, reason: 'invalid_id' });
      continue;
    }
    const device = findDeviceById(deviceId);
    if (!device) {
      rejected.push({ deviceId, reason: 'not_found' });
      continue;
    }
    if (!client.deviceIds.has(deviceId)) {
      client.deviceIds.add(deviceId);
      added.push(device);
    } else {
      added.push(device);
    }
  }

  send(client, {
    type: 'subscribed',
    deviceIds: [...client.deviceIds],
    added: added.map((device) => device.id),
    rejected,
    serverTime: nowIso(),
  });

  for (const device of added) {
    subscriptionSnapshot(client, device);
  }

  return undefined;
}

function handleMessage(client, raw) {
  let message;
  try {
    message = JSON.parse(raw.toString('utf8'));
  } catch {
    return send(client, { type: 'error', code: 'invalid_json', message: 'Messages must be JSON.' });
  }

  if (!message || typeof message.type !== 'string') {
    return send(client, { type: 'error', code: 'invalid_message', message: 'A message type is required.' });
  }

  switch (message.type) {
    case 'subscribe':
      return handleSubscribe(client, message);
    case 'unsubscribe': {
      const ids = Array.isArray(message.deviceIds) ? message.deviceIds : [message.deviceId];
      for (const id of ids) client.deviceIds.delete(id);
      return send(client, { type: 'subscribed', deviceIds: [...client.deviceIds] });
    }
    case 'ping':
      return send(client, { type: 'pong', serverTime: nowIso() });
    default:
      return send(client, {
        type: 'error',
        code: 'unknown_type',
        message: `Unsupported message type: ${message.type}`,
      });
  }
}

export function attachWebSocketServer(server) {
  if (wss) return wss;

  wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  const handleUpgrade = (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      socket.destroy();
      return;
    }

    if (url.pathname !== config.ws.path) {
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  };

  server.on('upgrade', handleUpgrade);

  wss.on('connection', (ws) => {
    const client = {
      id: randomId('wsc', 6),
      ws,
      deviceIds: new Set(),
      alive: true,
      connectedAt: nowIso(),
    };
    clients.add(client);
    ws.isAlive = true;

    ws.on('pong', () => {
      client.alive = true;
      ws.isAlive = true;
    });

    ws.on('message', (data) => handleMessage(client, data));

    ws.on('close', () => {
      clients.delete(client);
    });

    ws.on('error', (error) => {
      console.error('[ws] Client socket error:', error.message);
      clients.delete(client);
    });

    send(client, {
      type: 'hello',
      clientId: client.id,
      serverTime: nowIso(),
      heartbeatMs: config.ws.heartbeatMs,
      maxSubscriptions: config.ws.maxSubscriptions,
      subscribeWith: '{ "type": "subscribe", "deviceIds": ["cmp_..."] }',
    });
  });

  heartbeatTimer = setInterval(() => {
    for (const client of clients) {
      if (!client.alive) {
        client.ws.terminate();
        clients.delete(client);
        continue;
      }
      client.alive = false;
      try {
        client.ws.ping();
      } catch {
        client.ws.terminate();
        clients.delete(client);
      }
    }
  }, config.ws.heartbeatMs);
  heartbeatTimer.unref?.();

  return wss;
}

function forEachSubscriber(device, callback) {
  for (const client of clients) {
    if (!client.deviceIds.has(device.id)) continue;
    if (client.ws.readyState !== WebSocket.OPEN) continue;
    callback(client);
  }
}

/** Sent to every connected client so a newly seen device appears immediately. */
export function broadcastDeviceAnnouncement(view) {
  if (!wss) return;
  for (const client of clients) {
    send(client, { type: 'device_status', device: view, serverTime: nowIso() });
  }
}

export function broadcastReading(device, { reading, live, connectivity, health }) {
  if (!wss) return;
  const { history: _history, ...liveMeta } = live ?? {};
  forEachSubscriber(device, (client) => {
    send(client, {
      type: 'reading',
      deviceId: device.id,
      reading,
      live: liveMeta,
      connectivity,
      health,
      serverTime: nowIso(),
    });
  });
}

export function broadcastDeviceStatus(view) {
  if (!wss) return;
  for (const client of clients) {
    if (!client.deviceIds.has(view.id)) continue;
    send(client, { type: 'device_status', device: view, serverTime: nowIso() });
  }
}

export function broadcastSyncBatch(device, session, batch) {
  if (!wss) return;
  forEachSubscriber(device, (client) => {
    send(client, {
      type: 'sync_batch',
      deviceId: device.id,
      sessionId: session.id,
      batch,
      session: {
        id: session.id,
        status: session.status,
        fromSequence: session.fromSequence,
        lastAckedSequence: session.lastAckedSequence,
        deviceLastSequence: session.deviceLastSequence,
      },
      serverTime: nowIso(),
    });
  });
}

export function broadcastSyncStatus(device, syncStatus) {
  if (!wss) return;
  forEachSubscriber(device, (client) => {
    send(client, {
      type: 'sync_status',
      deviceId: device.id,
      sync: syncStatus,
      serverTime: nowIso(),
    });
  });
}

export function broadcastSyncAck(device, { sessionId, ackThroughSequence, completed, syncStatus }) {
  if (!wss) return;
  forEachSubscriber(device, (client) => {
    send(client, {
      type: 'sync_ack',
      deviceId: device.id,
      sessionId,
      ackThroughSequence,
      completed,
      sync: syncStatus,
      serverTime: nowIso(),
    });
  });
}

export function connectionCount() {
  return clients.size;
}

export function closeWebSocketServer() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  for (const client of clients) {
    try {
      client.ws.close(1001, 'Server shutting down');
    } catch {
      // Ignore sockets that are already closing.
    }
  }
  clients.clear();
  if (wss) {
    wss.close();
    wss = null;
  }
}

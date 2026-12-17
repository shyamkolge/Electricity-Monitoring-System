import { config } from '../config.js';
import { badRequest, conflict, notFound, tooManyRequests } from '../lib/errors.js';
import { randomId } from '../lib/ids.js';
import { getLiveState } from './runtime.js';

/**
 * Sync sessions deliberately live in memory only. Historical readings are
 * never written to a backend database: the ESP32 SD card is the source and the
 * mobile SQLite database is the destination. If this process restarts while a
 * sync is in progress, the device keeps its records and the app restarts the
 * session from its last acknowledged sequence.
 */
const sessions = new Map();
const activeSessionByDevice = new Map();
const MAX_COMPLETED_SESSIONS = 100;
const MAX_RECORDS_PER_RESPONSE = 800;

function nowIso() {
  return new Date().toISOString();
}

function sessionStats(session) {
  let pendingRecords = 0;
  let pendingBatches = 0;

  for (const batch of session.batches.values()) {
    if (!batch.acknowledgedAt) {
      pendingRecords += batch.records.length;
      pendingBatches += 1;
    }
  }

  return { pendingRecords, pendingBatches };
}

export function sessionView(session) {
  if (!session) return null;
  const stats = sessionStats(session);
  return {
    id: session.id,
    deviceId: session.deviceId,
    status: session.status,
    fromSequence: session.fromSequence,
    nextExpectedSequence: session.nextExpectedSequence,
    lastAckedSequence: session.lastAckedSequence,
    maxReceivedSequence: session.maxReceivedSequence,
    deviceLastSequence: session.deviceLastSequence,
    pendingBatches: stats.pendingBatches,
    pendingRecords: stats.pendingRecords,
    failedAttempts: session.failures,
    lastError: session.lastError,
    batchSize: session.batchSize,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    lastAckAt: session.lastAckAt,
    completedAt: session.completedAt,
  };
}

function createSession(device, { lastAckedSequence, batchSize }) {
  const live = getLiveState(device);
  const id = randomId('sync', 10);
  const now = nowIso();
  const fromSequence = lastAckedSequence + 1;

  const session = {
    id,
    deviceId: device.id,
    status: 'pending_device',
    fromSequence,
    nextExpectedSequence: fromSequence,
    lastAckedSequence,
    maxReceivedSequence: lastAckedSequence,
    deviceLastSequence: live.latestSequence ?? null,
    batches: new Map(),
    batchSize,
    failures: 0,
    lastError: null,
    createdAt: now,
    updatedAt: now,
    lastAckAt: null,
    completedAt: null,
  };

  sessions.set(id, session);
  activeSessionByDevice.set(device.id, session);
  pruneOldSessions();
  return session;
}

function pruneOldSessions() {
  if (sessions.size <= MAX_COMPLETED_SESSIONS) return;
  const finished = [...sessions.values()]
    .filter((session) => ['complete', 'failed', 'cancelled'].includes(session.status))
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));

  for (const session of finished) {
    if (sessions.size <= MAX_COMPLETED_SESSIONS) break;
    sessions.delete(session.id);
  }
}

function recomputeStatus(session) {
  const stats = sessionStats(session);
  const acknowledgedAll =
    session.deviceLastSequence !== null &&
    session.lastAckedSequence >= session.deviceLastSequence &&
    stats.pendingBatches === 0;

  if (acknowledgedAll) {
    session.status = 'complete';
    session.completedAt = session.completedAt ?? nowIso();
    for (const batch of session.batches.values()) {
      if (batch.acknowledgedAt) session.batches.delete(batch.id);
    }
  } else if (stats.pendingBatches > 0) {
    session.status = 'awaiting_ack';
    session.completedAt = null;
  } else {
    session.status = 'pending_device';
    session.completedAt = null;
  }
  session.updatedAt = nowIso();
}

function requireSession(device, sessionId) {
  const session = sessions.get(sessionId);
  if (!session || session.deviceId !== device.id) {
    throw notFound('Synchronization session not found for this device.');
  }
  return session;
}

export function startOrResumeSession(device, { lastAckedSequence, batchSize }) {
  if (!Number.isInteger(lastAckedSequence) || lastAckedSequence < 0) {
    throw badRequest('lastAckedSequence must be a non-negative integer.');
  }

  const requestedBatchSize = batchSize ?? config.sync.defaultBatchSize;
  if (!Number.isInteger(requestedBatchSize) || requestedBatchSize < 1 || requestedBatchSize > config.sync.maxBatchSize) {
    throw badRequest(`batchSize must be between 1 and ${config.sync.maxBatchSize}.`);
  }

  const live = getLiveState(device);
  const latestAvailable = live.latestSequence ?? 0;
  const existing = activeSessionByDevice.get(device.id);

  if (existing) {
    if (!['complete', 'failed', 'cancelled'].includes(existing.status)) {
      if (lastAckedSequence < existing.lastAckedSequence) {
        // The destination is behind the coordinator (for example the app was
        // reinstalled). Never assume data still exists on the phone; start a
        // fresh session from the destination's sequence.
        existing.status = 'cancelled';
        existing.updatedAt = nowIso();
        existing.lastError = 'Restarted because the destination reported an earlier sequence.';
      } else {
        if (lastAckedSequence > existing.lastAckedSequence) {
          existing.lastAckedSequence = lastAckedSequence;
          existing.nextExpectedSequence = Math.max(
            existing.nextExpectedSequence,
            lastAckedSequence + 1,
          );
          existing.maxReceivedSequence = Math.max(
            existing.maxReceivedSequence,
            lastAckedSequence,
          );
          for (const batch of existing.batches.values()) {
            if (batch.toSequence <= lastAckedSequence) {
              batch.acknowledgedAt = batch.acknowledgedAt ?? nowIso();
            }
          }
        }
        existing.batchSize = requestedBatchSize;
        if (existing.deviceLastSequence === null && latestAvailable > 0) {
          existing.deviceLastSequence = latestAvailable;
        }
        recomputeStatus(existing);
        return { session: existing, resumed: true };
      }
    } else if (existing.status === 'complete') {
      const target = Math.max(latestAvailable, existing.deviceLastSequence ?? 0);
      if (lastAckedSequence >= target) {
        return { session: existing, resumed: true };
      }
    }
  }

  const session = createSession(device, { lastAckedSequence, batchSize: requestedBatchSize });
  return { session, resumed: false };
}

export function requestForDevice(device) {
  const session = activeSessionByDevice.get(device.id);
  if (!session) {
    return {
      sessionId: null,
      fromSequence: null,
      batchSize: config.sync.defaultBatchSize,
      ackThroughSequence: 0,
      complete: true,
      status: 'idle',
    };
  }

  return {
    sessionId: session.id,
    fromSequence: session.status === 'complete' ? null : Math.max(session.nextExpectedSequence, session.lastAckedSequence + 1),
    batchSize: session.batchSize,
    ackThroughSequence: session.lastAckedSequence,
    complete: session.status === 'complete',
    status: session.status,
    latestSequence: session.deviceLastSequence,
  };
}

export function acceptBatch(device, { sessionId, records, latestSequence, isFinalBatch }) {
  const session = requireSession(device, sessionId);

  const incoming = records.filter((record) => record.sequence > session.lastAckedSequence);
  if (incoming.length === 0) {
    return {
      duplicate: true,
      session,
      batch: null,
      ackThroughSequence: session.lastAckedSequence,
    };
  }

  if (['complete', 'cancelled'].includes(session.status)) {
    throw conflict('This synchronization session is already closed.', {
      status: session.status,
      sessionId: session.id,
    });
  }

  if (incoming[0].sequence > session.nextExpectedSequence) {
    throw conflict('Sequence gap: device must resend from the expected sequence.', {
      expectedSequence: session.nextExpectedSequence,
      receivedSequence: incoming[0].sequence,
    });
  }

  const newRecords = incoming.filter((record) => record.sequence >= session.nextExpectedSequence);
  if (newRecords.length === 0) {
    return {
      duplicate: true,
      session,
      batch: null,
      ackThroughSequence: session.lastAckedSequence,
    };
  }

  const stats = sessionStats(session);
  if (
    stats.pendingRecords + newRecords.length > config.sync.maxPendingRecords ||
    stats.pendingBatches + 1 > config.sync.maxPendingBatches
  ) {
    throw tooManyRequests(
      'Too many unacknowledged historical records are waiting for the mobile application.',
      {
        pendingRecords: stats.pendingRecords,
        pendingBatches: stats.pendingBatches,
        maxPendingRecords: config.sync.maxPendingRecords,
      },
    );
  }

  const batch = {
    id: randomId('batch', 10),
    fromSequence: newRecords[0].sequence,
    toSequence: newRecords.at(-1).sequence,
    records: newRecords.map((record) => ({
      sequence: record.sequence,
      timestamp: record.timestamp,
      measuredRmsVoltage: record.measuredRmsVoltage,
      correctedRmsVoltage: record.correctedRmsVoltage,
      current: record.current,
      measuredRmsVoltage2: record.measuredRmsVoltage2,
      correctedRmsVoltage2: record.correctedRmsVoltage2,
      current2: record.current2,
    })),
    isFinalBatch: Boolean(isFinalBatch),
    receivedAt: nowIso(),
    acknowledgedAt: null,
    deliveredAt: null,
    failures: 0,
    lastError: null,
  };

  session.batches.set(batch.id, batch);
  session.maxReceivedSequence = batch.toSequence;
  session.nextExpectedSequence = batch.toSequence + 1;
  if (latestSequence !== null) {
    session.deviceLastSequence = Math.max(
      session.deviceLastSequence ?? 0,
      latestSequence,
      batch.toSequence,
    );
  } else if (isFinalBatch) {
    session.deviceLastSequence = Math.max(session.deviceLastSequence ?? 0, batch.toSequence);
  }
  session.updatedAt = nowIso();
  recomputeStatus(session);

  return {
    duplicate: false,
    session,
    batch,
    ackThroughSequence: session.lastAckedSequence,
  };
}

export function pendingBatches(device, { sessionId, maxRecords = MAX_RECORDS_PER_RESPONSE } = {}) {
  let session = sessionId
    ? requireSession(device, sessionId)
    : activeSessionByDevice.get(device.id) ?? null;

  if (!session) {
    return { session: null, batches: [], hasMore: false };
  }

  const unacknowledged = [...session.batches.values()]
    .filter((batch) => !batch.acknowledgedAt)
    .sort((a, b) => a.fromSequence - b.fromSequence);

  const selected = [];
  let recordCount = 0;

  for (const batch of unacknowledged) {
    if (selected.length > 0 && recordCount + batch.records.length > maxRecords) break;
    selected.push(batch);
    recordCount += batch.records.length;
    batch.deliveredAt = nowIso();
  }

  return {
    session,
    batches: selected,
    hasMore: selected.length < unacknowledged.length,
  };
}

export function acknowledge(device, { sessionId, throughSequence }) {
  const session = requireSession(device, sessionId);
  if (['cancelled'].includes(session.status)) {
    throw conflict('This synchronization session was cancelled.', { status: session.status });
  }
  if (throughSequence > session.maxReceivedSequence) {
    throw badRequest('Cannot acknowledge a sequence the backend has not received.', {
      maxReceivedSequence: session.maxReceivedSequence,
    });
  }
  if (throughSequence <= session.lastAckedSequence) {
    return {
      session,
      newlyAcknowledged: 0,
      ackThroughSequence: session.lastAckedSequence,
      completed: session.status === 'complete',
    };
  }

  const previous = session.lastAckedSequence;
  session.lastAckedSequence = throughSequence;
  session.lastAckAt = nowIso();

  for (const batch of session.batches.values()) {
    if (batch.toSequence <= throughSequence) {
      batch.acknowledgedAt = batch.acknowledgedAt ?? nowIso();
    }
  }

  recomputeStatus(session);
  if (session.status === 'complete') {
    session.lastError = null;
  }

  return {
    session,
    newlyAcknowledged: throughSequence - previous,
    ackThroughSequence: throughSequence,
    completed: session.status === 'complete',
  };
}

export function recordFailure(device, { sessionId, batchId = null, reason }) {
  const session = requireSession(device, sessionId);
  session.failures += 1;
  session.lastError = String(reason).slice(0, 500);
  if (batchId && session.batches.has(batchId)) {
    const batch = session.batches.get(batchId);
    batch.failures += 1;
    batch.lastError = session.lastError;
  }
  session.updatedAt = nowIso();
  return session;
}

export function syncStatusForDevice(device, sessionId = null) {
  const session = sessionId
    ? sessions.get(sessionId)
    : activeSessionByDevice.get(device.id) ?? null;

  if (sessionId && (!session || session.deviceId !== device.id)) {
    throw notFound('Synchronization session not found for this device.');
  }

  const live = getLiveState(device);
  const stats = session ? sessionStats(session) : { pendingRecords: 0, pendingBatches: 0 };
  const lastAckedSequence = session?.lastAckedSequence ?? 0;
  const latestAvailableSequence = Math.max(
    live.latestSequence ?? 0,
    session?.deviceLastSequence ?? 0,
    session?.maxReceivedSequence ?? 0,
  );

  return {
    session: sessionView(session),
    activeSessionId: activeSessionByDevice.get(device.id)?.id ?? null,
    lastAckedSequence,
    latestAvailableSequence,
    backlog: Math.max(0, latestAvailableSequence - lastAckedSequence),
    pendingRecords: stats.pendingRecords,
    pendingBatches: stats.pendingBatches,
    failedAttempts: session?.failures ?? 0,
    lastError: session?.lastError ?? null,
    lastSyncTimestamp: session?.lastAckAt ?? session?.completedAt ?? null,
    deviceReportedPendingRecords: live.storage?.pendingRecords ?? null,
    deviceStorage: live.storage,
    serverTime: nowIso(),
  };
}

export function activeSessionForDevice(deviceId) {
  return activeSessionByDevice.get(deviceId) ?? null;
}

export function resetSyncForTests() {
  sessions.clear();
  activeSessionByDevice.clear();
}

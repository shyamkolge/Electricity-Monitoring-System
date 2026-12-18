import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  getLocalReadingTotals,
  getSyncMetadata,
  type LocalReadingTotals,
  type SyncMetadata,
} from '@/db/sync-metadata';
import { useApp } from '@/providers/app-provider';
import { SyncEngine, SyncAlreadyRunningError } from '@/services/sync-engine';
import { loadAutoSync, saveAutoSync } from '@/services/storage';
import type { ServerSyncStatus, SyncProgress, SyncStatusResponse } from '@/types/api';

const IDLE_PROGRESS: SyncProgress = {
  phase: 'idle',
  message: 'Ready to synchronize.',
  percent: null,
  recordsThisRun: 0,
  batchesThisRun: 0,
};

export function useDeviceSync(deviceId: string | null) {
  const db = useSQLiteContext();
  const { api, syncRefreshToken } = useApp();

  const [metadata, setMetadata] = useState<SyncMetadata | null>(null);
  const [totals, setTotals] = useState<LocalReadingTotals | null>(null);
  const [serverStatus, setServerStatus] = useState<ServerSyncStatus | null>(null);
  const [deviceStatus, setDeviceStatus] = useState<SyncStatusResponse['device'] | null>(null);
  const [progress, setProgress] = useState<SyncProgress>(IDLE_PROGRESS);
  const [running, setRunning] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [autoSync, setAutoSync] = useState(true);

  const engine = useMemo(
    () => (deviceId ? new SyncEngine({ api, db }) : null),
    [api, db, deviceId],
  );

  const runningRef = useRef(false);
  const autoAttemptRef = useRef<string | null>(null);

  const refreshLocal = useCallback(async () => {
    if (!deviceId) return;
    await Promise.resolve();
    const [nextMetadata, nextTotals] = await Promise.all([
      getSyncMetadata(db, deviceId),
      getLocalReadingTotals(db, deviceId),
    ]);
    setMetadata(nextMetadata);
    setTotals(nextTotals);
  }, [db, deviceId]);

  const refreshServer = useCallback(async () => {
    if (!deviceId) return;
    await Promise.resolve();
    try {
      const status = await api.getSyncStatus(deviceId);
      setServerStatus(status.sync);
      setDeviceStatus(status.device);
      setServerError(null);
    } catch (caught) {
      setServerError(
        caught instanceof Error ? caught.message : 'Could not read the sync status from the backend.',
      );
    }
  }, [api, deviceId]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      await Promise.all([refreshLocal(), refreshServer()]);
    } finally {
      setLoading(false);
    }
  }, [refreshLocal, refreshServer]);

  useEffect(() => {
    let active = true;

    void (async () => {
      await Promise.resolve();
      if (!active) return;

      setMetadata(null);
      setTotals(null);
      setServerStatus(null);
      setDeviceStatus(null);
      setError(null);
      setServerError(null);
      setProgress(IDLE_PROGRESS);
      autoAttemptRef.current = null;
      await refresh();
    })();

    return () => {
      active = false;
    };
  }, [deviceId, refresh]);

  useEffect(() => {
    let active = true;
    loadAutoSync().then((value) => {
      if (active) setAutoSync(value);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!deviceId) return;
    const timer = setInterval(() => {
      if (!runningRef.current) void refreshServer();
    }, 12_000);
    return () => clearInterval(timer);
  }, [deviceId, refreshServer]);

  useEffect(() => {
    if (syncRefreshToken === 0 || !deviceId) return;
    // WebSocket notifications are an external system; refresh local/server state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshLocal();
    void refreshServer();
  }, [syncRefreshToken, deviceId, refreshLocal, refreshServer]);

  const syncNow = useCallback(async () => {
    if (!deviceId || !engine || runningRef.current) return;

    runningRef.current = true;
    setRunning(true);
    setError(null);

    try {
      await engine.run(deviceId, setProgress);
      await Promise.all([refreshLocal(), refreshServer()]);
    } catch (caught) {
      if (caught instanceof SyncAlreadyRunningError) return;
      const message = caught instanceof Error ? caught.message : 'Synchronization failed.';
      setError(message);
      await refreshLocal();
      await refreshServer();
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  }, [deviceId, engine, refreshLocal, refreshServer]);

  // Resume automatically only when the previous run was interrupted mid-flight.
  // A timed-out/waiting session stays manual so it does not retry in a loop.
  useEffect(() => {
    if (!autoSync || !deviceId || !metadata || running) return;
    if (metadata.syncStatus !== 'syncing') return;
    const key = `${deviceId}:${metadata.updatedAt ?? ''}`;
    if (autoAttemptRef.current === key) return;
    autoAttemptRef.current = key;
    void syncNow();
  }, [autoSync, deviceId, metadata, running, syncNow]);

  const updateAutoSync = useCallback((value: boolean) => {
    setAutoSync(value);
    void saveAutoSync(value);
  }, []);

  const lastAcknowledgement = metadata?.lastAcknowledgedSequence ?? 0;
  const latestAvailable = serverStatus?.latestAvailableSequence ?? 0;
  const backlog = Math.max(0, latestAvailable - lastAcknowledgement);
  const devicePending = serverStatus?.deviceReportedPendingRecords ?? null;

  return {
    metadata,
    totals,
    serverStatus,
    deviceStatus,
    progress,
    running,
    loading,
    error,
    serverError,
    autoSync,
    updateAutoSync,
    syncNow,
    refresh,
    backlog,
    devicePending,
    lastAcknowledgement,
  };
}

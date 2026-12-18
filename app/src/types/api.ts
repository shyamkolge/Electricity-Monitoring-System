export type DeviceConnectivity = {
  status: 'online' | 'stale' | 'offline' | 'never_seen' | 'disabled';
  lastSeenAt: string | null;
  lastReadingAt: string | null;
  ageSeconds: number | null;
  staleAfterSeconds: number;
  offlineAfterSeconds: number;
};

export type DeviceHealth = {
  status: 'ok' | 'warning' | 'critical';
  issues: { severity: 'warning' | 'critical'; message: string }[];
};

export type DeviceStorage = {
  sdReady?: boolean;
  pendingRecords?: number;
  totalRecords?: number;
  freeBytes?: number;
  logFileSize?: number;
  lastKnownSequence?: number;
};

export type LiveReading = {
  sequence: number | null;
  timestamp: string;
  measuredRmsVoltage: number | null;
  correctedRmsVoltage: number | null;
  current: number | null;
  measuredRmsVoltage2: number | null;
  correctedRmsVoltage2: number | null;
  current2: number | null;
  receivedAt: string;
};

export type LiveHistoryPoint = {
  timestamp: string;
  current: number | null;
  measuredRmsVoltage: number | null;
  correctedRmsVoltage: number | null;
  current2: number | null;
  measuredRmsVoltage2: number | null;
  correctedRmsVoltage2: number | null;
  receivedAt: string;
};

export type LiveSnapshot = {
  latest: LiveReading | null;
  history: LiveHistoryPoint[];
  latestSequence: number | null;
  storage: DeviceStorage | null;
  rtcValid: boolean | null;
  firmwareVersion: string | null;
  wifiSsid: string | null;
  receivedAt: string | null;
  ageMs: number | null;
  isStale: boolean;
  status: DeviceConnectivity['status'];
};

export type DeviceCapabilities = {
  current: boolean;
  measuredRmsVoltage: boolean;
  correctedRmsVoltage: boolean;
  current2: boolean;
  measuredRmsVoltage2: boolean;
  correctedRmsVoltage2: boolean;
  power: boolean;
  energy: boolean;
  powerFactor: boolean;
  note: string;
};

export type DeviceView = {
  id: string;
  name: string;
  location: string | null;
  externalId: string | null;
  createdAt: string;
  updatedAt: string;
  disabled: boolean;
  connectivity: DeviceConnectivity;
  health: DeviceHealth;
  live: LiveSnapshot;
  latestSequence: number | null;
  storage: DeviceStorage | null;
  firmwareVersion: string | null;
  wifiSsid: string | null;
  capabilities: DeviceCapabilities;
  supportedMeasurements: string[];
  serverTime: string;
};

export type SyncSessionStatus =
  | 'pending_device'
  | 'awaiting_ack'
  | 'complete'
  | 'failed'
  | 'cancelled';

export type SyncSession = {
  id: string;
  status: SyncSessionStatus;
  fromSequence: number;
  nextExpectedSequence: number;
  lastAckedSequence: number;
  maxReceivedSequence: number;
  deviceLastSequence: number | null;
  pendingBatches: number;
  pendingRecords: number;
  failedAttempts: number;
  lastError: string | null;
  batchSize: number;
  createdAt: string;
  updatedAt: string;
  lastAckAt: string | null;
  completedAt: string | null;
};

export type ServerSyncStatus = {
  session: SyncSession | null;
  activeSessionId: string | null;
  lastAckedSequence: number;
  latestAvailableSequence: number;
  backlog: number;
  pendingRecords: number;
  pendingBatches: number;
  failedAttempts: number;
  lastError: string | null;
  lastSyncTimestamp: string | null;
  deviceReportedPendingRecords: number | null;
  deviceStorage: DeviceStorage | null;
  serverTime: string;
};

export type SyncBatch = {
  batchId: string;
  fromSequence: number;
  toSequence: number;
  isFinalBatch: boolean;
  receivedAt: string;
  records: {
    sequence: number;
    timestamp: string;
    measuredRmsVoltage: number | null;
    correctedRmsVoltage: number | null;
    current: number | null;
    measuredRmsVoltage2: number | null;
    correctedRmsVoltage2: number | null;
    current2: number | null;
  }[];
};

export type SyncStartResponse = {
  session: SyncSession;
  resumed: boolean;
  requestedFromSequence: number | null;
  sync: ServerSyncStatus;
};

export type SyncBatchesResponse = {
  session: SyncSession | null;
  sessionId?: string;
  status?: SyncSessionStatus;
  ackThroughSequence?: number;
  batches: SyncBatch[];
  hasMore: boolean;
  message?: string;
};

export type SyncAckResponse = {
  acknowledged: boolean;
  sessionId: string;
  ackThroughSequence: number;
  newlyAcknowledged: number;
  completed: boolean;
  session: SyncSession;
  sync: ServerSyncStatus;
  note?: string;
};

export type SyncStatusResponse = {
  device: {
    id: string;
    name: string;
    connectivity: DeviceConnectivity;
    health: DeviceHealth;
    storage: DeviceStorage | null;
    latestSequence: number | null;
  };
  sync: ServerSyncStatus;
  serverTime: string;
};

export type WsConnectionState = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

export type HealthResponse = {
  status: 'ok';
  serverTime: string;
  uptimeSeconds: number;
  registry?: Record<string, unknown>;
};

export type WifiProvisionStatus = 'pending' | 'delivered' | 'applied' | 'failed';

/** App-facing provisioning status. The backend never returns the password. */
export type WifiProvisioningView = {
  deviceId: string;
  requestId: string;
  action: 'configure' | 'setup';
  ssid: string | null;
  status: WifiProvisionStatus;
  message: string | null;
  createdAt: string;
  updatedAt: string;
  deliveredAt: string | null;
  appliedAt: string | null;
};

export type WifiStatusResponse = {
  wifi: WifiProvisioningView | null;
  serverTime: string;
};

export type WifiQueueResponse = {
  wifi: WifiProvisioningView;
  serverTime: string;
  note?: string;
};

/** Status returned by the ESP32's own setup hotspot at http://192.168.4.1. */
export type LocalSetupStatus = {
  deviceId: string;
  firmwareVersion: string;
  configured: boolean;
  setupMode: boolean;
  setupApSsid: string;
  connecting: boolean;
  staConnected: boolean;
  /** True when the flashed board has a dual-band (2.4 + 5 GHz) radio. */
  supports5GHz?: boolean;
  /** Human-readable radio band mode reported by the firmware. */
  bandMode?: string;
  lastError: string | null;
  /** "applied" while the firmware briefly holds the hotspot after a successful local apply. */
  lastApplyStatus?: string | null;
};

export type LocalSetupResponse = {
  accepted: boolean;
  message?: string;
};

export type LocalWifiNetwork = {
  ssid: string;
  rssi: number;
  channel: number;
  secure: boolean;
};

export type LocalScanResponse = {
  networks: LocalWifiNetwork[];
};

export type SyncPhase =
  | 'idle'
  | 'starting'
  | 'waiting_for_device'
  | 'receiving'
  | 'inserting'
  | 'acknowledging'
  | 'complete'
  | 'waiting'
  | 'failed';

export type SyncProgress = {
  phase: SyncPhase;
  message: string;
  percent: number | null;
  recordsThisRun: number;
  batchesThisRun: number;
};

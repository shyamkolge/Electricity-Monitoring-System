import type {
  DeviceView,
  HealthResponse,
  LocalSetupResponse,
  LocalSetupStatus,
  LocalScanResponse,
  ServerSyncStatus,
  SyncAckResponse,
  SyncBatchesResponse,
  SyncStartResponse,
  SyncStatusResponse,
  WifiQueueResponse,
  WifiStatusResponse,
} from '@/types/api';

const REQUEST_TIMEOUT_MS = 20_000;

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, message: string, code = 'error', details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type RequestInitLike = {
  method?: 'GET' | 'POST' | 'PATCH';
  body?: unknown;
  signal?: AbortSignal;
};

export class ApiClient {
  private baseUrl: string;
  private timeoutMs: number;

  constructor(baseUrl: string, timeoutMs = REQUEST_TIMEOUT_MS) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
  }

  setBaseUrl(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  getBaseUrl() {
    return this.baseUrl;
  }

  private async request<T>(path: string, init: RequestInitLike = {}): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const externalAbort = init.signal;
    const abortFromExternal = () => controller.abort();
    externalAbort?.addEventListener('abort', abortFromExternal);

    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (init.body !== undefined) headers['Content-Type'] = 'application/json';

      const response = await fetch(`${this.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        headers,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: controller.signal,
      });

      const text = await response.text();
      let payload: unknown = null;
      if (text) {
        try {
          payload = JSON.parse(text);
        } catch {
          payload = null;
        }
      }

      if (!response.ok) {
        const errorPayload = payload as
          | { error?: { message?: string; code?: string; details?: unknown } }
          | null;
        throw new ApiError(
          response.status,
          errorPayload?.error?.message ?? `Request failed with status ${response.status}.`,
          errorPayload?.error?.code ?? 'request_failed',
          errorPayload?.error?.details,
        );
      }

      return payload as T;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (error instanceof Error && error.name === 'AbortError') {
        throw new ApiError(0, 'The request timed out. Check your network connection and try again.', 'timeout');
      }
      throw new ApiError(0, 'Could not reach the backend. Check your network connection.', 'network');
    } finally {
      clearTimeout(timeout);
      externalAbort?.removeEventListener('abort', abortFromExternal);
    }
  }

  async checkHealth() {
    return this.request<HealthResponse>('/health');
  }

  async listDevices() {
    return this.request<{ devices: DeviceView[]; count: number; serverTime: string }>('/api/devices');
  }

  async getDevice(deviceId: string) {
    return this.request<{ device: DeviceView }>(`/api/devices/${encodeURIComponent(deviceId)}`);
  }

  async getLive(deviceId: string) {
    return this.request<{
      device: Pick<DeviceView, 'id' | 'name' | 'location' | 'connectivity' | 'health' | 'capabilities'>;
      live: DeviceView['live'];
      storage: DeviceView['storage'];
      firmwareVersion: string | null;
      serverTime: string;
    }>(`/api/devices/${encodeURIComponent(deviceId)}/live`);
  }

  async startSync(deviceId: string, lastAckedSequence: number, batchSize = 100) {
    return this.request<SyncStartResponse>(
      `/api/devices/${encodeURIComponent(deviceId)}/sync/start`,
      { method: 'POST', body: { lastAckedSequence, batchSize } },
    );
  }

  async getSyncStatus(deviceId: string, sessionId?: string) {
    const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '';
    return this.request<SyncStatusResponse>(
      `/api/devices/${encodeURIComponent(deviceId)}/sync/status${query}`,
    );
  }

  async getSyncBatches(deviceId: string, options: { sessionId?: string; maxRecords?: number } = {}) {
    const params = new URLSearchParams();
    if (options.sessionId) params.set('sessionId', options.sessionId);
    if (options.maxRecords) params.set('maxRecords', String(options.maxRecords));
    const suffix = params.toString() ? `?${params.toString()}` : '';
    return this.request<SyncBatchesResponse>(
      `/api/devices/${encodeURIComponent(deviceId)}/sync/batches${suffix}`,
    );
  }

  async ackSync(deviceId: string, sessionId: string, throughSequence: number) {
    return this.request<SyncAckResponse>(
      `/api/devices/${encodeURIComponent(deviceId)}/sync/ack`,
      { method: 'POST', body: { sessionId, throughSequence } },
    );
  }

  async failSync(
    deviceId: string,
    input: { sessionId: string; batchId?: string; reason: string },
  ) {
    return this.request<{ recorded: boolean; sync: ServerSyncStatus }>(
      `/api/devices/${encodeURIComponent(deviceId)}/sync/fail`,
      { method: 'POST', body: input },
    );
  }

  async getWifiStatus(deviceId: string) {
    return this.request<WifiStatusResponse>(
      `/api/devices/${encodeURIComponent(deviceId)}/wifi`,
    );
  }

  /** Queues credentials on the backend; the ESP32 fetches them on its next poll. */
  async queueWifi(deviceId: string, credentials: { ssid: string; password: string }) {
    return this.request<WifiQueueResponse>(
      `/api/devices/${encodeURIComponent(deviceId)}/wifi`,
      { method: 'POST', body: credentials },
    );
  }

  /** Asks an online ESP32 to open its local setup hotspot for reconfiguration. */
  async requestWifiSetupMode(deviceId: string) {
    return this.request<WifiQueueResponse>(
      `/api/devices/${encodeURIComponent(deviceId)}/wifi`,
      { method: 'POST', body: { action: 'setup' } },
    );
  }

  // ---- Local ESP32 setup hotspot (base URL http://192.168.4.1) ----

  async getSetupStatus() {
    return this.request<LocalSetupStatus>('/api/status');
  }

  async scanSetupNetworks() {
    return this.request<LocalScanResponse>('/api/scan');
  }

  async sendSetupWifi(credentials: { ssid: string; password: string }) {
    return this.request<LocalSetupResponse>('/api/wifi', {
      method: 'POST',
      body: credentials,
    });
  }
}

import { buildWebSocketUrl, WS_RECONNECT_MAX_MS } from '@/constants/config';
import type { WsConnectionState } from '@/types/api';

export type LiveSocketMessage = {
  type: string;
  [key: string]: unknown;
};

type LiveSocketOptions = {
  apiUrl: string;
  onStateChange: (state: WsConnectionState) => void;
  onMessage: (message: LiveSocketMessage) => void;
  onError?: (message: string) => void;
};

/**
 * WebSocket client with automatic reconnection and device subscriptions.
 *
 * The backend is the only source of "live" readings. The app additionally
 * tracks when the last reading was received so it can never render an old
 * reading as live.
 */
export class LiveSocket {
  private readonly apiUrl: string;
  private readonly onStateChange: LiveSocketOptions['onStateChange'];
  private readonly onMessage: LiveSocketOptions['onMessage'];
  private readonly onError: LiveSocketOptions['onError'];

  private socket: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private attempts = 0;
  private stopped = false;
  private state: WsConnectionState = 'idle';
  private deviceIds: string[] = [];

  constructor(options: LiveSocketOptions) {
    this.apiUrl = options.apiUrl;
    this.onStateChange = options.onStateChange;
    this.onMessage = options.onMessage;
    this.onError = options.onError;
  }

  connect() {
    if (this.stopped || this.socket) return;
    this.setState(this.attempts > 0 ? 'reconnecting' : 'connecting');

    let socket: WebSocket;
    try {
      socket = new WebSocket(buildWebSocketUrl(this.apiUrl));
    } catch (error) {
      this.onError?.(error instanceof Error ? error.message : 'WebSocket creation failed.');
      this.scheduleReconnect();
      return;
    }

    this.socket = socket;

    socket.onopen = () => {
      if (this.stopped) {
        socket.close();
        return;
      }
      this.attempts = 0;
      this.setState('connected');
      this.sendSubscriptions();
      this.startPing();
    };

    socket.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      try {
        const message = JSON.parse(event.data) as LiveSocketMessage;
        if (message && typeof message.type === 'string') {
          this.onMessage(message);
        }
      } catch {
        // Ignore malformed frames. The connection stays alive.
      }
    };

    socket.onerror = () => {
      // `onclose` follows and owns reconnection. Avoid double scheduling.
    };

    socket.onclose = () => {
      this.stopPing();
      this.socket = null;
      if (this.stopped) {
        this.setState('disconnected');
        return;
      }
      this.scheduleReconnect();
    };
  }

  setDeviceIds(deviceIds: string[]) {
    this.deviceIds = [...new Set(deviceIds.filter(Boolean))];
    this.sendSubscriptions();
  }

  private sendSubscriptions() {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    if (this.deviceIds.length === 0) return;
    this.socket.send(JSON.stringify({ type: 'subscribe', deviceIds: this.deviceIds }));
  }

  private startPing() {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (this.socket?.readyState === WebSocket.OPEN) {
        this.socket.send(JSON.stringify({ type: 'ping' }));
      }
    }, 20_000);
  }

  private stopPing() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private scheduleReconnect() {
    if (this.stopped || this.reconnectTimer) return;
    this.setState('reconnecting');
    const delay = Math.min(1_000 * 2 ** this.attempts, WS_RECONNECT_MAX_MS);
    this.attempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay + Math.floor(Math.random() * 350));
  }

  private setState(next: WsConnectionState) {
    if (this.state === next) return;
    this.state = next;
    this.onStateChange(next);
  }

  close() {
    this.stopped = true;
    this.stopPing();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        socket.close();
      } catch {
        // Already closed.
      }
    }
    this.setState('disconnected');
  }
}

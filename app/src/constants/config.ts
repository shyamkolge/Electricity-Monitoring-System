/**
 * Fixed hosted backend (Render). REST uses HTTPS; live updates use WSS on the
 * same host under `/ws`. The app intentionally exposes no backend URL setting;
 * every install uses this service.
 */
export const API_URL = 'https://electricity-monitoring-system-0sfu.onrender.com';

export const LIVE_STALE_MS = 15_000;
export const LIVE_UI_TICK_MS = 1_000;
export const SYNC_POLL_INTERVAL_MS = 1_500;
export const SYNC_WAIT_TIMEOUT_MS = 75_000;
export const SYNC_AUTO_DELAY_MS = 2_500;
export const WS_RECONNECT_MAX_MS = 30_000;

/** ESP32 local setup hotspot API and default hotspot SSID. */
export const LOCAL_SETUP_API_URL = 'http://192.168.4.1';
export const SETUP_HOTSPOT_SSID = 'Compressor_Monitor_Setup';

/**
 * Derives the live WebSocket endpoint from the backend URL:
 * `https://host` -> `wss://host/ws`, `http://host` -> `ws://host/ws`.
 */
export function buildWebSocketUrl(apiUrl: string = API_URL) {
  const base = apiUrl
    .trim()
    .replace(/\/+$/, '')
    .replace(/^https:\/\//i, 'wss://')
    .replace(/^http:\/\//i, 'ws://');
  const socketBase = /^wss?:\/\//i.test(base) ? base : `ws://${base}`;
  return `${socketBase.replace(/\/ws$/i, '')}/ws`;
}

# Compressor Monitoring Backend

Express 5 (ESM) relay and coordination service for the ESP32 compressor current monitor and the Expo app.

This build is **single-user and login-free**. There is no login, no user account, no device token, and no organization. Devices are registered automatically the first time they contact the backend. It is hosted on Render at **https://electricity-monitoring-system-0sfu.onrender.com** and can also be run locally for development.

## What this service does

- Accepts live readings from the ESP32 (two independent CT channels, CT1 and CT2) and relays them to the app over WebSocket.
- Coordinates **historical** synchronization: it asks the ESP32 for a sequence range, receives batches, exposes them to the phone, and forwards the phone's ACK back to the device.
- Tracks device connectivity, health, SD-card backlog, and sync failures.
- Relays Wi-Fi credential changes requested from the app to the ESP32 (`pending` → `delivered` → `applied`/`failed`). Pending credentials are held in RAM only, never written to disk/logs, and never returned to the app.
- Auto-registers a device on its first live/heartbeat/sync request and tells connected apps immediately.

## What it deliberately does not do

- **It does not store historical readings.** No cloud database, no batch archive, no reading rows on disk.
- It does not authenticate users or devices. Run it only on a trusted home/bench network.
- It does not estimate power, energy, or power factor. The firmware measures CT burden RMS voltage and derived current only.
- It does not bypass the phone's SQLite commit. The ESP32 is only ACKed after the mobile app confirms persistence.

## Architecture

```
Live:
  ESP32 ──POST /api/devices/:id/live──────────▶ backend (in-memory live state)
                                                │
                                                └──WebSocket /ws──▶ Expo app

History:
  Expo app ──POST /sync/start─────────────────▶ backend (sync session, RAM)
  ESP32    ──GET  /sync/request ◀────────────── backend
  ESP32    ──POST /sync/batch ────────────────▶ backend (batch in RAM)
                                              │
  Expo app ──GET  /sync/batches ◀─────────────┘
  Expo app ──SQLite INSERT OR IGNORE + COMMIT
  Expo app ──POST /sync/ack───────────────────▶ backend
  ESP32    ──GET  /sync/acknowledgement ◀───── backend (durable ACK)
```

`data/registry.json` contains only static device metadata (ID, name, location, enabled/disabled flag). It contains no readings, Wi-Fi passwords, or tokens.

## Quick start

```bash
cd backend
npm install
copy .env.example .env      # Windows (use `cp` on macOS/Linux)
npm start
```

With the included `.env`, the server listens on `http://localhost:3000` and exposes `GET /health`.

Check that it is reachable from the phone/ESP32 using your computer's LAN IP, e.g. `http://192.168.1.10:3000/health`.

## Hosted deployment (Render)

| Endpoint | URL |
| --- | --- |
| REST base | `https://electricity-monitoring-system-0sfu.onrender.com` |
| Health check | `https://electricity-monitoring-system-0sfu.onrender.com/health` |
| Live WebSocket | `wss://electricity-monitoring-system-0sfu.onrender.com/ws` |

- Render provides `PORT`; the server already honors it, binds all interfaces, serves CORS (`CORS_ORIGIN=*` by default), and upgrades `/ws` on the same HTTPS service. No extra TLS/proxy configuration is required.
- The app defaults to this URL (see `app/src/constants/config.ts`) and derives `wss://…/ws` automatically. The ESP32 firmware should use `API_BASE_URL` = `https://electricity-monitoring-system-0sfu.onrender.com` (TLS is enabled automatically for `https://`; set `TLS_CA_CERT` to validate the certificate or the firmware falls back to `setInsecure()` with a boot warning).
- Live state, sync sessions, and pending Wi-Fi credentials are in memory only. `data/registry.json` holds static device metadata; on Render's ephemeral filesystem it can reset on redeploy/restart, and a device re-registers automatically on its next contact.
- Render free instances sleep when idle. The first HTTP request or WebSocket reconnect can be delayed while the service wakes; the app retries WebSocket connections with backoff up to 30 seconds.
- The service has no authentication by design. The hosted URL is public, so keep it private or place it behind an authenticated proxy if that is not acceptable.

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP/WebSocket port |
| `DATA_DIR` | `backend/data` | Registry JSON location only |
| `CORS_ORIGIN` | `*` | CORS policy |
| `LIVE_STALE_MS` | `15000` | Age after which live data is marked stale |
| `DEVICE_OFFLINE_MS` | `60000` | Age after which a device is offline |
| `SYNC_MAX_RECORDS_PER_BATCH` | `500` | Maximum records in one device batch |
| `SYNC_MAX_PENDING_RECORDS` | `5000` | Backpressure limit before rejecting new batches |
| `WS_HEARTBEAT_MS` | `30000` | WebSocket ping interval |

## Device registration

There is nothing to create. The firmware only needs:

- `API_BASE_URL`, e.g. `https://electricity-monitoring-system-0sfu.onrender.com` (hosted) or `http://192.168.1.10:3000` (local)
- Optional initial Wi-Fi SSID/password in the `CompressorMonitorNet.ino` configuration block, or none at all when provisioning Wi-Fi through the device's local setup hotspot at `http://192.168.4.1`.

The firmware derives a stable ID from the ESP32 chip (`cmp_<12 hex>`). On its first `POST /live` (or heartbeat/sync request) the backend creates the device with a friendly name (`Compressor`, `Compressor 2`, …). Connected apps receive a `device_status` message and add it to the device list automatically.

You can rename or disable a device with the REST API:

```bash
# list
curl http://localhost:3000/api/devices

# rename
curl -X PATCH http://localhost:3000/api/devices/cmp_0123456789ab \
  -H "Content-Type: application/json" \
  -d '{"name":"Workshop compressor","location":"Workshop"}'

# disable (device reports get 403 until re-enabled)
curl -X PATCH http://localhost:3000/api/devices/cmp_0123456789ab \
  -H "Content-Type: application/json" \
  -d '{"disabled":true}'
```

## REST API

All responses are JSON. Errors use:

```json
{ "error": { "code": "validation_error", "message": "...", "details": {} } }
```

### App / general

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/health` | Server, uptime, device count |
| `GET` | `/api/devices` | All devices with live/health snapshots |
| `POST` | `/api/devices` | `{ name, location?, externalId? }` (optional pre-registration) |
| `GET` | `/api/devices/:deviceId` | One device with live snapshot |
| `PATCH` | `/api/devices/:deviceId` | Update `name`, `location`, `externalId`, `disabled` |
| `GET` | `/api/devices/:deviceId/live` | Live-only view |
| `GET` | `/api/devices/:deviceId/live-history` | In-memory recent live points |
| `POST` | `/api/devices/:deviceId/sync/start` | `{ lastAckedSequence, batchSize? }` |
| `GET` | `/api/devices/:deviceId/sync/status` | Session + backlog + device storage |
| `GET` | `/api/devices/:deviceId/sync/batches` | Unacknowledged batches for the phone |
| `POST` | `/api/devices/:deviceId/sync/ack` | `{ sessionId, throughSequence }` |
| `POST` | `/api/devices/:deviceId/sync/fail` | `{ sessionId, batchId?, reason }` |
| `GET` | `/api/devices/:deviceId/wifi` | Last Wi-Fi provisioning status for the app (`null` if none on this backend run; never includes password) |
| `POST` | `/api/devices/:deviceId/wifi` | `{ ssid, password }` - queue Wi-Fi credentials for the ESP32 (password in backend RAM only until ACK), or `{ action: "setup" }` - ask an online ESP32 to open its local setup hotspot |

### Device (ESP32)

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/api/devices/:deviceId/live` | Push one live reading (auto-registers) |
| `POST` | `/api/devices/:deviceId/heartbeat` | Storage/RTC/firmware status (auto-registers) |
| `GET` | `/api/devices/:deviceId/sync/request` | Next sequence range + ACK through |
| `POST` | `/api/devices/:deviceId/sync/batch` | Upload contiguous records |
| `GET` | `/api/devices/:deviceId/sync/acknowledgement` | Durable ACK for the SD log |
| `GET` | `/api/devices/:deviceId/wifi-config` | Fetch pending Wi-Fi request (idempotent until ACK; only endpoint returning the password) |
| `POST` | `/api/devices/:deviceId/wifi-ack` | `{ requestId, status: "applied" \| "failed", message? }` - report result; clears password |

### Live payload

```json
{
  "sequence": 1042,
  "timestamp": "2026-12-16T10:24:31Z",
  "measuredRmsVoltage": 0.4321,
  "correctedRmsVoltage": 0.421,
  "current": 12.34,
  "measuredRmsVoltage2": 0.398,
  "correctedRmsVoltage2": 0.388,
  "current2": 7.75,
  "rtcValid": true,
  "firmwareVersion": "2.2.0",
  "storage": {
    "sdReady": true,
    "pendingRecords": 6,
    "totalRecords": 1048,
    "freeBytes": 1073741824
  }
}
```

Each CT channel is all-or-nothing: either all three of its fields are present, or all three are omitted to report that channel as unavailable (`null` in the live snapshot). A live post may omit both channels to report both sensors faulted, as long as `timestamp` is valid. Historical batches must contain at least one complete channel. Timestamps must be ISO 8601. A missing timezone is treated as UTC. Accepted range is 2020–2100. Values must be finite and non-negative. A disabled device gets `403`.

### Batch payload

```json
{
  "sessionId": "sync_...",
  "latestSequence": 1048,
  "isFinalBatch": false,
  "records": [
    {
      "sequence": 1043,
      "timestamp": "2026-12-16T10:24:32Z",
      "measuredRmsVoltage": 0.433,
      "correctedRmsVoltage": 0.422,
      "current": 12.4,
      "measuredRmsVoltage2": 0.398,
      "correctedRmsVoltage2": 0.387,
      "current2": 7.7
    }
  ]
}
```

A faulted channel's fields may be omitted from an individual record; the relay preserves them as `null` in the batch handed to the phone.

Batches must be contiguous from the session's next expected sequence. A gap returns `409` with `details.expectedSequence`. Duplicates return `200` with `duplicate: true`.

## Sync lifecycle

1. The phone reads its local `last_acknowledged_sequence` (0 on first run) and calls `POST /sync/start`.
2. The backend creates or resumes an in-memory session from that sequence and exposes it on the device's next `GET /sync/request`.
3. The device uploads a contiguous batch. The backend validates, stores it in memory, and publishes it over WebSocket and `GET /sync/batches`.
4. The phone inserts the batch with `INSERT OR IGNORE` under `UNIQUE(device_id, sequence_number)` and commits.
5. Only then does the phone call `POST /sync/ack`. The backend updates the session's acknowledged sequence.
6. The device learns the ACK on its next `GET /sync/acknowledgement` and persists it in NVS. The SD card remains the source of truth until the device applies its retention policy.

Safety properties:

- **Resume after interruption:** the phone restarts from its last committed ACK; the backend resumes the same session when possible.
- **Idempotency:** re-sent batches are filtered against the acknowledged sequence; SQLite also ignores duplicate `(device, sequence)` rows.
- **Partial failures:** failed inserts are not ACKed. The batch stays available for retry; `POST /sync/fail` records diagnostics without advancing the ACK.
- **No premature ACK:** the ACK endpoint is the only path that advances the device-visible acknowledgement.
- **Backpressure:** pending batches/records are capped; excessive backlog returns `429`.

Sync sessions are intentionally in memory. If the backend restarts during a sync, the phone simply retries; no historical data is lost because nothing was stored on the server.

## Wi-Fi provisioning

The app's **Change Wi-Fi** flow queues `{ ssid, password }` for a device:

1. `POST /api/devices/:deviceId/wifi` validates SSID (1-32 bytes after trim) and password (empty for open network, or 8-63 characters) and stores a pending request in process memory only. `GET /api/devices/:deviceId/wifi` returns status/metadata only; the password is never returned to the app, broadcast over WebSocket, written to `registry.json`, or logged.
2. The ESP32 polls `GET /api/devices/:deviceId/wifi-config`. Delivery is idempotent: until the device ACKs, repeated fetches return the same request ID/SSID/password (status becomes `delivered`), so a lost response or reboot cannot lose the credentials.
3. The firmware tests the new Wi-Fi, saves it to NVS, and ACKs `POST /api/devices/:deviceId/wifi-ack` with `status: "applied"`; on failure it rolls back and ACKs `status: "failed"` with a reason. The password is erased from backend RAM on the terminal ACK. If a failure message contains the password, it is redacted before being stored/returned.
4. Repeating the same ACK is idempotent (`duplicate: true`). A new app POST replaces the previous request; an ACK for a superseded request returns `409`. Disabled devices get `403` on app and device Wi-Fi routes.

If no device has joined a network (first-time setup or changed router password), the device starts its local setup hotspot `Compressor_Monitor_Setup` (configurable with `SETUP_AP_SSID`) at `http://192.168.4.1`, and the app automatically opens the guided setup screen when the phone joins it. The app posts credentials directly to `POST /api/wifi` (status at `GET /api/status`). For an online device, the app sends the new Wi-Fi credentials through `POST /api/devices/:deviceId/wifi` and polls `GET /api/devices/:deviceId/wifi` until the device ACKs `applied` or `failed`, without joining any hotspot. `{ "action": "setup" }` asks the firmware to open the same local hotspot as a fallback. See [`../docs/ESP32_INTEGRATION.md`](../docs/ESP32_INTEGRATION.md) §6.5 and §6.6 for the full provisioning contract.

## WebSocket

Connect to:

```
wss://electricity-monitoring-system-0sfu.onrender.com/ws   (hosted)
ws://localhost:3000/ws                                     (local)
```

The app is fixed to the hosted backend and derives `wss://electricity-monitoring-system-0sfu.onrender.com/ws` automatically: `https://` → `wss://`, same host, path `/ws`. No token is required.

Client messages:

```json
{ "type": "subscribe", "deviceIds": ["cmp_..."] }
```

```json
{ "type": "unsubscribe", "deviceIds": ["cmp_..."] }
```

```json
{ "type": "ping" }
```

Server messages: `hello`, `subscribed`, `snapshot`, `reading`, `device_status`, `sync_batch`, `sync_status`, `sync_ack`, `pong`, `error`.

Every connected client receives `device_status` when a brand-new device auto-registers, so the app can discover it without a refresh. Readings are sent only to clients subscribed to that device. The server pings clients every `WS_HEARTBEAT_MS` and drops dead connections.

## Simulator

`scripts/simulate-device.js` acts as a fake ESP32. It needs no credentials: it uses `cmp_simulator`, keeps a JSON "SD card", posts live readings, uploads batches when asked, persists the relayed ACK, and also fetches/ACKs queued Wi-Fi provisioning requests immediately so the app flow can be tried locally.

```bash
npm run simulate
```

Useful environment variables:

```bash
API_URL=http://localhost:3000
DEVICE_ID=cmp_simulator
SIM_BACKLOG=25
LIVE_INTERVAL_MS=3000
SYNC_BATCH_SIZE=50
```

The simulator writes `data/simulator-log.json`, which is a development artifact.

## Tests

```bash
npm test
```

The suite uses `node:test` and starts an isolated server on a random port with a temporary `DATA_DIR`. It covers:

- malformed live payload rejection and partial CT-channel rejection
- live readings where only CT2 is available or both channels are faulted
- live broadcast to a WebSocket subscriber (both CT channels)
- auto-registration and announcement of a new device
- disabled-device rejection
- stale/offline transitions
- sync start → batch → no-ACK-before-persistence → ACK → device ACK
- sequence gaps and invalid ACKs
- interrupted-session resume with a pending batch
- duplicate batch idempotency
- dual-channel historical relay including a channel fault
- device list, rename, details, and 404 without authentication
- Wi-Fi credential relay/ACK flow, password absence from registry/status, redaction on failure, request replacement, disabled-device blocking, and credential-free setup-mode requests for reconfiguration

## LAN-only warning

There is no authentication. Anyone who can reach the port can read live data, change device names, or post fake readings. Keep the backend on a trusted network, do not port-forward it to the internet, and use a firewall rule that allows only your LAN.

## Firmware status

The measurement reference is still `esp32/FINAL_WORKING.ino` (untouched, dual CT measurement). The networked firmware lives in `esp32/CompressorMonitorNet/CompressorMonitorNet.ino` and implements the contracts in this document for both channels: unified CSV v2 with sequence numbers and per-channel fault fields, UTC timestamps, Wi-Fi/TLS plus app-driven Wi-Fi provisioning (backend relay and local setup hotspot with NVS persistence/rollback), live reporting, sync polling, batch upload, and durable ACK storage.

See [`../esp32/README.md`](../esp32/README.md) for provisioning and [`../docs/ESP32_INTEGRATION.md`](../docs/ESP32_INTEGRATION.md) for the interface details. The backend does not need any configuration change to talk to it.

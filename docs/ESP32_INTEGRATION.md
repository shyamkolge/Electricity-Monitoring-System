# ESP32 Integration Specification

Status: **implemented** in [`esp32/CompressorMonitorNet/CompressorMonitorNet.ino`](../esp32/CompressorMonitorNet/CompressorMonitorNet.ino). The original [`esp32/FINAL_WORKING.ino`](../esp32/FINAL_WORKING.ino) is untouched and remains the measurement reference.

The networked sketch copies the original measurement and calibration code verbatim. It does not redefine the physics or add unmeasured values.

## 1. What the firmware measures

Two independent SCT-013 channels with their own burden resistors, calibration, and fault detection:

| Channel | Pin | Burden | JSON field prefix |
| --- | --- | --- | --- |
| CT1 | GPIO 34 | 22 Ω | `measuredRmsVoltage`, `correctedRmsVoltage`, `current` |
| CT2 | GPIO 35 | 22 Ω | `measuredRmsVoltage2`, `correctedRmsVoltage2`, `current2` |

Per channel, from `FINAL_WORKING.ino`:

- ADC samples on the channel pin, 2000 samples at 200 µs intervals.
- `measuredRMS = sqrt(rawVariance) / 1000` — RMS voltage across that CT's 22 Ω burden resistor.
- `correctedRMS = sqrt(variance - noiseVariance) / 1000` — noise-corrected burden RMS.
- `current = (correctedRMS / BURDEN_RESISTOR) * CT_RATIO * CALIBRATION_FACTOR`, with a 0.15 A noise threshold.
- Fault detection: average biased signal must stay within 500–2800 mV; otherwise that channel reports a fault and is treated as unavailable for the cycle.
- DS3231 RTC provides the cycle timestamp (treated as UTC).

**Not measured:** mains voltage, real/active power, reactive power, energy, power factor, frequency. These are reported as unavailable by the app and the backend.

## 2. Decisions made for this implementation

| Decision | Choice |
| --- | --- |
| CSV migration | **Option A** — one unified `/current_log_v2.csv` with separate columns for both channels and one shared sequence stream; legacy `/ct1_log.csv`/`/ct2_log.csv` are preserved and not synchronized |
| Channel fault | That channel's three values are omitted from live/batch JSON (or its CSV fields left empty); the other channel keeps reporting |
| Clock | DS3231 is treated as UTC; SNTP corrects it when internet access exists |
| Provisioning | Customer workflow from the app: a device with no saved Wi-Fi (or after repeated connection failures) opens the `Compressor_Monitor_Setup` hotspot; the phone detects it and opens a guided setup screen. Credentials posted to the hotspot are tested, stored in NVS, and the hotspot closes after the device joins. While online, the app can alternatively send credentials directly through the backend (`POST /api/devices/:id/wifi` → `/wifi-config` → `/wifi-ack`) without switching the phone off its normal network; asking the device to reopen the setup hotspot remains a fallback. Backend URL and optional initial Wi-Fi live directly in `CompressorMonitorNet.ino`; device ID is derived from the ESP32 chip and the backend auto-registers it |
| TLS | Plain HTTP for bench/LAN; `https://` support with optional pinned CA, otherwise `setInsecure()` with a boot warning |
| Live cadence | every 1 s (one report per measurement cycle) |
| Sync poll | every 3 s |
| Batch size | device caps at 100 rows (backend accepts up to 500) |
| Retention | none — acknowledged rows are never deleted automatically |
| Invalid clock | history logging pauses instead of writing fabricated timestamps; live heartbeat still reports health |

## 3. Unified CSV v2 format

```csv
Sequence,Timestamp_ISO,Date,Time,Measured_RMS_V,Corrected_RMS_V,Current_A,Measured_RMS_V_2,Corrected_RMS_V_2,Current_A_2
1,2026-12-16T10:24:31Z,2026-12-16,10:24:31,0.43210,0.42100,12.34,0.39800,0.38700,7.75
2,2026-12-16T10:24:32Z,2026-12-16,10:24:32,,,0.39900,0.38800,7.70
```

Rules:

1. Sequence starts at 1 for the new file and increases by exactly 1 per persisted row.
2. Assigned at write time; the row is flushed before the sequence counter advances.
3. On boot the sketch scans the last 4 KB of the log and sets
   `next_sequence = max(NVS next_sequence, last valid row + 1)`, so a power loss
   cannot reuse a sequence.
4. The NVS `next_sequence` hint is written at most every 30 s to limit flash wear.
   The SD log is authoritative.
5. One row represents one measurement cycle containing both channels.
6. A faulty channel contributes three empty fields; the healthy channel is still
   recorded. A cycle where **both** channels are faulted is not written to the SD log
   (no history row is invented), but the live stream still reports both as unavailable.
7. A missing row (corruption, manual edit) is a real gap; the device will not
   interpolate or skip. The backend returns `409` with `expectedSequence`.

## 4. Clock and timestamps

- `Timestamp_ISO` is always UTC (`...Z`). `Date`/`Time` remain for readability.
- A year outside 2020–2100, or a DS3231 that lost power, marks the clock invalid.
  New rows are **not** written until SNTP or a manually set RTC provides a valid
  time, keeping the log contiguous and honest.
- After Wi-Fi connects, SNTP is attempted (`pool.ntp.org`, `time.google.com`),
  retried every 5 minutes while invalid, and resynced every 6 hours.
- If the backend is LAN-only with no internet, set the DS3231 manually; until
  then live heartbeats report `rtcValid: false` and no history is produced.

## 5. Configuration

`CompressorMonitorNet.ino` (configuration block at the top of the sketch; no separate secrets header):

| Symbol | Meaning |
| --- | --- |
| `WIFI_SSID`, `WIFI_PASSWORD` | Optional initial station credentials. Leave empty to start directly in local setup hotspot mode. Kept as fallback until NVS credentials are saved from the app. |
| `SETUP_AP_SSID` | Name of the temporary setup hotspot. Defaults to `Compressor_Monitor_Setup`. |
| `SETUP_AP_PASSWORD` | Optional WPA2 password (8-63 characters) for the setup hotspot. Leave empty for an open hotspot. |
| `API_BASE_URL` | Default hosted `https://electricity-monitoring-system-0sfu.onrender.com`; can be set to `http://<computer-LAN-IP>:3000` or another `https://host` |
| `TLS_CA_CERT` | Optional PEM; enables certificate validation |
| `DEVICE_ID` | Optional override; defaults to `cmp_` + the chip's 12-hex MAC |

No device token or account is configured. The backend registers the device on
first contact.

NVS namespace `compressor` (values override the header):

| Key | Type | Notes |
| --- | --- | --- |
| `api_base_url` | string | Trailing slashes removed at boot |
| `device_id` | string | Optional; defaults to the chip-derived ID |
| `wifi_ssid` | string | Wi-Fi SSID saved after a successful app/local provisioning apply |
| `wifi_password` | string | Wi-Fi password (empty for an open network); written only after the new connection is verified |
| `wifi_req_id` | string | Last applied backend request ID (configure or setup); makes re-delivery idempotent after a lost ACK or reboot |
| `setup_mode_requested` | bool | Persistent setup-mode flag, set by an app setup-mode request or a failed local setup attempt; keeps the hotspot open until new credentials are applied successfully |
| `last_acked_sequence` | uint32 | Last sequence the phone confirmed in SQLite |
| `next_sequence` | uint32 | Power-loss hint; reconciled with the SD tail on boot |

### 5.1 Wi-Fi provisioning apply / rollback rules

1. **Remote request** (app  backend): the app posts SSID/password to the
   backend. The backend holds the password in RAM only and exposes it solely to
   the device's `GET /wifi-config` response until the device ACKs. The app's
   status endpoint never includes the password. Nothing is persisted to
   `registry.json`, logs, WebSocket broadcasts, or live/history responses.
2. **Validation**: SSID must be 1-32 bytes after trimming; password is either
   empty (open network) or 8-63 characters. The firmware and backend apply the
   same limits.
3. **Candidate trial**: the sketch saves the previous SSID/password/request ID,
   connects to the candidate, and waits up to 25 s. While connected it first
   verifies backend reachability (`GET /health`). Only a reachable candidate is
   persisted to NVS; a local request then finishes, while a remote request sends
   `wifi-ack` `applied`.
4. **Persist before final ACK**: for a remote request, NVS credentials (and the
   request ID) are written only after the candidate network reaches the backend
   and before the `applied` ACK. A lost ACK or reboot therefore keeps a working
   network and the saved `wifi_req_id`; re-delivery of the same request is
   re-ACKed idempotently. A candidate that associates but cannot reach the
   backend is never persisted, so a power loss during the trial still boots the
   previous credentials or the setup hotspot.
5. **Rollback**: if association fails, the backend is unreachable, or the ACK
   cannot be confirmed within the timeout, the sketch restores NVS/RAM to the
   previous credentials, keeps/reconnects the previous network, retries
   connecting the old network, and ACKs `failed` with a message. The previous
   network is not overwritten by a bad update.
6. **Local setup hotspot**: with no saved Wi-Fi, after repeated connection
   failures, or when the app requests setup mode while the device is online, the
   device starts the temporary AP `Compressor_Monitor_Setup` (default; configurable
   with `SETUP_AP_SSID`) at `http://192.168.4.1`. The phone joined to that hotspot
   auto-detects it through `GET /api/status` and opens the guided setup screen.
   The app posts the credentials to `POST /api/wifi`; the sketch validates them,
   joins, confirms backend `/health`, saves to NVS, clears the setup-mode flag,
   and closes the AP only after success. On failure it stays in setup mode, keeps
   the AP open, and reports `lastError` through `GET /api/status`. A configured
   network that cannot be reached keeps retrying every 15 s; after 2 failures the
   setup hotspot is also started in `AP_STA` mode so recovery does not require
   reflashing. A setup-mode request from the app keeps the hotspot in `AP_STA`
   alongside the working station connection until new credentials succeed.

## 6. HTTP contracts

No authentication header is sent. Only 2xx responses advance local state. A
`403` means the device was disabled in the backend; a `401` indicates a wrong
backend address or proxy.

### 6.1 Live reading - every 1 s

```http
POST /api/devices/{deviceId}/live
```

```json
{
  "sequence": 1048,
  "latestSequence": 1048,
  "timestamp": "2026-12-16T10:24:35Z",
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

If one channel is faulted, its three fields are omitted (they become `null` in the
backend live snapshot). If both channels are faulted, all six channel fields are
omitted; the timestamp and `storage` still update the live state so the app shows
both channels as unavailable.

### 6.2 Heartbeat — every 15 s while the clock is invalid

```http
POST /api/devices/{deviceId}/heartbeat
```

```json
{
  "latestSequence": 1048,
  "rtcValid": false,
  "firmwareVersion": "2.2.0",
  "storage": { "sdReady": true, "pendingRecords": 6, "totalRecords": 1048 }
}
```

### 6.3 Sync request — every 3 s

```http
GET /api/devices/{deviceId}/sync/request
```

```json
{
  "sessionId": "sync_...",
  "fromSequence": 1044,
  "batchSize": 100,
  "ackThroughSequence": 1043,
  "latestSequence": 1048,
  "complete": false,
  "status": "pending_device"
}
```

- `sessionId: null` means no phone has started a sync; nothing to do.
- `ackThroughSequence` is durable: on advance the sketch writes
  `last_acked_sequence` to NVS immediately.
- `fromSequence: null` means the session is complete.

### 6.4 Batch upload

```http
POST /api/devices/{deviceId}/sync/batch
```

```json
{
  "sessionId": "sync_...",
  "latestSequence": 1048,
  "isFinalBatch": false,
  "records": [
    {
      "sequence": 1044,
      "timestamp": "2026-12-16T10:24:33Z",
      "measuredRmsVoltage": 0.433,
      "correctedRmsVoltage": 0.422,
      "current": 12.4,
      "measuredRmsVoltage2": 0.399,
      "correctedRmsVoltage2": 0.389,
      "current2": 7.7
    },
    {
      "sequence": 1045,
      "timestamp": "2026-12-16T10:24:34Z",
      "measuredRmsVoltage2": 0.399,
      "correctedRmsVoltage2": 0.389,
      "current2": 7.7
    }
  ]
}
```

The sketch reads contiguous rows from `/current_log_v2.csv`, caps at 100, and sets
`isFinalBatch` when the batch reaches the newest local sequence. Upload success
only means "relayed"; the ACK arrives through a later `/sync/request` after the
phone commits to SQLite.

### 6.5 Wi-Fi provisioning - app and device endpoints

App-facing (no auth, LAN-only; password is write-only):

```http
GET  /api/devices/{deviceId}/wifi   -> { "wifi": { requestId, action, ssid, status, message, timestamps } | null }
POST /api/devices/{deviceId}/wifi   body: { "ssid": "Home WiFi", "password": "secret123" }
                                    or:   { "action": "setup" }
```

`status` is `pending` → `delivered` → `applied` or `failed`. The password is
never present in any response, log line, WebSocket message, or
`registry.json`; the backend erases it from RAM when a terminal ACK arrives. A
new POST replaces the previous request for that device and invalidates the old
request ID. Disabled devices get `403`. The app uses this path to change Wi-Fi on
an online ESP32 without leaving normal Wi-Fi. `{ "action": "setup" }` asks an
online ESP32 to open its local setup hotspot as a fallback; it carries no
password and is acknowledged as soon as the hotspot is opened.

Device-facing:

```http
GET  /api/devices/{deviceId}/wifi-config
-> { "request": { "requestId": "wifi_...", "action": "configure", "ssid": "Home WiFi", "password": "secret123" } | null }
   or { "request": { "requestId": "wifi_...", "action": "setup" } }

POST /api/devices/{deviceId}/wifi-ack
body: { "requestId": "wifi_...", "status": "applied" | "failed", "message": "optional reason" }
```

- Config fetch is idempotent until the device ACKs: repeating it returns the
  same request (status becomes `delivered`).
- ACK is idempotent for the same request/status (`duplicate: true` on repeats).
  An ACK for a superseded request ID returns `409`.
- If a failure message contains the password it is redacted before storage.
- The IoT device polls `/wifi-config` about every 5 s while connected. After a
  terminal ACK it returns `request: null`.
- The sketch also persists `wifi_req_id` in NVS, so if the request is replaced
  or the ACK is lost the firmware re-ACKs or applies the current request safely.

### 6.6 Local setup hotspot API

The temporary AP defaults to `Compressor_Monitor_Setup` and serves
`http://192.168.4.1` while setup mode is active. It is also used when the
device has no saved Wi-Fi, cannot join its saved network twice, or was asked to
open setup mode from the app.

```http
GET  /api/status
-> { "deviceId", "firmwareVersion", "configured", "setupMode", "setupApSsid",
     "connecting", "staConnected", "supports5GHz", "bandMode", "lastError",
     "lastApplyStatus" }

GET  /api/scan
-> { "networks": [ { "ssid", "rssi", "channel", "secure" } ] }

POST /api/wifi
body: { "ssid": "Home WiFi", "password": "secret123" }
-> 202 { "accepted": true, "message": "Testing Wi-Fi credentials. ..." }
-> 400 { "error": "..." }   (invalid JSON / SSID / password)
-> 409 { "error": "..." }   (a Wi-Fi change is already in progress)
```

`OPTIONS` is answered for browser/app CORS preflight. The AP is open by default;
set `SETUP_AP_PASSWORD` in `CompressorMonitorNet.ino` for WPA2. The phone must be joined to
the setup hotspot to reach `192.168.4.1` and cannot reach the LAN backend at the
same time. The app polls `/api/status` while active; when `setupMode` is true it
opens the guided setup screen automatically. After a successful local join the
ESP32 saves NVS, reports `lastApplyStatus: "applied"` on `GET /api/status`, and holds
the hotspot open for 8 seconds so the app can provide confirmed green success feedback
before closing the AP and continuing on the customer network. Live readings then appear
in the app after the phone rejoins normal Wi-Fi. Failed attempts stay in setup mode
with `lastError` visible.

## 7. Loop structure

```cpp
void loop() {
  // 1. original serial calibration commands
  // 2. original per-channel measurement and current calculation (unchanged)
  // 3. valid clock + SD -> append one unified CSV row, flush, advance sequence
  //    (one row contains both channels; faulted channel fields left empty)
  // 4. serial output
  // 5. Wi-Fi housekeeping and setup hotspot server (one HTTP request at a time)
  //    - sync poll when due (history has priority)
  //    - Wi-Fi provisioning config poll when due
  //    - otherwise live reading, or heartbeat if the clock is invalid
  // 6. delay(300) preserved
}
```

Networking is time-sliced on the main loop. A request (≤4 s timeout) can pause
sampling briefly; sequences stay contiguous.

## 8. Failure handling

| Condition | Firmware behavior |
| --- | --- |
| Wi-Fi down | Keep sampling/logging; retry every 15 s; the `Compressor_Monitor_Setup` hotspot starts if no credentials exist or after 2 failed attempts |
| Wi-Fi credentials rejected or backend unreachable on candidate | Roll back RAM + NVS to previous credentials, reconnect previous network, ACK `failed`; stay in/newly start setup hotspot for recovery (local setup keeps the hotspot open with `lastError`) |
| Remote Wi-Fi change while device offline | Backend keeps the request in RAM until the device polls; app shows `pending`; password expires only when replaced or ACKed/backend restarts |
| Local setup hotspot apply fails | Keep AP active with previous/empty credentials (even if the previous network reconnects); expose `lastError` on `GET /api/status`; no partial persistence; stay in setup mode until credentials succeed |
| `403` device disabled | Pause networking for 5 min; re-enable it on the backend; Wi-Fi queue also returns `403` |
| One CT faulted | Other channel keeps logging/reporting; faulted channel values omitted |
| Both CTs faulted | No SD row written; live post omits both channels so the app shows them unavailable |
| `403` device disabled | Pause networking for 5 min; re-enable it on the backend |
| `401` | Pause networking for 5 min; check `API_BASE_URL` and any proxy |
| `409` sequence gap | Wait 5 s; log the expected sequence; never skip rows |
| `429` | Wait 15 s; the batch stays unacknowledged |
| `5xx` / timeout / bad response | Exponential backoff up to 60 s; no ACK advance |
| Phone ACK not yet received | Keep rows; continue logging |
| RTC invalid | Pause history; report `rtcValid: false`; retry SNTP |
| SD missing/failed | Stop logging; keep live/heartbeat running with `sdReady: false` |
| SD full | Append fails; sequence does not advance; live reports storage health |

## 9. What did not change

- CT sampling, calibration, and current calculation for each channel.
- The meaning of `measuredRmsVoltage` / `correctedRmsVoltage` and their channel-2 counterparts.
- Burden resistor (22 Ω), `CT_RATIO` (2000), calibration factor, threshold (0.15 A), and bias fault limits.
- No derived power/energy/power-factor values.
- No automatic deletion of SD rows.
- The original sketch remains on disk, untouched.

## 10. Next (optional) improvements

- Sparse NVS byte-offset index to avoid scanning the CSV from the start for each batch.
- Certificate pinning by default in production deployments.
- Authentication/authorization for Wi-Fi provisioning before exposing the backend or setup hotspot beyond a trusted LAN.
- A second FreeRTOS task for networking if sampling cadence must be exact during
  long requests.

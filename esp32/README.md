# ESP32 Firmware

This folder contains two sketches:

| Path | Purpose |
| --- | --- |
| `FINAL_WORKING.ino` | Original measurement reference for a dual SCT-013 setup (serial + separate legacy SD logs). Left untouched. |
| `CompressorMonitorNet/` | Networked firmware: identical measurement and calibration code, plus Wi-Fi provisioning, SNTP/RTC UTC, live reporting to the backend, and unified SD-card history synchronization. |

Both sketches use two independent CT channels:

- **CT1** on GPIO 34, 22 Ω burden
- **CT2** on GPIO 35, 22 Ω burden

Each channel keeps its own startup no-load calibration (`CALIBRATION_WINDOWS=5`), bias/fault detection (`500–2800 mV`), noise variance, calibration factor, and serial calibration command (`1` recalibrates CT1, `2` recalibrates CT2). A fault on one channel does not stop the other channel.

## Flashing the networked firmware

1. Install the libraries used by the sketch:
   - `RTClib` (tested with 2.1.4)
   - `ArduinoJson` (tested with 7.4.3)
   - ESP32 board package `esp32:esp32` (tested with 3.3.12)
2. Edit the configuration block at the top of `CompressorMonitorNet/CompressorMonitorNet.ino` directly (no separate secrets header):
   - `API_BASE_URL`, e.g. `https://electricity-monitoring-system-0sfu.onrender.com` (hosted backend, default) or `http://192.168.1.10:3000` (local backend)
   - optional `WIFI_SSID` / `WIFI_PASSWORD` as initial fallback; leave empty to provision Wi-Fi from the app
   - optional `SETUP_AP_SSID` (default `Compressor_Monitor_Setup`) for the temporary setup hotspot
   - optional `SETUP_AP_PASSWORD` (8-63 characters) to protect the local setup hotspot; open by default
   - optional `DEVICE_ID` override
   - optional `TLS_CA_CERT` for HTTPS certificate validation
3. Start the backend if you are using a local copy (`cd backend && npm start`); the hosted backend at `https://electricity-monitoring-system-0sfu.onrender.com` is used by default.
4. Compile and upload `CompressorMonitorNet/CompressorMonitorNet.ino` with the Arduino IDE or `arduino-cli`:

```bash
arduino-cli compile --fqbn esp32:esp32:esp32 esp32/CompressorMonitorNet
arduino-cli upload  --fqbn esp32:esp32:esp32 -p COM5 esp32/CompressorMonitorNet
```

No user account, token, or device registration is needed. The firmware derives a stable ID from the ESP32 chip (`cmp_` + 12 hex digits) unless `DEVICE_ID` or NVS overrides it. The backend auto-registers the device on first contact and the app adds it automatically.

## Setting Wi-Fi from the app

Wi-Fi is configured through the guided setup workflow:

- **Guided setup hotspot** - when no Wi-Fi is saved or joining the saved network fails twice (for example after a router password change), the ESP32 starts a temporary access point named `Compressor_Monitor_Setup` (configurable with `SETUP_AP_SSID`) at `http://192.168.4.1`. Join it on the phone; the app detects the hotspot and opens the guided setup screen automatically. Scan and pick your network (or type the name) and enter the password: the ESP32 tests and saves the credentials to NVS. On success (v2.4.2+) it reports `lastApplyStatus: "applied"` and holds the hotspot open for 8 seconds so the app can show a green **Wi-Fi connected** success message, then closes the hotspot after joining. If the attempt fails it stays in setup mode, keeps the hotspot open, and reports `lastError` through `GET /api/status` to the setup screen. The hotspot is open unless `SETUP_AP_PASSWORD` (8-63 characters) is set in `CompressorMonitorNet.ino`. `GET /api/scan` lists nearby networks the ESP32 can see so the app can fill the exact SSID. A failed join reports whether the network was visible in the scan, its signal/channel, and whether the password was rejected. If the scan does not show your network, the ESP32 cannot see it on a band it supports.
- **Reconfigure an online device** - from Dashboard → **Setup & connection** → **Change Wi-Fi**, enter the new network and tap **Send new Wi-Fi to ESP32**. The backend queues the request (`POST /api/devices/:id/wifi`) and returns `applied`/`failed` from the device ACK; the firmware tests the candidate while keeping the previous connection, persists NVS only after reaching the backend, and rolls back on failure. The app shows confirmed success. **Open setup hotspot on ESP32** remains available as a fallback and opens `Compressor_Monitor_Setup` alongside the current station connection until credentials are applied, then closes the AP.

Credentials saved from either path are stored in NVS and override the compile-time `WIFI_SSID`/`WIFI_PASSWORD` on later boots.

## What the firmware measures

Only these values are measured, per channel:

- `measuredRmsVoltage` / `measuredRmsVoltage2` — raw RMS across that CT's burden resistor
- `correctedRmsVoltage` / `correctedRmsVoltage2` — noise-corrected burden RMS
- `current` / `current2` — `(correctedRMS / burden) × CT_RATIO × calibrationFactor`, with a 0.15 A noise threshold

Power, energy, and power factor are **not measured** and are never estimated. The measurement and calibration calculations are unchanged from `FINAL_WORKING.ino`.

## Unified history log

The networked sketch writes one shared row per measurement cycle to `/current_log_v2.csv` on the SD card:

```csv
Sequence,Timestamp_ISO,Date,Time,Measured_RMS_V,Corrected_RMS_V,Current_A,Measured_RMS_V_2,Corrected_RMS_V_2,Current_A_2
1,2026-12-16T10:24:31Z,2026-12-16,10:24:31,0.43210,0.42100,12.34,0.39800,0.38700,7.75
```

- One monotonically increasing sequence stream covers both channels, so the backend and phone stay contiguous.
- Only cycles where the clock is valid and at least one channel is healthy are written.
- If a single sensor faults, that channel's three fields are left empty and the other channel is still logged. Example: CT1 unplugged:
  `2,2026-12-16T10:24:32Z,2026-12-16,10:24:32,,,0.39900,0.38800,7.70`
- The legacy `/ct1_log.csv` and `/ct2_log.csv` files from `FINAL_WORKING.ino` are preserved on the SD card but are not synchronized.
- The sequence is reconciled on boot with the SD-card tail and NVS, so a power loss cannot reuse a sequence number.

## Timing and behavior

- Live `POST /api/devices/{id}/live` once per measurement cycle (about every 1 s; both channels, optional fields for a faulted channel).
- Sync poll `GET /api/devices/{id}/sync/request` about every 3 s; batches cap at 100 records.
- Wi-Fi provisioning poll `GET /api/devices/{id}/wifi-config` about every 5 s; setup hotspot status/API served locally while the AP is active.
- Heartbeat `POST /api/devices/{id}/heartbeat` every 15 s while the RTC clock is invalid.
- DS3231 is treated as UTC; SNTP (`pool.ntp.org`, `time.google.com`) corrects it after Wi-Fi connects and resyncs every 6 hours.
- If the RTC is invalid (never set or lost power), history logging pauses instead of writing fabricated timestamps.
- An ACK is persisted to NVS only after the phone confirms its SQLite commit. SD rows are never deleted automatically.
- Reset the device or send `1` / `2` on Serial (115200 baud) with zero primary current on that channel to recalibrate CT1 / CT2.

See [`../docs/ESP32_INTEGRATION.md`](../docs/ESP32_INTEGRATION.md) for the full protocol, configuration keys, and failure behavior.

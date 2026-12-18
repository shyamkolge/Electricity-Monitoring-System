# Compressor Current Monitor

ESP32-based compressor current monitoring with a relay backend and an Expo mobile app. The firmware measures two independent SCT-013 channels (CT1 on GPIO 34, CT2 on GPIO 35); its measurement physics are unchanged, and no power/energy/power-factor values are invented.

This is a **single-user, login-free** build: there is no login, no account, no device token, and no organization. The backend is hosted on Render at **https://electricity-monitoring-system-0sfu.onrender.com** (REST over HTTPS, live updates at **wss://electricity-monitoring-system-0sfu.onrender.com/ws**). This URL is fixed in the app; there is no in-app control to change it. Flash the ESP32 with that backend URL, and open the app. On first launch the app opens a two-step **setup guide** (Wi-Fi → monitor online check) so the customer configures Wi-Fi in one place. For first-time setup, power on the ESP32, join its temporary `Compressor_Monitor_Setup` hotspot, and enter your Wi-Fi name and password; the app detects the hotspot automatically. The same guide can be reopened later from the Dashboard's **Wi-Fi & setup** card, and **Change Wi-Fi** there opens the Wi-Fi screen directly. On success the app shows a green **Wi-Fi connected** card once the monitor verifies and saves the network (firmware 2.4.2+). For an already-online ESP32, **Change Wi-Fi** sends the new network through the backend to the monitor directly (**Update Wi-Fi**), without joining a hotspot or switching the phone's Wi-Fi; **Use setup hotspot** remains available as a fallback.

```
Live:     ESP32 ──HTTP──▶ backend ──WebSocket──▶ Expo app (in-memory only)
History:  ESP32 SD card ──HTTP──▶ backend relay ──HTTP/WS──▶ Expo app SQLite
```

The backend never stores historical readings. The SD card is the source, the phone's SQLite database is the destination, and the device is only acknowledged after the phone has committed the rows.

## Repository layout

| Path | Contents |
| --- | --- |
| `backend/` | Express 5 + `ws` relay, auto-registered device list, sync coordinator. See [`backend/README.md`](backend/README.md). |
| `app/` | Expo SDK 58 client: dashboard, local history, sync UI. See [`app/README.md`](app/README.md). |
| `esp32/FINAL_WORKING.ino` | Original dual-channel firmware, unmodified. Measures CT burden RMS voltage + current on both channels. |
| `esp32/CompressorMonitorNet/` | Networked dual-channel firmware: same measurement/calibration code plus Wi-Fi, live reporting, and unified SD-card history sync. See [`esp32/README.md`](esp32/README.md). |
| `docs/ESP32_INTEGRATION.md` | Firmware interface specification and failure behavior. |

## Quick start

The app connects to the hosted backend by default, so only the app is required:

```bash
# mobile app — points at https://electricity-monitoring-system-0sfu.onrender.com
cd app
npm install
npx expo start
```

The app is fixed to the hosted backend and derives `wss://electricity-monitoring-system-0sfu.onrender.com/ws` automatically. Its first-launch setup guide covers ESP32 Wi-Fi and device check-in. The local backend below is optional and only useful for backend development/testing (for example with the simulator); the app has no in-app setting to point at it:

```bash
cd backend
npm install
copy .env.example .env
npm start   # http://localhost:3000
```

The local backend listens on port `3000` by default (`PORT` on Render). The setup guide can be reopened from **Wi-Fi & setup** on the Dashboard. Render free instances sleep when idle; the first request or WebSocket reconnect may take a while to wake the service.

No device needs to be created. The firmware derives a stable device ID from the ESP32 chip, and the backend registers it on first contact. The app adds it automatically.

Optional fake device for local testing (no credentials needed):

```bash
cd backend
npm run simulate
```

## Live vs history

| | Live | History |
| --- | --- | --- |
| Transport | ESP32 `POST /api/devices/:id/live` → backend → WebSocket | ESP32 ⇄ backend ⇄ app REST |
| Stored on backend | No (RAM only) | No (RAM relay only) |
| Stored on phone | No | Yes, SQLite |
| Source of truth | Firmware measurement | ESP32 SD card |
| Confirmation | — | App ACKs only after SQLite commit |

## Measured values

Only these are real, for each of the two CT channels:

- `measuredRmsVoltage` / `measuredRmsVoltage2` — RMS across each channel's 22 Ω CT burden resistor (GPIO 34 / GPIO 35)
- `correctedRmsVoltage` / `correctedRmsVoltage2` — noise-corrected burden RMS
- `current` / `current2` — `(correctedRMS / burden) × CT ratio × calibration`

A faulted channel is stored as unavailable (`null`); the other channel continues normally. Power, energy, and power factor are **not measured** and are shown as unavailable everywhere.

## Verification

```bash
cd backend && npm test     # 17 integration tests
cd app && npx tsc --noEmit
cd app && npx expo lint
cd esp32/CompressorMonitorNet && arduino-cli compile --fqbn esp32:esp32:esp32 .
```

## Firmware status

- `esp32/FINAL_WORKING.ino` remains the untouched measurement reference.
- `esp32/CompressorMonitorNet/` is the networked dual-channel firmware: same measurement and calibration code plus unified CSV v2 sequence numbers, UTC/SNTP timing, Wi-Fi/TLS, guided setup-hotspot provisioning (NVS persistence and rollback), live reporting, and SD-card history sync. See [`esp32/README.md`](esp32/README.md).
- The protocol and failure behavior are documented in [`docs/ESP32_INTEGRATION.md`](docs/ESP32_INTEGRATION.md).

## Security note

There is no authentication by design, for personal use on a trusted network. Do not expose the backend port or the open ESP32 setup hotspot to the internet. Pending Wi-Fi passwords are held only in backend RAM until the ESP32 applies/rejects them and are never returned to the app, written to `registry.json`, logged, or broadcast over WebSocket; applied credentials are persisted in ESP32 NVS (and roll back on failure). Set `SETUP_AP_PASSWORD` in `CompressorMonitorNet.ino` to require WPA2 on the `Compressor_Monitor_Setup` hotspot (open by default).

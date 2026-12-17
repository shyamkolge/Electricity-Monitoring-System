# Compressor Current Monitor

ESP32-based compressor current monitoring with a relay backend and an Expo mobile app. The firmware measures two independent SCT-013 channels (CT1 on GPIO 34, CT2 on GPIO 35); its measurement physics are unchanged, and no power/energy/power-factor values are invented.

This is a **single-user, LAN-only** build: there is no login, no account, no device token, and no organization. Start the backend, flash the ESP32 with the backend URL (and optionally initial Wi-Fi), and open the app. For first-time setup, power on the ESP32, join its temporary `Compressor_Monitor_Setup` hotspot, and the app detects it and opens the guided setup screen where you enter your Wi-Fi name and password. While the ESP32 is online, the Dashboard's **ESP32 Wi-Fi** card can change its Wi-Fi through the backend or ask it to reopen the setup hotspot.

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

```bash
# terminal 1 — backend
cd backend
npm install
copy .env.example .env
npm start

# terminal 2 — mobile app
cd app
npm install
npx expo start
```

The backend listens on port `3000` by default. On a physical phone, open the Dashboard and set **Backend connection** to `http://<computer-LAN-IP>:3000`; the app remembers it.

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
- `esp32/CompressorMonitorNet/` is the networked dual-channel firmware: same measurement and calibration code plus unified CSV v2 sequence numbers, UTC/SNTP timing, Wi-Fi/TLS, app-driven Wi-Fi provisioning (backend relay + local setup hotspot, NVS persistence and rollback), live reporting, and SD-card history sync. See [`esp32/README.md`](esp32/README.md).
- The protocol and failure behavior are documented in [`docs/ESP32_INTEGRATION.md`](docs/ESP32_INTEGRATION.md).

## Security note

There is no authentication by design, for personal use on a trusted network. Do not expose the backend port or the open ESP32 setup hotspot to the internet. Pending Wi-Fi passwords are held only in backend RAM until the ESP32 applies/rejects them and are never returned to the app, written to `registry.json`, logged, or broadcast over WebSocket; applied credentials are persisted in ESP32 NVS (and roll back on failure). Set `SETUP_AP_PASSWORD` in `esp32_secrets.h` to require WPA2 on the `Compressor_Monitor_Setup` hotspot (open by default).

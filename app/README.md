# Compressor Monitor — Mobile App

Expo (SDK 58) + Expo Router mobile client for the ESP32 compressor current monitor.

The app is **single-user and login-free**. It talks to the backend directly; there is no account, token, or sign-in screen.

The app has two independent data paths:

- **Live** - backend pushes each reading over WebSocket as soon as the ESP32 reports it (about once per second); the Dashboard current values refresh immediately. Nothing is stored in SQLite.
- **History** — the ESP32's SD card is the source, the backend is a relay, and this phone's SQLite database is the only destination.

Historical readings are never stored on the backend. The phone only ACKs a batch after the SQLite transaction has committed.

## Screens

| Screen | Purpose |
| --- | --- |
| First-time setup guide | Opens automatically on first launch (before the tabs): **Set up your monitor** has two steps, Wi-Fi setup and then waiting for the monitor to come online. **Set up later** skips to the Dashboard; completion is stored on the phone. |
| Dashboard | Live Channel 1 / Channel 2 current, dual-line trend for both channels, connectivity, plain-language alerts, and a collapsed **Device info** section (last reading, RMS values, monitor and SD-card status, with an explicit "not measured" note for power/energy/PF). The **Wi-Fi & setup** card has **Change Wi-Fi** and **Setup guide**. |
| Wi-Fi setup | A single flow used by the guide and by **Change Wi-Fi**. For an online monitor, the **Change Wi-Fi** screen (with **Update Wi-Fi** and a **Use setup hotspot** fallback) sends the new network through the backend while the phone stays on its normal Wi-Fi. For a first-time or offline monitor, it walks through joining the setup hotspot, picking or typing the home Wi-Fi, and **Connect monitor**. Both paths confirm with a **Wi-Fi connected** card. |
| History | Local SQLite only: **Current trend** dual-line chart (hourly/daily averages with time or date axis), Channel 1 / Channel 2 average, min and max tiles, expandable **Daily & weekly averages** and **Saved readings** lists, CSV export for both channels. |
| Sync | **Download history** with progress, **Sync now**, **Resume automatically**, **Saved on this phone** / **On the monitor** totals, and a collapsed **Sync details** section (last sync, latest reading, SD-card status, free space). |

There is no separate account or login screen. The backend URL is fixed to the hosted service `https://electricity-monitoring-system-0sfu.onrender.com` (`API_URL` in `src/constants/config.ts`); the app never asks for or accepts a backend address. On first launch the **First-time setup guide** walks the customer through connecting the monitor to Wi-Fi and waiting for it to check in. The Wi-Fi setup screen also opens automatically when the phone is joined to the monitor's `Compressor_Monitor_Setup` hotspot. When a monitor is already online, Dashboard **Change Wi-Fi** sends the new network through the backend while the phone stays on its normal Wi-Fi. When the monitor sends its first reading it appears on the Dashboard automatically.

## First-time setup guide

The guide is shown full-screen until it is finished or skipped. Completion is stored on the phone (`compressor.onboarding.v1`), so later launches open the Dashboard directly. The backend URL is fixed by the app and is not shown as an editable field.

1. **Wi-Fi step** - power on the monitor. When it has no saved Wi-Fi it creates `Compressor_Monitor_Setup`. Join that network in the phone's Wi-Fi settings; the step polls `http://192.168.4.1/api/status` every 2.5 seconds and enables the form once the setup hotspot is detected. Enter the Wi-Fi name and password (or tap **Scan nearby networks** to pick from the monitor's list) and tap **Connect monitor**. When the monitor verifies and saves the network, the screen shows a green **Wi-Fi connected** success message. If a monitor is already online, the step instead shows the **Change Wi-Fi** form: send the new network through the backend without joining a hotspot, with **Use setup hotspot** as a fallback.
2. **Finish step** - rejoin the normal Wi-Fi on the phone so it can reach the hosted service. The step checks every 3 seconds and shows **Monitor is online** as soon as the monitor checks in. **Finish setup** opens the Dashboard; the guide can be finished even if the monitor has not appeared yet.

**Set up later** (top right) marks setup as complete and opens the Dashboard immediately. Reopen the flow any time from the Dashboard's **Wi-Fi & setup** card with **Change Wi-Fi** (direct update for an online monitor or hotspot fallback) or **Setup guide**. There is no separate manual Wi-Fi card.

## Customer setup workflow

1. **Power on the ESP32.** If it has no saved Wi-Fi (or cannot join its saved network twice), it starts configuration mode and creates its own temporary Wi-Fi network named `Compressor_Monitor_Setup` (configurable with `SETUP_AP_SSID`; open unless `SETUP_AP_PASSWORD` is set).
2. **Join `Compressor_Monitor_Setup`** in the phone's Wi-Fi settings.
3. **Follow the app's setup guide.** The Wi-Fi step polls `http://192.168.4.1/api/status`, detects `setupMode: true`, and enables the credential form. The standalone guided screen also opens automatically outside the setup guide when the hotspot is detected.
4. **Enter the Wi-Fi name and password** - or tap **Scan nearby networks** (`GET http://192.168.4.1/api/scan`) and pick your network - then tap **Connect monitor** (`POST http://192.168.4.1/api/wifi`). If the scan does not show your network, use the name exactly as shown in the phone's Wi-Fi list.
5. **The ESP32 tests and saves the credentials** in non-volatile memory (NVS). On success (firmware 2.4.2+) it reports `lastApplyStatus: "applied"` and holds the setup hotspot open for 8 seconds, so the app shows a green **Wi-Fi connected** success message before the hotspot closes and the ESP32 continues on the customer's Wi-Fi. On failure it keeps the hotspot open, restores any previous credentials, and reports `lastError` back to the setup screen so the old network is never mistaken for success.
6. **Rejoin the normal Wi-Fi on the phone.** The setup guide's check-in step waits for the ESP32 on the backend; once it arrives online, a green success message confirms it and live readings appear on the Dashboard automatically. Normal monitoring/sync starts.

### Change Wi-Fi to another network (online monitor)

1. On the Dashboard, tap **Change Wi-Fi** in **Wi-Fi & setup**. While the monitor is online, the screen shows **Change Wi-Fi** with a short form - no hotspot is needed and the phone stays on its normal Wi-Fi.
2. Enter the new Wi-Fi name and password and tap **Update Wi-Fi**. The app queues the request on the backend (`POST /api/devices/:id/wifi`); the password is held only in backend RAM until the monitor acknowledges the result.
3. The monitor picks up the request on its next config poll (about 5 seconds), tests the new network while keeping the previous connection, and acknowledges applied or failed. The screen shows friendly progress messages as it goes.
4. On success the app shows the green **Wi-Fi connected** card ("<monitor> is now connected to <network>") and refreshes the Dashboard; the monitor has saved the new network and switched to it. On failure the monitor restores the previous network and the screen shows a plain-language reason so the network name or password can be corrected and retried.

If an online monitor needs the hotspot instead, or the monitor is offline/never configured, tap **Use setup hotspot** (or join `Compressor_Monitor_Setup`) and follow the local hotspot steps above. The local hotspot flow is the only option when the monitor has no saved Wi-Fi.

Sending an open network is allowed by leaving the password empty. Passwords must be 8-63 characters otherwise.

## Screen support

The app is portrait-first and adapts from 320 px-wide phones through large phones and tablets:

- Content is capped at 800 px and centered, with tighter side padding below 360 px.
- Header actions move below the title below 390 px; long titles and subtitles wrap or truncate to two lines.
- Current readings, KPI tiles, history rows, custom date fields, chart legends and chart ticks wrap or stack on narrow widths instead of overflowing.
- All screens scroll inside the safe area; forms stay usable with the keyboard open on both iOS and Android, and bottom padding clears the tab bar on notched/gesture-navigation phones.
- Dark mode and larger system font sizes are supported, with large numeric readouts and chart axis labels capped so the layout stays legible.

## Requirements

- Node.js 20+
- Expo Go or a development build (SDK 58)
- A backend — the hosted Render backend `https://electricity-monitoring-system-0sfu.onrender.com` is used by default, or run locally — see `../backend/README.md`

## Getting started

```bash
cd app
npm install
npx expo start
```

Then choose Android, iOS, or web in the Expo CLI.

### Build an installable Android APK

The `preview` profile in `eas.json` builds an internal-distribution **APK** (`app.json` sets the Android package `com.shyamkolge.compressormonitor` and allows cleartext traffic so the phone can reach the ESP32 setup hotspot at `http://192.168.4.1`):

```bash
cd app
npx eas-cli build -p android --profile preview
```

The CLI prints a download link when the cloud build finishes. Open it on the phone (allow install from unknown sources when prompted) or install with `adb install path\to\build.apk`. For a Play Store bundle use `--profile production` instead.

### Backend URL

The app is fixed to the hosted backend — there is no in-app setting to change or enter a backend address:

| Target | URL |
| --- | --- |
| Hosted REST base | `https://electricity-monitoring-system-0sfu.onrender.com` |
| Hosted live WebSocket | `wss://electricity-monitoring-system-0sfu.onrender.com/ws` |

`API_URL` in `src/constants/config.ts` holds the fixed address. `buildWebSocketUrl()` maps `https://` to `wss://` and always targets `/ws` on the same host. On Render the backend listens on `PORT`, accepts CORS from any origin, and upgrades `/ws` on the same HTTPS service; free instances may sleep, so the first request or WebSocket reconnect can take a while to wake it. For backend development, point the firmware's `API_BASE_URL` at a local backend instead; the app itself always uses the hosted service.

## Data model (local SQLite)

Database name: `compressor.db` (`src/db/migrations.ts`, schema version 3).

```sql
CREATE TABLE sensor_readings (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id              TEXT    NOT NULL,
  sequence_number        INTEGER NOT NULL,
  timestamp              TEXT    NOT NULL,   -- normalized UTC ISO 8601
  measured_rms_voltage   REAL,               -- CT1 (GPIO 34), nullable on fault
  corrected_rms_voltage  REAL,
  current                REAL,
  measured_rms_voltage_2 REAL,               -- CT2 (GPIO 35), nullable on fault
  corrected_rms_voltage_2 REAL,
  current_2              REAL,
  created_at             TEXT    NOT NULL,
  UNIQUE (device_id, sequence_number)
);

CREATE TABLE sync_metadata (
  device_id                   TEXT PRIMARY KEY,
  last_received_sequence      INTEGER NOT NULL DEFAULT 0,
  last_acknowledged_sequence  INTEGER NOT NULL DEFAULT 0,
  last_sync_timestamp         TEXT,
  sync_status                 TEXT NOT NULL DEFAULT 'idle',
  failed_attempts             INTEGER NOT NULL DEFAULT 0,
  last_error                  TEXT,
  updated_at                  TEXT
);
```

Indexes cover `(device_id, timestamp)` and `(device_id, sequence_number)`.

`UNIQUE (device_id, sequence_number)` is the idempotency guard: re-delivered batches after a crash are inserted with `INSERT OR IGNORE` and skipped. A record must contain a complete CT1 channel (`measured_rms_voltage`, `corrected_rms_voltage`, `current`), a complete CT2 channel, or both; a faulted channel is stored as `NULL` instead of `0`.

## How sync works

`src/services/sync-engine.ts` drives the loop; `src/hooks/use-device-sync.ts` exposes it to the UI.

1. Read `last_acknowledged_sequence` for the device.
2. `POST /sync/start` on the backend.
3. Poll `GET /sync/batches` for the next device batch.
4. `INSERT OR IGNORE` the batch and wait for the transaction to commit.
5. `POST /sync/ack` only after the commit.
6. Persist the acknowledged sequence in `sync_metadata`.
7. Repeat until the backend reports `complete`, or the run times out (`75 s` default) and is left resumable.

Guarantees:

- **Resume** from the last committed ACK, including after an app kill or backend restart.
- **Idempotent** re-delivery via the unique `(device_id, sequence_number)` constraint.
- **Partial failure** handling: a failed insert is not ACKed, so the device keeps the record.
- **No premature ACK**: the backend never tells the device a batch is safe before SQLite commits.
- **Backpressure/retry**: transient network errors mark the session failed/waiting, not synced.

Auto-resume only fires when the previous local status is `syncing` (an interrupted run). A timed-out or waiting session stays manual to avoid retry loops.

## CSV export

History → **Export** writes a file to the app cache and opens the system share sheet:

```csv
Device_ID,Sequence,Date,Time,CT1_Measured_RMS_V,CT1_Corrected_RMS_V,CT1_Current_A,CT2_Measured_RMS_V,CT2_Corrected_RMS_V,CT2_Current_A
cmp_...,1043,2026-12-16,10:24:32,0.43300,0.42200,12.40,0.39800,0.38700,7.70
```

A faulted channel's three cells are left empty. The column order mirrors the firmware's unified `/current_log_v2.csv` log so exported files can be compared row by row.

On web (or when sharing is unavailable) the file path is shown in an alert instead.

## Project layout

```
src/
  app/                Expo Router routes: _layout, index (dashboard), history, sync
  components/         Onboarding/setup flow, cards, chart, shared UI primitives
  components/ui/      Button, text field, inline message, screen header, card, collapsible, tiles
  constants/          Theme tokens and API defaults
  db/                 Migrations, readings queries/summaries/CSV, sync metadata
  hooks/              use-device-sync, theme/color-scheme
  lib/                Formatting and date helpers
  providers/          Devices, WebSocket, live merge
  services/           REST client, reconnecting WebSocket, sync engine, storage
  types/              Backend/WS payload types
```

## Checks

```bash
npx tsc --noEmit
npx expo lint
```

## Limitations

- The firmware measures CT burden RMS voltage and derived current on two independent channels (GPIO 34 and GPIO 35) only. Power, energy, and power factor are intentionally shown as unavailable rather than estimated; a faulted channel is shown as `--` / unavailable.
- The backend keeps live history and sync sessions in memory. Restarting it clears live history and requires the phone to start a new sync session; no historical data is lost.
- Historical sync requires the networked ESP32 sketch in `esp32/CompressorMonitorNet/`; the protocol is documented in [`../docs/ESP32_INTEGRATION.md`](../docs/ESP32_INTEGRATION.md).
- The backend and setup hotspot have no authentication; the app and backend must stay on a trusted network. Pending Wi-Fi passwords are kept only in backend RAM until the ESP32 ACKs; the firmware stores applied credentials in NVS and rolls back failed candidate networks.

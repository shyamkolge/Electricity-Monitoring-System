import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { API_URL, LOCAL_SETUP_API_URL, SETUP_HOTSPOT_SSID } from '@/constants/config';
import { friendlyWifiFailure, validateWifiCredentials } from '@/lib/wifi';
import { useApp } from '@/providers/app-provider';
import { ApiClient } from '@/services/api';
import type { LocalSetupStatus } from '@/types/api';

const LOCAL_SETUP_TIMEOUT_MS = 4_000;
const SETUP_POLL_MS = 2_500;

export type SetupNotice = {
  kind: 'info' | 'error' | 'success';
  text: string;
};

type SubmittedAttempt = {
  ssid: string;
  deviceId: string;
  deviceName: string | null;
  baselineLastSeenAt: string | null;
  supportsLocalApplyStatus: boolean;
};

/** Firmware 2.4.2+ reports `lastApplyStatus: "applied"` before closing the hotspot. */
function supportsLocalApplyStatus(version: string | undefined): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? '');
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (major !== 2) return major > 2;
  if (minor !== 4) return minor > 4;
  return patch >= 2;
}

/**
 * Shared state for the ESP32 local setup hotspot flow:
 *  - polls http://192.168.4.1/api/status while the phone is on the hotspot,
 *  - sends credentials and reports join progress / ESP32 errors,
 *  - shows a confirmed success once the ESP32 reports `lastApplyStatus: "applied"`
 *    (with a backend fallback for older firmware once the hotspot closes),
 *  - requests setup mode for an already-online device so its Wi-Fi can be
 *    reconfigured for a different network.
 */
export function useLocalWifiSetup() {
  const { api, selectedDevice, refreshDevices } = useApp();
  const localApi = useMemo(
    () => new ApiClient(LOCAL_SETUP_API_URL, LOCAL_SETUP_TIMEOUT_MS),
    [],
  );
  const backendApi = useMemo(() => new ApiClient(API_URL, LOCAL_SETUP_TIMEOUT_MS), []);

  const [status, setStatus] = useState<LocalSetupStatus | null>(null);
  const [reachable, setReachable] = useState(false);
  const [checking, setChecking] = useState(true);
  const [notice, setNotice] = useState<SetupNotice | null>(null);
  const [sending, setSending] = useState(false);
  const [submitted, setSubmitted] = useState<SubmittedAttempt | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [requestingSetup, setRequestingSetup] = useState(false);
  const localFailuresRef = useRef(0);

  useEffect(() => {
    if (confirmed) return;
    let active = true;
    let inFlight = false;

    const confirmSuccess = (text: string, refresh = false) => {
      if (!active) return;
      setConfirmed(true);
      setNotice((current) =>
        current?.kind === 'success' && current.text === text
          ? current
          : { kind: 'success', text },
      );
      if (refresh) void refreshDevices();
    };

    const check = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const next = await localApi.getSetupStatus();
        if (!active) return;
        localFailuresRef.current = 0;
        setStatus(next);
        setReachable(next.setupMode);
        setChecking(false);

        const friendlyError = friendlyWifiFailure(next.lastError);
        if (friendlyError) {
          setNotice((current) =>
            current?.kind === 'error' && current.text === friendlyError
              ? current
              : { kind: 'error', text: friendlyError },
          );
          // The device stays in setup mode after a failed local attempt. Stop
          // any fallback confirmation for this attempt so reconnecting the old
          // network can never be mistaken for success.
          if (submitted) setSubmitted(null);
          return;
        }
        if (!submitted) return;

        if (next.lastApplyStatus === 'applied') {
          const label = submitted.deviceName ?? 'Your monitor';
          // The phone may still be on the setup hotspot, so don't call the
          // backend from here; the Dashboard/check-in refreshes once the phone
          // is back on normal Wi-Fi.
          confirmSuccess(`${label} is connected to ${submitted.ssid}.`);
          return;
        }

        if (next.connecting && next.staConnected) {
          setNotice((current) =>
            current?.kind === 'success'
              ? current
              : {
                  kind: 'info',
                  text: `Joined ${submitted.ssid}. Checking the connection...`,
                },
          );
        } else if (next.connecting) {
          setNotice((current) =>
            current?.kind === 'success'
              ? current
              : { kind: 'info', text: `Connecting to ${submitted.ssid}...` },
          );
        }
      } catch {
        if (!active) return;
        setStatus(null);
        setReachable(false);
        setChecking(false);
        if (!submitted) return;

        localFailuresRef.current += 1;
        // The hotspot can briefly drop while the radio switches channel; wait
        // for a second failed poll before treating it as closed.
        if (localFailuresRef.current < 2) return;

        if (submitted.supportsLocalApplyStatus) {
          // Firmware 2.4.2+ confirms local apply through lastApplyStatus. If
          // the hotspot closure happened before a poll saw it, never guess
          // success from backend activity (the old network may have reconnected).
          setNotice((current) =>
            current?.kind === 'success'
              ? current
              : {
                  kind: 'info',
                  text: 'The setup hotspot closed. Rejoin your normal Wi-Fi on this phone to see live readings.',
                },
          );
          return;
        }

        setNotice((current) =>
          current?.kind === 'success'
            ? current
            : {
                kind: 'info',
                text: 'The setup hotspot closed. Checking the connection...',
              },
        );

        try {
          const result = await backendApi.listDevices();
          if (!active) return;
          const device = result.devices.find((item) => item.id === submitted.deviceId);
          if (!device || device.connectivity.status !== 'online') return;

          const lastSeenMs = device.connectivity.lastSeenAt
            ? Date.parse(device.connectivity.lastSeenAt)
            : 0;
          const serverNowMs = result.serverTime ? Date.parse(result.serverTime) : Date.now();
          const baselineMs = submitted.baselineLastSeenAt
            ? Date.parse(submitted.baselineLastSeenAt)
            : 0;
          const fresh = lastSeenMs > 0 && serverNowMs - lastSeenMs <= 8_000;
          const newerThanBaseline = baselineMs === 0 || lastSeenMs > baselineMs;

          if (!fresh || !newerThanBaseline) return;
          confirmSuccess(`${device.name} is online on ${submitted.ssid}.`, true);
        } catch {
          // The phone may still be switching back from the hotspot; retry.
        }
      } finally {
        inFlight = false;
      }
    };

    void check();
    const timer = setInterval(() => void check(), SETUP_POLL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [backendApi, confirmed, localApi, refreshDevices, submitted]);

  const sendCredentials = useCallback(
    async (ssidValue: string, passwordValue: string) => {
      if (sending || confirmed) return false;
      const validation = validateWifiCredentials(ssidValue, passwordValue);
      if (validation) {
        setNotice({ kind: 'error', text: validation });
        return false;
      }
      if (!reachable || !status) {
        setNotice({
          kind: 'error',
          text: `Join ${status?.setupApSsid || SETUP_HOTSPOT_SSID} in this phone's Wi-Fi settings first.`,
        });
        return false;
      }

      const targetSsid = ssidValue.trim();
      const knownDevice = selectedDevice?.id === status.deviceId ? selectedDevice : null;
      const attempt: SubmittedAttempt = {
        ssid: targetSsid,
        deviceId: status.deviceId,
        deviceName: knownDevice?.name ?? null,
        baselineLastSeenAt: knownDevice?.connectivity.lastSeenAt ?? null,
        supportsLocalApplyStatus: supportsLocalApplyStatus(status.firmwareVersion),
      };

      setSending(true);
      setNotice(null);
      setConfirmed(false);
      try {
        await localApi.sendSetupWifi({ ssid: targetSsid, password: passwordValue });
        localFailuresRef.current = 0;
        setSubmitted(attempt);
        setNotice({
          kind: 'info',
          text: `Connecting to ${targetSsid}...`,
        });
        return true;
      } catch {
        setNotice({
          kind: 'error',
          text: `Couldn't send the Wi-Fi details. Make sure this phone is still connected to ${status.setupApSsid || SETUP_HOTSPOT_SSID}, then try again.`,
        });
        return false;
      } finally {
        setSending(false);
      }
    },
    [confirmed, localApi, reachable, selectedDevice, sending, status],
  );

  const requestSetupHotspot = useCallback(async () => {
    if (requestingSetup) return;
    const device = selectedDevice;
    if (!device) {
      setNotice({
        kind: 'error',
        text: 'No monitor has connected yet. A new monitor already shows its setup hotspot.',
      });
      return;
    }
    if (device.disabled) {
      setNotice({
        kind: 'error',
        text: 'This monitor is disabled. Contact your administrator to re-enable it.',
      });
      return;
    }

    setRequestingSetup(true);
    setNotice(null);
    setSubmitted(null);
    setConfirmed(false);
    localFailuresRef.current = 0;
    try {
      await api.requestWifiSetupMode(device.id);
      setNotice({
        kind: 'info',
        text: `Setup hotspot requested. It opens in about 5 seconds - join ${SETUP_HOTSPOT_SSID} from your phone's Wi-Fi settings.`,
      });
    } catch {
      setNotice({
        kind: 'error',
        text: "Couldn't request the setup hotspot. Check your internet connection and try again.",
      });
    } finally {
      setRequestingSetup(false);
    }
  }, [api, requestingSetup, selectedDevice]);

  return {
    status,
    reachable,
    checking,
    notice,
    sending,
    confirmed,
    submitting: sending || requestingSetup,
    requestingSetup,
    submittedSsid: submitted?.ssid ?? null,
    hotspotName: status?.setupApSsid || SETUP_HOTSPOT_SSID,
    sendCredentials,
    requestSetupHotspot,
  };
}

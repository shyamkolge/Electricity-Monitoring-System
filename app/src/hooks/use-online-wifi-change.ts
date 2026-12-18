import { useCallback, useEffect, useState } from 'react';

import type { SetupNotice } from '@/hooks/use-local-wifi-setup';
import { friendlyWifiFailure, validateWifiCredentials } from '@/lib/wifi';
import { useApp } from '@/providers/app-provider';
import type { DeviceView } from '@/types/api';

const PROVISION_POLL_MS = 2_500;

type BackendAttempt = {
  requestId: string;
  deviceId: string;
  deviceName: string;
  ssid: string;
};

/**
 * Changes the Wi-Fi network of an already-online ESP32 through the backend.
 * The phone stays on its normal internet connection (no setup hotspot), the
 * backend queues the credentials in memory, and the ESP32 picks them up on its
 * next config poll, tests them, and acknowledges applied/failed.
 */
export function useOnlineWifiChange(device: DeviceView | null) {
  const { api, refreshDevices } = useApp();
  const [submitting, setSubmitting] = useState(false);
  const [attempt, setAttempt] = useState<BackendAttempt | null>(null);
  const [submittedSsid, setSubmittedSsid] = useState<string | null>(null);
  const [notice, setNotice] = useState<SetupNotice | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    if (!attempt || confirmed) return;
    let active = true;
    let inFlight = false;

    const check = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = await api.getWifiStatus(attempt.deviceId);
        if (!active) return;
        const wifi = result.wifi;
        if (!wifi || wifi.requestId !== attempt.requestId) return;

        if (wifi.status === 'applied') {
          setConfirmed(true);
          setNotice({
            kind: 'success',
            text: `${attempt.deviceName} is now connected to ${attempt.ssid}.`,
          });
          void refreshDevices();
          return;
        }
        if (wifi.status === 'failed') {
          setAttempt(null);
          const reason = friendlyWifiFailure(wifi.message);
          setNotice({
            kind: 'error',
            text:
              reason ??
              `Couldn't connect to ${attempt.ssid}. Check the network name and password, then try again.`,
          });
          return;
        }
        if (wifi.status === 'delivered') {
          setNotice((current) =>
            current?.kind === 'error'
              ? current
              : {
                  kind: 'info',
                  text: `${attempt.deviceName} is testing ${attempt.ssid}...`,
                },
          );
          return;
        }
        setNotice((current) =>
          current?.kind === 'error'
            ? current
            : {
                kind: 'info',
                text: `Waiting for ${attempt.deviceName} to pick up the change...`,
              },
        );
      } catch {
        // A brief network blip on the phone; keep polling.
      } finally {
        inFlight = false;
      }
    };

    void check();
    const timer = setInterval(() => void check(), PROVISION_POLL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [api, attempt, confirmed, refreshDevices]);

  const sendWifi = useCallback(
    async (ssidValue: string, passwordValue: string) => {
      if (submitting || attempt || confirmed) return false;
      const validation = validateWifiCredentials(ssidValue, passwordValue);
      if (validation) {
        setNotice({ kind: 'error', text: validation });
        return false;
      }
      if (!device) {
        setNotice({
          kind: 'error',
          text: 'No monitor has connected yet. Use the setup hotspot to get started.',
        });
        return false;
      }
      if (device.disabled) {
        setNotice({
          kind: 'error',
          text: 'This monitor is disabled. Contact your administrator to re-enable it.',
        });
        return false;
      }
      if (device.connectivity.status !== 'online') {
        setNotice({
          kind: 'error',
          text: `${device.name} is offline right now. Wait for it to reconnect, or use the setup hotspot instead.`,
        });
        return false;
      }

      const targetSsid = ssidValue.trim();
      setSubmitting(true);
      setNotice(null);
      try {
        const result = await api.queueWifi(device.id, {
          ssid: targetSsid,
          password: passwordValue,
        });
        setSubmittedSsid(targetSsid);
        setAttempt({
          requestId: result.wifi.requestId,
          deviceId: device.id,
          deviceName: device.name,
          ssid: targetSsid,
        });
        setNotice({
          kind: 'info',
          text: `Wi-Fi details sent. Waiting for ${device.name} to respond...`,
        });
        return true;
      } catch {
        setNotice({
          kind: 'error',
          text: "Couldn't send the new Wi-Fi details. Check your internet connection and try again.",
        });
        return false;
      } finally {
        setSubmitting(false);
      }
    },
    [api, attempt, confirmed, device, submitting],
  );

  return {
    notice,
    submitting,
    busy: submitting || attempt !== null,
    confirmed,
    submittedSsid,
    sendWifi,
  };
}

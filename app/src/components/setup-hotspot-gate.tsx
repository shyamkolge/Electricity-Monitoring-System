import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { WifiSetupScreen } from '@/components/wifi-setup-screen';
import { LOCAL_SETUP_API_URL } from '@/constants/config';
import { useApp } from '@/providers/app-provider';
import { ApiClient } from '@/services/api';

const SETUP_DETECT_INTERVAL_MS = 2_500;
const SETUP_DETECT_TIMEOUT_MS = 3_000;

/**
 * Polls the ESP32's setup hotspot API. When the phone joins the hotspot the
 * device advertises `setupMode: true`, so the guided customer setup screen is
 * shown automatically without navigating. Dismissing it stays dismissed until
 * the phone leaves the hotspot (or a different device is detected).
 */
export function SetupHotspotGate({ children }: { children: ReactNode }) {
  const { wifiSetupOpen, openWifiSetup, closeWifiSetup, refreshDevices } = useApp();
  const localApi = useMemo(
    () => new ApiClient(LOCAL_SETUP_API_URL, SETUP_DETECT_TIMEOUT_MS),
    [],
  );
  const [dismissedDeviceId, setDismissedDeviceId] = useState<string | null>(null);
  const detectedDeviceIdRef = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    let inFlight = false;

    const detect = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const status = await localApi.getSetupStatus();
        if (!active) return;
        if (status.setupMode) {
          detectedDeviceIdRef.current = status.deviceId;
          if (status.deviceId !== dismissedDeviceId) {
            openWifiSetup();
          }
        } else {
          detectedDeviceIdRef.current = null;
          setDismissedDeviceId(null);
        }
      } catch {
        if (!active) return;
        // Not joined to the setup hotspot. Clear any dismissal so joining it
        // again reopens the guided setup screen.
        detectedDeviceIdRef.current = null;
        setDismissedDeviceId(null);
      } finally {
        inFlight = false;
      }
    };

    void detect();
    const timer = setInterval(() => void detect(), SETUP_DETECT_INTERVAL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [dismissedDeviceId, localApi, openWifiSetup]);

  if (!wifiSetupOpen) return <>{children}</>;

  return (
    <WifiSetupScreen
      onClose={() => {
        setDismissedDeviceId(detectedDeviceIdRef.current);
        closeWifiSetup();
        void refreshDevices();
      }}
    />
  );
}

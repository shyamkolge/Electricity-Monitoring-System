import { useSQLiteContext } from 'expo-sqlite';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { API_URL } from '@/constants/config';
import { ApiClient } from '@/services/api';
import { LiveSocket, type LiveSocketMessage } from '@/services/live-socket';
import { loadOnboardingComplete, saveOnboardingComplete } from '@/services/storage';
import type {
  DeviceConnectivity,
  DeviceHealth,
  DeviceView,
  LiveReading,
  LiveSnapshot,
  WsConnectionState,
} from '@/types/api';

type OnboardingStatus = 'loading' | 'required' | 'complete';

type AppContextValue = {
  api: ApiClient;
  apiUrl: string;
  hydrated: boolean;
  devices: DeviceView[];
  devicesLoading: boolean;
  devicesError: string | null;
  refreshDevices: () => Promise<void>;
  selectedDeviceId: string | null;
  selectedDevice: DeviceView | null;
  selectDevice: (deviceId: string) => void;
  wsState: WsConnectionState;
  wsError: string | null;
  lastLiveMessageAt: string | null;
  now: number;
  syncRefreshToken: number;
  onboardingStatus: 'loading' | 'required' | 'complete';
  completeOnboarding: () => Promise<void>;
  restartOnboarding: () => Promise<void>;
  wifiSetupOpen: boolean;
  openWifiSetup: () => void;
  closeWifiSetup: () => void;
};

const AppContext = createContext<AppContextValue | null>(null);

function replaceDevice(list: DeviceView[], next: DeviceView) {
  const index = list.findIndex((device) => device.id === next.id);
  if (index === -1) return [...list, next];
  const copy = [...list];
  copy[index] = next;
  return copy;
}

function mergeLiveReading(
  device: DeviceView,
  message: LiveSocketMessage,
): DeviceView {
  const reading = message.reading as LiveReading | undefined;
  if (!reading) return device;

  const liveMeta = (message.live ?? {}) as Partial<LiveSnapshot>;
  const history = [
    ...device.live.history,
    {
      timestamp: reading.timestamp,
      current: reading.current ?? null,
      measuredRmsVoltage: reading.measuredRmsVoltage ?? null,
      correctedRmsVoltage: reading.correctedRmsVoltage ?? null,
      current2: reading.current2 ?? null,
      measuredRmsVoltage2: reading.measuredRmsVoltage2 ?? null,
      correctedRmsVoltage2: reading.correctedRmsVoltage2 ?? null,
      receivedAt: reading.receivedAt,
    },
  ].slice(-90);

  return {
    ...device,
    connectivity: (message.connectivity as DeviceConnectivity) ?? device.connectivity,
    health: (message.health as DeviceHealth) ?? device.health,
    latestSequence: reading.sequence ?? device.latestSequence,
    wifiSsid: liveMeta.wifiSsid ?? device.wifiSsid,
    live: {
      ...device.live,
      ...liveMeta,
      latest: reading,
      history,
      receivedAt: reading.receivedAt,
      isStale: false,
    },
  };
}

export function AppProvider({ children }: { children: ReactNode }) {
  const db = useSQLiteContext();

  const [hydrated, setHydrated] = useState(false);
  const apiUrl = API_URL;
  const [devices, setDevices] = useState<DeviceView[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [wsState, setWsState] = useState<WsConnectionState>('idle');
  const [wsError, setWsError] = useState<string | null>(null);
  const [lastLiveMessageAt, setLastLiveMessageAt] = useState<string | null>(null);
  const [now, setNow] = useState<number>(() => Date.now());
  const [syncRefreshToken, setSyncRefreshToken] = useState(0);
  const [wifiSetupOpen, setWifiSetupOpen] = useState(false);
  const [onboardingStatus, setOnboardingStatus] = useState<OnboardingStatus>('loading');

  const completeOnboarding = useCallback(async () => {
    await saveOnboardingComplete(true);
    setOnboardingStatus('complete');
  }, []);

  const restartOnboarding = useCallback(async () => {
    await saveOnboardingComplete(false);
    setOnboardingStatus('required');
  }, []);

  const openWifiSetup = useCallback(() => setWifiSetupOpen(true), []);
  const closeWifiSetup = useCallback(() => setWifiSetupOpen(false), []);

  const socketRef = useRef<LiveSocket | null>(null);

  const api = useMemo(() => new ApiClient(apiUrl), [apiUrl]);

  // Keep the SQLite handle referenced by the provider so it is created before
  // screens mount. The migration has already run by the time children render.
  void db;

  const refreshDevices = useCallback(async () => {
    setDevicesLoading(true);
    try {
      const result = await api.listDevices();
      setDevices(result.devices);
      setSelectedDeviceId((current) => {
        if (current && result.devices.some((device) => device.id === current)) return current;
        return result.devices[0]?.id ?? null;
      });
      setDevicesError(null);
    } catch (error) {
      setDevicesError(
        error instanceof Error ? error.message : 'Could not load devices from the backend.',
      );
    } finally {
      setDevicesLoading(false);
    }
  }, [api]);

  const selectDevice = useCallback((deviceId: string) => {
    setSelectedDeviceId(deviceId);
  }, []);

  const handleSocketMessage = useCallback((message: LiveSocketMessage) => {
    setDevicesError(null);
    switch (message.type) {
      case 'snapshot': {
        const device = message.device as DeviceView | undefined;
        if (device?.id) {
          setDevices((current) => replaceDevice(current, device));
          setSelectedDeviceId((current) => current ?? device.id);
          setLastLiveMessageAt(new Date().toISOString());
        }
        break;
      }
      case 'reading': {
        const deviceId = message.deviceId as string | undefined;
        if (!deviceId) break;
        setDevices((current) =>
          current.map((device) =>
            device.id === deviceId ? mergeLiveReading(device, message) : device,
          ),
        );
        setLastLiveMessageAt(new Date().toISOString());
        break;
      }
      case 'device_status': {
        const device = message.device as DeviceView | undefined;
        if (device?.id) {
          // A newly auto-registered device arrives here and is selected if the
          // dashboard has nothing selected yet.
          setDevices((current) => replaceDevice(current, device));
          setSelectedDeviceId((current) => current ?? device.id);
        }
        break;
      }
      case 'sync_batch':
      case 'sync_status':
      case 'sync_ack':
        setSyncRefreshToken((value) => value + 1);
        break;
      default:
        break;
    }
  }, []);

  // Restore the saved setup-guide state once before showing the tabs.
  useEffect(() => {
    let active = true;

    (async () => {
      const onboardingDone = await loadOnboardingComplete();
      if (!active) return;
      setOnboardingStatus(onboardingDone ? 'complete' : 'required');
      setHydrated(true);
    })();

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    // Fetch from the hosted backend once storage is restored, then poll.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshDevices();
    const timer = setInterval(() => void refreshDevices(), 45_000);
    return () => clearInterval(timer);
  }, [hydrated, refreshDevices]);

  useEffect(() => {
    if (!hydrated) return;

    const socket = new LiveSocket({
      apiUrl,
      onStateChange: (state) => {
        setWsState(state);
        if (state === 'connected') {
          setWsError(null);
          // Refresh once the phone regains a reachable network (for example
          // after rejoining normal Wi-Fi from the ESP32 setup hotspot).
          void refreshDevices();
        }
      },
      onMessage: handleSocketMessage,
      onError: (message) => setWsError(message),
    });
    socketRef.current = socket;
    socket.connect();

    return () => {
      socket.close();
      socketRef.current = null;
    };
  }, [apiUrl, handleSocketMessage, hydrated, refreshDevices]);

  const deviceIdsKey = devices.map((device) => device.id).join(',');

  useEffect(() => {
    const socket = socketRef.current;
    if (!socket) return;
    socket.setDeviceIds(deviceIdsKey ? deviceIdsKey.split(',') : []);
  }, [deviceIdsKey, wsState]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  const selectedDevice = useMemo(
    () => devices.find((device) => device.id === selectedDeviceId) ?? null,
    [devices, selectedDeviceId],
  );

  const value = useMemo<AppContextValue>(
    () => ({
      api,
      apiUrl,
      hydrated,
      devices,
      devicesLoading,
      devicesError,
      refreshDevices,
      selectedDeviceId,
      selectedDevice,
      selectDevice,
      wsState,
      wsError,
      lastLiveMessageAt,
      now,
      syncRefreshToken,
      onboardingStatus,
      completeOnboarding,
      restartOnboarding,
      wifiSetupOpen,
      openWifiSetup,
      closeWifiSetup,
    }),
    [
      api,
      apiUrl,
      hydrated,
      devices,
      devicesLoading,
      devicesError,
      refreshDevices,
      selectedDeviceId,
      selectedDevice,
      selectDevice,
      wsState,
      wsError,
      lastLiveMessageAt,
      now,
      syncRefreshToken,
      onboardingStatus,
      completeOnboarding,
      restartOnboarding,
      wifiSetupOpen,
      openWifiSetup,
      closeWifiSetup,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const context = useContext(AppContext);
  if (!context) throw new Error('useApp must be used inside <AppProvider>.');
  return context;
}

import { Linking, Platform } from 'react-native';

/**
 * Turns monitor/backend failure text into a plain-language message without
 * exposing internal addresses or jargon. Returns null when there is nothing
 * useful to show so the caller can use its own fallback copy.
 */
export function friendlyWifiFailure(message: string | null | undefined): string | null {
  const trimmed = message?.trim();
  if (!trimmed) return null;
  if (/backend at\b|backend did not confirm/i.test(trimmed)) {
    return 'The monitor joined that network, but it could not reach the monitoring service. Check that the network has internet access.';
  }
  if (/could not apply those Wi-Fi settings/i.test(trimmed)) {
    return 'The monitor could not use that network. Check the network name and password, then try again.';
  }
  if (/could not enter setup mode/i.test(trimmed)) {
    return 'The monitor could not open its setup hotspot. Make sure it is powered on and online, then try again.';
  }
  return trimmed.replace(/"([^"]+)"/g, '$1');
}

/**
 * Opens the phone's Wi-Fi settings so the customer can join the ESP32 setup
 * hotspot, falling back to this app's settings page if the platform refuses.
 */
export async function openPhoneWifiSettings(): Promise<void> {
  if (Platform.OS === 'android') {
    await Linking.sendIntent('android.settings.WIFI_SETTINGS');
    return;
  }
  if (Platform.OS === 'ios') {
    try {
      await Linking.openURL('App-Prefs:root=WIFI');
      return;
    } catch {
      // Fall back to this app's settings page below.
    }
  }
  await Linking.openSettings();
}

export function validateWifiCredentials(
  ssidValue: string,
  passwordValue: string,
): string | null {
  const trimmed = ssidValue.trim();
  if (!trimmed) return 'Enter the Wi-Fi network name.';
  if (trimmed.length > 32) return 'The Wi-Fi name must be 32 characters or fewer.';
  if (passwordValue.length > 0 && (passwordValue.length < 8 || passwordValue.length > 63)) {
    return 'The password must be 8-63 characters, or leave it blank for an open network.';
  }
  return null;
}

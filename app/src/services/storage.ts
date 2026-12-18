import Storage from 'expo-sqlite/kv-store';

const AUTO_SYNC_KEY = 'compressor.settings.autoSync.v1';
const ONBOARDING_KEY = 'compressor.onboarding.v1';

export async function loadAutoSync(): Promise<boolean> {
  try {
    const raw = await Storage.getItem(AUTO_SYNC_KEY);
    if (raw !== null) return raw === 'true';
  } catch {
    // Default below.
  }
  return true;
}

export async function saveAutoSync(value: boolean) {
  try {
    await Storage.setItem(AUTO_SYNC_KEY, value ? 'true' : 'false');
  } catch (error) {
    console.warn('Could not persist the auto-sync setting.', error);
  }
}

export async function loadOnboardingComplete(): Promise<boolean> {
  try {
    const raw = await Storage.getItem(ONBOARDING_KEY);
    if (raw !== null) return raw === 'true';
  } catch {
    // Treat a missing value as a first launch.
  }
  return false;
}

export async function saveOnboardingComplete(value: boolean) {
  try {
    await Storage.setItem(ONBOARDING_KEY, value ? 'true' : 'false');
  } catch (error) {
    console.warn('Could not persist the setup guide state.', error);
  }
}

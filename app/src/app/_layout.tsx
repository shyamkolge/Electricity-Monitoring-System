import { DarkTheme, DefaultTheme, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { SQLiteProvider } from 'expo-sqlite';
import { useColorScheme } from 'react-native';

import { AnimatedSplashOverlay } from '@/components/animated-icon';
import AppTabs from '@/components/app-tabs';
import { OnboardingGate } from '@/components/onboarding-gate';
import { SetupHotspotGate } from '@/components/setup-hotspot-gate';
import { DATABASE_NAME, migrateDatabase } from '@/db/migrations';
import { AppProvider } from '@/providers/app-provider';

SplashScreen.preventAutoHideAsync();

export default function TabLayout() {
  const colorScheme = useColorScheme();
  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      <SQLiteProvider databaseName={DATABASE_NAME} onInit={migrateDatabase}>
        <AppProvider>
          <AnimatedSplashOverlay />
          <OnboardingGate>
            <SetupHotspotGate>
              <AppTabs />
            </SetupHotspotGate>
          </OnboardingGate>
        </AppProvider>
      </SQLiteProvider>
    </ThemeProvider>
  );
}

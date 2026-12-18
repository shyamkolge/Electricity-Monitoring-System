import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { OnboardingScreen } from '@/components/onboarding-screen';
import { useTheme } from '@/hooks/use-theme';
import { useApp } from '@/providers/app-provider';

/**
 * Shows the first-time setup guide until the customer finishes or skips it.
 * Completion is stored on the phone, so later launches open the Dashboard
 * directly; the guide can be reopened from Setup & connection.
 */
export function OnboardingGate({ children }: { children: ReactNode }) {
  const theme = useTheme();
  const { hydrated, onboardingStatus } = useApp();

  if (!hydrated || onboardingStatus === 'loading') {
    return <View style={[styles.loading, { backgroundColor: theme.background }]} />;
  }
  if (onboardingStatus === 'required') return <OnboardingScreen />;
  return <>{children}</>;
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
  },
});

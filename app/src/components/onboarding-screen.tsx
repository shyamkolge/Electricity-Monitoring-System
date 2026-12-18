import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Screen } from '@/components/screen';
import { StatusPill, TonePill } from '@/components/status-pill';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ScreenHeader } from '@/components/ui/screen-header';
import { WifiSetupFlow } from '@/components/wifi-setup-flow';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { openPhoneWifiSettings } from '@/lib/wifi';
import { useApp } from '@/providers/app-provider';

const STEPS = ['wifi', 'finish'] as const;
type Step = (typeof STEPS)[number];

const FINISH_POLL_MS = 3_000;

const STEP_SUBTITLE: Record<Step, string> = {
  wifi: 'Connect your monitor to your home Wi-Fi.',
  finish: 'Wait for your monitor to come online.',
};

function WifiStep({ onContinue }: { onContinue: () => void }) {
  return (
    <>
      <WifiSetupFlow showHeader={false} />
      <View style={styles.footer}>
        <Button label="Continue" onPress={onContinue} fullWidth style={styles.footerPrimary} />
      </View>
    </>
  );
}

function FinishStep({ onBack, onFinish }: { onBack: () => void; onFinish: () => void }) {
  const theme = useTheme();
  const { devices, devicesError, selectedDevice, refreshDevices } = useApp();

  async function openWifiSettings() {
    try {
      await openPhoneWifiSettings();
    } catch {
      // The card copy already tells the customer to rejoin their normal Wi-Fi.
    }
  }

  useEffect(() => {
    void refreshDevices();
    const timer = setInterval(() => void refreshDevices(), FINISH_POLL_MS);
    return () => clearInterval(timer);
  }, [refreshDevices]);

  const device = selectedDevice ?? devices[0] ?? null;
  const online = device?.connectivity.status === 'online';

  return (
    <>
      <Card tone={online ? 'success' : devicesError ? 'danger' : device ? 'default' : 'accent'}>
        <View style={styles.cardTitleRow}>
          <ThemedText
            type="smallBold"
            style={[styles.cardTitle, online ? { color: theme.success } : null]}>
            {online
              ? 'Monitor is online'
              : devicesError
                ? "Can't reach the service"
                : 'Waiting for your monitor'}
          </ThemedText>
          {!devicesError && device ? (
            <StatusPill status={device.connectivity.status} />
          ) : !devicesError ? (
            <TonePill label="Waiting" tone="accent" />
          ) : null}
        </View>

        {online && device ? (
          <>
            <ThemedText type="small" style={{ color: theme.success }}>
              {device.name} is connected and sending readings.
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              Live readings are waiting on the dashboard.
            </ThemedText>
          </>
        ) : devicesError ? (
          <>
            <ThemedText type="small" themeColor="textSecondary">
              Check this phone&apos;s internet connection, then try again.
            </ThemedText>
            <Button
              label="Try again"
              variant="secondary"
              onPress={() => void refreshDevices()}
              fullWidth
            />
          </>
        ) : (
          <>
            <ThemedText type="small" themeColor="textSecondary">
              {device
                ? `We found ${device.name}. It will show as online as soon as it finishes joining your Wi-Fi.`
                : 'Make sure the monitor is powered on and joined to your Wi-Fi. It will appear here automatically.'}
            </ThemedText>
            <Button
              label="Open Wi-Fi settings"
              variant="secondary"
              onPress={() => void openWifiSettings()}
              fullWidth
            />
          </>
        )}
      </Card>

      <View style={styles.footer}>
        <Button
          label="Back"
          variant="secondary"
          onPress={onBack}
          style={styles.footerSecondary}
        />
        <Button
          label="Finish setup"
          onPress={onFinish}
          fullWidth
          style={styles.footerPrimary}
        />
      </View>
    </>
  );
}

/**
 * First-run guide: connect the monitor to Wi-Fi, then confirm it checks in.
 * The hosted backend is fixed; no account, login, or backend URL entry is
 * involved.
 */
export function OnboardingScreen() {
  const theme = useTheme();
  const { completeOnboarding } = useApp();
  const [step, setStep] = useState<Step>('wifi');
  const stepIndex = STEPS.indexOf(step);

  return (
    <Screen>
      <View style={styles.header}>
        <ScreenHeader
          title="Set up your monitor"
          subtitle={`Step ${stepIndex + 1} of ${STEPS.length} · ${STEP_SUBTITLE[step]}`}
          right={
            <Button
              label="Set up later"
              variant="secondary"
              compact
              onPress={() => void completeOnboarding()}
              accessibilityLabel="Skip setup and open the dashboard"
            />
          }
        />
        <View style={styles.progressRow}>
          {STEPS.map((item, index) => (
            <View
              key={item}
              style={[
                styles.progressBar,
                { backgroundColor: index <= stepIndex ? theme.accent : theme.border },
              ]}
            />
          ))}
        </View>
      </View>

      {step === 'wifi' ? (
        <WifiStep onContinue={() => setStep('finish')} />
      ) : (
        <FinishStep onBack={() => setStep('wifi')} onFinish={() => void completeOnboarding()} />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: Spacing.two,
  },
  progressRow: {
    flexDirection: 'row',
    gap: Spacing.one + 2,
  },
  progressBar: {
    flex: 1,
    height: 4,
    borderRadius: 999,
  },
  cardTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  cardTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 17,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  footerPrimary: {
    flex: 1,
  },
  footerSecondary: {
    minWidth: 96,
  },
});

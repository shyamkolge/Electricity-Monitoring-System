import { Screen } from '@/components/screen';
import { Button } from '@/components/ui/button';
import { WifiSetupFlow } from '@/components/wifi-setup-flow';

/**
 * Full-screen Wi-Fi screen opened from the Dashboard. When the phone is on the
 * monitor's setup hotspot it shows the local hotspot flow; otherwise it sends
 * new credentials to a known monitor through the backend.
 */
export function WifiSetupScreen({ onClose }: { onClose: () => void }) {
  return (
    <Screen>
      <WifiSetupFlow
        onClose={onClose}
        headerRight={
          <Button label="Done" variant="secondary" compact onPress={onClose} />
        }
      />
    </Screen>
  );
}

import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { DeviceView } from '@/types/api';

type DevicePickerProps = {
  devices: DeviceView[];
  selectedDeviceId: string | null;
  onSelect: (deviceId: string) => void;
};

export function DevicePicker({ devices, selectedDeviceId, onSelect }: DevicePickerProps) {
  const theme = useTheme();

  if (devices.length < 2) return null;

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.row}>
      {devices.map((device) => {
        const selected = device.id === selectedDeviceId;
        return (
          <Pressable
            key={device.id}
            onPress={() => onSelect(device.id)}
            style={({ pressed }) => [
              styles.chip,
              {
                backgroundColor: selected ? theme.accentSoft : theme.backgroundElement,
                borderColor: selected ? theme.accent : theme.border,
                opacity: pressed ? 0.7 : 1,
              },
            ]}>
            <View
              style={[
                styles.dot,
                {
                  backgroundColor:
                    device.connectivity.status === 'online'
                      ? theme.success
                      : device.connectivity.status === 'stale'
                        ? theme.warning
                        : device.connectivity.status === 'offline'
                          ? theme.danger
                          : theme.textSecondary,
                },
              ]}
            />
            <ThemedText
              type="smallBold"
              themeColor={selected ? 'accent' : 'textSecondary'}
              numberOfLines={1}>
              {device.name}
            </ThemedText>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  row: {
    gap: Spacing.two,
    paddingVertical: Spacing.half,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one + 2,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    maxWidth: 240,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 999,
  },
});

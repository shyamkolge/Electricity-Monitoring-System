/**
 * Below are the colors that are used in the app. The colors are defined in the light and dark mode.
 * There are many other ways to style your app. For example, [Nativewind](https://www.nativewind.dev/), [Tamagui](https://tamagui.dev/), [unistyles](https://unistyl.es/), etc.
 */

import '@/global.css';

import { Platform } from 'react-native';

export const Colors = {
  light: {
    text: '#0B1220',
    background: '#F7F8FA',
    backgroundElement: '#FFFFFF',
    backgroundSelected: '#E7EEF8',
    textSecondary: '#5A6472',
    border: '#E2E6EC',
    accent: '#1668C4',
    accentSoft: '#E8F1FC',
    onAccent: '#FFFFFF',
    success: '#177A4C',
    successSoft: '#E4F5EC',
    warning: '#9A6400',
    warningSoft: '#FDF3DC',
    danger: '#B3261E',
    dangerSoft: '#FCE9E7',
  },
  dark: {
    text: '#F4F6F9',
    background: '#0B0D10',
    backgroundElement: '#16191E',
    backgroundSelected: '#232A34',
    textSecondary: '#A7B0BC',
    border: '#282E37',
    accent: '#6FB4FF',
    accentSoft: '#12263D',
    onAccent: '#08131F',
    success: '#5FD3A0',
    successSoft: '#102A20',
    warning: '#F2C15C',
    warningSoft: '#2C2413',
    danger: '#FF8A80',
    dangerSoft: '#321715',
  },
} as const;

export type ThemeColor = keyof typeof Colors.light & keyof typeof Colors.dark;

export const Fonts = Platform.select({
  ios: {
    /** iOS `UIFontDescriptorSystemDesignDefault` */
    sans: 'system-ui',
    /** iOS `UIFontDescriptorSystemDesignSerif` */
    serif: 'ui-serif',
    /** iOS `UIFontDescriptorSystemDesignRounded` */
    rounded: 'ui-rounded',
    /** iOS `UIFontDescriptorSystemDesignMonospaced` */
    mono: 'ui-monospace',
  },
  default: {
    sans: 'normal',
    serif: 'serif',
    rounded: 'normal',
    mono: 'monospace',
  },
  web: {
    sans: 'var(--font-display)',
    serif: 'var(--font-serif)',
    rounded: 'var(--font-rounded)',
    mono: 'var(--font-mono)',
  },
});

export const Spacing = {
  half: 2,
  one: 4,
  two: 8,
  three: 16,
  four: 24,
  five: 32,
  six: 64,
} as const;

export const BottomTabInset = Platform.select({ ios: 50, android: 80 }) ?? 0;
export const MaxContentWidth = 800;

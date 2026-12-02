import { systemNightMode } from 'expo-pdf-reader';
import { useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';

/** A font with serifs: the name is not the same on iOS. */
export const SERIF = Platform.OS === 'ios' ? 'ui-serif' : 'serif';

/** Paper by day, a dark reading room by night. */
export const LIGHT = { dark: false, bg: '#f6f1e8', card: '#fffdf9', fg: '#231c14', dim: '#7c6f5e', line: '#e5dac6', chip: '#ebe2d1', accent: '#a4481f', onAccent: '#ffffff', shadow: '#3b2a16', good: '#2e7d32' };
export const DARK: Theme = { dark: true, bg: '#16130f', card: '#221d17', fg: '#f3ebdd', dim: '#a89b88', line: '#362e25', chip: '#2c251d', accent: '#f0a06a', onAccent: '#2a1505', shadow: '#000000', good: '#81c995' };
export type Theme = typeof LIGHT;

/**
 * The reader in the app's colors: Day from the paper theme, Night from the
 * reading room (Sepia keeps its own). One place for the colors of the whole
 * app: the library, the menus and the reader.
 */
export const READER_PALETTES = {
  day: { bar: LIGHT.card, sheet: LIGHT.card, fg: LIGHT.fg, dim: LIGHT.dim, accent: LIGHT.accent, onAccent: LIGHT.onAccent, line: LIGHT.line, chip: LIGHT.chip, page: LIGHT.line, bubble: LIGHT.fg, bubbleText: LIGHT.card },
  night: { bar: DARK.card, sheet: DARK.card, fg: DARK.fg, dim: DARK.dim, accent: DARK.accent, onAccent: DARK.onAccent, line: DARK.line, chip: DARK.chip, page: DARK.bg, bubble: DARK.chip, bubbleText: DARK.fg },
};

const now = () => (systemNightMode() === 'dark' ? DARK : LIGHT);

/** Follows the phone's dark theme, also when it changes while the app is away. */
export function useTheme(): Theme {
  const [theme, setTheme] = useState(now);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => s === 'active' && setTheme(now()));
    return () => sub.remove();
  }, []);
  return theme;
}

/** A color mixed with another: 0 is a, 1 is b. */
export function mix(a: string, b: string, k: number) {
  const n = (s: string, i: number) => parseInt(s.slice(1 + i * 2, 3 + i * 2), 16);
  return '#' + [0, 1, 2].map((i) => Math.round(n(a, i) + (n(b, i) - n(a, i)) * k).toString(16).padStart(2, '0')).join('');
}

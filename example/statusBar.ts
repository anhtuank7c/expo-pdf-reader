import { useEffect, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

// On iOS the screens of react-native-screens decide about the status bar, not
// React Native's StatusBar: what the reader wants goes to the Stack's options.
type Bar = { hidden: boolean; style: 'light' | 'dark' };
let wanted: Bar | null = null;
const listeners = new Set<() => void>();
const set = (bar: Bar | null) => {
  wanted = bar;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The open book's status bar, until it closes. */
export function useReaderStatusBar(hidden: boolean, style: Bar['style']) {
  useEffect(() => set({ hidden, style }), [hidden, style]);
  useEffect(() => () => set(null), []);
}

/** The Stack's screen options for it. */
export function useStatusBarOptions(dark: boolean) {
  const bar = useSyncExternalStore(subscribe, () => wanted);
  if (Platform.OS !== 'ios') return {};
  return { statusBarHidden: bar?.hidden ?? false, statusBarStyle: bar?.style ?? (dark ? 'light' : 'dark'), statusBarAnimation: 'fade' } as const;
}

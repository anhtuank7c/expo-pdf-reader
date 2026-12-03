import { MaterialCommunityIcons } from '@expo/vector-icons';
import { MorphMenu, MorphProvider, morphSheetScreenOptions, type MorphItem } from 'expo-morph-menu';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { Details } from '../components/Details';
import { OpenBook } from '../components/OpenBook';
import { LibraryProvider, useLibrary } from '../library';
import { useStatusBarOptions } from 'expo-pdf-reader/ui';
import { useTheme } from '../theme';

/** A deep link into a sheet keeps the library below it. */
export const unstable_settings = { anchor: 'index' };

type Glyph = React.ComponentProps<typeof MaterialCommunityIcons>['name'];
const item = (key: string, label: string, tint: string, glyph: Glyph): MorphItem => ({
  key,
  label,
  tint,
  icon: ({ size, color }) => <MaterialCommunityIcons name={glyph} size={size + 2} color={color} />,
  href: { pathname: '/(sheet)/[key]', params: { key } },
});
const ITEMS: MorphItem[] = [
  item('search', 'Find a book', '#3f6b8f', 'magnify'),
  item('add', 'Add a PDF', '#4f7a4f', 'file-plus-outline'),
  item('stats', 'My reading', '#a4481f', 'chart-bar'),
  item('developer', 'Developer tools', '#6b6257', 'speedometer'),
];

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <LibraryProvider>
          <Shell />
        </LibraryProvider>
      </GestureHandlerRootView>
    </SafeAreaProvider>
  );
}

function Shell() {
  const c = useTheme();
  const { reading, details } = useLibrary();
  const statusBar = useStatusBarOptions(c.dark);
  const colors = { surface: c.card, sheetBackground: c.bg, text: c.fg, highlight: c.chip, fabIcon: c.accent, closeBackground: c.chip, closeIcon: c.fg };
  return (
    <MorphProvider
      items={ITEMS}
      fabIcon={({ size, color }) => <MaterialCommunityIcons name="bookshelf" size={size} color={color} />}
      closeIcon={({ size, color }) => <MaterialCommunityIcons name="close" size={size} color={color} />}
      config={{ colorScheme: c.dark ? 'dark' : 'light', closeMenuOnDismiss: true, surface: 'solid', radius: { card: 24 }, layout: { rowHeight: 52, cardWidth: 248, fabSize: 60 }, colors: { light: colors, dark: colors } }}
    >
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.bg }, ...statusBar }}>
        <Stack.Screen name="index" />
        <Stack.Screen name="(sheet)" options={morphSheetScreenOptions} />
      </Stack>
      <MorphMenu hidden={!!reading || !!details} fabAccessibilityLabel="Library menu" />
      <Details c={c} />
      {!reading && <StatusBar style={c.dark ? 'light' : 'dark'} />}
      {/* Over everything: the open book. */}
      <OpenBook />
    </MorphProvider>
  );
}

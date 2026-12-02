import { MaterialCommunityIcons } from '@expo/vector-icons';
import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { Pressable, RefreshControl, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, { Extrapolation, FadeInDown, interpolate, LinearTransition, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BookCover, ProgressBar } from '../components/BookCover';
import { ContinueReading, ProtectedShelf } from '../components/Hero';
import { isFinished, isStarted, useLibrary, type Book, type Rect } from '../library';
import { SERIF, useTheme, type Theme } from '../theme';

const FILTERS = {
  all: { label: 'All', test: () => true },
  reading: { label: 'Reading', test: (b: Book) => isStarted(b) && !isFinished(b) },
  unread: { label: 'Not started', test: (b: Book) => !isStarted(b) },
  signed: { label: 'Signed', test: (b: Book) => !!b.copy || !!b.info?.signatures },
  sealed: { label: 'Protected', test: (b: Book) => b.kind === 'sealed' },
} as const;
type Filter = keyof typeof FILTERS;

export default function Library() {
  const c = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { books, covers, loaded, server, refresh, open, showDetails } = useLibrary();
  const [filter, setFilter] = useState<Filter>('all');
  const [refreshing, setRefreshing] = useState(false);
  const y = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((e) => {
    y.value = e.contentOffset.y;
  });

  const lately = (b: Book) => b.progress?.updatedAt ?? 0;
  const sorted = useMemo(() => [...books].sort((a, b) => lately(b) - lately(a) || b.modifiedAt - a.modifiedAt), [books]);
  // What melts needs an image: the files being read, or the newest ones.
  const hero = useMemo(() => {
    const files = sorted.filter((b) => b.info?.cover);
    const started = files.filter((b) => isStarted(b) && !isFinished(b));
    return (started.length ? started : files).slice(0, 6);
  }, [sorted]);
  // A carousel starts again when its books change, not when their progress does.
  // Chosen once all are known: books arriving one by one would start it again each time.
  const chosen = useRef<Book[]>([]);
  if (covers) chosen.current = hero;
  const heroKey = chosen.current.map((b) => b.id).join();
  const sealed = useMemo(() => books.filter((b) => b.kind === 'sealed'), [books]);
  const shown = sorted.filter(FILTERS[filter].test);

  const columns = Math.max(3, Math.floor((width - 24) / 150));
  const cell = (width - 20 * 2 - 16 * (columns - 1)) / columns;

  // Layout animations only for what the reader does (a filter), not while books arrive.
  const [settled, setSettled] = useState(false);
  const onOpen = useCallback((b: Book, from?: Rect) => open(b, from), [open]);
  const onDetails = useCallback((book: Book, from: Rect) => showDetails({ book, from }), [showDetails]);

  const bar = useAnimatedStyle(() => ({ opacity: interpolate(y.value, [60, 130], [0, 1], Extrapolation.CLAMP) }));
  const big = useAnimatedStyle(() => ({
    opacity: interpolate(y.value, [0, 90], [1, 0], Extrapolation.CLAMP),
    transform: [{ translateY: interpolate(y.value, [-80, 0, 120], [20, 0, -30], Extrapolation.CLAMP) }],
  }));
  // The carousel stays behind a little while the shelves come over it.
  const heroStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: interpolate(y.value, [0, 500], [0, 120], Extrapolation.CLAMP) }],
  }));

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <Animated.ScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentContainerStyle={{ paddingBottom: insets.bottom + 110 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            progressViewOffset={insets.top + 40}
            colors={[c.accent]}
            onRefresh={async () => {
              setRefreshing(true);
              await refresh();
              setRefreshing(false);
            }}
          />
        }
      >
        {/* It only slides: fading it would draw all of it, Skia included, into a layer on every frame. */}
        {chosen.current.length > 0 ? (
          <Animated.View style={heroStyle}>
            <ContinueReading key={heroKey} books={chosen.current} c={c} top={insets.top} onOpen={onOpen} />
          </Animated.View>
        ) : (
          <View style={{ height: insets.top + 84 }} />
        )}

        <View style={{ backgroundColor: c.bg }}>
          {sealed.length > 0 && filter === 'all' && (
            <View>
              <Heading c={c} icon="shield-lock-outline" text="Protected books" />
              <ProtectedShelf books={sealed} c={c} onOpen={onOpen} onDetails={onDetails} />
            </View>
          )}

          <Animated.View layout={settled ? LinearTransition.duration(220) : undefined}>
            <Heading c={c} icon="bookshelf" text="All books" />
            <Animated.ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
              {(Object.keys(FILTERS) as Filter[]).map((f) => {
                const n = books.filter(FILTERS[f].test).length;
                if (!n && f !== 'all' && f !== filter) return null;
                const on = f === filter;
                return (
                  <Pressable key={f} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => {
                      setSettled(true);
                      setFilter(f);
                    }} style={[styles.chip, { backgroundColor: on ? c.accent : c.chip }]}>
                    <Text style={{ color: on ? c.onAccent : c.fg, fontWeight: '600' }}>
                      {FILTERS[f].label} {n}
                    </Text>
                  </Pressable>
                );
              })}
            </Animated.ScrollView>
          </Animated.View>

          <View style={styles.grid}>
            {/* No entering animation here: it would hold a book where it first was while the shelves above it grow. */}
            {shown.map((b) => (
              <Animated.View
                key={b.id}
                layout={settled ? LinearTransition.duration(220) : undefined}
                style={{ width: cell }}
              >
                <Cell b={b} c={c} width={cell} onOpen={onOpen} onDetails={onDetails} />
              </Animated.View>
            ))}
          </View>

          {loaded && books.length === 0 && (
            <Animated.View entering={FadeInDown} style={styles.empty}>
              <MaterialCommunityIcons name="bookshelf" size={64} color={c.dim} />
              <Text style={[styles.emptyTitle, { color: c.fg }]}>Your shelf is empty</Text>
              <Text style={{ color: c.dim, textAlign: 'center' }}>Use the round button to add a PDF from this phone.</Text>
            </Animated.View>
          )}
          {server === 'off' && (
            <View style={[styles.offline, { backgroundColor: c.chip }]}>
              <MaterialCommunityIcons name="cloud-off-outline" size={20} color={c.dim} />
              <Text style={{ color: c.dim, flex: 1 }}>The book server cannot be reached: only protected books read on this phone open. Pull down to try again.</Text>
            </View>
          )}
        </View>
      </Animated.ScrollView>

      <Animated.Text style={[styles.big, { top: insets.top + 14, color: c.fg }, big]} pointerEvents="none">
        Library
      </Animated.Text>
      <Animated.View style={[styles.bar, { paddingTop: insets.top, height: insets.top + 48, backgroundColor: c.bg, borderColor: c.line }, bar]} pointerEvents="none">
        <Text style={[styles.barTitle, { color: c.fg }]}>Library</Text>
      </Animated.View>
    </View>
  );
}

const Cell = memo(function Cell({ b, c, width, onOpen, onDetails }: { b: Book; c: Theme; width: number; onOpen: (b: Book, r: Rect) => void; onDetails: (b: Book, r: Rect) => void }) {
  return (
    <BookCover book={b} c={c} width={width} onOpen={onOpen} onDetails={onDetails}>
      <Text style={[styles.name, { color: c.fg }]} numberOfLines={2}>
        {b.title}
      </Text>
      {isStarted(b) ? <ProgressBar book={b} c={c} style={{ marginTop: 4 }} /> : <Text style={[styles.sub, { color: c.dim }]}>{b.info ? `${b.info.pageCount} pages` : ' '}</Text>}
    </BookCover>
  );
});

function Heading({ c, icon, text }: { c: Theme; icon: React.ComponentProps<typeof MaterialCommunityIcons>['name']; text: string }) {
  return (
    <View style={styles.heading}>
      <MaterialCommunityIcons name={icon} size={20} color={c.accent} />
      <Text style={[styles.headingText, { color: c.fg }]}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  big: { position: 'absolute', left: 20, fontFamily: SERIF, fontSize: 34, fontWeight: '700' },
  bar: { position: 'absolute', left: 0, right: 0, top: 0, alignItems: 'center', justifyContent: 'center', borderBottomWidth: StyleSheet.hairlineWidth },
  barTitle: { fontFamily: SERIF, fontSize: 18, fontWeight: '700' },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20, paddingTop: 22, paddingBottom: 10 },
  headingText: { fontFamily: SERIF, fontSize: 20, fontWeight: '700' },
  chips: { paddingHorizontal: 20, gap: 8, paddingBottom: 16 },
  chip: { height: 36, paddingHorizontal: 14, borderRadius: 18, justifyContent: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 20, columnGap: 16, rowGap: 22 },
  name: { fontSize: 13, lineHeight: 17, marginTop: 8, fontWeight: '600' },
  sub: { fontSize: 12, marginTop: 2 },
  empty: { alignItems: 'center', padding: 40, gap: 8 },
  emptyTitle: { fontFamily: SERIF, fontSize: 20, fontWeight: '700' },
  offline: { flexDirection: 'row', gap: 10, alignItems: 'center', margin: 20, padding: 14, borderRadius: 14 },
});

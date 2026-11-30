import { MorphCarousel, pageEffects } from 'expo-morph-carousel';
import { memo, useMemo } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, { interpolateColor, useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated';

import { isStarted, type Book, type Rect } from '../library';
import { mix, SERIF, type Theme } from '../theme';
import { BookCover, ProgressBar, RATIO } from './BookCover';

/** A light of the colors of the covers, following the finger from one book to the next. */
function Glow({ books, position, c, height }: { books: Book[]; position: SharedValue<number>; c: Theme; height: number }) {
  const colors = useMemo(() => books.map((b) => mix(b.info?.color ?? '#8d6e63', c.bg, c.dark ? 0.6 : 0.62)), [books, c]);
  const style = useAnimatedStyle(() => ({
    backgroundColor: colors.length > 1 ? interpolateColor(Math.min(Math.max(position.value, 0), colors.length - 1), colors.map((_, i) => i), colors) : (colors[0] ?? c.bg),
  }));
  return (
    <View style={[styles.glow, { height }]} pointerEvents="none">
      <Animated.View style={[StyleSheet.absoluteFill, style]} />
      <View style={[StyleSheet.absoluteFill, { experimental_backgroundImage: `linear-gradient(to bottom, ${c.bg}00 0%, ${c.bg}00 30%, ${c.bg} 100%)` }]} />
    </View>
  );
}

/** The books being read: their covers melt into each other while the pages slide (expo-morph-carousel). */
export function ContinueReading({ books, c, top, onOpen }: { books: Book[]; c: Theme; top: number; onOpen: (b: Book, from?: Rect) => void }) {
  const { width } = useWindowDimensions();
  const position = useSharedValue(0);
  const coverW = Math.min(width * 0.5, 230);
  const media = coverW * RATIO + 12;
  return (
    <View>
      <Glow books={books} position={position} c={c} height={top + 70 + media} />
      <View style={{ height: top + 70 }} />
      <MorphCarousel
        data={books}
        keyExtractor={(b) => b.id}
        // Only files have an image to melt: the cover of a sealed book never leaves native code.
        getImage={(b) => ({ uri: b.info!.cover })}
        getPlaceholderColor={(b) => b.info!.color}
        getAccessibilityLabel={(b) => `${b.title}, page ${(b.progress?.page ?? 0) + 1} of ${b.info!.pageCount}`}
        accessibilityLabel="Continue reading"
        imageCache={false}
        effect="liquid"
        liquid={{ blur: 16 }}
        mediaHeight={media}
        mediaPadding={6}
        positionValue={position}
        style={{ height: media + 176 }}
        pagination={books.length > 1 ? { activeColor: c.accent, inactiveColor: mix(c.dim, c.bg, 0.6) } : false}
        renderItem={({ item }) => (
          <Pressable
            style={styles.caption}
            accessibilityRole="button"
            accessibilityLabel={`Read ${item.title}`}
            onPress={() => {
              const h = coverW * RATIO;
              const w = Math.min(coverW, h / item.info!.aspect);
              onOpen(item, { x: (width - w) / 2, y: top + 76, width: w, height: w * item.info!.aspect });
            }}
          >
            <Text style={[styles.title, { color: c.fg }]} numberOfLines={1}>
              {item.title}
            </Text>
            <Text style={{ color: c.dim }}>
              {isStarted(item) ? `Page ${item.progress!.page + 1} of ${item.info!.pageCount}` : `${item.info!.pageCount} pages`}
            </Text>
            <ProgressBar book={item} c={c} style={styles.bar} />
            <View style={[styles.read, { backgroundColor: c.accent }]}>
              <Text style={{ color: c.onAccent, fontWeight: '700' }}>{isStarted(item) ? 'Continue reading' : 'Start reading'}</Text>
            </View>
          </Pressable>
        )}
      />
    </View>
  );
}

/** Sealed books, as a coverflow of native covers. */
export const ProtectedShelf = memo(function ProtectedShelf({ books, c, onOpen, onDetails }: { books: Book[]; c: Theme; onOpen: (b: Book, from: Rect) => void; onDetails: (b: Book, from: Rect) => void }) {
  const w = 138;
  return (
    <MorphCarousel
      data={books}
      keyExtractor={(b) => b.id}
      getAccessibilityLabel={(b) => b.title}
      accessibilityLabel="Protected books"
      pageEffect={pageEffects.coverflow({ angle: 42, spacing: 0.78, scale: 0.86 })}
      pageSize={w + 14}
      snapMode="momentum"
      pagination={false}
      style={{ height: w * RATIO + 62 }}
      renderItem={({ item }) => (
        <View style={styles.flow}>
          <BookCover book={item} c={c} width={w} onOpen={onOpen} onDetails={onDetails}>
            <Text style={[styles.flowTitle, { color: c.fg, width: w }]} numberOfLines={2}>
              {item.title}
            </Text>
          </BookCover>
        </View>
      )}
    />
  );
});

const styles = StyleSheet.create({
  glow: { position: 'absolute', left: 0, right: 0, top: 0, overflow: 'hidden' },
  caption: { alignItems: 'center', paddingHorizontal: 32, gap: 4, paddingTop: 4 },
  title: { fontFamily: SERIF, fontSize: 22, fontWeight: '700' },
  bar: { width: '70%', marginVertical: 6 },
  read: { paddingHorizontal: 22, height: 40, borderRadius: 20, justifyContent: 'center' },
  flow: { flex: 1, alignItems: 'center', paddingTop: 8 },
  flowTitle: { textAlign: 'center', fontSize: 13, marginTop: 8 },
});

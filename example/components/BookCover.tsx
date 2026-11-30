import { MaterialCommunityIcons } from '@expo/vector-icons';
import { PdfCover } from 'expo-pdf-reader';
import { memo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useDerivedValue, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';

import { reachedPart, type Book, type Rect } from '../library';
import { mix, SERIF, type Theme } from '../theme';

/** Height over width every cover is shown at: an even shelf. */
export const RATIO = 1.42;

const INKS = ['#8d4f3a', '#3f5f7f', '#4f6f52', '#7a5c86', '#8a6d3b', '#4a6670'];
const inkOf = (title: string) => INKS[[...title].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0, 7) % INKS.length];

/**
 * The look of a book: its first page, or a cloth cover with the title until it
 * loads (or without one). What is under the page is taken away once the page
 * is there, and nothing is clipped: a shelf of these scrolls on a slow phone.
 */
export const CoverArt = memo(function CoverArt({ book, style }: { book: Book; style?: StyleProp<ViewStyle> }) {
  const [shown, setShown] = useState(false);
  const color = book.info?.hasCover ? book.info.color : inkOf(book.title);
  const aspect = book.info?.aspect ?? RATIO;
  // Wide or tall pages keep their shape, centered on the cloth.
  const odd = Math.abs(aspect - RATIO) > 0.16;
  return (
    <View style={[styles.art, (!shown || odd) && { backgroundColor: mix(color, '#000000', 0.12) }, style]}>
      {!shown && (
        <View style={[styles.cloth, { borderColor: mix(color, '#ffffff', 0.35) }]}>
          <Text style={styles.clothTitle} numberOfLines={5}>
            {book.title}
          </Text>
        </View>
      )}
      {book.info?.hasCover && (
        <View style={[StyleSheet.absoluteFill, styles.center]}>
          <PdfCover
            source={book.source}
            onShown={() => setShown(true)}
            style={!odd ? styles.full : aspect > RATIO ? { height: '100%', aspectRatio: 1 / aspect } : { width: '100%', aspectRatio: 1 / aspect }}
          />
        </View>
      )}
    </View>
  );
});

/** A book on the shelf: it sinks under the finger, a tap opens it from where it is, a long press shows its details. */
export const BookCover = memo(function BookCover({
  book,
  c,
  width,
  badge = true,
  onOpen,
  onDetails,
  children,
}: {
  book: Book;
  c: Theme;
  width: number;
  badge?: boolean;
  onOpen: (b: Book, from: Rect) => void;
  onDetails: (b: Book, from: Rect) => void;
  children?: ReactNode;
}) {
  const pressed = useSharedValue(0);
  const ref = useRef<ComponentRef<typeof View>>(null);
  const style = useAnimatedStyle(() => ({ transform: [{ scale: 1 - pressed.value * 0.06 }, { translateY: pressed.value * 3 }] }));
  const where = (then: (r: Rect) => void) => ref.current?.measureInWindow((x, y, w, h) => then({ x, y, width: w, height: h }));
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${book.title}${book.kind === 'sealed' ? ', protected' : ''}`}
      accessibilityHint="Opens the book. Long press for details."
      onPressIn={() => (pressed.value = withTiming(1, { duration: 90 }))}
      onPressOut={() => (pressed.value = withSpring(0, { damping: 12, stiffness: 260 }))}
      onPress={() => where((r) => onOpen(book, r))}
      onLongPress={() => where((r) => onDetails(book, r))}
      delayLongPress={320}
    >
      <Animated.View style={style}>
        <View ref={ref} collapsable={false} style={[styles.book, { width, height: width * RATIO, shadowColor: c.shadow, backgroundColor: c.chip }]}>
          <CoverArt book={book} style={StyleSheet.absoluteFill} />
          {badge && (book.kind === 'sealed' || book.copy) && (
            <View style={styles.badge}>
              <MaterialCommunityIcons name={book.kind === 'sealed' ? 'shield-lock' : book.copy === 'signed' ? 'certificate' : 'signature-freehand'} size={14} color="#ffffff" />
            </View>
          )}
        </View>
        {children}
      </Animated.View>
    </Pressable>
  );
});

/** How far the reader got, growing to its place. */
export function ProgressBar({ book, c, style }: { book: Book; c: Theme; style?: StyleProp<ViewStyle> }) {
  const part = reachedPart(book);
  const shown = useDerivedValue(() => withTiming(part, { duration: 600 }));
  const fill = useAnimatedStyle(() => ({ width: `${Math.max(2, shown.value * 100)}%` }));
  return (
    <View style={[styles.track, { backgroundColor: c.line }, style]}>
      <Animated.View style={[styles.fill, { backgroundColor: c.accent }, fill]} />
    </View>
  );
}

const styles = StyleSheet.create({
  art: { borderRadius: 5 },
  full: { width: '100%', height: '100%' },
  center: { alignItems: 'center', justifyContent: 'center' },
  cloth: { flex: 1, margin: 10, marginLeft: 16, borderWidth: 1, borderRadius: 3, padding: 8, justifyContent: 'center' },
  clothTitle: { color: '#fff8ea', fontFamily: SERIF, fontSize: 14, lineHeight: 18, textAlign: 'center' },
  book: { borderRadius: 5, elevation: 4, shadowOpacity: 0.22, shadowRadius: 8, shadowOffset: { width: 0, height: 4 } },
  badge: { position: 'absolute', right: 6, top: 6, width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(20,16,12,0.72)' },
  track: { height: 4, borderRadius: 2, overflow: 'hidden' },
  fill: { height: 4, borderRadius: 2 },
});

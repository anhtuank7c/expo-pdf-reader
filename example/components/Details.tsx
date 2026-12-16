import { MaterialCommunityIcons } from '@expo/vector-icons';
import { printImage, printPdf } from 'expo-pdf-reader';
import { useEffect } from 'react';
import { Alert, BackHandler, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut, SlideInDown, SlideOutDown, useAnimatedStyle, useSharedValue, withDelay, withSpring, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { DEMO_QR_BASE64, isFinished, isStarted, readPart, TEST_HOOKS, useLibrary, type Book } from '../library';
import { SERIF, type Theme } from '../theme';
import { CoverArt, ProgressBar, RATIO } from './BookCover';

/** What a long press on a book shows. */
export function Details({ c }: { c: Theme }) {
  const { details, showDetails, open, books } = useLibrary();
  const insets = useSafeAreaInsets();
  useEffect(() => {
    if (!details) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      showDetails(null);
      return true;
    });
    return () => sub.remove();
  }, [details, showDetails]);
  if (!details) return null;
  const book = books.find((b) => b.id === details.book.id) ?? details.book;
  const rows: [React.ComponentProps<typeof MaterialCommunityIcons>['name'], string][] = [
    ['file-document-outline', book.info ? `${book.info.pageCount} pages` : 'Not opened yet'],
    ['harddisk', size(book.bytes)],
    ...(book.progress ? ([['eye-outline', `${book.progress.readPages} pages read (${Math.round(readPart(book) * 100)}%)`], ['clock-outline', `Last read ${new Date(book.progress.updatedAt).toLocaleString()}`]] as typeof rows) : []),
    ...(book.kind === 'sealed' ? ([['shield-lock-outline', 'Protected: encrypted, for this device only']] as typeof rows) : []),
    ...(book.copy ? ([['certificate-outline', book.copy === 'signed' ? 'Signed copy' : 'Copy with handwriting']] as typeof rows) : []),
    ...(book.info?.signatures ? ([['check-decagram-outline', `${book.info.signatures} digital signature${book.info.signatures > 1 ? 's' : ''}`]] as typeof rows) : []),
  ];
  return (
    <View style={StyleSheet.absoluteFill}>
      <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(160)} style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(10,8,5,0.6)' }]}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityLabel="Close the details" onPress={() => showDetails(null)} />
      </Animated.View>
      <Animated.View entering={SlideInDown.springify().damping(22).stiffness(200)} exiting={SlideOutDown.duration(180)} style={[styles.sheet, { backgroundColor: c.card, paddingBottom: insets.bottom + 20 }]}>
        <Lifted book={book} c={c} />
        <Text style={[styles.title, { color: c.fg }]} numberOfLines={3}>
          {book.title}
        </Text>
        {isStarted(book) && <ProgressBar book={book} c={c} style={{ marginVertical: 8 }} />}
        {rows.map(([icon, text], i) => (
          <Animated.View key={text} entering={FadeIn.delay(90 + i * 40)} style={styles.row}>
            <MaterialCommunityIcons name={icon} size={20} color={c.dim} />
            <Text style={{ color: c.fg, flex: 1 }}>{text}</Text>
          </Animated.View>
        ))}
        <View style={styles.actions}>
          <Pressable style={[styles.button, { backgroundColor: c.accent }]} onPress={() => open(book, details.from)}>
            <Text style={{ color: c.onAccent, fontSize: 16, fontWeight: '700' }}>{isStarted(book) ? `Continue · page ${book.progress!.page + 1}` : 'Read'}</Text>
          </Pressable>
          {isStarted(book) && (
            <Pressable style={[styles.button, { backgroundColor: c.chip }]} onPress={() => open(book, details.from, { initialPage: 0 })}>
              <Text style={{ color: c.fg, fontSize: 16, fontWeight: '600' }}>{isFinished(book) ? 'Read again' : 'From the start'}</Text>
            </Pressable>
          )}
          {TEST_HOOKS && 'base64' in book.source && (
            // Phase B: print a PDF held in memory, without opening the reader.
            <Pressable
              style={[styles.button, { backgroundColor: c.chip }]}
              onPress={() => printPdf({ base64: (book.source as { base64: string }).base64 }, { jobName: book.title }).catch((e) => Alert.alert('Print failed', String(e)))}>
              <Text style={{ color: c.fg, fontSize: 16, fontWeight: '600' }}>Print from memory</Text>
            </Pressable>
          )}
          {TEST_HOOKS && 'base64' in book.source && (
            // Phase C: print an in-memory image (a QR/barcode the app rendered).
            <Pressable
              style={[styles.button, { backgroundColor: c.chip }]}
              onPress={() => printImage({ base64: DEMO_QR_BASE64 }, { jobName: 'Demo QR' }).catch((e) => Alert.alert('Print failed', String(e)))}>
              <Text style={{ color: c.fg, fontSize: 16, fontWeight: '600' }}>Print QR image</Text>
            </Pressable>
          )}
        </View>
      </Animated.View>
    </View>
  );
}

/** The cover, rising out of the sheet with a little sway. */
function Lifted({ book, c }: { book: Book; c: Theme }) {
  const up = useSharedValue(0);
  const sway = useSharedValue(-16);
  useEffect(() => {
    up.value = withDelay(60, withSpring(1, { damping: 14, stiffness: 160 }));
    sway.value = withDelay(60, withSpring(0, { damping: 9, stiffness: 90 }));
  }, [up, sway]);
  const style = useAnimatedStyle(() => ({
    opacity: withTiming(up.value > 0.02 ? 1 : 0, { duration: 80 }),
    transform: [{ translateY: (1 - up.value) * 90 }, { perspective: 900 }, { rotateY: `${sway.value}deg` }],
  }));
  return (
    <View style={styles.lifted}>
      <Animated.View style={[styles.cover, { shadowColor: c.shadow }, style]}>
        <CoverArt book={book} style={StyleSheet.absoluteFill} />
      </Animated.View>
    </View>
  );
}

export const size = (b: number) => (b > 1 << 30 ? `${(b / 2 ** 30).toFixed(2)} GB` : b > 1 << 20 ? `${(b / 2 ** 20).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

const styles = StyleSheet.create({
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingHorizontal: 24, gap: 4 },
  lifted: { height: 120, alignItems: 'center', justifyContent: 'flex-end', marginBottom: 12 },
  cover: { width: 130, height: 130 * RATIO, borderTopRightRadius: 8, borderBottomRightRadius: 8, elevation: 10, backgroundColor: '#cdbfa8' },
  title: { fontFamily: SERIF, fontSize: 22, fontWeight: '700', textAlign: 'center', marginBottom: 4 },
  row: { flexDirection: 'row', gap: 12, alignItems: 'center', paddingVertical: 6 },
  actions: { gap: 10, marginTop: 14 },
  button: { height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
});

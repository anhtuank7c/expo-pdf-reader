import { MaterialCommunityIcons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { MorphCloseButton, useMorphDismiss, useMorphSettled } from 'expo-morph-menu';
import { secureClearCache } from 'expo-pdf-reader';
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeInDown, LinearTransition, useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CoverArt, RATIO } from '../../components/BookCover';
import { size } from '../../components/Details';
import { isFinished, isStarted, TEST_HOOKS, useLibrary, type Book } from '../../library';
import { SERIF, useTheme, type Theme } from '../../theme';

const TITLES: Record<string, string> = { search: 'Find a book', add: 'Add a PDF', stats: 'My reading', developer: 'Developer tools' };

export default function Sheet() {
  const { key } = useLocalSearchParams<{ key: string }>();
  const c = useTheme();
  const insets = useSafeAreaInsets();
  // What is heavy waits until the card has finished growing.
  const settled = useMorphSettled();
  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <View style={[styles.header, { paddingTop: insets.top + 10 }]}>
        <Text style={[styles.title, { color: c.fg }]}>{TITLES[key] ?? ''}</Text>
        <MorphCloseButton size={40} accessibilityLabel="Close" />
      </View>
      {settled && (
        <Animated.View entering={FadeIn.duration(180)} style={{ flex: 1 }}>
          {key === 'search' ? <Find c={c} /> : key === 'add' ? <Add c={c} /> : key === 'stats' ? <Stats c={c} /> : <Developer c={c} />}
        </Animated.View>
      )}
    </View>
  );
}

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd');

function Row({ book, c, onPress, index = 0 }: { book: Book; c: Theme; onPress: () => void; index?: number }) {
  return (
    <Animated.View entering={FadeInDown.delay(Math.min(index, 10) * 30)} layout={LinearTransition}>
      <Pressable onPress={onPress} style={({ pressed }) => [styles.row, { backgroundColor: c.card }, pressed && { opacity: 0.7 }]}>
        <View style={{ width: 46, height: 46 * RATIO }}>
          <CoverArt book={book} style={StyleSheet.absoluteFill} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ color: c.fg, fontWeight: '600', fontSize: 16 }} numberOfLines={2}>
            {book.title}
          </Text>
          <Text style={{ color: c.dim }}>
            {[isStarted(book) ? `Page ${book.progress!.page + 1} of ${book.info?.pageCount}` : book.info ? `${book.info.pageCount} pages` : '', size(book.bytes)].filter(Boolean).join(' · ')}
          </Text>
        </View>
        {book.kind === 'sealed' && <MaterialCommunityIcons name="shield-lock-outline" size={20} color={c.dim} />}
      </Pressable>
    </Animated.View>
  );
}

function Find({ c }: { c: Theme }) {
  const { books, open } = useLibrary();
  const dismiss = useMorphDismiss();
  const insets = useSafeAreaInsets();
  const [q, setQ] = useState('');
  const found = useMemo(() => books.filter((b) => fold(b.title).includes(fold(q.trim()))), [books, q]);
  return (
    <View style={{ flex: 1 }}>
      <View style={[styles.input, { backgroundColor: c.card, borderColor: c.line }]}>
        <MaterialCommunityIcons name="magnify" size={22} color={c.dim} />
        <TextInput autoFocus value={q} onChangeText={setQ} placeholder="Title, accents optional" placeholderTextColor={c.dim} style={{ flex: 1, fontSize: 17, color: c.fg }} />
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, gap: 10, paddingBottom: insets.bottom + 24 }}>
        {found.map((b, i) => (
          <Row
            key={b.id}
            book={b}
            c={c}
            index={i}
            onPress={() => {
              dismiss({ closeMenu: true });
              open(b);
            }}
          />
        ))}
        {!found.length && <Text style={{ color: c.dim, textAlign: 'center', padding: 24 }}>No book with that title.</Text>}
      </ScrollView>
    </View>
  );
}

function Add({ c }: { c: Theme }) {
  const { refresh, openFile } = useLibrary();
  const dismiss = useMorphDismiss();
  const [state, setState] = useState<{ text: string; kind: 'busy' | 'error' } | null>(null);
  const pick = async () => {
    setState(null);
    try {
      const r = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true });
      if (r.canceled) return;
      const a = r.assets[0];
      setState({ text: `Adding ${a.name}…`, kind: 'busy' });
      const dir = new Directory(Paths.document, 'documents');
      dir.create({ intermediates: true, idempotent: true });
      // Never over a book that is there: name (2).pdf
      const base = a.name.replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|]/g, ' ').trim() || 'Document';
      let to = new File(dir, `${base}.pdf`);
      for (let n = 2; to.exists; n++) to = new File(dir, `${base} (${n}).pdf`);
      await new File(a.uri).move(to);
      await refresh();
      dismiss({ closeMenu: true });
      openFile(decodeURIComponent(to.uri.replace(/^file:\/\//, '')), base);
    } catch (e) {
      setState({ text: `Could not add it: ${e instanceof Error ? e.message : String(e)}`, kind: 'error' });
    }
  };
  // Test hook: open the picked file in place, without copying. On Android the
  // picker returns a content:// URI, so this exercises the ContentRangeSource.
  const pickDirect = async () => {
    setState(null);
    try {
      const r = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: false });
      if (r.canceled) return;
      const a = r.assets[0];
      dismiss({ closeMenu: true });
      openFile(a.uri, a.name.replace(/\.pdf$/i, '') || 'Document');
    } catch (e) {
      setState({ text: `Could not open it: ${e instanceof Error ? e.message : String(e)}`, kind: 'error' });
    }
  };
  return (
    <View style={styles.add}>
      <MaterialCommunityIcons name="file-plus-outline" size={72} color={c.accent} />
      <Text style={{ color: c.fg, fontSize: 17, textAlign: 'center' }}>Choose a PDF on this phone. A copy is kept in the app; the original stays where it is.</Text>
      <Pressable disabled={state?.kind === 'busy'} onPress={pick} style={[styles.button, { backgroundColor: c.accent }]}>
        {state?.kind === 'busy' ? <ActivityIndicator color={c.onAccent} /> : <Text style={{ color: c.onAccent, fontSize: 17, fontWeight: '700' }}>Choose a PDF</Text>}
      </Pressable>
      {TEST_HOOKS && (
        <Pressable disabled={state?.kind === 'busy'} onPress={pickDirect} style={[styles.button, { backgroundColor: c.chip }]}>
          <Text style={{ color: c.fg, fontSize: 16, fontWeight: '600' }}>Open in place (content://)</Text>
        </Pressable>
      )}
      {state && <Text style={{ color: state.kind === 'error' ? '#c62828' : c.dim, textAlign: 'center' }}>{state.text}</Text>}
    </View>
  );
}

function Stats({ c }: { c: Theme }) {
  const { books } = useLibrary();
  const insets = useSafeAreaInsets();
  // Copies of a file share its key, and so its progress: counted once.
  const read = [...new Map(books.filter((b) => b.progress && b.info).map((b) => [b.info!.key, b])).values()].sort((a, b) => b.progress!.readPages - a.progress!.readPages);
  const most = Math.max(1, ...read.map((b) => b.progress!.readPages));
  const numbers: [number, string][] = [
    [read.reduce((n, b) => n + b.progress!.readPages, 0), 'pages read'],
    [read.filter((b) => isStarted(b) && !isFinished(b)).length, 'in progress'],
    [read.filter(isFinished).length, 'finished'],
  ];
  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: insets.bottom + 24 }}>
      <View style={styles.numbers}>
        {numbers.map(([n, label], i) => (
          <Animated.View key={label} entering={FadeInDown.delay(i * 70).springify()} style={[styles.number, { backgroundColor: c.card }]}>
            <Text style={{ color: c.accent, fontSize: 30, fontFamily: SERIF, fontWeight: '700' }}>{n}</Text>
            <Text style={{ color: c.dim }}>{label}</Text>
          </Animated.View>
        ))}
      </View>
      {read.map((b, i) => (
        <View key={b.id} style={{ gap: 4 }}>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <Text style={{ color: c.fg, flex: 1 }} numberOfLines={1}>
              {b.title}
            </Text>
            <Text style={{ color: c.dim, fontVariant: ['tabular-nums'] }}>
              {b.progress!.readPages} / {b.progress!.pageCount}
            </Text>
          </View>
          <Bar part={b.progress!.readPages / most} c={c} delay={i * 60} />
        </View>
      ))}
      {!read.length && <Text style={{ color: c.dim, textAlign: 'center', padding: 24 }}>Nothing read yet.</Text>}
    </ScrollView>
  );
}

function Bar({ part, c, delay }: { part: number; c: Theme; delay: number }) {
  const w = useSharedValue(0);
  useEffect(() => {
    w.value = withDelay(delay, withTiming(part, { duration: 650 }));
  }, [w, part, delay]);
  const style = useAnimatedStyle(() => ({ width: `${Math.max(1, w.value * 100)}%` }));
  return (
    <View style={{ height: 10, borderRadius: 5, backgroundColor: c.chip, overflow: 'hidden' }}>
      <Animated.View style={[{ height: 10, borderRadius: 5, backgroundColor: c.accent }, style]} />
    </View>
  );
}

const mb = (b: number | null | undefined) => (b == null ? '–' : `${(b / 1048576).toFixed(2)} MB`);
const ms = (v: number) => `${v.toFixed(1)} ms`;

function Developer({ c }: { c: Theme }) {
  const { books, plainBooks, device, server, serverError, busy, error, result, measureSealed, measurePlain } = useLibrary();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const text = { color: c.fg };
  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 10, paddingBottom: insets.bottom + 24 }}>
      <Text style={{ color: c.dim }}>{server === 'on' ? `Device ${device}, keys in the Android Keystore` : server === 'off' ? `Book server: ${serverError}` : 'Signing in…'}</Text>
      {books
        .filter((b) => b.kind === 'sealed')
        .map((b) => (
          <Pressable key={b.id} disabled={!!busy} onPress={() => void measureSealed({ id: (b.source as { bookId: string }).bookId, title: b.title }, 2)} style={[styles.row, { backgroundColor: c.card }]}>
            <Text style={[text, { flex: 1 }]}>{b.title}</Text>
            <Text style={{ color: c.accent, fontWeight: '700' }}>Measure</Text>
          </Pressable>
        ))}
      {plainBooks.map((b) => (
        <Pressable key={b.id} disabled={!!busy} onPress={() => void measurePlain(b)} style={[styles.row, { backgroundColor: c.card }]}>
          <Text style={[text, { flex: 1 }]}>{b.name}</Text>
          <Text style={{ color: c.accent, fontWeight: '700' }}>Measure</Text>
        </Pressable>
      ))}
      <Pressable disabled={!!busy} onPress={() => secureClearCache()} style={{ paddingVertical: 8 }}>
        <Text style={{ color: c.accent, fontWeight: '600' }}>Clear the encrypted cache</Text>
      </Pressable>
      {busy && <Text style={{ color: c.dim }}>Measuring {busy}…</Text>}
      {error && <Text style={{ color: '#c62828' }}>{error}</Text>}
      {result && (
        <View style={{ gap: 4 }}>
          {result.licenseMs != null && (
            <Text style={text}>
              license {ms(result.licenseMs)} · Keystore unwrap {ms(result.unwrapMs ?? 0)} · cached chunks at open {result.cachedChunksAtOpen}
            </Text>
          )}
          <Text style={text}>
            open {ms(result.openMs)} · {result.pageCount} pages · sizes {ms(result.pageSizesMs)}
          </Text>
          <Text style={text}>
            fetched to open: {mb(result.bytesAfterOpen)} in {result.requestsAfterOpen} requests (file {mb(result.fileBytes)})
          </Text>
          {result.renders.map((r) => (
            <Text key={r.page} style={text}>
              page {r.page + 1}: {r.width}×{r.height} in {ms(r.ms)}, {mb(r.bytes)}
            </Text>
          ))}
          <Text style={text}>512 px tile at 4×: {ms(result.tile4xMs)}</Text>
          <Text style={text}>
            20 thumbnails: avg {ms(result.thumbnails.avgMs)}, max {ms(result.thumbnails.maxMs)}
          </Text>
          {result.chunksFromNetwork != null && (
            <Text style={text}>
              chunks: {result.chunksFromNetwork} from the network, {result.chunksFromDisk} from the encrypted cache
            </Text>
          )}
          <Text style={text}>
            total fetched: {mb(result.bytesTotal)} in {result.requestsTotal} requests
          </Text>
          {result.firstPageUri && <Image source={{ uri: result.firstPageUri }} style={{ width: width - 32, height: 420 }} resizeMode="contain" />}
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingBottom: 10 },
  title: { fontFamily: SERIF, fontSize: 26, fontWeight: '700' },
  input: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 16, paddingHorizontal: 14, height: 52, borderRadius: 26, borderWidth: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 12, borderRadius: 16 },
  add: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 20, paddingBottom: 120 },
  button: { height: 54, minWidth: 200, borderRadius: 27, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28 },
  numbers: { flexDirection: 'row', gap: 10 },
  number: { flex: 1, borderRadius: 18, padding: 14, alignItems: 'center' },
});

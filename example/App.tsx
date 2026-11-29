import { StatusBar } from 'expo-status-bar';
import {
  benchmark,
  localPdfs,
  secureBenchmark,
  secureBooks,
  secureClearCache,
  secureLogin,
  type BenchmarkResult,
  type SecureBenchmarkResult,
  type SecureBook,
} from 'expo-pdf-reader';
import { useEffect, useRef, useState } from 'react';
import { Reader, type ReaderProps } from './Reader';
import { Image, Linking, PixelRatio, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

// The sample server (npm run server) on the computer, reached through
// `adb reverse tcp:3100 tcp:3100`.
const SERVER = 'http://localhost:3100';
// Written by `npm run setup-demo --workspace server` to example/.env.local.
const DEMO_EMAIL = process.env.EXPO_PUBLIC_DEMO_EMAIL;
const DEMO_PASSWORD = process.env.EXPO_PUBLIC_DEMO_PASSWORD;
// A test certificate (.p12 on the phone) for signing without a certificate
// installed in Android; written to example/.env.local, never committed.
const TEST_P12 = process.env.EXPO_PUBLIC_TEST_P12 && process.env.EXPO_PUBLIC_TEST_P12_PASSWORD
  ? { path: process.env.EXPO_PUBLIC_TEST_P12, password: process.env.EXPO_PUBLIC_TEST_P12_PASSWORD }
  : undefined;

type PlainBook = { id: string; name: string; bytes: number };
type Result = BenchmarkResult & Partial<SecureBenchmarkResult>;

const mb = (b: number | null | undefined) => (b == null ? '–' : `${(b / 1048576).toFixed(2)} MB`);
const ms = (v: number) => `${v.toFixed(1)} ms`;

/** Results also go to the server (BENCH_LOG=1): logcat is filtered on some phones. */
const report = (body: object) =>
  fetch(`${SERVER}/bench`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});

export default function App() {
  const { width } = useWindowDimensions();
  const [plainBooks, setPlainBooks] = useState<PlainBook[]>([]);
  const [files, setFiles] = useState<{ path: string; name: string; bytes: number }[]>([]);
  const [books, setBooks] = useState<SecureBook[]>([]);
  const [device, setDevice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loggedIn = useRef<Promise<SecureBook[]> | null>(null);
  const [reading, setReading] = useState<(Omit<ReaderProps, 'onClose'> & { openedAt?: number }) | null>(null);
  const pixels = Math.round(width * PixelRatio.get());

  /** Signs in once (the device keys are made in the Keystore the first time). */
  const login = () =>
    (loggedIn.current ??= (async () => {
      if (!DEMO_EMAIL || !DEMO_PASSWORD) throw new Error('No demo user: run `npm run setup-demo --workspace server` first');
      const { deviceId } = await secureLogin(SERVER, DEMO_EMAIL, DEMO_PASSWORD);
      setDevice(deviceId);
      const list = await secureBooks();
      setBooks(list);
      return list;
    })().catch((e) => {
      loggedIn.current = null;
      throw e;
    }));

  const refreshFiles = () => localPdfs().then(setFiles).catch(() => {});
  const openFile = (path: string, name: string, extra: Partial<ReaderProps> = {}) =>
    setReading({ openedAt: Date.now(), title: name, source: { uri: path }, p12: TEST_P12, ...extra });

  useEffect(() => {
    void refreshFiles();
    login().catch((e) => setError(`Secure server: ${String(e)}`));
    // Unencrypted books exist only when the server runs with PLAIN_BOOKS_DIR.
    fetch(`${SERVER}/books`)
      .then((r) => (r.ok ? r.json() : []))
      .then(setPlainBooks)
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const measure = async (label: string, runs: number, once: () => Promise<Result>) => {
    setBusy(label);
    setError(null);
    setResult(null);
    try {
      // The first run is cold; the next ones show the cost without the network
      // (and, for sealed books, read the chunks back from the disk cache).
      for (let i = 0; i < runs; i++) {
        const r = await once();
        console.log('[benchmark]', i + 1, label, JSON.stringify(r));
        void report({ run: i + 1, book: label, result: r });
        setResult(r);
      }
    } catch (e) {
      setError(String(e));
      void report({ book: label, error: String(e) });
    } finally {
      setBusy(null);
    }
  };

  const runSecure = (book: SecureBook, runs = 1) =>
    measure(book.title, runs, () => secureBenchmark(book.id, { width: pixels }));
  const runPlain = (book: PlainBook, runs = 1) =>
    measure(book.name, runs, () => benchmark(`${SERVER}/books/${book.id}`, { width: pixels }));

  // Without touching the screen (adb shell am start -d …):
  //   pdfreader://secure?book=<title>&runs=2&clear=1   sealed book, secure API
  //   pdfreader://bench?book=<file name>&runs=3         plain PDF (PLAIN_BOOKS_DIR)
  useEffect(() => {
    const onUrl = (url: string | null | undefined) => {
      // pdfreader://file?path=<absolute path>&page=0&demo=annotate|verify|sign|ink|reflow
      if (url?.startsWith('pdfreader://file')) {
        const p = url.match(/[?&]path=([^&]+)/)?.[1];
        if (!p) return;
        const path = decodeURIComponent(p);
        const page = url.match(/[?&]page=(\d+)/)?.[1];
        openFile(path, path.split('/').pop() ?? path, { initialPage: page ? Number(page) : undefined, demo: url.match(/[?&]demo=([\w-]+)/)?.[1] });
        return;
      }
      const name = url?.match(/[?&]book=([^&]+)/)?.[1];
      if (!url || !name) return;
      const title = decodeURIComponent(name);
      const runs = Number(url.match(/[?&]runs=(\d+)/)?.[1] ?? 1);
      if (url.startsWith('pdfreader://read')) {
        // pdfreader://read?book=<title>&page=500&mode=horizontal
        const page = Number(url.match(/[?&]page=(\d+)/)?.[1] ?? 0);
        // Without &mode=, the reader's saved layout.
        const mode = /[?&]mode=horizontal/.test(url) ? 'horizontal' : /[?&]mode=vertical/.test(url) ? 'vertical' : undefined;
        // &id=<bookId> opens by id, as an app with an offline library would,
        // even if the book is no longer in the user's list.
        const byId = url.match(/[?&]id=([^&]+)/)?.[1];
        login()
          .then((list) => {
            const book = byId ? { id: byId, title } : list.find((b) => b.title === title);
            if (!book) throw new Error(`No sealed book titled ${title}`);
            setReading({
              openedAt: Date.now(),
              title: book.title,
              source: { bookId: book.id },
              initialPage: page,
              initialMode: mode,
              tour: /[?&]tour=1/.test(url),
              jump: Number(url.match(/[?&]jump=(\d+)/)?.[1] ?? 0),
              demo: url.match(/[?&]demo=([\w-]+)/)?.[1],
            });
          })
          .catch((e) => setError(String(e)));
      } else if (url.startsWith('pdfreader://secure')) {
        login()
          .then((list) => {
            const book = list.find((b) => b.title === title);
            if (!book) throw new Error(`No sealed book titled ${title}`);
            if (/[?&]clear=1/.test(url)) secureClearCache();
            return runSecure(book, runs);
          })
          .catch((e) => {
            setError(String(e));
            void report({ book: title, error: String(e) });
          });
      } else {
        fetch(`${SERVER}/books`)
          .then((r) => r.json())
          .then((list: PlainBook[]) => {
            const book = list.find((b) => b.name === title);
            if (book) void runPlain(book, runs);
            else setError(`No book named ${title}`);
          })
          .catch((e) => setError(`Server: ${String(e)}`));
      }
    };
    void Linking.getInitialURL().then(onUrl);
    const sub = Linking.addEventListener('url', (e) => onUrl(e.url));
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A new key for every opening: a deep link while reading opens a fresh reader.
  if (reading) {
    return (
      <Reader
        key={reading.openedAt}
        {...reading}
        report={(body) => void report({ book: reading.title, ...body })}
        signIn={() => login()}
        onOpenFile={(path, title) => {
          void refreshFiles();
          // The demo goes on with the new copy: check its signatures.
          setReading({ openedAt: Date.now(), title, source: { uri: path }, p12: TEST_P12, demo: reading.demo ? 'verify' : undefined, initialPage: reading.initialPage });
        }}
        onClose={() => {
          setReading(null);
          void refreshFiles();
        }}
      />
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <StatusBar style="dark" />
      <Text style={styles.title}>PDF reader spike</Text>

      <Text style={styles.section}>Sealed books (secure API)</Text>
      <Text style={styles.dim}>{device ? `Device ${device}, keys in the Android Keystore` : 'Signing in…'}</Text>
      {books.map((b) => (
        <View key={b.id} style={styles.book}>
          <Pressable style={styles.bookOpen} onPress={() => setReading({ title: b.title, source: { bookId: b.id } })} disabled={!!busy}>
            <Text style={styles.bookName} numberOfLines={1}>
              {b.title}
            </Text>
            <Text style={styles.dim}>{mb(b.fileSize)}</Text>
          </Pressable>
          <Pressable onPress={() => runSecure(b, 2)} disabled={!!busy} hitSlop={8}>
            <Text style={styles.linkText}>Measure</Text>
          </Pressable>
        </View>
      ))}
      {books.length > 0 && (
        <Pressable style={styles.link} onPress={() => secureClearCache()} disabled={!!busy}>
          <Text style={styles.linkText}>Clear the encrypted cache</Text>
        </Pressable>
      )}

      <Text style={styles.section}>PDF files on this phone</Text>
      {files.length === 0 && <Text style={styles.dim}>None: adb push a PDF to /sdcard/Android/data/dev.example.pdfreader/files/</Text>}
      {files.map((f) => (
        <Pressable key={f.path} style={styles.book} onPress={() => openFile(f.path, f.name)}>
          <Text style={styles.bookName} numberOfLines={1}>
            {f.name}
          </Text>
          <Text style={styles.dim}>{mb(f.bytes)}</Text>
        </Pressable>
      ))}

      {plainBooks.length > 0 && <Text style={styles.section}>Plain PDFs (benchmark only)</Text>}
      {plainBooks.map((b) => (
        <Pressable key={b.id} style={styles.book} onPress={() => runPlain(b)} disabled={!!busy}>
          <Text style={styles.bookName} numberOfLines={1}>
            {b.name}
          </Text>
          <Text style={styles.dim}>{mb(b.bytes)}</Text>
        </Pressable>
      ))}

      {busy && <Text style={styles.dim}>Measuring {busy}…</Text>}
      {error && <Text style={styles.error}>{error}</Text>}
      {result && (
        <View style={styles.result}>
          {result.licenseMs != null && (
            <Text>
              license {ms(result.licenseMs)} · Keystore unwrap {ms(result.unwrapMs ?? 0)} · cached chunks at open{' '}
              {result.cachedChunksAtOpen}
            </Text>
          )}
          <Text>
            open {ms(result.openMs)} · {result.pageCount} pages · sizes {ms(result.pageSizesMs)}
          </Text>
          <Text>
            fetched to open: {mb(result.bytesAfterOpen)} in {result.requestsAfterOpen} requests (file {mb(result.fileBytes)})
          </Text>
          {result.renders.map((r) => (
            <Text key={r.page}>
              page {r.page + 1}: {r.width}×{r.height} in {ms(r.ms)}, {mb(r.bytes)}
            </Text>
          ))}
          <Text>512 px tile at 4×: {ms(result.tile4xMs)}</Text>
          <Text>
            20 thumbnails: avg {ms(result.thumbnails.avgMs)}, max {ms(result.thumbnails.maxMs)}
          </Text>
          {result.chunksFromNetwork != null && (
            <Text>
              chunks: {result.chunksFromNetwork} from the network, {result.chunksFromDisk} from the encrypted cache
            </Text>
          )}
          <Text>
            total fetched: {mb(result.bytesTotal)} in {result.requestsTotal} requests
          </Text>
          {result.firstPageUri && (
            <Image source={{ uri: result.firstPageUri }} style={[styles.page, { width: width - 32 }]} resizeMode="contain" />
          )}
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { padding: 16, paddingTop: 56, gap: 8 },
  title: { fontSize: 22, fontWeight: '700' },
  section: { fontSize: 13, fontWeight: '700', color: '#555', marginTop: 12, textTransform: 'uppercase' },
  book: { padding: 12, borderRadius: 10, backgroundColor: '#f1f3f4', flexDirection: 'row', gap: 8 },
  bookName: { flex: 1, fontWeight: '600' },
  bookOpen: { flex: 1, flexDirection: 'row', gap: 8 },
  dim: { color: '#666' },
  error: { color: '#c62828' },
  link: { paddingVertical: 6 },
  linkText: { color: '#1a73e8' },
  result: { gap: 4, marginTop: 8 },
  page: { height: 420, marginTop: 8, backgroundColor: '#eee' },
});

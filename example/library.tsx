/**
 * The books of the example app: the PDF files on the phone and the sealed
 * books of the sample server, with their covers and how far they were read;
 * and which one is open.
 */
import {
  Annotations,
  benchmark,
  documentCover,
  localPdfs,
  printPdf,
  secureBenchmark,
  secureBooks,
  secureClearCache,
  secureLogin,
  type BenchmarkResult,
  type DocumentCover,
  type PdfSource,
  type ReadingProgress,
  type SecureBenchmarkResult,
  type SecureBook,
} from 'expo-pdf-reader';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Linking, LogBox, PixelRatio, useWindowDimensions } from 'react-native';

// Demo recording: hide the dev warning toast so the clip is clean.
if (process.env.EXPO_PUBLIC_DEMO_OPEN) LogBox.ignoreAllLogs(true);

import type { ReaderProps } from 'expo-pdf-reader/ui';

// The sample server (npm run server) on the computer, reached through
// `adb reverse tcp:3100 tcp:3100` on Android, or the Mac's LAN address on iOS
// (set EXPO_PUBLIC_SERVER=http://<mac-ip>:3100, which has no adb reverse).
export const SERVER = process.env.EXPO_PUBLIC_SERVER ?? 'http://localhost:3100';
// Written by `npm run setup-demo --workspace server` to example/.env.local.
const DEMO_EMAIL = process.env.EXPO_PUBLIC_DEMO_EMAIL;
const DEMO_PASSWORD = process.env.EXPO_PUBLIC_DEMO_PASSWORD;
// A test certificate (.p12 on the phone) for signing without a certificate
// installed in Android; written to example/.env.local, never committed.
const TEST_P12 =
  process.env.EXPO_PUBLIC_TEST_P12 && process.env.EXPO_PUBLIC_TEST_P12_PASSWORD
    ? { path: process.env.EXPO_PUBLIC_TEST_P12, password: process.env.EXPO_PUBLIC_TEST_P12_PASSWORD }
    : undefined;

export type Book = {
  id: string;
  title: string;
  source: PdfSource;
  kind: 'file' | 'sealed';
  /** A copy the reader made: signed with a certificate, or with handwriting in it. */
  copy?: 'signed' | 'ink';
  bytes: number;
  modifiedAt: number;
  info?: DocumentCover;
  progress?: ReadingProgress | null;
};

/** Where a book is on the screen: it opens from there, and closes back to it. */
export type Rect = { x: number; y: number; width: number; height: number };
export type Reading = Omit<ReaderProps, 'onClose' | 'onReady'> & { openedAt: number; book?: Book; from?: Rect };

export type PlainBook = { id: string; name: string; bytes: number };
export type Result = BenchmarkResult & Partial<SecureBenchmarkResult>;

/**
 * The test hooks: scripted demos, page tours and benchmarks driven by deep
 * links, with their results sent to the computer. Only in development, or in a
 * build made for testing (EXPO_PUBLIC_TEST_HOOKS=1): the pdfreader:// scheme is
 * public, and a demo reports page text to whatever listens on localhost:3100.
 */
export const TEST_HOOKS = __DEV__ || process.env.EXPO_PUBLIC_TEST_HOOKS === '1';

/**
 * A tiny in-memory PDF (a 1-page "bill"), base64. Demonstrates opening and
 * printing a document the app holds in memory — `source: { base64 }` — with
 * nothing on disk. Shown in the library only with the test hooks on.
 */
export const DEMO_BILL_BASE64 =
  'JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCAzMDAgMjAwXSAvUmVzb3VyY2VzIDw8IC9Gb250IDw8IC9GMSA1IDAgUiA+PiA+PiAvQ29udGVudHMgNCAwIFIgPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCA3OCA+PgpzdHJlYW0KQlQgL0YxIDIwIFRmIDQwIDExMCBUZCAoSW4tYXBwIGJpbGwgZGVtbykgVGogMCAtMzAgVGQgKGJhc2U2NCBzb3VyY2UgT0spIFRqIEVUCmVuZHN0cmVhbQplbmRvYmoKNSAwIG9iago8PCAvVHlwZSAvRm9udCAvU3VidHlwZSAvVHlwZTEgL0Jhc2VGb250IC9IZWx2ZXRpY2EgPj4KZW5kb2JqCnhyZWYKMCA2CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAwOSAwMDAwMCBuIAowMDAwMDAwMDU4IDAwMDAwIG4gCjAwMDAwMDAxMTUgMDAwMDAgbiAKMDAwMDAwMDI0MSAwMDAwMCBuIAowMDAwMDAwMzY5IDAwMDAwIG4gCnRyYWlsZXIKPDwgL1NpemUgNiAvUm9vdCAxIDAgUiA+PgpzdGFydHhyZWYKNDM5CiUlRU9G';

/**
 * A tiny in-memory image (a QR-style PNG), base64. Demonstrates `printImage`
 * sending an app-rendered image — a QR code, barcode or label — straight to the
 * print dialog with nothing on disk. Not a scannable code, just a sharp bitmap.
 */
export const DEMO_QR_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAVwAAAFcCAAAAAChfVnwAAACz0lEQVR42u3cwRGDMAwEQPpvmlSQjIUkB9t7TybCeMnrBrhuacuFAC5cgQsXrsCFC1fgwoUrcOHCFbhw4QpcuAIXLlx5hHs1JLrW0AaK1mrZF1y4cOHChQsXLly4cOHChQt3eJPhUuPL+aNAVbNV1w8XLly4cOHChQsXLly4cOHCHd/ASJER/U03aMe+4MKFCxcuXLhw4cKFCxcuXLh9uNFN/msWLly4cOHChQsXLly4cOHChfv+4uZ+QeDChQsXLly4cOHChQsXLly4/8Xt3nB3oVO1L7hw4cKFCxcuXLhw4cKFCxduvrhxHC5cuI7DhQsXFly4cGHBhQu3qrDIlCbbzsKFCxcuXLhw4cKFCxcuXLhwfy4WvbiZD3+8YhYuXLhw4cKFCxcuXLhw4cKFK4nAhQtX4MKFK3DhwhW4cE/GrSo4MuVOZt2Zs3DhwoULFy5cuHDhwoULFy7ch8NePukrbuDChQsXLly4cOHChQsXLtzFcasubqQc2fZmwIULFy5cuHDhwoULFy5cuHB/LnbEBylmfswCLly4cOHChQsXEFy4cOHCPQC3qug5IXDhwoULFy5cuHDhwoULF+7JuEqZ/J8GLly4cOHChQsXLly4cOHChZt/GSPzgkpm3ZmzcOHChQsXLly4cOHChQsXLtzx7ITSPgsXLly4cOHChQsXLly4cOEejHtNTPSmLjMLFy5cuHDhwoULFy5cuHDhwh0+kcCFC1fgwoUrcOHChQsXLtwR3GgRE33wYsVCBy5cuHDhwoULFy5cuHDhwoXbh5s5/yqzcOHChQsXLly4cOHChQsXLtw5xc1OoK9rxeDChQsXLly4cOHChQsXLtxFcDNZ/eGP9uIGLly4cOHChQsXLly4cOHC3RS3KvdhgQsXLly4cOHChQsXLly4cE/GFbhw4QpcuAIXLlyBCxeuwIULV+DChStw4cIVuHAFbnM+gOTlVbNVvNwAAAAASUVORK5CYII=';

/** Results also go to the server (BENCH_LOG=1): logcat is filtered on some phones. */
export const report = (body: object) =>
  TEST_HOOKS ? fetch(`${SERVER}/bench`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {}) : Promise.resolve();

/** annual_report-signed-123456.pdf → "annual report", a signed copy. */
export function nameOf(file: string): { title: string; copy?: Book['copy'] } {
  const base = file.split('/').pop()!.replace(/\.pdf$/i, '');
  const copy = /-(signed|ink)-\d+$/.exec(base)?.[1] as Book['copy'];
  return { title: base.replace(/(-(signed|ink)-\d+)+$/, '').replace(/[_]+/g, ' ').trim() || base, copy };
}

/** 0..1, how much of a book was read. */
export const readPart = (b: Book) => (b.progress && b.progress.pageCount ? Math.min(1, b.progress.readPages / b.progress.pageCount) : 0);
/** Where the reader left off, 0..1. */
export const reachedPart = (b: Book) => (b.progress && b.progress.pageCount > 1 ? b.progress.page / (b.progress.pageCount - 1) : 0);
export const isStarted = (b: Book) => !!b.progress && (b.progress.page > 0 || b.progress.readPages > 1);
export const isFinished = (b: Book) => readPart(b) > 0.95;

type Library = {
  books: Book[];
  /** Every book on the shelf was looked at (cover, progress). */
  covers: boolean;
  /** The first listing is done. */
  loaded: boolean;
  server: 'connecting' | 'on' | 'off';
  /** Why the book server was not reached. */
  serverError: string;
  device: string | null;
  plainBooks: PlainBook[];
  refresh: () => Promise<void>;
  login: () => Promise<SecureBook[]>;
  reading: Reading | null;
  open: (book: Book, from?: Rect, extra?: Partial<Reading>) => void;
  openFile: (path: string, title: string, extra?: Partial<Reading>) => void;
  close: () => void;
  /** Details of a book, over the library. */
  details: { book: Book; from?: Rect } | null;
  showDetails: (d: { book: Book; from?: Rect } | null) => void;
  // Developer tools.
  busy: string | null;
  error: string | null;
  result: Result | null;
  measureSealed: (book: { id: string; title: string }, runs?: number) => Promise<void>;
  measurePlain: (book: PlainBook, runs?: number) => Promise<void>;
  p12: typeof TEST_P12;
};

const Context = createContext<Library | null>(null);
export const useLibrary = () => useContext(Context)!;

export function LibraryProvider({ children }: { children: ReactNode }) {
  const { width } = useWindowDimensions();
  const pixels = Math.round(width * PixelRatio.get());
  const [files, setFiles] = useState<{ path: string; name: string; bytes: number; modifiedAt: number }[]>([]);
  const [sealed, setSealed] = useState<SecureBook[]>([]);
  const [extra, setExtra] = useState<Record<string, { info?: DocumentCover; progress?: ReadingProgress | null }>>({});
  const [loaded, setLoaded] = useState(false);
  const [server, setServer] = useState<Library['server']>('connecting');
  const [serverError, setServerError] = useState('');
  const [device, setDevice] = useState<string | null>(null);
  const [plainBooks, setPlainBooks] = useState<PlainBook[]>([]);
  const [reading, setReading] = useState<Reading | null>(null);
  const [details, showDetails] = useState<Library['details']>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const loggedIn = useRef<Promise<SecureBook[]> | null>(null);

  const same = useRef(new Map<string, Book>());
  const books = useMemo<Book[]>(() => {
    const list: Book[] = [
      // An in-memory PDF opened from base64 (test hooks only): exercises
      // `source: { base64 }` for an app-generated bill — view, then print.
      ...(TEST_HOOKS ? [{ id: 'demo:bill-base64', title: 'In-app bill (base64)', source: { base64: DEMO_BILL_BASE64 }, kind: 'file' as const, bytes: 621, modifiedAt: 0 }] : []),
      // A PDF bundled in the app (test hooks only): exercises `source: { asset }`
      // from a `require()`, resolved with expo-asset before it opens.
      ...(TEST_HOOKS ? [{ id: 'demo:bundled-asset', title: 'Bundled sample (asset)', source: { asset: require('./assets/sample.pdf') }, kind: 'file' as const, bytes: 621, modifiedAt: 0 }] : []),
      // A password-protected PDF (test hooks only): no password in the source, so
      // the reader prompts — the password is "test".
      ...(TEST_HOOKS ? [{ id: 'demo:locked', title: 'Protected sample (password: test)', source: { asset: require('./assets/locked.pdf') }, kind: 'file' as const, bytes: 1100, modifiedAt: 0 }] : []),
      // A remote PDF kept on disk for offline reading (test hooks only, needs the
      // plain-books server): exercises `source: { uri, cache: 'persistent' }`.
      // Open it once online, then turn off the network and reopen — `onLoad`
      // reports `isStale`. The first plain book stands in for a real URL.
      ...(TEST_HOOKS && plainBooks[0]
        ? [{ id: `demo:cached:${plainBooks[0].id}`, title: `Remote, cached offline: ${plainBooks[0].name}`, source: { uri: `${SERVER}/books/${plainBooks[0].id}`, cache: 'persistent' } as PdfSource, kind: 'file' as const, bytes: plainBooks[0].bytes, modifiedAt: 0 }]
        : []),
      ...files.map((f) => ({ id: `${f.path}|${f.bytes}|${f.modifiedAt}`, ...nameOf(f.name), source: { uri: f.path }, kind: 'file' as const, bytes: f.bytes, modifiedAt: f.modifiedAt })),
      ...sealed.map((b) => ({ id: `book:${b.id}`, title: b.title, source: { bookId: b.id }, kind: 'sealed' as const, bytes: b.fileSize, modifiedAt: 0 })),
    ];
    return list.map((b) => {
      const x = extra[b.id];
      const old = same.current.get(b.id);
      // The same object as before when nothing changed, so its cover is not drawn again.
      if (old && old.info === x?.info && old.progress === x?.progress && old.title === b.title) return old;
      const next = { ...b, ...x };
      same.current.set(b.id, next);
      return next;
    });
  }, [files, sealed, extra, plainBooks]);

  // Covers and progress, a book at a time: those not looked at yet, and all of them again after reading.
  const [round, setRound] = useState(0);
  const [covers, setCovers] = useState(false);
  const looked = useRef(new Map<string, number>());
  useEffect(() => {
    let stop = false;
    void (async () => {
      let found: Record<string, { info?: DocumentCover; progress?: ReadingProgress | null }> = {};
      let since = Date.now();
      const tell = () => {
        const now = found;
        found = {};
        since = Date.now();
        if (Object.keys(now).length) setExtra((cur) => ({ ...cur, ...now }));
      };
      for (const b of books) {
        if (stop) return tell();
        // Each time redraws the shelves: a few books at a time when covers are being made.
        if (Date.now() - since > 900) tell();
        if (looked.current.get(b.id) === round) continue;
        looked.current.set(b.id, round);
        try {
          const info = b.info ?? (await documentCover(b.source));
          const progress = await Annotations.progress(info.key);
          if (b.info && b.progress?.updatedAt === progress?.updatedAt) continue;
          found[b.id] = { info, progress };
        } catch {
          // Not a readable PDF, or a sealed book offline: it keeps its plain cover.
        }
      }
      tell();
      if (!stop && files.length + sealed.length) setCovers(true);
    })();
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, sealed, round]);

  /** Signs in once (the device keys are made in the Keystore the first time). */
  const login = useCallback(
    () =>
      (loggedIn.current ??= (async () => {
        if (!DEMO_EMAIL || !DEMO_PASSWORD) throw new Error('No demo user: run `npm run setup-demo --workspace server` first');
        const { deviceId, offline } = await secureLogin(SERVER, DEMO_EMAIL, DEMO_PASSWORD);
        setDevice(deviceId);
        const list = await secureBooks();
        setSealed(list);
        if (offline) {
          // The books read before open; the next refresh tries the server again.
          loggedIn.current = null;
          setServer('off');
          setServerError('');
          return list;
        }
        setServer('on');
        setServerError('');
        return list;
      })().catch((e) => {
        loggedIn.current = null;
        setServer('off');
        setServerError(e instanceof Error ? e.message : String(e));
        throw e;
      })),
    [],
  );

  const refresh = useCallback(async () => {
    await localPdfs().then(setFiles, () => {});
    setLoaded(true);
    // Demo recording: skip the sealed-books sign-in so no "server offline" banner.
    if (!process.env.EXPO_PUBLIC_DEMO_OPEN) await login().catch(() => {});
    setRound((r) => r + 1);
  }, [login]);

  useEffect(() => {
    void refresh();
    // Unencrypted books exist only when the server runs with PLAIN_BOOKS_DIR.
    fetch(`${SERVER}/books`)
      .then((r) => (r.ok ? r.json() : []))
      .then(setPlainBooks)
      .catch(() => {});
  }, [refresh]);

  const open = useCallback((book: Book, from?: Rect, more: Partial<Reading> = {}) => {
    showDetails(null);
    setReading({ openedAt: Date.now(), title: book.title, source: book.source, p12: book.kind === 'file' ? TEST_P12 : undefined, book, from, ...more });
  }, []);
  const openFile = useCallback((path: string, title: string, more: Partial<Reading> = {}) => {
    showDetails(null);
    setReading({ openedAt: Date.now(), title, source: { uri: path }, p12: TEST_P12, ...more });
  }, []);
  const close = useCallback(() => {
    setReading(null);
    void localPdfs().then(setFiles, () => {});
    setRound((r) => r + 1);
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
  const measureSealed = (book: { id: string; title: string }, runs = 1) => measure(book.title, runs, () => secureBenchmark(book.id, { width: pixels }));
  const measurePlain = (book: PlainBook, runs = 1) => measure(book.name, runs, () => benchmark(`${SERVER}/books/${book.id}`, { width: pixels }));

  // Without touching the screen (adb shell am start -d …):
  //   pdfreader://file?path=<absolute path>&page=0
  //   pdfreader://read?book=<title>&page=500&mode=horizontal
  // and with the test hooks (TEST_HOOKS) only:
  //   …&demo=annotate|verify|sign|ink|reflow…, &tour=1, &jump=<n>
  //   pdfreader://secure?book=<title>&runs=2&clear=1   sealed book, secure API
  //   pdfreader://bench?book=<file name>&runs=3         plain PDF (PLAIN_BOOKS_DIR)
  useEffect(() => {
    const onUrl = (url: string | null | undefined) => {
      const demo = TEST_HOOKS ? url?.match(/[?&]demo=([\w-]+)/)?.[1] : undefined;
      if (url?.startsWith('pdfreader://file')) {
        const p = url.match(/[?&]path=([^&]+)/)?.[1];
        if (!p) return;
        const path = decodeURIComponent(p);
        // A PDF, by its full path: nothing else of the app's files.
        if (!path.startsWith('/') || !/\.pdf$/i.test(path) || path.split('/').includes('..')) return setError('Not a PDF file');
        const page = url.match(/[?&]page=(\d+)/)?.[1];
        openFile(path, path.split('/').pop() ?? path, { initialPage: page ? Number(page) : undefined, demo, tour: TEST_HOOKS && /[?&]tour=1/.test(url) });
        return;
      }
      // Test hook: pdfreader://print?path=<absolute .pdf> opens the system
      // print dialog for a local file (exercises printPdf without the UI).
      if (TEST_HOOKS && url?.startsWith('pdfreader://print')) {
        const p = url.match(/[?&]path=([^&]+)/)?.[1];
        if (!p) return;
        const path = decodeURIComponent(p);
        if (!path.startsWith('/') || !/\.pdf$/i.test(path) || path.split('/').includes('..')) return setError('Not a PDF file');
        printPdf(path, { jobName: path.split('/').pop() })
          .then((r) => void report({ book: 'print', result: r }))
          .catch((e) => setError(String(e)));
        return;
      }
      const name = url?.match(/[?&]book=([^&]+)/)?.[1];
      if (!url || !name) return;
      const title = decodeURIComponent(name);
      const runs = Number(url.match(/[?&]runs=(\d+)/)?.[1] ?? 1);
      if (url.startsWith('pdfreader://read')) {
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
              tour: TEST_HOOKS && /[?&]tour=1/.test(url),
              jump: TEST_HOOKS ? Number(url.match(/[?&]jump=(\d+)/)?.[1] ?? 0) : 0,
              demo,
            });
          })
          .catch((e) => setError(String(e)));
      } else if (!TEST_HOOKS) {
        return;
      } else if (url.startsWith('pdfreader://secure')) {
        login()
          .then((list) => {
            const book = list.find((b) => b.title === title);
            if (!book) throw new Error(`No sealed book titled ${title}`);
            if (/[?&]clear=1/.test(url)) secureClearCache();
            return measureSealed(book, runs);
          })
          .catch((e) => {
            setError(String(e));
            void report({ book: title, error: String(e) });
          });
      } else if (url.startsWith('pdfreader://bench')) {
        fetch(`${SERVER}/books`)
          .then((r) => r.json())
          .then((list: PlainBook[]) => {
            const book = list.find((b) => b.name === title);
            if (book) void measurePlain(book, runs);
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

  // iOS has no adb to send the benchmark deep links, so when
  // EXPO_PUBLIC_BENCH_AUTORUN=1 the app itself benchmarks benchmark() over the
  // ranged URL for each fixture on the server (smallest first, 3 runs) and
  // posts the results back; serve-ios.mjs captures them.
  const autorun = useRef(false);
  useEffect(() => {
    if (!TEST_HOOKS || process.env.EXPO_PUBLIC_BENCH_AUTORUN !== '1' || autorun.current) return;
    autorun.current = true;
    void (async () => {
      await new Promise((r) => setTimeout(r, 1500));
      try {
        const listed: PlainBook[] = await fetch(`${SERVER}/books`).then((r) => r.json());
        const list = [...listed].sort((a, b) => a.bytes - b.bytes);
        for (const book of list) await measurePlain(book, 3);
        void report({ book: 'all', done: true });
      } catch (e) {
        void report({ book: 'autorun', error: String(e) });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Demo recording: show the library, then open EXPO_PUBLIC_DEMO_OPEN with the
  // scripted scroll (tour). Avoids the system "Open in…?" prompt that a deep
  // link from outside the app would raise. iOS has no CLI tap on a real device.
  useEffect(() => {
    const p = process.env.EXPO_PUBLIC_DEMO_OPEN;
    if (!TEST_HOOKS || !p) return;
    const t = setTimeout(() => openFile(p, p.split('/').pop() ?? p, { tour: true }), 2200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Demo: open the system print dialog for EXPO_PUBLIC_DEMO_PRINT (a .pdf path)
  // in-app, so a simulator can screenshot the print sheet without the "Open
  // in…?" prompt a deep link would raise.
  useEffect(() => {
    const p = process.env.EXPO_PUBLIC_DEMO_PRINT;
    if (!TEST_HOOKS || !p) return;
    const t = setTimeout(() => {
      printPdf(p, { jobName: p.split('/').pop() })
        .then((r) => void report({ book: 'print', result: r }))
        .catch((e) => setError(String(e)));
    }, 2500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Context.Provider
      value={{ books, covers, loaded, server, serverError, device, plainBooks, refresh, login, reading, open, openFile, close, details, showDetails, busy, error, result, measureSealed, measurePlain, p12: TEST_P12 }}
    >
      {children}
    </Context.Provider>
  );
}

import { requireNativeModule } from 'expo-modules-core';
import { Platform, StatusBar } from 'react-native';

import { resolveSource } from './assets';
import type { PdfReaderViewRef } from './PdfReaderView';
import type { CacheMode, PdfSource } from './PdfReaderView';
import type { Annotation, DocumentCover, FileOrigin, SavedSignature, HistoryState, ImageSource, LinkCheck, LinkSafety, MergeInput, PdfSignature, PrintOptions, PrintResult, PrintSource, ReadingProgress, SignOptions, UndoResult } from './types';

export type SyncResult = {
  sent: number;
  received: number;
  at: number;
  /** Not backed up, and sent again next time: an annotation id or "progress:<doc>", and why (invalid, too_large, other_document, full). */
  refused: { id: string; reason: string }[];
};

export type BenchmarkRender = {
  page: number;
  width: number;
  height: number;
  ms: number;
  code: number;
  /** Bytes downloaded for this render (ranged sources only). */
  bytes: number | null;
};

export type BenchmarkResult = {
  connectMs: number;
  openMs: number;
  fileBytes: number;
  bytesAfterOpen: number | null;
  requestsAfterOpen: number | null;
  pageCount: number;
  pageSizesMs: number;
  renders: BenchmarkRender[];
  rerenderPage0Ms: number;
  tile4xMs: number;
  thumbnails: { from: number; count: number; avgMs: number; maxMs: number };
  nativeHeapMb: { start: number; peak: number; end: number };
  bytesTotal: number | null;
  requestsTotal: number | null;
  firstPageUri?: string;
  tileUri?: string;
};

export type SecureBook = { id: string; title: string; fileSize: number; chunkCount: number };

/** Paid features an account may use (server/src/subscriptions.js). */
export type SubscriptionFeatures = { drm: boolean; signing: boolean };

/**
 * The account's subscription, from {@link secureSubscription}. A signed,
 * device-bound token checked offline: a subscriber keeps their features until
 * `expiresAt` (a lease, re-fetched online); a free account has `tier: 'free'`
 * and no features.
 */
export type Subscription = {
  tier: string;
  features: SubscriptionFeatures;
  /** When the lease ends (ms epoch): online, the app re-fetches past this; 0 for the free tier. */
  expiresAt: number;
  /**
   * How long the cached token keeps working *offline* past the lease (ms epoch)
   * — a bounded cushion (never past `subscriptionEndsAt`) so a flaky network
   * does not drop a paid feature the moment the lease expires. Equals
   * `expiresAt` for the free tier (no grace). A reachable server overrides it.
   */
  graceUntil: number;
  /** When the subscription itself ends (ms epoch); 0 when none or no end. */
  subscriptionEndsAt: number;
};

export type SecureBenchmarkResult = BenchmarkResult & {
  licenseMs: number;
  /** Getting the content key: imported into the Android Keystore, or unwrapped with the device's RSA key (iOS: Keychain). */
  unwrapMs: number;
  licenseExpiresAt: number;
  cachedChunksAtOpen: number;
  chunksFromNetwork: number;
  chunksFromDisk: number;
};

type NativeModule = {
  benchmark(
    source: string,
    options: { width?: number; viaSource?: boolean; headers?: Record<string, string> },
  ): Promise<BenchmarkResult>;
  secureLogin(server: string, email: string, password: string, options?: SecureLoginOptions): Promise<SecureLogin>;
  secureBooks(): Promise<SecureBook[]>;
  secureSubscription(): Promise<Subscription>;
  secureBenchmark(bookId: string, options: { width?: number }): Promise<SecureBenchmarkResult>;
  secureClearCache(): void;
  annotationsList(doc: string, light: boolean): Promise<Annotation[]>;
  annotationsDeleted(doc: string, light: boolean): Promise<Annotation[]>;
  annotationsRestore(id: string): Promise<Annotation | null>;
  detectText(text: string): { kind: 'uri' | 'email' | 'phone' | 'address' | 'date'; value: string; start: number; end: number }[];
  annotationsPut(a: Partial<Annotation> & Pick<Annotation, 'doc' | 'page' | 'kind'>): Promise<Annotation>;
  annotationsDelete(id: string): Promise<void>;
  annotationsDeleteAll(doc: string, ids: string[]): Promise<void>;
  signaturesList(): Promise<SavedSignature[]>;
  signaturesSave(s: SavedSignature): Promise<SavedSignature>;
  signaturesRemove(id: string): Promise<void>;
  fileOrigin(path: string): Promise<FileOrigin[]>;
  revertFile(path: string): Promise<string>;
  toggleBookmark(doc: string, page: number, title: string | null): Promise<boolean>;
  documentCover(source: PdfSource): Promise<DocumentCover>;
  cacheDownload(source: PdfSource, id: string): Promise<CacheEntry>;
  cacheCancel(id: string): void;
  cacheEvict(source: PdfSource): Promise<void>;
  cacheClear(): void;
  readingProgress(doc: string): Promise<ReadingProgress | null>;
  annotationsSync(): Promise<SyncResult>;
  annotationsExport(): Promise<{ annotations: Annotation[]; progress: object[] }>;
  annotationsMarkExported(ids: string[]): Promise<void>;
  annotationsImport(items: Annotation[]): Promise<number>;
  copyText(text: string): void;
  setImmersive(on: boolean): Promise<void>;
  setNavigationBar(color: string, darkButtons: boolean): Promise<void>;
  systemInsets(): { top: number; bottom: number };
  systemNightMode(): 'dark' | 'light' | 'auto';
  getPreferences(): string | null;
  setPreferences(json: string): void;
  localPdfs(): Promise<{ path: string; name: string; bytes: number; modifiedAt: number }[]>;
  chooseCertificate(): Promise<string | null>;
  writeInkToPdf(input: string, output: string, doc: string, ids: string[] | null, options: { documentPassword?: string } | null): Promise<{ path: string; strokes: number }>;
  signPdf(input: string, output: string, options: SignOptions): Promise<{ path: string; signer: string }>;
  extendSignature(input: string, output: string, options: { documentPassword?: string } | null): Promise<{ path: string }>;
  mergePdfs(inputs: { path: string; password?: string; pages?: number[] }[], output: string): Promise<{ path: string; pageCount: number }>;
  verifyPdf(path: string, roots: string[] | null): Promise<PdfSignature[]>;
  printPdf(source: { path?: string; base64?: string }, options: PrintOptions | null): Promise<PrintResult>;
  printImage(source: { path?: string; base64?: string }, options: PrintOptions | null): Promise<PrintResult>;
  aiAsk(body: object): Promise<AssistantAnswer>;
  analyzeLink(url: string, shown: string | null): LinkSafety;
  checkLink(url: string): Promise<LinkCheck>;
  openTarget(kind: string, value: string, force: boolean | null): Promise<void>;
  historyState(doc: string): Promise<HistoryState>;
  undo(doc: string): Promise<UndoResult | null>;
  redo(doc: string): Promise<UndoResult | null>;
  markSent(path: string): Promise<boolean>;
  addListener(event: 'onHistoryChange', listener: (state: HistoryState) => void): { remove(): void };
  addListener(event: 'onFileProgress', listener: (p: { output: string; done: number }) => void): { remove(): void };
  addListener(event: 'onCacheProgress', listener: (p: { id: string; loaded: number; total: number }) => void): { remove(): void };
};

const native = requireNativeModule<NativeModule>('ExpoPdfReader');

/**
 * Spike: opens `source` (a file path or an http(s) URL served with Range
 * support) with PDFium and measures opening and rendering.
 */
export function benchmark(
  source: string,
  options: { width?: number; viaSource?: boolean; headers?: Record<string, string> } = {},
): Promise<BenchmarkResult> {
  return native.benchmark(source, options);
}

export type SecureLoginOptions = {
  /**
   * Google Cloud project number linked to the app in Play Console: with it
   * (and com.google.android.play:integrity in the app), registration carries
   * a Play Integrity verdict for servers that ask (PLATFORM_INTEGRITY).
   */
  cloudProjectNumber?: number;
  /**
   * TLS pins: base64 SHA-256 of a SubjectPublicKeyInfo in the server's
   * certificate chain (its own key, an intermediate's or the root's). The
   * system checks the certificate as always, then one of these keys must be
   * in the chain, so a certificate from another CA, or one installed on the
   * phone, is refused. Needs an https server. Give two or more (the current
   * key and a backup), or a renewal with a new key locks the app out.
   */
  pins?: string[];
  /**
   * The key that signs licenses (base64 SubjectPublicKeyInfo, what
   * `GET /v1/license-key` gives), shipped with the app. Without it the key is
   * learned from the server at the first sign-in and kept.
   */
  licenseKey?: string;
};

export type SecureLogin = {
  deviceId: string;
  /**
   * The server could not be reached (no network, or it answered 5xx, 408 or
   * 429), and this user signed in on this device last, with this password:
   * the books read before open until their licenses expire, `secureBooks`
   * gives the list of the last time, and the rest needs the server.
   */
  offline: boolean;
};

/**
 * Signs in to the sample book server (server/README.md). The first time, the
 * device's keys are generated in the Android Keystore (iOS: the Secure Enclave
 * and the Keychain) and registered.
 * Without the server, see `SecureLogin.offline`; a refusal (wrong password)
 * is an error.
 */
export const secureLogin = (server: string, email: string, password: string, options: SecureLoginOptions = {}) =>
  native.secureLogin(server, email, password, options);

/** Books the signed-in user owns; offline, those of the last time. The covers kept of other sealed books are deleted. */
export const secureBooks = () => native.secureBooks();

/**
 * The signed-in account's paid features (DRM, trusted signing): a signed,
 * device-bound token, cached so a subscriber keeps them offline until the lease
 * expires. Offline with no valid cached token, or not subscribed, resolves to
 * the free tier (`tier: 'free'`, no features). Call after {@link secureLogin}.
 */
export const secureSubscription = () => native.secureSubscription();

/**
 * Opens a sealed book (license, Keystore unwrap, signed chunk requests,
 * encrypted disk cache) and measures it like `benchmark`.
 */
export const secureBenchmark = (bookId: string, options: { width?: number } = {}) => native.secureBenchmark(bookId, options);

/** Deletes the cached sealed chunks of every book. */
export const secureClearCache = () => native.secureClearCache();

/* --- annotations ------------------------------------------------------------------- */

/**
 * Highlights, notes, handwriting and bookmarks of a document (its `docKey`
 * from onLoad), kept on the phone in SQLite. The reader shows changes at once.
 */
export const Annotations = {
  /**
   * `strokes: false`: handwriting without its points (`ink.strokes` empty;
   * signatures keep theirs), much less to carry for a list of what is there.
   */
  list: (doc: string, options: { strokes?: boolean } = {}) => native.annotationsList(doc, options.strokes === false),
  /** What was deleted, most recent first: `restore` gives one back. */
  deleted: (doc: string, options: { strokes?: boolean } = {}) => native.annotationsDeleted(doc, options.strokes === false),
  restore: (id: string) => native.annotationsRestore(id),
  /** Adds (no id) or changes an annotation. A note: `{ doc, page, kind: "note", x, y, note }`. */
  put: (a: Partial<Annotation> & Pick<Annotation, 'doc' | 'page' | 'kind'>) => native.annotationsPut(a),
  remove: (id: string) => native.annotationsDelete(id),
  /** Deletes several as one step (one undo). */
  removeAll: (doc: string, ids: string[]) => native.annotationsDeleteAll(doc, ids),
  /** Bookmarks the page, or removes its bookmark. Resolves to whether it is bookmarked now. */
  toggleBookmark: (doc: string, page: number, title?: string) => native.toggleBookmark(doc, page, title ?? null),
  /** Where the reader left off, and how many pages were read. */
  progress: (doc: string) => native.readingProgress(doc),
  /**
   * Backs everything up to the signed-in user's profile on the sample server
   * and brings back what other devices saved (after `secureLogin`). What the
   * server refuses stays unsent: see `refused`.
   */
  sync: () => native.annotationsSync(),
  /** For your own backend: what changed and was not exported yet… */
  exportChanges: () => native.annotationsExport(),
  /** …marked as sent once your server has it (annotation ids, and "progress:<doc>")… */
  markExported: (ids: string[]) => native.annotationsMarkExported(ids),
  /** …and changes from it (the newer `updatedAt` wins). */
  importChanges: (items: Annotation[]) => native.annotationsImport(items),

  /**
   * Undoes the last step on the document: an annotation added, changed or
   * deleted (restored as it was), a stroke of handwriting, or signing a copy
   * that was not sent yet (the copy is deleted: reopen `reopen`).
   */
  undo: (doc: string) => native.undo(doc),
  redo: (doc: string) => native.redo(doc),
  /** Whether undo and redo are possible now, and what they would do. */
  historyState: (doc: string) => native.historyState(doc),
  /** Called whenever undo or redo becomes possible or not. */
  onHistoryChange: (listener: (state: HistoryState) => void) => native.addListener('onHistoryChange', listener),
};

/**
 * The signed copy at `path` was sent (to the other party, a server…): from
 * now on its signing cannot be undone. Until then a signed copy is a draft,
 * and undoing the signature deletes it.
 */
export const markSent = (path: string) => native.markSent(path.replace(/^file:\/\//, ''));

/**
 * The cover (first page), color, page count and key of a document, for a
 * library. Made once, then read back from the disk. A sealed book has a cover
 * only if its license allows it (`allowCover`, or screenshots).
 */
export const documentCover = async (source: PdfSource) => native.documentCover(await resolveSource(source));

/** A cached remote PDF on disk, from {@link PdfCache.download}. */
export type CacheEntry = {
  /** The local file the document was read from (and will be read from offline). */
  filePath: string;
  /** Size of the cached file in bytes. */
  byteSize: number;
  /** How the copy is kept (see {@link CacheMode}). */
  cache: CacheMode;
  /** When the copy was last confirmed with the server (ms since the epoch). */
  validatedAtMs: number;
  /** True when the server could not be reached and an existing copy was kept. */
  isStale: boolean;
};

/** Progress of a running {@link PdfCache.download}; `total` is 0 when unknown. */
export type CacheProgress = { loaded: number; total: number };

export type DownloadOptions = {
  /** Abort the download; the promise rejects with a `cancelled` error. */
  signal?: AbortSignal;
  /** Called as bytes arrive, for a progress bar. */
  onProgress?: (p: CacheProgress) => void;
};

let cacheDownloadSeq = 0;

/**
 * The offline cache of whole remote PDFs. A `{ uri }` reader source with
 * `cache` set fills and reads this cache on its own; these calls prefetch a
 * document for offline reading (with progress) and manage the stored copies.
 */
export const PdfCache = {
  /**
   * Download a remote PDF to disk for offline reading, reporting progress.
   * `source` must be an http(s) `{ uri }` source; its `headers`, `cache`
   * (default `'persistent'`), `maxAgeMs` and `cacheKey` apply. Resolves with
   * the cached entry; a later open of the same source reads the copy.
   */
  async download(source: PdfSource, options: DownloadOptions = {}): Promise<CacheEntry> {
    const resolved = await resolveSource(source);
    if (!('uri' in resolved) || !/^https?:/i.test(resolved.uri)) {
      throw new Error('PdfCache.download needs an http(s) { uri } source');
    }
    const id = `dl-${Date.now()}-${cacheDownloadSeq++}`;
    const sub = options.onProgress
      ? native.addListener('onCacheProgress', (p) => {
          if (p.id === id) options.onProgress!({ loaded: p.loaded, total: p.total });
        })
      : null;
    const onAbort = () => native.cacheCancel(id);
    options.signal?.addEventListener('abort', onAbort);
    try {
      if (options.signal?.aborted) native.cacheCancel(id);
      return await native.cacheDownload(resolved, id);
    } finally {
      sub?.remove();
      options.signal?.removeEventListener('abort', onAbort);
    }
  },
  /** Remove the cached copy of a source (by its `cacheKey`, else URL and headers). */
  evict: async (source: PdfSource) => native.cacheEvict(await resolveSource(source)),
  /** Remove every cached PDF (session and persistent). */
  clear: () => native.cacheClear(),
};

/* --- AI assistant ------------------------------------------------------------------ */

export type AssistantAnswer = {
  answer: string;
  /** Only for questions: see AssistantAction. */
  actions: AssistantAction[];
  /** The model declined (its answer is empty). */
  refused: boolean;
  model: string;
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
  /** Estimated cost of this answer, in US dollars. */
  costUsd: number;
  today: { requests: number; limit: number };
};

/**
 * What the assistant was told to do ("bookmark this page", "write a summary
 * note on page 12"): the app carries it out, so it can show and undo it.
 * Pages are 0-based, always among those sent.
 */
export type AssistantAction = { type: 'note'; page: number; text: string } | { type: 'bookmark'; page: number; text: string } | { type: 'goto'; page: number };

/** Links, emails, phone numbers, postal addresses and dates in a text (as on the pages). */
export const detectText = (text: string) => native.detectText(text);

export type AssistantTurn = { role: 'user' | 'assistant'; text: string };

/**
 * Asks the reading assistant of the sample server (Claude, after
 * `secureLogin`) about pages of the open document: a summary, an
 * explanation of the selected passage, or a question. Pages with text are
 * sent as text, scans as images. Books of the server need a grant that
 * allows it (`allowAI`); the server refuses otherwise.
 */
export async function askAssistant(options: {
  reader: PdfReaderViewRef;
  /** 0-based pages to read (at most 40, of which at most 20 scans). */
  pages: number[];
  task?: 'summary' | 'explain' | 'ask';
  question?: string;
  selection?: string;
  /** Earlier questions and answers about the same pages. */
  history?: AssistantTurn[];
  /** For a book of the server (its id). */
  bookId?: string;
  title?: string;
  /** Language of the answer when there is no question to follow (default `vi`). */
  language?: string;
}): Promise<AssistantAnswer> {
  const pages = [];
  for (const p of options.pages) pages.push(await options.reader.pageForAI(p));
  return native.aiAsk({
    task: options.task ?? (options.question ? 'ask' : options.selection ? 'explain' : 'summary'),
    pages,
    question: options.question,
    selection: options.selection,
    history: options.history,
    bookId: options.bookId,
    title: options.title,
    language: options.language ?? 'vi',
  });
}

/* --- links -------------------------------------------------------------------------- */

/** What the phone makes of a link from its form alone (no network): see LinkSafety. */
export const analyzeLink = (url: string, shownText?: string) => native.analyzeLink(url, shownText ?? null);

/**
 * The server's verdict on a link: its block list, and Google Safe Browsing
 * when set up (only hash prefixes are sent). `unknown` when offline.
 */
export const checkLink = (url: string) => native.checkLink(url);

/**
 * Opens what was tapped: a link (in the browser), a phone number (the dialer,
 * not a call), an email (a draft), a date (a new calendar event). Dangerous
 * links open only with `force`; schemes other than http, https, mailto and
 * tel never do.
 */
export const openTarget = (target: { kind: string; value: string }, force = false) => native.openTarget(target.kind, target.value, force);

/** Puts text on the clipboard. */
export const copyText = (text: string) => native.copyText(text);

/** Full screen: hides the status and navigation bars (a swipe from the edge shows them for a moment). */
export const setImmersive = (on: boolean) => {
  // iOS has no navigation bar to hide, and React Native owns its status bar.
  if (Platform.OS === 'ios') StatusBar.setHidden(on, 'fade');
  return native.setImmersive(on);
};

/** The reader's preferences on this device (theme, layout, text size…): any JSON-able object. */
export function getPreferences<T extends object>(fallback: T): T {
  try {
    const s = native.getPreferences();
    return s ? { ...fallback, ...JSON.parse(s) } : fallback;
  } catch {
    return fallback;
  }
}
/** The navigation bar's color (#RRGGBB), with dark buttons for a light color. */
export const setNavigationBar = (color: string, darkButtons: boolean) => native.setNavigationBar(color, darkButtons);

/** Heights of the status and navigation bars, in dp (the app draws under them). */
export const systemInsets = () => native.systemInsets();

/** Whether the phone is set to its dark theme; `auto` when it follows the time of day. */
export const systemNightMode = () => native.systemNightMode();

export const setPreferences = (p: object) => native.setPreferences(JSON.stringify(p));

/** PDFs in the app's own folders (its external files folder, and documents it saved). */
export const localPdfs = () => native.localPdfs();

/* --- signing ---------------------------------------------------------------------- */

/**
 * Signatures kept to be put on pages (`placeSignature` of the reader): on this
 * phone only, encrypted with a key of the Android Keystore (iOS: the Keychain,
 * this device only), never synced or backed up.
 */
export const Signatures = {
  list: () => native.signaturesList(),
  save: (s: SavedSignature) => native.signaturesSave(s),
  remove: (id: string) => native.signaturesRemove(id),
};

/** Whether handwriting is a signature (placed, or written while `signatureEditing`). */
export const isSignature = (a: Annotation) => a.kind === 'ink' && a.text === 'signature';

/** The steps that made a signed copy, last first (empty for other files), also after the app was closed. */
export const fileOrigin = (path: string) => native.fileOrigin(path);

/**
 * Takes the last step back: deletes the copy, gives the handwriting written
 * into it back, and resolves to the file it was made from. Refused once the
 * copy was marked as sent.
 */
export const revertFile = (path: string) => native.revertFile(path);

/**
 * Picks a certificate to sign with. Android: the system picker of installed
 * certificates (Settings → Security → Install a certificate). iOS: the
 * identities in the app's Keychain.
 */
export const chooseCertificate = () => native.chooseCertificate();

/**
 * Writes the handwriting made on a file (its ink annotations, or those
 * listed) into the PDF itself, as an incremental update saved to `output`:
 * a handwritten signature, for instance. Earlier digital signatures stay valid.
 * For a password-protected PDF, pass the open password as `documentPassword`.
 */
export const writeInkToPdf = (input: string, output: string, doc: string, ids?: string[], options?: { documentPassword?: string }) =>
  native.writeInkToPdf(input, output, doc, ids ?? null, options ?? null);

/**
 * Signs a PDF file digitally (PAdES, ETSI.CAdES.detached) with a visible
 * stamp, into `output`. The certificate is one of:
 *
 *  - `{ trusted: true }` — a key the device holds in secure hardware,
 *    certified on demand by the subscription server's CA and timestamped
 *    (PAdES-T). Needs {@link secureLogin} and the `signing` feature.
 *  - `{ alias }` — a certificate of the system (Android) or the app's Keychain
 *    (iOS), from {@link chooseCertificate}.
 *  - `{ pkcs12, password }` — a .p12 / .pfx file and its password.
 */
export const signPdf = (input: string, output: string, options: SignOptions) => native.signPdf(input, output, options);

/**
 * Archive-timestamp renewal (PAdES-LTA): appends a fresh validation revision
 * (the current CRL) and a new document timestamp over an already-signed PDF, so
 * it stays verifiable long after the previous timestamp's certificate ages out.
 * Run it before that happens (e.g. on a schedule) to keep a chain of overlapping
 * timestamps. Needs {@link secureLogin} and the `signing` feature; it uses the
 * subscription server's TSA. Rejects (leaving no output) if the TSA is
 * unreachable. For a password-protected PDF, pass the open password as
 * `documentPassword`.
 */
export const extendSignature = (input: string, output: string, options?: { documentPassword?: string }) =>
  native.extendSignature(input, output, options ?? null);

/**
 * Combine several PDFs into one new file at `output`, in the order given, and
 * resolve with its path and total `pageCount`. Each input is a file path (or a
 * `file://` URL), or `{ path, password?, pages? }` — `password` opens a
 * protected source, and `pages` (0-based indices, in the order given) takes a
 * subset instead of the whole file. The output is a plain, unencrypted PDF
 * (bookmarks, form fields and annotations of the sources are not carried over);
 * open it like any other document, or `signPdf` it. Local files only. Rejects
 * (`invalid-argument` / `ERR_FILE`, leaving no output) when a source is
 * unreadable, needs a password, or a page index is out of range.
 */
export const mergePdfs = (inputs: MergeInput[], output: string) =>
  native.mergePdfs(
    inputs.map((i) => (typeof i === 'string' ? { path: i } : i)),
    output,
  );

/** How far `signPdf` or `writeInkToPdf` is with a file (`done` from 0 to 1), for large ones. */
export const onFileProgress = (listener: (p: { output: string; done: number }) => void) => native.addListener('onFileProgress', listener);

/** Checks the digital signatures of a PDF file. `trustedRoots`: PEM roots to trust besides the system's (Android or iOS). */
export const verifyPdf = (path: string, trustedRoots?: string[]) => native.verifyPdf(path, trustedRoots ?? null);

/**
 * Prints a PDF through the system print dialog (iOS `UIPrintInteractionController`,
 * Android `PrintManager`). `source` is a file path, or a PDF held in memory as
 * `{ base64 }` or `{ data }` — for a document the app builds at runtime, such as
 * an in-app bill or receipt, with nothing written to disk. To print the document
 * open in a reader — including a URL or a protected book — call `print()` on the
 * `PdfReaderView` ref instead. Resolves once the dialog closes; `completed` is
 * false if the user dismissed it.
 */
export const printPdf = (source: PrintSource, options?: PrintOptions) => native.printPdf(printSource(source), options ?? null);

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Encode raw bytes as base64, so an in-memory source crosses the bridge as a string. */
const toBase64 = (bytes: Uint8Array): string => {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)];
    out += i + 1 < bytes.length ? B64[((b & 15) << 2) | (c >> 6)] : '=';
    out += i + 2 < bytes.length ? B64[c & 63] : '=';
  }
  return out;
};

/** Normalize a `PrintSource`/`ImageSource` to what the native side takes: a file path or base64 bytes. */
const printSource = (source: PrintSource | ImageSource): { path?: string; base64?: string } => {
  if (typeof source === 'string') return { path: source.replace(/^file:\/\//, '') };
  if ('base64' in source) return { base64: source.base64 };
  return { base64: toBase64(source.data) };
};

/**
 * Prints an image — a PNG or JPEG — through the system print dialog, scaled to
 * fit the page. `source` is a file path, or the image held in memory as
 * `{ base64 }` or `{ data }`: for a QR code, barcode or label the app renders at
 * runtime, with nothing written to disk. Resolves once the dialog closes;
 * `completed` is false if the user dismissed it (iOS; on Android the framework
 * does not report it, so `completed` is true once the dialog is dismissed).
 */
export const printImage = (source: ImageSource, options?: PrintOptions) => native.printImage(printSource(source), options ?? null);

export type { Annotation, DocumentCover, FileOrigin, SavedSignature, HistoryState, ImageSource, LinkCheck, LinkReason, LinkSafety, MergeInput, PageTarget, PdfSignature, PrintOptions, PrintResult, PrintSource, ReadingProgress, SignOptions, UndoResult, UndoStep } from './types';
export { searchDocument, type SearchProgress } from './search';
export { ReaderIconsProvider, ReaderIconView, renderReaderIcon, useReaderIcons, DEFAULT_READER_ICONS, type ReaderIcon, type ReaderIconName, type ReaderIcons, type ReaderIconRenderProps } from './icons';
export { ReflowReader, type ReflowReaderProps, type ReflowTheme } from './ReflowReader';

export {
  PdfCover,
  PdfPageImage,
  SecureArea,
  SignaturePad,
  type SignaturePadRef,
  PdfReaderView,
  type Anchor,
  type AutoScrollEvent,
  type OutlineItem,
  type SearchHit,
  type ReadingPaceInfo,
  type PdfBlock,
  type FormField,
  type FormFieldType,
  type FormWidget,
  type PdfSelection,
  type PdfLoadEvent,
  type PdfReaderViewProps,
  type PdfReaderColors,
  type PdfReaderLabels,
  type PdfReaderViewRef,
  type PdfRights,
  type PdfSource,
  type AssetModule,
  type CacheMode,
  type RemoteSourceOptions,
} from './PdfReaderView';
export { resolveSource } from './assets';

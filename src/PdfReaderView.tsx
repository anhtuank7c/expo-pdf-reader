import { requireNativeViewManager } from 'expo-modules-core';
import { forwardRef, useImperativeHandle, useMemo, useRef, type ComponentType, type ReactNode, type Ref } from 'react';
import { Platform, View, processColor, type ColorValue, type NativeSyntheticEvent, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';

import { useResolvedSource } from './assets';
import type { Annotation, PageTarget, PdfSignature, PrintOptions, PrintResult, SavedSignature } from './types';

/** A PDF bundled in the app: the result of `require('./doc.pdf')` (a module id), or an asset URI. */
export type AssetModule = number | string;

/** Where a cached remote PDF is kept: cleared next launch, or across launches. */
export type CacheMode = 'session' | 'persistent';

/** Options for an http(s) `{ uri }` source: request headers and the offline cache. */
export type RemoteSourceOptions = {
  /**
   * Headers sent with every request for an http(s) source (an `Authorization`
   * token, a cookie, an API key). Their values are never logged.
   */
  headers?: Record<string, string>;
  /**
   * Keep a copy of the PDF on disk for offline reading. Opt-in: without it the
   * reader streams the document by HTTP ranges and stores nothing. `'session'`
   * copies are cleared the next time the app starts; `'persistent'` copies are
   * kept across launches (under a folder excluded from device backups; the OS
   * may still purge it under storage pressure). With `cache` set, the whole
   * file is downloaded once and read from the copy after, so a large document
   * is best fetched ahead of time with {@link PdfCache.download} (which reports
   * progress) rather than on first open.
   */
  cache?: CacheMode;
  /**
   * Revalidate a cached copy with the server (via `ETag` / `Last-Modified`)
   * once it is older than this many milliseconds. A `304` keeps the copy; a
   * `200` replaces it. Offline, the stored copy is served and `onLoad` reports
   * `isStale`. Omit to never revalidate (the copy is used until evicted).
   */
  maxAgeMs?: number;
  /**
   * A stable id for the cache entry, for a signed URL whose query string
   * changes between launches. Defaults to a hash of the URL and headers.
   */
  cacheKey?: string;
};

export type PdfSource =
  /** A sealed book of the secure server (call `secureLogin` first). */
  | { bookId: string }
  /**
   * A file path, an http(s) URL served with Range support, or (Android) a
   * `content://` document from the Storage Access Framework, "Open with…" or a
   * share. A `content://` provider must give a seekable file descriptor.
   *
   * `password` opens a password-protected PDF. When a protected PDF opens
   * without one (or with the wrong one), `onError` fires with `code: 'password'`
   * — reopen the source with the password filled in. The ready-made `Reader`
   * screen does this with a built-in prompt.
   *
   * For an http(s) URL, `headers`, `cache`, `maxAgeMs` and `cacheKey` tune the
   * request and the offline cache (see {@link RemoteSourceOptions}).
   */
  | ({ uri: string; password?: string } & RemoteSourceOptions)
  /**
   * A whole PDF held in memory, as base64 (the bytes alone, no `data:` prefix) —
   * for a document the app builds at runtime, such as an in-app bill, receipt or
   * report, with nothing written to disk. Not a sealed book: always printable and
   * copyable. The same bytes reopen to the same annotation key.
   */
  | { base64: string; password?: string }
  /**
   * A PDF bundled in the app, passed straight from `require('./doc.pdf')`. It is
   * resolved to a file with `expo-asset` before it opens, so the app ships a
   * manual or template with no download. (Metro must treat `pdf` as an asset:
   * add it to `resolver.assetExts` in `metro.config.js`.)
   */
  | { asset: AssetModule; password?: string };

/** A rectangle in view points, to place a toolbar or a popover next to it. */
export type Anchor = { x: number; y: number; width: number; height: number };

export type PdfSelection = {
  page: number;
  text: string;
  /** One box per line, normalized to the page: [left, top, right, bottom] from 0 to 1. */
  rects: [number, number, number, number][];
  anchor: Anchor;
  /** false when the book's license forbids copying text. */
  canCopy: boolean;
};

/**
 * The reader's own colors, to match the app's theme. Any color React Native
 * takes (`#RRGGBB`, `#RRGGBBAA`, `rgb()`, `hsl()`, a name), so a theme from
 * NativeWind, Tamagui or plain objects passes straight in. Each one left out
 * follows `pageTheme`.
 */
export type PdfReaderColors = {
  /** The minimap thumb, the part already read, the progress bar on its card. */
  accent?: ColorValue;
  /** The minimap rail. */
  track?: ColorValue;
  /** The bubble with the page and percent, and the card shown while dragging the minimap. */
  bubble?: ColorValue;
  /** Text on the bubble and the card. */
  bubbleText?: ColorValue;
  /** Around and between the pages. */
  background?: ColorValue;
};

/**
 * The words the reader draws itself, for another language. Each is a
 * template: `{page}` (1-based), `{count}` (pages), `{percent}`, `{read}`
 * (pages read), `{message}` (the error). English is used for any not given.
 */
export type PdfReaderLabels = {
  /** The bubble by the minimap while scrolling. Default `{page} · {percent}%`. */
  railBubble?: string;
  /** The card shown while dragging the minimap. Default `Page {page} of {count}`. */
  cardPage?: string;
  /** Default `Read {percent}% · {read} of {count} pages`. */
  cardRead?: string;
  /** Dragging away from the minimap slows it down. Default `Half-speed scrubbing`. */
  scrubHalf?: string;
  /** Default `Quarter-speed scrubbing`. */
  scrubQuarter?: string;
  /** On a page that could not be loaded. Default `Can't load this page, retrying…`. */
  pageRetrying?: string;
  /** The line under it. Default `{message}` (in English, from the phone or the server); empty hides it. */
  pageError?: string;
};

export type PdfReaderViewProps = ViewProps & {
  source: PdfSource;
  /**
   * `vertical`: continuous scroll. `horizontal`: one page at a time, swiped.
   * `facing`: two pages side by side per swipe (spreads), for tablets and
   * landscape.
   */
  mode?: 'vertical' | 'horizontal' | 'facing';
  /**
   * `facing` mode only: the first page stands alone, like a book cover, so the
   * rest pair as (1,2), (3,4)… Default true. Set false to pair from the first
   * page: (0,1), (2,3)…
   */
  facingCover?: boolean;
  /** 0-based page shown when the document opens. By default, where the reader left off. */
  /**
   * `vertical` mode only: one page at a time, each page fit to the screen, a
   * swipe up or down turns the page (`horizontal` always turns page by page).
   * Default false: one continuous scroll.
   */
  snapToPage?: boolean;
  /**
   * The document's reading direction. `rtl` (Arabic, Hebrew, Persian…):
   * horizontal pages turn right to left (a swipe to the right goes forward),
   * the minimap runs along the left edge (and from the right in horizontal
   * mode), the bookmark ribbon sits in the top left corner. Default `ltr`.
   */
  pageDirection?: 'ltr' | 'rtl';
  /**
   * The bookmark ribbon in the top corner of each page (right, or left for
   * `rtl`): an outline until the page is bookmarked; a tap on it, or a triple
   * tap anywhere on the page, bookmarks the page or takes the bookmark off
   * (`onBookmarkToggle`). Default true; the triple tap works either way.
   */
  bookmarkCorner?: boolean;
  /** A page was bookmarked, or its bookmark taken off, from the page itself. */
  onBookmarkToggle?: (event: { page: number; bookmarked: boolean }) => void;
  initialPage?: number;
  /**
   * `none`: reading (long press selects text). `ink`: one finger writes on the
   * page, two fingers scroll and zoom. `note`: taps are meant to place notes
   * (the reader reports them with `onPagePress`); a tap on a note or a highlight
   * still opens it. `place`: every tap is reported with `onPagePress`, whatever
   * is there (choosing where a signature goes).
   */
  tool?: 'none' | 'ink' | 'note' | 'place';
  /** Pen color (#RRGGBB) and width (a fraction of the page width, 0.004 by default). */
  inkColor?: string;
  inkWidth?: number;
  /**
   * The minimap: the whole document on a thin rail along the edge (the bottom
   * in horizontal mode): what is read, chapters, bookmarks, notes, search
   * hits, and a thumb for what is on screen. Drag it to go anywhere (moving
   * away from the rail slows the scrub down). Default true.
   */
  minimap?: boolean;
  /** The minimap shows while scrolling and fades out after (for full screen). */
  minimapAutoHide?: boolean;
  /**
   * The color of the pages: `day` as printed, `sepia` warm paper with softer
   * contrast, `night` light text on a dark gray page (colors keep their hue).
   */
  pageTheme?: 'day' | 'sepia' | 'night';
  /** The reader's own colors (minimap, its bubble, the background), over those of `pageTheme`. */
  colors?: PdfReaderColors;
  /** The reader's own words (minimap, page errors), for another language. */
  labels?: PdfReaderLabels;
  /**
   * How notes written on a page show: `icon` (default) a small sticky note
   * where it was placed, the page stays readable, a tap opens it
   * (`onAnnotationPress`); `text` a compact card with the start of the note.
   */
  noteDisplay?: 'icon' | 'text';
  /** The screen stays on while the document is shown. */
  keepAwake?: boolean;
  /**
   * Room kept free above the first page and below the last, in dp, for bars
   * floating over the pages (they then hide for full screen without the
   * pages moving). In `horizontal` mode pages fit between them.
   */
  contentInset?: { top?: number; bottom?: number };
  /**
   * Reads by itself at the reader's pace: in `vertical` mode the pages move up
   * continuously, each at the time this reader takes to read it (learned from
   * how they read: words per minute, or seconds per scanned page); in
   * `horizontal` mode the page turns when its time is up. A touch pauses it
   * for a moment; it stops at the end. `nudgePace` makes it faster or slower.
   */
  autoScroll?: boolean;
  /** Auto scrolling started, stopped, finished, or its pace changed. */
  onAutoScroll?: (event: AutoScrollEvent) => void;
  /** Addresses, emails, phone numbers and dates in the text, underlined and tappable. Default true. */
  detectLinks?: boolean;
  /** QR codes and barcodes printed on the pages, found and tappable. Default true. */
  detectCodes?: boolean;
  /**
   * The screen-reader label for each page (TalkBack and VoiceOver), with the
   * page's text read after it. `{page}` and `{pageCount}` are filled in.
   * Default `'Page {page} of {pageCount}'`; set it to localise.
   */
  pageAccessibilityLabel?: string;
  /**
   * Let the reader fill AcroForm fields: a tap toggles a checkbox or radio in
   * place, or opens an editor for a text or choice field. Each change is
   * reported with `onFormChange`. Read fields with `getFormFields`, set them
   * with `setFormFieldValues`, and write a filled copy with `exportDocument`.
   */
  enableFormFilling?: boolean;
  /** A form field was changed in the reader (not by `setFormFieldValues`). */
  onFormChange?: (event: { field: FormField }) => void;
  /**
   * A link, address, number, date or code was tapped (a link to another page
   * of the document is followed directly). Check `safety`, and the server's
   * `checkLink`, before `openTarget`.
   */
  onLinkPress?: (event: PageTarget & { anchor: Anchor }) => void;
  /**
   * The document is open. For a sealed book, `rights` and `watermark` come
   * from its signed license (the reader draws the watermark on every page).
   */
  onLoad?: (event: PdfLoadEvent) => void;
  /** 0-based page under the middle of the view. */
  onPageChange?: (event: { page: number; pageCount: number; readPages: number }) => void;
  /** `code` is `'password'` when the document is encrypted and needs a (or a correct) password. */
  onError?: (event: { message: string; code?: string }) => void;
  /**
   * A page could not be loaded (offline, server down, quota). The reader
   * shows it on the page and retries by itself (1 s, 2 s, 4 s… up to 15 s).
   */
  onPageError?: (event: { page: number; message: string }) => void;
  /** Text selected (long press, then drag the handles), or cleared (`page: -1`). */
  onSelectionChange?: (event: PdfSelection | { page: -1 }) => void;
  /** A highlight, note, drawing or bookmark was tapped. */
  onAnnotationPress?: (event: { annotation: Annotation; anchor: Anchor }) => void;
  /** Signing: a tap on a signature (or any handwriting) takes hold of it, to move, resize or delete; handwriting is a signature. */
  signatureEditing?: boolean;
  /** A signature is held (`id`), or none is; `deleted`: by its own button. */
  onSignatureEdit?: (event: { id: string | null; page: number; deleted?: string }) => void;
  /** A tap (or a long press where there is no text) on a page, normalized to it. */
  onPagePress?: (event: { page: number; x: number; y: number; long: boolean; tool: string }) => void;
};

export type PdfRights = {
  kind: 'purchase' | 'rental';
  /** End of a rental (ms), 0 for a purchase. */
  rentalEndsAt: number;
  canPrint: boolean;
  canCopy: boolean;
  /** false: the reader blocks screenshots and screen recording (Android: FLAG_SECURE; iOS: a secure container, covered while recorded). */
  allowScreenshots: boolean;
  /** A library may show the first page as the cover, even if screenshots are not allowed. */
  allowCover: boolean;
  /** Pages may be sent to the AI assistant. */
  allowAI: boolean;
  /** Until when this device may read offline (ms). */
  licenseExpiresAt: number;
};

export type PdfLoadEvent = {
  pageCount: number;
  /** The page it opened at (where the reader left off, unless `initialPage`). */
  page: number;
  /** Annotation key of the document: `book:<id>` or `pdf:<file id>`. */
  docKey: string;
  signatureCount: number;
  readPages: number;
  /** A local file (it can be signed). */
  isFile: boolean;
  /**
   * True when a cached copy was opened because the server could not be reached
   * (offline). The pages are from the stored copy, which may be out of date.
   */
  isStale: boolean;
  /** The number of this reader, for `PdfPageImage` and `SecureArea`. */
  reader: number;
  watermark?: string;
  rights?: PdfRights | Record<string, never>;
};

/** How fast this reader reads (learned): words per minute, and seconds per scanned page of this document. */
export type ReadingPaceInfo = { wordsPerMinute: number; scanSecondsPerPage: number; samples: number };

export type AutoScrollEvent = ReadingPaceInfo & {
  active: boolean;
  /** Reached the end of the document. */
  finished: boolean;
  page: number;
  /** The time the current page gets. */
  secondsPerPage: number;
  /** Words on the current page (null: a scan, or not counted yet). */
  wordsOnPage: number | null;
  /** Page by page (horizontal, or vertical pages): seconds until it turns, told every second. */
  secondsLeft?: number;
};

/** A place where the searched words are, from `search`. */
export type SearchHit = {
  page: number;
  /** Characters start..end (inclusive) of the page's text layer. */
  start: number;
  end: number;
  /** One box per line, normalized to the page (left, top, right, bottom). */
  rects: [number, number, number, number][];
  /** The words around it, for a list of results. */
  snippet: { before: string; match: string; after: string };
};

/** An entry of the document's table of contents; `page` is missing when it points nowhere in this document. */
export type OutlineItem = { title: string; level: number; page?: number };

export type PdfBlock ={ type: 'heading' | 'paragraph'; text: string; /** Size relative to the body text. */ scale: number };

export type FormFieldType = 'text' | 'checkbox' | 'radio' | 'combo' | 'list' | 'signature' | 'unknown';
/** Where a field is drawn, normalized to its page (0..1, y from the top), like `onPagePress`. */
export type FormWidget = { page: number; x: number; y: number; width: number; height: number };
export type FormField = {
  /** The field's fully qualified name (its key for `setFormFieldValues`). */
  name: string;
  type: FormFieldType;
  /** The current value. For a checkbox or radio, its on-state name or "Off" — see `isChecked`. */
  value: string;
  /** Checkbox and radio only: whether it is on. */
  isChecked?: boolean;
  /** Radio, combo and list: the values that can be chosen. */
  options?: string[];
  isRequired: boolean;
  isReadOnly: boolean;
  /** One box per place the field is drawn (a radio group has several). */
  widgets: FormWidget[];
};

export type PdfReaderViewRef = {
  /** Puts a signature in the middle of what is on screen, held: drag it, resize it. Waits for the document if it is being opened (again). Resolves to its annotation id, or null if it could not. */
  placeSignature(signature: SavedSignature): Promise<string | null>;
  /** Goes to an annotation (and holds it, if it is handwriting and `signatureEditing` is on). */
  showAnnotation(id: string): Promise<boolean>;
  /** Lets go of the held signature. */
  endSignatureEdit(): Promise<void>;
  goToPage(page: number, animated?: boolean): Promise<void>;
  /** Highlights the current selection, with an optional note. */
  highlightSelection(color?: string, note?: string): Promise<Annotation | null>;
  clearSelection(): Promise<void>;
  /** Selects the word at (x, y) of a page (normalized), as a long press would; `extend` more characters after it. */
  selectAt(page: number, x: number, y: number, extend?: number): Promise<boolean>;
  /** The page's text as paragraphs and headings, for the reading mode. `scan`: no text layer, or a line of text over an image of the page. */
  getPageBlocks(page: number): Promise<{
    page: number;
    scan: boolean;
    /** The text layer is garbage: fonts embedded without a Unicode mapping. */
    unreadable: boolean;
    blocks: PdfBlock[];
    /** Height of the page relative to its width. */
    aspect?: number;
    /** For `PdfPageImage`: the number of this reader. */
    reader?: number;
  }>;
  /** Checks the document's digital signatures. `trustedRoots`: PEM roots to trust besides the system's (Android or iOS). */
  getSignatures(trustedRoots?: string[]): Promise<PdfSignature[]>;
  getDocumentInfo(): Promise<{
    docKey: string;
    path: string | null;
    pageCount: number;
    page: number;
    signatureCount: number;
    canPrint: boolean;
    /** Whether the reader can fill this document's form fields (always true: PDFium fills on every device). */
    canFillForms: boolean;
    /** Whether `exportDocument` can write a filled copy (false for streamed or sealed documents). */
    canExport: boolean;
  } | null>;
  /** Every fillable AcroForm field of the document (empty if it has no form). */
  getFormFields(): Promise<FormField[]>;
  /**
   * Fills fields by name, all or nothing. A text or editable-combo field takes a
   * string; a checkbox or radio a boolean or the on-state / option value; a combo
   * or list an option. Rejects with `invalid-argument` (unknown field or a value of
   * the wrong kind) or `not-permitted` (read-only) without changing anything.
   * Does not fire `onFormChange` — that reports edits made in the reader.
   */
  setFormFieldValues(values: Record<string, string | number | boolean>): Promise<{ updated: number }>;
  /**
   * Writes the document, with its fields as filled, to a new file and resolves with
   * the path (`filePath` chooses where; otherwise a file next to the source). The
   * source is never changed and password protection is kept. Local files only: a
   * streamed or sealed document rejects with `not-supported`.
   */
  exportDocument(options?: { filePath?: string }): Promise<{ filePath: string }>;
  /**
   * Prints the open document through the system print dialog (iOS
   * `UIPrintInteractionController`, Android `PrintManager`). A file prints
   * directly; a URL or a protected book is read in full first. Protected books
   * print only when the license grants it (`canPrint`); otherwise this rejects.
   * Resolves once the dialog closes — `completed` is false if it was dismissed.
   */
  print(options?: PrintOptions): Promise<PrintResult>;
  /** Faster (factor > 1) or slower auto scrolling; remembered as the reader's pace. */
  nudgePace(factor: number): Promise<void>;
  readingPace(): Promise<ReadingPaceInfo>;
  /**
   * A page as the AI assistant reads it: its text when it has a readable text
   * layer, otherwise a JPEG of the page (base64) for the model to read.
   */
  pageForAI(page: number): Promise<{ page: number; text?: string; image?: string }>;
  /**
   * Finds words in pages from..to (inclusive): case never matters, accents
   * only if the query has some ("thue" finds "thuế"). See `searchDocument`
   * for the whole document, a few pages at a time.
   */
  searchPages(from: number, to: number, query: string): Promise<SearchHit[]>;
  /** Highlights the hits on the pages (null clears them); `current` is shown on screen. */
  setSearchHits(hits: SearchHit[] | null, current?: number): Promise<void>;
  /** The table of contents of the document (empty if it has none). */
  getOutline(): Promise<OutlineItem[]>;
  /** What can be tapped on a page: the document's links, what was found in its text, its codes. */
  getTargets(page: number): Promise<PageTarget[]>;
  /** For tests: a swipe from (x0, y0) to (x1, y1), fractions of the view, taking `ms`. */
  simulateSwipe(x0: number, y0: number, x1: number, y1: number, ms: number): Promise<void>;
  /** For tests: a tap on the bookmark ribbon of the page on screen (false: none drawn). */
  simulateRibbonTap(): Promise<boolean>;
  /** For tests: a finger on the minimap: `along` it (0..1), `away` from it (dp); action 0 down, 2 move, 1 up. */
  simulateRail(action: 0 | 1 | 2, along: number, away?: number): Promise<void>;
  /** For tests: a double tap at (x, y) in view pixels, through the real gesture detector. */
  simulateDoubleTap(x: number, y: number): Promise<void>;
  /** For tests: zoom, scroll, and the page point under (x, y) in view pixels. */
  viewState(x: number, y: number): Promise<{
    zoom: number;
    scrollX: number;
    scrollY: number;
    width: number;
    height: number;
    mode: 'vertical' | 'horizontal' | 'facing';
    page: number;
    pointPage: number;
    pointX: number;
    pointY: number;
    pageAligned: boolean;
  }>;
};

type Native<T> = (e: NativeSyntheticEvent<T>) => void;
type Handlers =
  | 'onLoad'
  | 'onPageChange'
  | 'onError'
  | 'onPageError'
  | 'onSelectionChange'
  | 'onAnnotationPress'
  | 'onPagePress'
  | 'onAutoScroll'
  | 'onLinkPress'
  | 'onBookmarkToggle'
  | 'onSignatureEdit'
  | 'onFormChange';
type NativeRef = Omit<PdfReaderViewRef, 'highlightSelection' | 'getSignatures' | 'selectAt' | 'setSearchHits' | 'simulateRail'> & {
  simulateRail(action: number, along: number, away: number): Promise<void>;
  setSearchHits(hits: SearchHit[] | null, current: number | null): Promise<void>;
  selectAt(page: number, x: number, y: number, extend: number | null): Promise<boolean>;
  highlightSelection(color: string | null, note: string | null): Promise<Annotation | null>;
  getSignatures(roots: string[] | null): Promise<PdfSignature[]>;
};
type NativeProps = Omit<PdfReaderViewProps, Handlers | 'colors'> & {
  colors?: Record<string, number | null>;
} & {
  [K in Handlers]?: Native<Parameters<NonNullable<PdfReaderViewProps[K]>>[0]>;
} & { ref?: Ref<NativeRef> };

const NativeImage = requireNativeViewManager('ExpoPdfReader', 'ExpoPdfPageImage') as ComponentType<{ reader: number; page: number; style?: StyleProp<ViewStyle> }>;

/**
 * A page as an image among other views, drawn by native code from the document
 * the reader has open (with its colors, highlights, handwriting and marks).
 * `reader` and `aspect` come from `getPageBlocks`.
 */
export function PdfPageImage({ reader, page, aspect, style }: { reader: number; page: number; aspect: number; style?: StyleProp<ViewStyle> }) {
  return <NativeImage reader={reader} page={page} style={[{ aspectRatio: 1 / aspect }, style]} />;
}

const NativeSecureArea =
  Platform.OS === 'ios' ? (requireNativeViewManager('ExpoPdfReader', 'ExpoPdfSecureArea') as ComponentType<{ reader: number; style?: StyleProp<ViewStyle>; children?: ReactNode }>) : null;

/**
 * Views that must not be captured when the reader's book forbids screenshots:
 * text drawn by React Native (a text view, search results, answers about the
 * book). Android needs nothing here: FLAG_SECURE covers the whole window.
 * iOS leaves out of screenshots only what is in a secure container, so the
 * children go into one; until the book is known (`reader` 0), a plain view.
 */
export function SecureArea({ reader, style, children }: { reader: number | undefined; style?: StyleProp<ViewStyle>; children?: ReactNode }) {
  if (!NativeSecureArea) return <View style={style}>{children}</View>;
  return (
    <NativeSecureArea reader={reader ?? 0} style={style}>
      {children}
    </NativeSecureArea>
  );
}

const NativeCover = requireNativeViewManager('ExpoPdfReader', 'ExpoPdfCover') as ComponentType<{ source: PdfSource; style?: StyleProp<ViewStyle>; pointerEvents?: 'none'; onShown?: () => void }>;

/** The cover of a document, drawn natively (the only way for a sealed book). Empty while it loads, or without one. */
/** `onShown`: the cover is there, faded in. */
export function PdfCover({ source, style, onShown }: { source: PdfSource; style?: StyleProp<ViewStyle>; onShown?: () => void }) {
  const resolved = useResolvedSource(source);
  if (!resolved) return <View style={style} pointerEvents="none" />;
  return <NativeCover source={resolved} style={style} pointerEvents="none" onShown={onShown} />;
}

export type SignaturePadRef = {
  clear(): Promise<void>;
  /** Takes the last stroke back. */
  undo(): Promise<void>;
  /** What was drawn, cut to it (null: nothing). */
  result(): Promise<SavedSignature | null>;
};
type PadProps = {
  color?: string;
  /** Width of the pen, in dp. */
  pen?: number;
  /** Shows this signature instead of taking a new one. */
  shown?: SavedSignature;
  onStrokes?: (e: { count: number }) => void;
  style?: StyleProp<ViewStyle>;
  pointerEvents?: 'none' | 'auto';
};
const NativePad = requireNativeViewManager('ExpoPdfReader', 'ExpoPdfSignaturePad') as ComponentType<Omit<PadProps, 'onStrokes'> & { onStrokes?: Native<{ count: number }>; ref?: Ref<SignaturePadRef> }>;

/** Where a signature is drawn with a finger, or (`shown`) a kept one is shown. */
export const SignaturePad = forwardRef<SignaturePadRef, PadProps>(function SignaturePad({ onStrokes, ...rest }, ref) {
  return <NativePad ref={ref} {...rest} onStrokes={onStrokes && ((e) => onStrokes(e.nativeEvent))} />;
});

const NativeView = requireNativeViewManager('ExpoPdfReader') as ComponentType<NativeProps>;

/**
 * Reads a PDF: pages drawn natively by PDFium on a render thread, pinch and
 * double-tap zoom with sharp tiles, vertical scroll or horizontal pages, text
 * selection and highlights, notes written on the page, handwriting,
 * bookmarks, a minimap, and reading progress kept per document.
 */
export const PdfReaderView = forwardRef<PdfReaderViewRef, PdfReaderViewProps>(function PdfReaderView(props, ref) {
  const { source, onLoad, onPageChange, onError, onPageError, onSelectionChange, onAnnotationPress, onPagePress, onAutoScroll, onLinkPress, onBookmarkToggle, onSignatureEdit, onFormChange, colors, ...rest } = props;
  // A bundled `{ asset }` source resolves to a file first; any other source is
  // returned at once, so only an asset delays the first render.
  const resolvedSource = useResolvedSource(source);
  // Colors as numbers (0xAARRGGBB): the native side need not parse CSS.
  const key = colors && JSON.stringify(colors);
  const nativeColors = useMemo(() => {
    if (!colors) return undefined;
    const out: Record<string, number | null> = {};
    for (const [k, v] of Object.entries(colors)) {
      const n = v == null ? null : processColor(v);
      out[k] = typeof n === 'number' ? n : null;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const native = useRef<NativeRef>(null);
  const call = <T,>(f: (n: NativeRef) => Promise<T>, fallback: T) => (native.current ? f(native.current) : Promise.resolve(fallback));
  useImperativeHandle(ref, () => ({
    goToPage: (page, animated = true) => call((n) => n.goToPage(page, animated), undefined),
    highlightSelection: (color, note) => call((n) => n.highlightSelection(color ?? null, note ?? null), null),
    clearSelection: () => call((n) => n.clearSelection(), undefined),
    selectAt: (page, x, y, extend) => call((n) => n.selectAt(page, x, y, extend ?? null), false),
    getPageBlocks: (page) => call((n) => n.getPageBlocks(page), { page, scan: false, unreadable: false, blocks: [] }),
    getSignatures: (roots) => call((n) => n.getSignatures(roots ?? null), []),
    getDocumentInfo: () => call((n) => n.getDocumentInfo(), null),
    getFormFields: () => call((n) => n.getFormFields(), []),
    setFormFieldValues: (values) => native.current!.setFormFieldValues(values),
    exportDocument: (options) => native.current!.exportDocument(options),
    print: (options) => call((n) => n.print(options), { completed: false }),
    simulateDoubleTap: (x, y) => call((n) => n.simulateDoubleTap(x, y), undefined),
    simulateSwipe: (x0, y0, x1, y1, ms) => call((n) => n.simulateSwipe(x0, y0, x1, y1, ms), undefined),
    simulateRibbonTap: () => call((n) => n.simulateRibbonTap(), false),
    simulateRail: (action, along, away = 0) => call((n) => n.simulateRail(action, along, away), undefined),
    viewState: (x, y) => native.current!.viewState(x, y),
    nudgePace: (factor) => call((n) => n.nudgePace(factor), undefined),
    readingPace: () => native.current!.readingPace(),
    pageForAI: (page) => native.current!.pageForAI(page),
    getTargets: (page) => call((n) => n.getTargets(page), []),
    searchPages: (from, to, query) => call((n) => n.searchPages(from, to, query), []),
    setSearchHits: (hits, current) => call((n) => n.setSearchHits(hits, current ?? null), undefined),
    placeSignature: (s) => call((n) => n.placeSignature(s), null),
    showAnnotation: (id) => call((n) => n.showAnnotation(id), false),
    endSignatureEdit: () => call((n) => n.endSignatureEdit(), undefined),
    getOutline: () => call((n) => n.getOutline(), []),
  }));
  const pass = <T,>(f?: (e: T) => void): Native<T> | undefined => f && ((e) => f(e.nativeEvent));
  // Hold the native view back until a bundled asset has resolved to a file.
  if (!resolvedSource) return <View style={props.style} />;
  return (
    <NativeView
      {...rest}
      source={resolvedSource}
      colors={nativeColors}
      ref={native}
      onLoad={pass(onLoad)}
      onPageChange={pass(onPageChange)}
      onError={pass(onError)}
      onPageError={pass(onPageError)}
      onSelectionChange={pass(onSelectionChange)}
      onAnnotationPress={pass(onAnnotationPress)}
      onPagePress={pass(onPagePress)}
      onAutoScroll={pass(onAutoScroll)}
      onLinkPress={pass(onLinkPress)}
      onBookmarkToggle={pass(onBookmarkToggle)}
      onSignatureEdit={onSignatureEdit && ((e) => onSignatureEdit({ ...e.nativeEvent, id: e.nativeEvent.id || null }))}
      onFormChange={pass(onFormChange)}
    />
  );
});

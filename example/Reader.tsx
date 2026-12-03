import {
  Annotations,
  chooseCertificate,
  markSent,
  analyzeLink,
  askAssistant,
  checkLink,
  openTarget,
  type LinkCheck,
  type PageTarget,
  copyText,
  type AutoScrollEvent,
  getPreferences,
  onFileProgress,
  detectText,
  ReaderIconsProvider,
  searchDocument,
  setNavigationBar,
  useReaderIcons,
  type OutlineItem,
  type ReaderIconName,
  type ReaderIcons,
  type SearchHit,
  localPdfs,
  PdfReaderView,
  ReflowReader,
  setImmersive,
  setPreferences,
  signPdf,
  systemInsets,
  systemNightMode,
  writeInkToPdf,
  fileOrigin,
  isSignature,
  revertFile,
  Signatures,
  type FileOrigin,
  type SavedSignature,
  type Anchor,
  type Annotation,
  type PdfReaderViewRef,
  type PdfSelection,
  type PdfSignature,
  type PdfSource,
  type HistoryState,
  type UndoStep,
} from 'expo-pdf-reader';
import * as ScreenOrientation from 'expo-screen-orientation';
import { StatusBar } from 'expo-status-bar';

import { BottomSheet, SheetScroll } from './BottomSheet';
import { MySignatures, SignaturePadModal, SignedList } from './Signatures';
import { Assistant, plainText, type ChatTurn, type Done, type Scope } from './Assistant';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Animated, BackHandler, I18nManager, Platform, Pressable, ScrollView, StatusBar as RNStatusBar, StyleSheet, Switch, Text, TextInput, useWindowDimensions, View } from 'react-native';

import { useReaderStatusBar } from './statusBar';
import { SERIF } from './theme';

/** Colors of notes written on the page. */
const NOTE_COLORS = ['#FFD54F', '#AED581', '#F48FB1', '#81D4FA', '#CE93D8'];

/** A note being written or edited: a new one at (x, y) of a page, or an existing note or highlight. */
type NoteDraft = { page: number; x: number; y: number; annotation?: Annotation; text: string; color: string };

export type ReaderProps = {
  title: string;
  source: PdfSource;
  initialPage?: number;
  /** Overrides the reader's saved layout. */
  initialMode?: 'vertical' | 'horizontal';
  /** Turns 30 pages forward then back by itself (for measuring frames). */
  tour?: boolean;
  /** Jumps this many pages forward 3 s after opening (for testing). */
  jump?: number;
  /** Scripted checks without touching the screen: annotate, sign, verify, ink, reflow, ui. */
  demo?: string;
  /** A .p12 to sign with (the demo, and when no Android certificate is chosen). */
  p12?: { path: string; password: string };
  /** Opens another file (a signed copy). */
  onOpenFile?: (path: string, title: string) => void;
  /** Where results of the demo go (the computer, through the sample server). */
  report?: (body: object) => void;
  /** Signs in again (when the server was off at start). */
  signIn?: () => Promise<unknown>;
  /** Replaces some of the icons (an element, an SVG component, an image, or a function of size and color). */
  icons?: ReaderIcons;
  /**
   * The app's colors over the reader's own, for each look: the bars, the
   * sheets, the minimap and the room around the pages then match the app
   * (a theme from NativeWind, Tamagui or plain objects).
   */
  palettes?: Partial<Record<Look, ReaderPalette>>;
  /** The document is on screen (or failed to open). */
  onReady?: () => void;
  onClose: () => void;
};

import { PATTERN_CASES } from './patternCases';

const COLORS = ['#FFEB3B', '#A5D6A7', '#F8BBD0', '#90CAF9'];
/** The pen's inks: blue first (a signature), then dark to light. */
const INKS: { color: string; name: string }[] = [
  { color: '#0D47A1', name: 'Blue' },
  { color: '#212121', name: 'Black' },
  { color: '#616161', name: 'Gray' },
  { color: '#C62828', name: 'Red' },
  { color: '#AD1457', name: 'Pink' },
  { color: '#6A1B9A', name: 'Purple' },
  { color: '#1E88E5', name: 'Sky' },
  { color: '#00897B', name: 'Teal' },
  { color: '#2E7D32', name: 'Green' },
  { color: '#F9A825', name: 'Yellow' },
  { color: '#EF6C00', name: 'Orange' },
  { color: '#6D4C41', name: 'Brown' },
];
const INK = INKS.map((i) => i.color);
/** Pen sizes, a part of the page width: fine to bold. */
const INK_WIDTHS = [0.0015, 0.0025, 0.004, 0.006, 0.009];
const INK_WIDTH_NAMES = ['Extra fine', 'Fine', 'Medium', 'Bold', 'Extra bold'];
/** A signature by hand: fine blue. */
const SIGN_WIDTH = INK_WIDTHS[1];

/* --- looks ------------------------------------------------------------------------------ */

export type Look = 'day' | 'sepia' | 'night';
type Palette = {
  bar: string;
  fg: string;
  dim: string;
  accent: string;
  onAccent: string;
  line: string;
  chip: string;
  sheet: string;
  /** Around and between the pages. */
  page: string;
  danger: string;
  /** The minimap rail, its bubble and the bubble's text (by default the reader's own). */
  track?: string;
  bubble?: string;
  bubbleText?: string;
};
/** The reader's colors for one look (Day, Sepia or Night): any of them. */
export type ReaderPalette = Partial<Palette>;

const PALETTES: Record<Look, Palette> = {
  day: { bar: '#ffffff', fg: '#202124', dim: '#5f6368', accent: '#1a73e8', onAccent: '#ffffff', line: '#e3e3e3', chip: '#f1f3f4', sheet: '#ffffff', page: '#e8eaed', danger: '#c62828' },
  sepia: { bar: '#f6eedc', fg: '#3e3020', dim: '#86745a', accent: '#a0522d', onAccent: '#ffffff', line: '#e2d5b9', chip: '#ece1c8', sheet: '#fbf5e8', page: '#ded3bc', danger: '#b3261e' },
  night: { bar: '#1e1f22', fg: '#e8eaed', dim: '#9aa0a6', accent: '#8ab4f8', onAccent: '#1e1f22', line: '#3c4043', chip: '#2d2e31', sheet: '#232427', page: '#0e0e10', danger: '#f28b82' },
};

const LOOK_NAMES: Record<Look | 'auto', string> = { day: 'Day', sepia: 'Sepia', night: 'Night', auto: 'Auto' };

/** The reader's choices, kept on the phone between documents. */
type Prefs = {
  theme: Look | 'auto';
  mode: 'vertical' | 'horizontal';
  /** Vertical, one page at a time. */
  snap: boolean;
  fontSize: number;
  serif: boolean;
  keepAwake: boolean;
  minimap: boolean;
  detect: boolean;
  /** Notes on the page: a small icon, or a card with their text. */
  noteDisplay: 'icon' | 'text';
  /** Documents read right to left (Arabic, Hebrew…), by document key; others follow the app's direction. */
  rtlDocs: string[];
  ltrDocs: string[];
  /** Turns with the phone, or stays upright or sideways. */
  rotation: 'auto' | 'portrait' | 'landscape';
  /** Sideways, the bars go away by themselves (they take too much of a short screen). */
  landscapeFull: boolean;
};
const DEFAULT_PREFS: Prefs = { theme: 'day', mode: 'vertical', snap: false, fontSize: 17, serif: true, keepAwake: true, minimap: true, detect: true, noteDisplay: 'icon', rtlDocs: [], ltrDocs: [], rotation: 'auto', landscapeFull: true };

/** Auto: the phone's dark theme, or the time of day when the phone follows it too. */
function resolveLook(theme: Prefs['theme']): Look {
  if (theme !== 'auto') return theme;
  const system = systemNightMode();
  if (system === 'dark') return 'night';
  if (system === 'light') return 'day';
  const h = new Date().getHours();
  return h >= 19 || h < 6 ? 'night' : 'day';
}

type Section = 'read' | 'annotate' | 'sign';

type Sheet =
  | { kind: 'annotation'; annotation: Annotation }
  | { kind: 'contents'; tab: 'outline' | 'bookmarks' | 'notes' }
  | { kind: 'results' }
  | { kind: 'signatures'; list: PdfSignature[] | null }
  | { kind: 'view' }
  | { kind: 'mySignatures' }
  | { kind: 'signed' }
  | { kind: 'more' }
  | { kind: 'link'; target: PageTarget; check: LinkCheck | null; confirm: boolean };

/** What an action did, or that it failed. `undo`: the document's last step, or this very action. */
type Toast = { text: string; kind: 'info' | 'done' | 'error'; undo?: boolean | (() => Promise<unknown>) };

type Cert = { alias?: string; pkcs12?: string; password?: string };

const TITLE_ROW = 52;
const TABS_ROW = 44;
const BOTTOM_ROW = 62;

/** A reading screen around PdfReaderView, with its tools. `icons` replaces any of its icons. */
export function Reader(props: ReaderProps) {
  return (
    <ReaderIconsProvider icons={props.icons}>
      <ReaderScreen {...props} />
    </ReaderIconsProvider>
  );
}

type Search = { query: string; hits: SearchHit[]; current: number; searched: number; done: boolean };

function ReaderScreen({ title, source, initialPage, initialMode, tour = false, jump = 0, demo, p12, onOpenFile, report, signIn, palettes, onReady, onClose }: ReaderProps) {
  const { icon } = useReaderIcons();
  const ref = useRef<PdfReaderViewRef>(null);
  const [prefs, setPrefs] = useState<Prefs>(() => getPreferences(DEFAULT_PREFS));
  const setPref = (p: Partial<Prefs>) =>
    setPrefs((cur) => {
      const next = { ...cur, ...p };
      // Scripted checks (demo) do not touch the saved choices.
      if (!demo) setPreferences(next);
      return next;
    });
  const [modeOverride, setModeOverride] = useState(initialMode);
  const mode = modeOverride ?? prefs.mode;
  const setMode = (m: 'vertical' | 'horizontal', snap = prefs.snap) => {
    setModeOverride(undefined);
    setPref({ mode: m, snap });
  };
  const look = resolveLook(prefs.theme);
  const mine = palettes?.[look];
  const mineKey = mine && JSON.stringify(mine);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const c: Palette = useMemo(() => ({ ...PALETTES[look], ...mine }), [look, mineKey]);
  const viewColors = useMemo(() => ({ accent: c.accent, background: c.page, track: c.track, bubble: c.bubble, bubbleText: c.bubbleText }), [c]);
  const styles = useMemo(() => makeStyles(c), [c]);
  const insets = useMemo(() => {
    const i = systemInsets();
    return { top: i.top || RNStatusBar.currentHeight || 24, bottom: i.bottom };
  }, []);
  const screen = useWindowDimensions();
  // A small phone: the bar shows its icons without names.
  const narrow = screen.width < 360;
  const landscape = screen.width > screen.height;
  const topH = insets.top + TITLE_ROW + TABS_ROW;
  const bottomH = BOTTOM_ROW + insets.bottom;

  const [page, setPage] = useState(initialPage ?? 0);
  const [count, setCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string[]>([]);
  const [doc, setDoc] = useState<{ key: string; isFile: boolean; signatures: number; allowAI: boolean; canCopy: boolean } | null>(null);
  const [section, setSection] = useState<Section>('read');
  // Opened sideways: straight to full screen.
  const [chrome, setChrome] = useState(() => !(landscape && prefs.landscapeFull));
  const shown = useRef(new Animated.Value(1)).current;
  const [pill, setPill] = useState(false);
  const [auto, setAuto] = useState(false);
  const [autoInfo, setAutoInfo] = useState<AutoScrollEvent | null>(null);
  const [chat, setChat] = useState<{ turns: ChatTurn[]; busy: boolean; cost: number; error?: string }>({ turns: [], busy: false, cost: 0 });
  const [assistant, setAssistant] = useState(false);
  const [scope, setScope] = useState<Scope>('page');
  const lastAsk = useRef<(() => void) | null>(null);
  const chatId = useRef(0);
  const [goTo, setGoTo] = useState('');
  const lastSelection = useRef('');
  const [tool, setTool] = useState<'none' | 'ink' | 'note'>('none');
  const [ink, setInk] = useState(INK[0]);
  const [inkWidth, setInkWidth] = useState(INK_WIDTHS[2]);
  const [placing, setPlacing] = useState<Cert | null>(null);
  const [signingByHand, setSigningByHand] = useState(false);
  /** The signature held on the page (moved, resized). */
  const [held, setHeld] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [mySignatures, setMySignatures] = useState<SavedSignature[]>([]);
  const [origin, setOrigin] = useState<FileOrigin[]>([]);
  const [selection, setSelection] = useState<PdfSelection | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [list, setList] = useState<Annotation[]>([]);
  const [deleted, setDeleted] = useState<Annotation[]>([]);
  const [showDeleted, setShowDeleted] = useState(false);
  const [reflow, setReflow] = useState(false);
  // Changed to open the text view again at another page.
  const [reflowKey, setReflowKey] = useState(0);
  /** Back to the pages, at the one being read as text. */
  const leaveReflow = () => {
    if (!reflow) return;
    setReflow(false);
    void ref.current?.goToPage(page, false);
  };
  const jumpTo = (p: number) => {
    void ref.current?.goToPage(p);
    if (!reflow) return;
    setPage(p);
    setReflowKey((k) => k + 1);
  };
  const [toast, setToast] = useState<Toast | null>(null);
  const [history, setHistory] = useState<HistoryState | null>(null);
  const path = 'uri' in source ? source.uri.replace(/^file:\/\//, '') : null;
  const marked = list.some((a) => a.kind === 'bookmark' && a.page === page);
  const bookmarks = list.filter((a) => a.kind === 'bookmark').sort((a, b) => a.page - b.page);
  /** This document's reading direction: chosen for it, or the app's. */
  const direction: 'ltr' | 'rtl' = doc && prefs.rtlDocs.includes(doc.key) ? 'rtl' : doc && prefs.ltrDocs.includes(doc.key) ? 'ltr' : I18nManager.isRTL ? 'rtl' : 'ltr';
  const setDirection = (d: 'ltr' | 'rtl') => {
    if (!doc) return;
    setPref({ rtlDocs: [...prefs.rtlDocs.filter((k) => k !== doc.key), ...(d === 'rtl' ? [doc.key] : [])], ltrDocs: [...prefs.ltrDocs.filter((k) => k !== doc.key), ...(d === 'ltr' ? [doc.key] : [])] });
  };
  const openBookmarks = async () => {
    await refreshList();
    setSheet({ kind: 'contents', tab: 'bookmarks' });
  };
  const [search, setSearch] = useState<Search | null>(null);
  const searchAbort = useRef<AbortController | null>(null);
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  /** A file being written (a signed copy): nothing else is done meanwhile. */
  const [working, setWorking] = useState<{ text: string; done: number } | null>(null);
  useEffect(() => {
    const sub = onFileProgress((p) => setWorking((cur) => cur && { ...cur, done: p.done }));
    return () => sub.remove();
  }, []);
  const toolNow = useRef('none');
  const [noteEdit, setNoteEdit] = useState<NoteDraft | null>(null);

  /** Done: a new note is added (if it has text), an edited one saved, an emptied note deleted. */
  const saveNote = async () => {
    const d = noteEdit;
    if (!d) return;
    setNoteEdit(null);
    setTool('none');
    const text = d.text.trim();
    try {
      if (d.annotation) {
        const a = d.annotation;
        if (a.kind === 'note' && !text) {
          await Annotations.remove(a.id);
          say('Empty note deleted', true);
        } else if (text !== (a.note ?? '') || d.color.toUpperCase() !== a.color.toUpperCase()) {
          await Annotations.put({ ...a, note: text, color: d.color });
        }
      } else if (text && doc) {
        await Annotations.put({ doc: doc.key, page: d.page, kind: 'note', x: d.x, y: d.y, note: text, color: d.color });
        say(`Note added on page ${d.page + 1}`, true);
      }
    } catch (e) {
      fail(e);
    }
  };
  const deleteNote = async () => {
    const a = noteEdit?.annotation;
    setNoteEdit(null);
    if (!a) return;
    if (a.kind === 'note') {
      await Annotations.remove(a.id);
      say('Note deleted', true);
    } else {
      await Annotations.put({ ...a, note: '' });
      say('Note removed from the highlight', true);
    }
  };

  const say = useCallback((text: string, undo: Toast['undo'] = false, kind: Toast['kind'] = 'info') => {
    const t: Toast = { text, undo, kind };
    setToast(t);
    setTimeout(() => setToast((cur) => (cur === t ? null : cur)), kind === 'error' ? 6000 : undo ? 8000 : 3500);
  }, []);
  const fail = useCallback((e: unknown) => say(readable(e), false, 'error'), [say]);
  /** Runs an action and says how it went; the action returns what to say. */
  const act = async (what: string, run: () => Promise<{ text: string; undo?: Toast['undo'] }>) => {
    try {
      const r = await run();
      say(r.text, r.undo, 'done');
    } catch (e) {
      say(`${what} failed: ${readable(e)}`, false, 'error');
    }
  };

  // The system's back: out of what is open, then out of the book.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (working) return true;
      if (assistant) setAssistant(false);
      else if (search) closeSearch();
      else if (tool !== 'none' || placing) {
        setTool('none');
        setSigningByHand(false);
        setPlacing(null);
      } else if (held) void ref.current?.endSignatureEdit();
      else if (auto) {
        setAuto(false);
        setChrome(true);
      } else onClose();
      return true;
    });
    return () => sub.remove();
  });

  /* --- full screen ---------------------------------------------------------------------- */

  useEffect(() => {
    Animated.timing(shown, { toValue: chrome ? 1 : 0, duration: 220, useNativeDriver: true }).start();
    void setImmersive(!chrome);
  }, [chrome, shown]);
  useEffect(() => () => void setImmersive(false), []);
  // Turning the phone sideways hides the bars, and upright again brings them
  // back; a tap still shows them while sideways.
  const wasLandscape = useRef(landscape);
  useEffect(() => {
    if (landscape === wasLandscape.current) return;
    wasLandscape.current = landscape;
    if (prefs.landscapeFull) setChrome(!landscape);
  }, [landscape, prefs.landscapeFull]);

  // The rotation lock holds while the reader is open; the app turns freely again after.
  useEffect(() => {
    const lock = { auto: ScreenOrientation.OrientationLock.DEFAULT, portrait: ScreenOrientation.OrientationLock.PORTRAIT_UP, landscape: ScreenOrientation.OrientationLock.LANDSCAPE }[prefs.rotation];
    void ScreenOrientation.lockAsync(lock).catch(() => {});
  }, [prefs.rotation]);
  useEffect(() => () => void ScreenOrientation.unlockAsync().catch(() => {}), []);
  useReaderStatusBar(!chrome, look === 'night' ? 'light' : 'dark');

  // The navigation bar takes the reader's color (the library is light).
  useEffect(() => {
    void setNavigationBar(c.bar, look !== 'night');
  }, [c.bar, look]);
  useEffect(() => () => void setNavigationBar('#ffffff', true), []);

  // The table of contents, once the document is open.
  useEffect(() => {
    if (!doc) return;
    void ref.current?.getOutline().then(setOutline).catch(() => setOutline([]));
  }, [doc]);

  /* --- search ----------------------------------------------------------------------------- */

  const openSearch = () => {
    leaveReflow();
    setChrome(true);
    setSearch({ query: '', hits: [], current: -1, searched: 0, done: true });
  };
  const goToPage = () => {
    const n = parseInt(goTo, 10);
    if (n >= 1 && n <= (count ?? 1)) {
      setGoTo('');
      setSheet(null);
      jumpTo(n - 1);
    } else say(`Pages go from 1 to ${count ?? 1}`);
  };

  const closeSearch = () => {
    searchAbort.current?.abort();
    setSearch(null);
    void ref.current?.setSearchHits(null);
  };
  const query = search?.query;
  useEffect(() => {
    if (query == null || count == null) return;
    searchAbort.current?.abort();
    const q = query.trim();
    if (q.length < 2) {
      void ref.current?.setSearchHits(null);
      setSearch((cur) => cur && { ...cur, hits: [], current: -1, searched: 0, done: true });
      return;
    }
    const ctl = new AbortController();
    searchAbort.current = ctl;
    const t = setTimeout(() => {
      let shown = false;
      void searchDocument(ref.current!, q, count, {
        signal: ctl.signal,
        onProgress: (p) => {
          if (ctl.signal.aborted) return;
          // The first hit at or after the page being read.
          const first = shown ? -1 : p.hits.findIndex((h) => h.page >= page);
          setSearch((cur) => {
            if (!cur || cur.query !== query) return cur;
            const current = cur.current >= 0 ? cur.current : first >= 0 ? first : p.done && p.hits.length ? 0 : -1;
            if (current >= 0) shown = true;
            void ref.current?.setSearchHits(p.hits, current >= 0 ? current : undefined);
            return { ...cur, hits: p.hits, current, searched: p.searched, done: p.done };
          });
        },
      });
    }, 300);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, count]);
  const stepHit = (delta: number) =>
    setSearch((cur) => {
      if (!cur || !cur.hits.length) return cur;
      const current = (cur.current + delta + cur.hits.length) % cur.hits.length;
      void ref.current?.setSearchHits(cur.hits, current);
      return { ...cur, current };
    });
  const chooseHit = (i: number) => {
    setSheet(null);
    setSearch((cur) => {
      if (!cur) return cur;
      void ref.current?.setSearchHits(cur.hits, i);
      return { ...cur, current: i };
    });
  };
  /** The outline entry the reader is in. */
  const section_ = outline.reduce<number>((at, o, i) => (o.page != null && o.page <= page ? i : at), -1);

  // Without the bars: the page number for a moment after each page.
  useEffect(() => {
    if (chrome || count == null) return;
    setPill(true);
    const t = setTimeout(() => setPill(false), 1500);
    return () => clearTimeout(t);
  }, [page, chrome, count]);

  const refreshList = useCallback(async () => {
    if (!doc) return;
    setList(await Annotations.list(doc.key));
    setDeleted(await Annotations.deleted(doc.key));
  }, [doc]);

  useEffect(() => {
    const was = toolNow.current;
    toolNow.current = tool;
    if (was === 'ink' && tool !== 'ink') void refreshList();
  }, [tool, refreshList]);

  // Undo and redo follow the document's history; the lists follow its changes.
  useEffect(() => {
    if (!doc) return;
    void Annotations.historyState(doc.key).then(setHistory);
    void refreshList();
    const sub = Annotations.onHistoryChange((s) => {
      if (s.doc !== doc.key) return;
      // Writing: a stroke more changes nothing here, so the screen is not drawn again for it.
      setHistory((cur) => (toolNow.current === 'ink' && cur?.canUndo === s.canUndo && cur.canRedo === s.canRedo && cur.undo?.action === s.undo?.action ? cur : s));
      // Not after every stroke of the pen: the lists are read when it is put down.
      if (toolNow.current !== 'ink') void refreshList();
    });
    return () => sub.remove();
  }, [doc, refreshList]);

  const undo = async () => {
    if (!doc) return;
    try {
      const r = await Annotations.undo(doc.key);
      if (!r) return;
      if (r.reopen) {
        say(r.action === 'sign' ? 'Signature undone: the signed draft was deleted' : 'Handwriting taken out of the PDF: the copy was deleted');
        onOpenFile?.(r.reopen, title.replace(/ \((signed|handwritten|signed by hand)\)$/, ''));
      } else say(`Undone: ${describeStep(r)}`);
    } catch (e) {
      fail(e);
    }
  };
  const redo = async () => {
    if (!doc) return;
    const r = await Annotations.redo(doc.key);
    if (r) say(`Redone: ${describeStep(r)}`);
  };

  const toggleBookmark = async () => {
    if (!doc) return;
    await act('Bookmark', async () => {
      const on = await Annotations.toggleBookmark(doc.key, page);
      void refreshList();
      return { text: on ? `Page ${page + 1} bookmarked` : `Bookmark of page ${page + 1} removed`, undo: true };
    });
  };

  /* --- signatures ------------------------------------------------------------------------- */

  const signed = list.filter(isSignature);
  useEffect(() => {
    if (path) void fileOrigin(path).then(setOrigin).catch(() => setOrigin([]));
  }, [path, history]);

  const openMySignatures = async () => {
    setTool('none');
    setSigningByHand(false);
    setPlacing(null);
    try {
      setMySignatures(await Signatures.list());
    } catch (e) {
      fail(e);
    }
    setSheet({ kind: 'mySignatures' });
  };
  const place = async (s: SavedSignature) => {
    setSheet(null);
    setDrawing(false);
    leaveReflow();
    await ref.current?.placeSignature(s);
  };
  const openSigned = async () => {
    setTool('none');
    setSigningByHand(false);
    await refreshList();
    setSheet({ kind: 'signed' });
  };
  const clearSignatures = (which: Annotation[]) =>
    act('Clear', async () => {
      await ref.current?.endSignatureEdit();
      await Annotations.removeAll(doc!.key, which.map((a) => a.id));
      await refreshList();
      return { text: which.length === 1 ? '1 deleted' : `${which.length} deleted`, undo: true };
    });
  /** The signatures (only them) become part of a copy of the PDF, which opens. */
  const writeSignatures = async (which: Annotation[]) => {
    if (!path || !doc || working) return;
    setSheet(null);
    setTool('none');
    setSigningByHand(false);
    await ref.current?.endSignatureEdit();
    const output = copyName('ink');
    setWorking({ text: 'Writing into the PDF…', done: 0 });
    try {
      await writeInkToPdf(path, output, doc.key, which.map((a) => a.id));
      say('Written into the PDF');
      onOpenFile?.(output, `${title.replace(/ \((signed|handwritten|signed by hand)\)$/, '')} (signed by hand)`);
    } catch (e) {
      fail(e);
    } finally {
      setWorking(null);
    }
  };
  const writeAll = async () => {
    // Read now: a stroke just written may not be in the list yet.
    const now = (await Annotations.list(doc!.key)).filter(isSignature);
    if (now.length) await writeSignatures(now);
    else say('Nothing signed yet');
  };
  const revert = async (o: FileOrigin) => {
    setSheet(null);
    try {
      const back = await revertFile(o.path);
      say(o.action === 'sign' ? 'Signature removed' : 'The signatures can be moved or deleted again');
      onOpenFile?.(back, title.replace(/ \((signed|handwritten|signed by hand)\)$/, ''));
    } catch (e) {
      fail(e);
    }
  };

  const chooseSection = (s: Section) => {
    setSection(s);
    setTool('none');
    setSigningByHand(false);
    setPlacing(null);
  };

  useEffect(() => {
    if (!tour || count == null) return;
    const steps = [...Array.from({ length: 30 }, (_, i) => page + i + 1), ...Array.from({ length: 30 }, (_, i) => page + 29 - i)];
    const timers = steps.map((p, i) => setTimeout(() => ref.current?.goToPage(p), 1000 + i * 400));
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tour, count]);

  useEffect(() => {
    if (!jump || count == null) return;
    const t = setTimeout(() => ref.current?.goToPage(page + jump, false), 3000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump, count]);

  /** A copy next to the file: name-signed-123456.pdf */
  const copyName = (suffix: string) => path!.replace(/(-(signed|ink)-\d+)*\.pdf$/i, '') + `-${suffix}-${Date.now() % 1_000_000}.pdf`;

  /* --- signing ------------------------------------------------------------------ */

  const signAt = async (p: number, x: number, y: number, cert: Cert) => {
    if (!path) return null;
    const w = 0.42;
    const h = 0.085;
    const left = Math.min(Math.max(x - w / 2, 0.02), 0.98 - w);
    const top = Math.min(Math.max(y - h / 2, 0.02), 0.98 - h);
    const output = copyName('signed');
    const base = { page: p, rect: [left, top, left + w, top + h] as [number, number, number, number], reason: 'Xác nhận nội dung', location: 'Việt Nam', doc: doc?.key };
    const r = await signPdf(path, output, cert.alias ? { ...base, alias: cert.alias } : { ...base, pkcs12: cert.pkcs12!, password: cert.password ?? '' });
    return { output, signer: r.signer };
  };

  // Scripted checks (deep link &demo=…): what a person would do by hand.
  useEffect(() => {
    if (!demo || !doc || count == null) return;
    const t = setTimeout(async () => {
      const r = ref.current!;
      try {
        if (demo === 'annotate') {
          const ok = await r.selectAt(page, 0.3, 0.2, 40);
          const h = ok ? await r.highlightSelection('#FFEB3B', 'Highlight from the demo') : null;
          await Annotations.put({ doc: doc.key, page, kind: 'note', x: 0.52, y: 0.55, note: 'Ghi chú viết trên trang: đọc lại đoạn này trước buổi họp.', color: '#FFEB3B' });
          const wave = Array.from({ length: 40 }, (_, i) => [0.1 + i * 0.015, 0.8 + Math.sin(i / 3) * 0.02]).flat();
          await Annotations.put({ doc: doc.key, page, kind: 'ink', color: '#C62828', ink: { width: 0.004, strokes: [wave] } });
          await Annotations.toggleBookmark(doc.key, page);
          report?.({ demo, selected: ok, highlight: h?.text ?? null, annotations: (await Annotations.list(doc.key)).length });
        } else if (demo === 'verify') {
          report?.({ demo, signatures: await r.getSignatures() });
        } else if (demo === 'sign' && p12) {
          const s = await signAt(page, 0.5, 0.88, { pkcs12: p12.path, password: p12.password });
          report?.({ demo, signed: s });
          if (s) onOpenFile?.(s.output, `${title} (signed)`);
        } else if (demo === 'ink' && path) {
          const curve = Array.from({ length: 60 }, (_, i) => [0.55 + i * 0.005, 0.86 + Math.sin(i / 4) * 0.015]).flat();
          await Annotations.put({ doc: doc.key, page, kind: 'ink', color: '#0D47A1', ink: { width: 0.003, strokes: [curve] } });
          const output = copyName('ink');
          report?.({ demo, ink: await writeInkToPdf(path, output, doc.key) });
          onOpenFile?.(output, `${title} (handwritten)`);
        } else if (demo === 'undo' && path && p12) {
          const steps: object[] = [];
          const count = async () => (await Annotations.list(doc.key)).length;
          const log = async (what: string, extra: object = {}) =>
            steps.push({ what, annotations: await count(), ...(await Annotations.historyState(doc.key)), ...extra });
          await log('start');
          // A note, undone and redone.
          const note = await Annotations.put({ doc: doc.key, page, kind: 'note', x: 0.1, y: 0.6, note: 'undo me', color: '#FFEB3B' });
          await log('note added');
          await Annotations.undo(doc.key);
          await log('undo');
          await Annotations.redo(doc.key);
          await log('redo');
          // Deleted, then given back by undo.
          await Annotations.remove(note.id);
          await log('note deleted');
          await Annotations.undo(doc.key);
          await log('undo delete');
          // Handwriting, stroke by stroke.
          const s1 = [0.1, 0.9, 0.3, 0.92];
          const s2 = [0.1, 0.95, 0.3, 0.97];
          const ink = await Annotations.put({ doc: doc.key, page, kind: 'ink', color: '#0D47A1', ink: { width: 0.003, strokes: [s1] } });
          await Annotations.put({ ...ink, ink: { width: 0.003, strokes: [s1, s2] } });
          await log('two strokes');
          await Annotations.undo(doc.key);
          const after = (await Annotations.list(doc.key)).find((a) => a.id === ink.id);
          await log('undo stroke', { strokesLeft: after?.ink?.strokes.length });
          // Signing a draft, then undoing it: the copy is deleted.
          const signed = await signAt(page, 0.5, 0.9, { pkcs12: p12.path, password: p12.password });
          await log('signed');
          const u = await Annotations.undo(doc.key);
          await log('undo signing', { reopen: u?.reopen, removedExists: (await localPdfs()).some((f) => f.path === signed?.output) });
          // Signed and sent: no undo.
          const sent = await signAt(page, 0.5, 0.9, { pkcs12: p12.path, password: p12.password });
          await markSent(sent!.output);
          await log('signed and sent');
          let refused = '';
          try {
            await Annotations.undo(doc.key);
          } catch (e) {
            refused = String(e).slice(-70);
          }
          await log('undo after sending', { refused });
          // Clean up what the demo made.
          await Annotations.remove(note.id);
          await Annotations.remove(ink.id);
          report?.({ demo, steps });
        } else if (demo === 'zoom') {
          const wait = (ms: number) => new Promise((res) => setTimeout(res, ms));
          const first = await r.viewState(0, 0);
          // A point off-center, on the text: it should stay under the finger.
          const x = Math.round(first.width * 0.3);
          const y = Math.round(first.height * 0.35);
          const at = async (what: string) => ({ what, ...(await r.viewState(x, y)) });
          const steps = [await at('vertical, start')];
          await r.simulateDoubleTap(x, y);
          await wait(800);
          steps.push(await at('double tap: zoomed in'));
          report?.({ demo, phase: 'zoomed', steps });
          await wait(4000); // time for a screenshot of the sharp tiles
          await r.simulateDoubleTap(x, y);
          await wait(800);
          steps.push(await at('double tap again: back'));
          setMode('horizontal');
          await wait(1200);
          steps.push(await at('horizontal, start'));
          await r.simulateDoubleTap(x, y);
          await wait(800);
          steps.push(await at('horizontal: zoomed in'));
          await r.simulateDoubleTap(x, y);
          await wait(1200);
          steps.push(await at('horizontal: back'));
          report?.({ demo, phase: 'done', steps });
        } else if (demo === 'auto') {
          const wait = (ms: number) => new Promise((res) => setTimeout(res, ms));
          const s0 = await r.viewState(0, 0);
          setAuto(true);
          await wait(6000);
          const s1 = await r.viewState(0, 0);
          await r.nudgePace(1.5);
          await wait(4000);
          const s2 = await r.viewState(0, 0);
          setAuto(false);
          report?.({
            demo,
            pace: await r.readingPace(),
            pxPerSecond: { normal: (s1.scrollY - s0.scrollY) / 6, faster: (s2.scrollY - s1.scrollY) / 4 },
            page: s2.page,
          });
          await r.nudgePace(1 / 1.5);
        } else if (demo === 'ai') {
          const t0 = Date.now();
          const a = await askAssistant({ reader: r, pages: [page], task: 'summary', title, bookId: 'bookId' in source ? source.bookId : undefined });
          const t1 = Date.now();
          const b = await askAssistant({
            reader: r,
            pages: [page],
            question: 'Ý chính của trang này là gì, và tác giả muốn người đọc làm gì?',
            history: [{ role: 'user', text: 'Tóm tắt trang này' }, { role: 'assistant', text: a.answer }],
            title,
            bookId: 'bookId' in source ? source.bookId : undefined,
          });
          report?.({ demo, summary: a, summaryMs: t1 - t0, followUp: b, followUpMs: Date.now() - t1 });
        } else if (demo === 'links') {
          await signIn?.();
          const found = await r.getTargets(page);
          const samples = [
            'https://thuedientu.gdt.gov.vn/',
            'http://vietcornbank-xacthuc.top/login',
            'https://vietcombank.com.vn@203.0.113.7/otp',
            'https://аpple.com/id/login',
            'https://bit.ly/3abcd',
            'javascript:alert(document.cookie)',
            'intent://scan/#Intent;scheme=zxing;end',
            'https://example.vn/app-release.apk',
          ];
          const checks = [];
          for (const u of samples) checks.push({ url: u, phone: analyzeLink(u), server: u.startsWith('http') ? await checkLink(u) : null });
          report?.({
            demo,
            found: found.map((t) => ({ kind: t.kind, source: t.source, value: t.value, text: t.text.slice(0, 60), format: t.format, contentType: t.contentType, level: t.safety?.level, payment: t.payment })),
            checks,
            shown: analyzeLink('https://evil.example/', 'www.vietcombank.com.vn'),
          });
        } else if (demo.startsWith('ui')) {
          // ui-night-annotate-pen, ui-sepia-view, ui-day-full, ui-day-reflow…: one look per opening, for screenshots.
          const words = demo.split('-');
          for (const w of words) {
            if (w === 'day' || w === 'sepia' || w === 'night' || w === 'auto') setPref({ theme: w });
            else if (w === 'annotate' || w === 'sign' || w === 'read') chooseSection(w);
            else if (w === 'pen') setTool('ink');
            else if (w === 'full') setChrome(false);
            else if (w === 'reflow') setReflow(true);
            else if (w === 'pages') setMode('horizontal');
            else if (w === 'vpages') setMode('vertical', true);
            else if (w === 'scroll') setMode('vertical', false);
            else if (w === 'view' || w === 'more') setSheet({ kind: w });
            else if (w === 'contents') setSheet({ kind: 'contents', tab: 'notes' });
            else if (w === 'outline') setSheet({ kind: 'contents', tab: 'outline' });
            else if (w.startsWith('drag')) {
              const along = (Number(w.slice(4)) || 50) / 100;
              setTimeout(async () => {
                await r.simulateRail(0, 0.02);
                for (let k = 1; k <= 10; k++) await r.simulateRail(2, 0.02 + ((along - 0.02) * k) / 10);
              }, 800);
            } else if (w === 'fine') {
              setTimeout(async () => {
                for (let k = 1; k <= 10; k++) await r.simulateRail(2, 0.6 + k * 0.004, 170);
              }, 2500);
            } else if (w === 'release') setTimeout(() => void r.simulateRail(1, 0.6), 6000)
            else if (w === 'nomap') setPref({ minimap: false });
            else if (w === 'cards') setPref({ noteDisplay: 'text' });
            else if (w === 'rtl' || w === 'ltr') setDirection(w);
            else if (w === 'ribbon') {
              // Tap the ribbon twice: bookmarked, then not; the minimap is on.
              setTimeout(async () => {
                const before = (await Annotations.list(doc.key)).some((a) => a.kind === 'bookmark' && a.page === page);
                const tapped = await r.simulateRibbonTap();
                await new Promise((res) => setTimeout(res, 900));
                const after = (await Annotations.list(doc.key)).some((a) => a.kind === 'bookmark' && a.page === page);
                await r.simulateRibbonTap();
                await new Promise((res) => setTimeout(res, 900));
                const again = (await Annotations.list(doc.key)).some((a) => a.kind === 'bookmark' && a.page === page);
                report?.({ demo, minimap: prefs.minimap, tapped, before, afterFirstTap: after, afterSecondTap: again });
              }, 1500);
            }
            else if (w === 'bookmarks') setTimeout(() => void openBookmarks(), 2500);
            else if (w === 'triple') {
              // A triple tap in the middle of the page, through the real gestures.
              setTimeout(async () => {
                const v = await r.viewState(0, 0);
                await r.simulateDoubleTap(v.width / 2, v.height * 0.55);
                setTimeout(() => void r.simulateSwipe(0.5, 0.55, 0.5, 0.55, 40), 290);
              }, 1000);
            }
            else if (w === 'select') setTimeout(() => void r.selectAt(page, 0.4, 0.45, 25), 1200);
            else if (w === 'icons') setPref({ noteDisplay: 'icon' });
            else if (w === 'seed') {
              await Annotations.put({ doc: doc.key, page, kind: 'note', x: 0.82, y: 0.3, note: 'Đọc lại đoạn này trước buổi họp thứ Hai, ghi lại 3 ý chính để trao đổi.', color: NOTE_COLORS[0] });
              await Annotations.put({ doc: doc.key, page, kind: 'note', x: 0.12, y: 0.62, note: 'Hỏi lại thầy về khái niệm này.', color: NOTE_COLORS[3] });
              if (await r.selectAt(page, 0.35, 0.5, 30)) await r.highlightSelection('#A5D6A7', 'Câu quan trọng');
            } else if (w === 'editor') setTimeout(() => setNoteEdit({ page, x: 0.5, y: 0.5, text: 'Ghi chú mới: ', color: NOTE_COLORS[2] }), 1200);
            else if (w === 'opennote') setTimeout(async () => {
              const n = (await Annotations.list(doc.key)).find((a) => a.kind === 'note');
              if (n) setNoteEdit({ page: n.page, x: n.x ?? 0, y: n.y ?? 0, annotation: n, text: n.note ?? '', color: n.color });
            }, 1500);
            else if (w === 'map') setPref({ minimap: true });
            else if (w === 'fails') {
              // What a failed action looks like.
              void act('Save as note', async () => {
                throw new Error('the database is full');
              });
            }
            else if (w.startsWith('find_')) setSearch({ query: w.slice(5).replace(/_/g, ' '), hits: [], current: -1, searched: 0, done: false });
            else if (w === 'results') setTimeout(() => setSheet({ kind: 'results' }), 2500);
          }
          report?.({ demo, prefs: getPreferences(DEFAULT_PREFS), insets: systemInsets() });
        } else if (demo.startsWith('swipe')) {
          // swipe-vpages / swipe-hpages / swipe-scroll: a flick forward, a slow drag back, a flick back.
          const wait = (ms: number) => new Promise((res) => setTimeout(res, ms));
          const layout = demo.split('-')[1];
          if (layout === 'hpages') setMode('horizontal');
          else setMode('vertical', layout === 'vpages');
          await wait(1500);
          const horizontal = layout === 'hpages';
          const at = async (what: string) => {
            const s = await r.viewState(0, 0);
            return { what, page: s.page, scrollY: Math.round(s.scrollY), scrollX: Math.round(s.scrollX), aligned: s.pageAligned };
          };
          const steps = [await at('start')];
          const flick = (forward: boolean, ms: number, len = 0.4) =>
            horizontal
              ? r.simulateSwipe(forward ? 0.7 : 0.3, 0.5, forward ? 0.7 - len : 0.3 + len, 0.5, ms)
              : r.simulateSwipe(0.5, forward ? 0.7 : 0.3, 0.5, forward ? 0.7 - len : 0.3 + len, ms);
          await flick(true, 90);
          await wait(900);
          steps.push(await at('flick forward'));
          await flick(true, 90);
          await wait(900);
          steps.push(await at('flick forward again'));
          await flick(false, 900, 0.15);
          await wait(900);
          steps.push(await at('slow short drag back (settles)'));
          await flick(false, 90);
          await wait(900);
          steps.push(await at('flick back'));
          report?.({ demo, steps });
          await wait(3000);
          setMode('vertical', false);
        } else if (demo === 'detect') {
          report?.({ demo, results: PATTERN_CASES.map(([text, want]) => ({ text, want, got: detectText(text).map((f) => `${f.kind}:${f.value}`) })) });
        } else if (demo === 'sync') {
          report?.({ demo, sync: await Annotations.sync(), local: (await Annotations.list(doc.key)).length });
        } else if (demo === 'reflow') {
          setReflow(true);
          const blocks = await r.getPageBlocks(page);
          report?.({ demo, page, scan: blocks.scan, unreadable: blocks.unreadable, blocks: blocks.blocks.slice(0, 6) });
        }
      } catch (e) {
        report?.({ demo, error: String(e) });
      }
    }, 1500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demo, doc, count]);

  const openSignatures = async () => {
    setSheet({ kind: 'signatures', list: null });
    try {
      setSheet({ kind: 'signatures', list: await ref.current!.getSignatures() });
    } catch (e) {
      setSheet(null);
      fail(e);
    }
  };

  /** Pages of the chapter being read, at most 20 from this page's place in it. */
  const chapterPages = (() => {
    if (section_ < 0 || count == null) return [];
    const start = outline[section_].page!;
    const next = outline.slice(section_ + 1).find((o) => o.page != null && o.page > start)?.page ?? count;
    const from = next - start <= 20 ? start : page;
    return Array.from({ length: Math.min(20, next - from) }, (_, i) => from + i);
  })();
  const scopePages = (which: Scope) =>
    which === 'next5' ? Array.from({ length: Math.min(5, (count ?? 1) - page) }, (_, i) => page + i) : which === 'chapter' && chapterPages.length ? chapterPages : [page];
  const openAssistant = () => {
    leaveReflow();
    setAuto(false);
    setChrome(true);
    setAssistant(true);
  };

  /** A free place for a note on a page: down its left margin. */
  const addNote = async (p: number, text: string) => {
    const there = (await Annotations.list(doc!.key)).filter((a) => a.kind === 'note' && a.page === p);
    const spot = Array.from({ length: 14 }, (_, i) => 0.06 + i * 0.065).find((y) => !there.some((a) => Math.abs((a.x ?? 0) - 0.06) < 0.06 && Math.abs((a.y ?? 0) - y) < 0.04)) ?? 0.06;
    return Annotations.put({ doc: doc!.key, page: p, kind: 'note', x: 0.06, y: spot, note: text, color: NOTE_COLORS[4] });
  };
  /** Bookmarks a page; null when it already was. */
  const addBookmark = async (p: number, text = '') => {
    if ((await Annotations.list(doc!.key)).some((a) => a.kind === 'bookmark' && a.page === p)) return null;
    return Annotations.put({ doc: doc!.key, page: p, kind: 'bookmark', color: '#E53935', note: text });
  };

  /** Asks the assistant about pages, and carries out what it was asked to do. */
  const runAI = async (opts: { pages: number[]; task: 'summary' | 'explain' | 'ask'; question?: string; label: string }) => {
    if (chat.busy || !doc) return;
    const id = chatId.current;
    const earlier = chat.turns.filter((t) => !t.failed);
    lastAsk.current = () => void runAI(opts);
    // A question asked again after an error is not said twice.
    const last = chat.turns.at(-1);
    const asked = last?.role === 'user' && last.text === opts.label ? chat.turns : [...chat.turns, { role: 'user' as const, text: opts.label, pages: opts.pages }];
    setChat((cur) => ({ ...cur, turns: asked, busy: true, error: undefined }));
    try {
      await signIn?.();
      const r = await askAssistant({
        reader: ref.current!,
        pages: opts.pages,
        task: opts.task,
        question: opts.question,
        selection: opts.task === 'explain' ? lastSelection.current : undefined,
        history: earlier.map(({ role, text }) => ({ role, text })),
        title,
        bookId: 'bookId' in source ? source.bookId : undefined,
      });
      // Cleared meanwhile: nothing is shown, nothing is done.
      if (chatId.current !== id) return;
      const done: Done[] = [];
      for (const [i, a] of (r.actions ?? []).entries()) {
        const key = `${Date.now()}-${i}`;
        if (a.type === 'note') done.push({ key, kind: 'note', page: a.page, text: a.text, id: (await addNote(a.page, a.text)).id });
        else if (a.type === 'bookmark') done.push({ key, kind: 'bookmark', page: a.page, text: a.text, id: (await addBookmark(a.page, a.text))?.id });
        else {
          jumpTo(a.page);
          done.push({ key, kind: 'goto', page: a.page, text: '' });
        }
      }
      if (done.length) void refreshList();
      const text = r.refused ? 'The assistant declined to answer this.' : r.answer;
      setChat((cur) => ({ ...cur, turns: [...cur.turns, { role: 'assistant', text, pages: opts.pages, done, failed: r.refused }], busy: false, cost: cur.cost + r.costUsd }));
    } catch (e) {
      if (chatId.current === id) setChat((cur) => ({ ...cur, busy: false, error: readable(e) }));
    }
  };

  const onSelectionAction = async (a: string) => {
    if (!selection) return;
    if (a === 'copy') {
      await act('Copy', async () => {
        copyText(selection.text);
        return { text: 'Copied' };
      });
      await ref.current?.clearSelection();
    } else if (a === 'note') {
      const h = await ref.current?.highlightSelection(COLORS[0]);
      if (h) setNoteEdit({ page: h.page, x: 0, y: 0, annotation: h, text: '', color: h.color });
    } else if (a === 'ai') {
      const text = selection.text;
      await ref.current?.clearSelection();
      lastSelection.current = text;
      openAssistant();
      void runAI({ pages: [selection.page], task: 'explain', label: `Explain “${text.slice(0, 60)}”` });
    } else {
      await ref.current?.highlightSelection(a);
    }
  };

  /* --- render -------------------------------------------------------------------------- */

  const canSign = !!doc?.isFile;
  const hasSignatures = !!doc && doc.signatures > 0;
  const topY = shown.interpolate({ inputRange: [0, 1], outputRange: [-topH, 0] });
  const bottomY = shown.interpolate({ inputRange: [0, 1], outputRange: [bottomH + 80, 0] });
  const above = chrome ? bottomH : insets.bottom;

  type BarItem = { icon: ReaderIconName; label: string; on?: boolean; off?: boolean; onPress: () => void };
  const bottomItems: (BarItem & { pair?: BarItem })[] =
    section === 'read'
      ? [
          {
            icon: auto ? 'stop' : 'autoScroll',
            label: auto ? 'Stop' : 'Auto scroll',
            on: auto,
            onPress: () => {
              if (auto) return setAuto(false);
              leaveReflow();
              setAuto(true);
              setChrome(false);
            },
          },
          {
            icon: 'ai',
            label: 'Ask AI',
            off: !doc?.allowAI,
            onPress: () => {
              if (!doc?.allowAI) return say('The publisher does not allow the AI assistant on this book');
              openAssistant();
            },
          },
          { icon: 'bookmarks', label: bookmarks.length ? `Bookmarks ${bookmarks.length}` : 'Bookmarks', onPress: openBookmarks },
        ]
      : section === 'annotate'
        ? [
            {
              icon: 'highlight',
              label: 'Highlight',
              onPress: async () => {
                if (selection) await ref.current?.highlightSelection(COLORS[0]);
                else say('Long press a word, drag the handles, then pick a color');
              },
            },
            {
              icon: 'pen',
              label: 'Pen',
              on: tool === 'ink' && !signingByHand,
              onPress: () => {
                setSigningByHand(false);
                setTool(tool === 'ink' ? 'none' : 'ink');
              },
            },
            { icon: 'note', label: 'Note', on: tool === 'note', onPress: () => setTool(tool === 'note' ? 'none' : 'note') },
            { icon: 'bookmarks', label: 'Bookmarks', onPress: openBookmarks },
            { icon: 'undo', label: 'Undo', off: !history?.canUndo, onPress: undo, pair: { icon: 'redo', label: 'Redo', off: !history?.canRedo, onPress: redo } },
          ]
        : [
            ...(canSign
              ? [
                  { icon: 'signByHand' as const, label: 'Sign', on: signingByHand, onPress: openMySignatures },
                  {
                    icon: 'certificate' as const,
                    label: 'Certificate',
                    on: !!placing,
                    onPress: async () => {
                      setTool('none');
                      setSigningByHand(false);
                      const alias = await chooseCertificate();
                      if (alias) setPlacing({ alias });
                      else if (p12) setPlacing({ pkcs12: p12.path, password: p12.password });
                      else say('No certificate chosen');
                    },
                  },
                ]
              : []),
            { icon: 'verify' as const, label: signed.length + (doc?.signatures ?? 0) + origin.filter((o) => o.action === 'handwriting').length ? `Signed ${signed.length + (doc?.signatures ?? 0) + origin.filter((o) => o.action === 'handwriting').reduce((n, o) => n + o.pages.length, 0)}` : 'Signed', onPress: openSigned },
            ...(canSign ? [{ icon: 'undo' as const, label: 'Undo', off: !history?.canUndo, onPress: undo }] : []),
          ];

  const draft = history?.undo?.kind === 'file' && history.undo.file === path ? history.undo : null;

  // Over everything; at the top when something covers the bottom (the assistant, a sheet, the keyboard).
  const raised = assistant || noteEdit != null || sheet != null;
  const undoable = typeof toast?.undo === 'function' || (toast?.undo === true && history?.canUndo);
  const toastView = toast && (
    <View
      style={[styles.toast, toast.kind === 'error' && styles.toastError, raised ? { top: insets.top + 10 } : { bottom: above + (auto ? 70 : 14) + (tool === 'ink' ? 64 : 0) }]}
      accessibilityLiveRegion={toast.kind === 'error' ? 'assertive' : 'polite'}
    >
      {toast.kind !== 'info' && icon(toast.kind === 'error' ? 'error' : 'done', 20, toast.kind === 'error' ? '#ffffff' : '#81c995')}
      <Text style={styles.toastText}>{toast.text}</Text>
      {undoable && (
        <Pressable
          onPress={async () => {
            const u = toast.undo;
            setToast(null);
            if (typeof u !== 'function') return void undo();
            await act('Undo', async () => {
              await u();
              void refreshList();
              return { text: 'Undone' };
            });
          }}
          hitSlop={10}
        >
          <Text style={styles.toastAction}>Undo</Text>
        </Pressable>
      )}
    </View>
  );

  return (
    <View style={[styles.screen, { backgroundColor: c.page }]}>
      <StatusBar style={look === 'night' ? 'light' : 'dark'} hidden={!chrome} />
      <PdfReaderView
        ref={ref}
        style={StyleSheet.absoluteFill}
        source={source}
        mode={mode}
        snapToPage={mode === 'vertical' && prefs.snap}
        pageDirection={direction}
        bookmarkCorner={chrome && !auto}
        onBookmarkToggle={(e) => {
          void refreshList();
          say(e.bookmarked ? `Page ${e.page + 1} bookmarked` : `Bookmark of page ${e.page + 1} removed`, true);
        }}
        initialPage={initialPage}
        tool={placing ? 'place' : tool}
        inkColor={ink}
        inkWidth={inkWidth}
        signatureEditing={section === 'sign' && canSign && !placing}
        onSignatureEdit={(e) => {
          setHeld(e.id);
          if (e.deleted) say('Signature deleted', true);
        }}
        autoScroll={auto}
        pageTheme={look}
        colors={viewColors}
        keepAwake={prefs.keepAwake}
        minimap={prefs.minimap && !reflow && tool !== 'ink'}
        noteDisplay={prefs.noteDisplay}
        minimapAutoHide={!chrome}
        detectLinks={prefs.detect}
        detectCodes={prefs.detect}
        contentInset={chrome ? { top: topH, bottom: bottomH } : { top: 0, bottom: 0 }}
        onLinkPress={(e) => {
          const target = e as PageTarget;
          setSheet({ kind: 'link', target, check: null, confirm: false });
          const url = linkUrl(target);
          if (url) void checkLink(url).then((check) => setSheet((cur) => (cur?.kind === 'link' && cur.target === target ? { ...cur, check } : cur)));
        }}
        onAutoScroll={(e) => {
          setAutoInfo(e);
          if (e.finished) {
            setAuto(false);
            setChrome(true);
            say('The end');
          }
        }}
        onLoad={(e) => {
          onReady?.();
          setCount(e.pageCount);
          setPage(e.page);
          const r = e.rights;
          // Files are the reader's own; a book of the server says so in its license.
          setDoc({ key: e.docKey, isFile: e.isFile, signatures: e.signatureCount, allowAI: e.isFile || !!(r && 'allowAI' in r && r.allowAI), canCopy: e.isFile || !!(r && 'canCopy' in r && r.canCopy) });
          const parts: string[] = [];
          if (r && 'kind' in r) parts.push(`License: ${r.kind}${r.kind === 'rental' ? ` until ${new Date(r.rentalEndsAt).toLocaleDateString()}` : ''}`);
          parts.push(`${e.pageCount} pages, ${e.readPages} read`);
          if (e.signatureCount) parts.push(`${e.signatureCount} digital signature${e.signatureCount > 1 ? 's' : ''}`);
          setInfo(parts);
        }}
        onPageChange={(e) => setPage(e.page)}
        onError={(e) => {
          setError(e.message);
          onReady?.();
        }}
        onPageError={(e) => console.warn(`page ${e.page + 1}: ${e.message}`)}
        onSelectionChange={(e) => {
          setSelection('text' in e ? e : null);
          if ('text' in e) {
            lastSelection.current = e.text;
            setChrome(true);
          }
        }}
        onAnnotationPress={(e) => {
          const a = e.annotation;
          // A note opens for reading and editing; other marks show their actions.
          if (a.kind === 'note') setNoteEdit({ page: a.page, x: a.x ?? 0, y: a.y ?? 0, annotation: a, text: a.note ?? '', color: a.color });
          else setSheet({ kind: 'annotation', annotation: a });
        }}
        onPagePress={async (e) => {
          if (placing) {
            const cert = placing;
            setPlacing(null);
            setWorking({ text: 'Signing…', done: 0 });
            try {
              const s = await signAt(e.page, e.x, e.y, cert);
              if (s) {
                say(`Signed by ${s.signer}`);
                onOpenFile?.(s.output, `${title} (signed)`);
              }
            } catch (err) {
              fail(err);
            } finally {
              setWorking(null);
            }
          } else if (e.long && tool === 'none') {
            // Nothing to select here (a picture, a scan, a margin).
            say('No text here to select. To put a note anywhere: Annotate → Note');
          } else if (tool === 'note') {
            setNoteEdit({ page: e.page, x: e.x, y: e.y, text: '', color: NOTE_COLORS[0] });
          } else if (tool === 'none') {
            // A tap on the page: the bars go, or come back.
            setChrome((v) => !v);
          }
        }}
      />
      {reflow && count != null && (
        <ReflowReader
          key={reflowKey}
          reader={ref}
          pageCount={count}
          initialPage={page}
          fontSize={prefs.fontSize}
          serif={prefs.serif}
          theme={look === 'day' ? 'light' : look === 'night' ? 'dark' : 'sepia'}
          contentInset={{ top: topH, bottom: bottomH }}
          onTap={() => setChrome((v) => !v)}
          onPageChange={setPage}
          style={StyleSheet.absoluteFill}
        />
      )}

      {selection && !noteEdit && <SelectionBar anchor={selection.anchor} canCopy={selection.canCopy} allowAI={!!doc?.allowAI} onAction={onSelectionAction} />}

      {(placing || tool === 'note') && (
        <View style={[styles.hint, { top: topH + 10 }]}>
          <Text style={styles.hintText}>{placing ? 'Tap where the signature goes' : 'Tap the page to place a note'}</Text>
          <Pressable
            hitSlop={8}
            onPress={() => {
              setPlacing(null);
              setTool('none');
            }}
          >
            <Text style={styles.link}>Cancel</Text>
          </Pressable>
        </View>
      )}

      {!chrome && pill && count != null && (
        <View style={[styles.pill, { bottom: insets.bottom + 18 }]} pointerEvents="none">
          <Text style={styles.pillText}>
            {page + 1} / {count}
          </Text>
        </View>
      )}

      {auto && (
        <View style={[styles.autoBar, { bottom: above + 14 }]}>
          {autoInfo?.secondsLeft != null && (
            <View style={styles.autoTrack} pointerEvents="none">
              <View style={{ height: 4, backgroundColor: '#8ab4f8', width: `${Math.min(100, Math.max(0, 100 - (100 * autoInfo.secondsLeft) / Math.max(1, autoInfo.secondsPerPage)))}%` }} />
            </View>
          )}
          <Text style={styles.autoText} numberOfLines={2}>
            {autoInfo?.secondsLeft != null ? `Next page in ${clock(autoInfo.secondsLeft)}\n` : ''}
            {autoInfo
              ? autoInfo.wordsOnPage != null
                ? `${Math.round(autoInfo.wordsPerMinute)} words/min`
                : `${Math.round(autoInfo.secondsPerPage)} s per page`
              : 'Auto scroll'}
          </Text>
          <Pressable onPress={() => void ref.current?.nudgePace(1 / 1.15).catch(() => {})} style={styles.autoHit} accessibilityLabel="Slower">
            {icon('slower', 22, '#8ab4f8')}
          </Pressable>
          <Pressable onPress={() => void ref.current?.nudgePace(1.15).catch(() => {})} style={styles.autoHit} accessibilityLabel="Faster">
            {icon('faster', 22, '#8ab4f8')}
          </Pressable>
          <Pressable
            onPress={() => {
              setAuto(false);
              setChrome(true);
            }}
            style={styles.autoHit}
            accessibilityLabel="Stop"
          >
            {icon('stop', 24, '#8ab4f8')}
          </Pressable>
        </View>
      )}

      {/* Not over the note being written: it would cover Cancel and Done. */}
      {sheet == null && !assistant && noteEdit == null && toastView}

      {/* The top: back, title, and the three groups of tools. */}
      <Animated.View style={[styles.top, { paddingTop: insets.top, transform: [{ translateY: topY }] }]} pointerEvents={chrome ? 'auto' : 'none'}>
        {search ? (
          <View style={styles.titleRow}>
            <Pressable onPress={closeSearch} hitSlop={10} style={styles.iconButton} accessibilityLabel="Close the search">
              {icon('close', 24, c.fg)}
            </Pressable>
            <TextInput
              style={styles.searchInput}
              autoFocus={!search.query}
              value={search.query}
              onChangeText={(q) => setSearch({ query: q, hits: [], current: -1, searched: 0, done: false })}
              placeholder="Search the text"
              placeholderTextColor={c.dim}
              returnKeyType="search"
              onSubmitEditing={() => stepHit(1)}
            />
            <Pressable onPress={() => stepHit(-1)} disabled={!search.hits.length} hitSlop={6} style={styles.iconButton} accessibilityLabel="Previous">
              {icon('previous', 26, search.hits.length ? c.fg : c.line)}
            </Pressable>
            <Pressable onPress={() => stepHit(1)} disabled={!search.hits.length} hitSlop={6} style={styles.iconButton} accessibilityLabel="Next">
              {icon('next', 26, search.hits.length ? c.fg : c.line)}
            </Pressable>
          </View>
        ) : (
          <View style={styles.titleRow}>
            <Pressable onPress={onClose} hitSlop={12} style={styles.iconButton} accessibilityLabel="Back to the library">
              <View style={I18nManager.isRTL ? styles.flip : undefined}>{icon('back', 30, c.accent)}</View>
            </Pressable>
            <View style={styles.titleBox}>
              <Text style={styles.title} numberOfLines={1}>
                {title}
              </Text>
              <Text style={styles.subtitle} numberOfLines={1}>
                {error ?? (count == null ? 'Opening…' : `Page ${page + 1} of ${count}${section_ >= 0 ? ` · ${outline[section_].title}` : ''}${reflow ? ' · text view' : ''}`)}
              </Text>
            </View>
            <Pressable onPress={openSearch} hitSlop={6} style={styles.iconButton} accessibilityLabel="Search">
              {icon('search', 24, c.fg)}
            </Pressable>
            <Pressable onPress={() => setSheet({ kind: 'contents', tab: outline.length ? 'outline' : 'bookmarks' })} hitSlop={6} style={styles.iconButton} accessibilityLabel="Contents, bookmarks and notes">
              {icon('contents', 24, c.fg)}
            </Pressable>
            <Pressable onPress={() => setSheet({ kind: 'view' })} hitSlop={6} style={styles.iconButton} accessibilityLabel="View settings">
              {icon('view', 24, c.fg)}
            </Pressable>
            <Pressable onPress={() => setSheet({ kind: 'more' })} hitSlop={6} style={styles.iconButton} accessibilityLabel="More">
              {icon('more', 24, c.fg)}
            </Pressable>
          </View>
        )}
        {search ? (
          <View style={styles.tabsRow}>
            <Pressable style={styles.searchStatus} onPress={() => search.hits.length && setSheet({ kind: 'results' })} disabled={!search.hits.length}>
              <Text style={styles.dim}>
                {search.query.trim().length < 2
                  ? 'Accents optional: “thue” finds “thuế”'
                  : !search.done
                    ? `Searching… page ${search.searched} of ${count ?? '?'}${search.hits.length ? ` · ${search.hits.length} found` : ''}`
                    : search.hits.length
                      ? `${search.current + 1} of ${search.hits.length}${search.hits.length >= 2000 ? '+' : ''} · page ${search.hits[search.current]?.page + 1}`
                      : 'Not found'}
              </Text>
              {search.hits.length > 0 && <Text style={styles.link}>List</Text>}
            </Pressable>
          </View>
        ) : (
        <View style={styles.tabsRow}>
          <View style={styles.segment}>
            {(['read', 'annotate', 'sign'] as const)
              .filter((s) => s !== 'sign' || canSign || hasSignatures)
              .map((s) => (
                <Pressable key={s} onPress={() => chooseSection(s)} style={[styles.segmentItem, section === s && styles.segmentOn]}>
                  <Text style={[styles.segmentText, section === s && styles.segmentTextOn]}>{{ read: 'Read', annotate: 'Annotate', sign: 'Fill & Sign' }[s]}</Text>
                </Pressable>
              ))}
          </View>
        </View>
        )}
      </Animated.View>

      {/* The bottom: the tools of the chosen group. */}
      <Animated.View style={[styles.bottom, { paddingBottom: insets.bottom, transform: [{ translateY: bottomY }] }]} pointerEvents={chrome ? 'auto' : 'none'}>
        {tool === 'ink' && (
          <View>
            {/* The inks: a row that scrolls on a narrow screen. */}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.inkRow}>
              {INKS.map(({ color: col, name }) => (
                <Pressable
                  key={col}
                  onPress={() => setInk(col)}
                  style={[styles.swatchHit, ink === col && { borderColor: col }]}
                  accessibilityRole="button"
                  accessibilityLabel={`${name} ink`}
                  accessibilityState={{ selected: ink === col }}
                >
                  <View style={[styles.swatch, styles.swatchInk, { backgroundColor: col }]} />
                </Pressable>
              ))}
            </ScrollView>
            {/* The sizes, drawn in the chosen ink; then undo and done. */}
            <View style={styles.penRow}>
              <View style={styles.widthGroup}>
                {INK_WIDTHS.map((w, i) => (
                  <Pressable
                    key={w}
                    onPress={() => setInkWidth(w)}
                    style={[styles.widthChip, inkWidth === w && styles.widthChipOn]}
                    accessibilityRole="button"
                    accessibilityLabel={INK_WIDTH_NAMES[i]}
                    accessibilityState={{ selected: inkWidth === w }}
                  >
                    <View style={{ width: 22, height: [1.5, 2.5, 4, 6, 8.5][i], borderRadius: 4, backgroundColor: ink }} />
                  </Pressable>
                ))}
              </View>
              <Pressable hitSlop={8} accessibilityLabel="Undo stroke" disabled={!history?.canUndo} onPress={undo}>
                {icon('undo', 24, history?.canUndo ? c.fg : c.line)}
              </Pressable>
              <Pressable
                hitSlop={8}
                onPress={() => {
                  setTool('none');
                  setSigningByHand(false);
                }}
              >
                <Text style={styles.link}>Done</Text>
              </Pressable>
            </View>
          </View>
        )}
        {section === 'sign' && held && tool === 'none' && (
          <View style={styles.penRow}>
            <Text style={[styles.dim, { flex: 1 }]} numberOfLines={2}>
              Drag to move. Pull the corner, or pinch, to resize.
            </Text>
            <Pressable hitSlop={8} onPress={() => void ref.current?.endSignatureEdit()}>
              <Text style={styles.link}>Done</Text>
            </Pressable>
          </View>
        )}
        {section === 'sign' && !held && tool === 'none' && canSign && signed.length > 0 && (
          <View style={styles.penRow}>
            <Text style={[styles.dim, { flex: 1 }]} numberOfLines={2}>
              {signed.length === 1 ? '1 signature' : `${signed.length} signatures`} not in the PDF yet
            </Text>
            <Pressable hitSlop={8} onPress={writeAll}>
              <Text style={styles.link}>Write into PDF</Text>
            </Pressable>
          </View>
        )}
        {section === 'sign' && !held && draft && !draft.sent && (
          <View style={styles.penRow}>
            <Text style={[styles.dim, { flex: 1 }]} numberOfLines={2}>
              Signed copy: a draft until you send it. Undo deletes it.
            </Text>
            <Pressable
              hitSlop={8}
              onPress={async () => {
                await markSent(path!);
                say('Marked as sent: the signature can no longer be undone');
              }}
            >
              <Text style={styles.link}>I sent it</Text>
            </Pressable>
          </View>
        )}
        <View style={styles.bottomRow}>
          {bottomItems.map((b) =>
            b.pair ? (
              // Two small buttons in one place: Undo and Redo.
              <View key={b.label} style={[styles.barButton, styles.pairItem]}>
                <View style={styles.pairBox}>
                  {[b, b.pair].map((x) => (
                    <Pressable key={x.label} onPress={x.onPress} disabled={x.off} style={styles.pairButton} hitSlop={{ top: 8, bottom: 22 }} accessibilityRole="button" accessibilityLabel={x.label}>
                      <View style={x.off && styles.off}>{icon(x.icon, 20, c.fg)}</View>
                    </Pressable>
                  ))}
                </View>
                {!narrow && (
                  <Text style={styles.barLabel} numberOfLines={1}>
                    {b.label} · {b.pair.label}
                  </Text>
                )}
              </View>
            ) : (
            <Pressable key={b.label} onPress={b.onPress} disabled={b.off && b.label !== 'Ask AI'} style={styles.barButton} hitSlop={4} accessibilityRole="button" accessibilityLabel={b.label}>
              <View style={[styles.barGlyphBox, b.on && styles.barGlyphOn]}>
                <View style={b.off && styles.off}>{icon(b.icon, 22, b.on ? c.onAccent : c.fg, b.on)}</View>
              </View>
              {!narrow && (
                <Text style={[styles.barLabel, b.on && styles.barLabelOn, b.off && styles.off]} numberOfLines={1}>
                  {b.label}
                </Text>
              )}
            </Pressable>
            ),
          )}
        </View>
      </Animated.View>

      {drawing && (
        <SignaturePadModal
          c={c}
          insets={insets}
          onCancel={() => setDrawing(false)}
          onDone={(x, keep) => {
            void place(x);
            if (keep) void Signatures.save(x).catch(fail);
          }}
        />
      )}

      <BottomSheet
        visible={sheet != null}
        onClose={() => setSheet(null)}
        color={c.sheet}
        handleColor={c.line}
        insets={insets}
        tall={sheet?.kind === 'results' || sheet?.kind === 'contents'}
        scroll={sheet?.kind === 'view' || sheet?.kind === 'more' || sheet?.kind === 'annotation' || sheet?.kind === 'link'}
        overlay={sheet != null && toastView}
      >
          {sheet?.kind === 'results' && search && (
            <>
              <Text style={styles.sheetTitle}>
                “{search.query.trim()}” · {search.hits.length}
                {search.done ? '' : '…'}
              </Text>
              <SheetScroll style={styles.fill}>
                {search.hits.slice(0, 500).map((h, i) => (
                  <Pressable key={i} style={[styles.item, i === search.current && styles.outlineOn]} onPress={() => chooseHit(i)}>
                    <Text style={[styles.itemText, styles.fg]} numberOfLines={2}>
                      <Text style={styles.dim}>{h.snippet.before} </Text>
                      <Text style={styles.match}>{h.snippet.match}</Text>
                      <Text style={styles.dim}> {h.snippet.after}</Text>
                    </Text>
                    <Text style={styles.dim}>p. {h.page + 1}</Text>
                  </Pressable>
                ))}
              </SheetScroll>
            </>
          )}
          {sheet?.kind === 'mySignatures' && (
            <MySignatures
              c={c}
              list={mySignatures}
              onPick={(x) => void place(x)}
              onNew={() => {
                setSheet(null);
                setDrawing(true);
              }}
              onRemove={(x) =>
                void act('Delete', async () => {
                  await Signatures.remove(x.id!);
                  setMySignatures(await Signatures.list());
                  return {
                    text: 'Saved signature deleted',
                    undo: async () => {
                      await Signatures.save(x);
                      setMySignatures(await Signatures.list());
                    },
                  };
                })
              }
              onWrite={() => {
                setSheet(null);
                leaveReflow();
                setInk(INK[0]);
                setInkWidth(SIGN_WIDTH);
                setSigningByHand(true);
                setTool('ink');
                say('One finger writes, two fingers scroll and zoom');
              }}
            />
          )}
          {sheet?.kind === 'signed' && (
            <SignedList
              c={c}
              list={list}
              origin={origin}
              page={page}
              signatures={doc?.signatures ?? 0}
              onGo={(a) => {
                setSheet(null);
                leaveReflow();
                void ref.current?.showAnnotation(a.id);
              }}
              onPage={(p) => {
                setSheet(null);
                jumpTo(p);
              }}
              onDelete={(a) => void clearSignatures([a])}
              onClear={(which) => void clearSignatures(which)}
              onWrite={(which) => void writeSignatures(which)}
              onRevert={(o) => void revert(o)}
              onCheck={openSignatures}
            />
          )}
          {sheet?.kind === 'view' && (
            <>
              <Text style={styles.sheetTitle}>View</Text>
              <Text style={styles.label}>Page color</Text>
              <View style={styles.looks}>
                {(['day', 'sepia', 'night', 'auto'] as const).map((t) => (
                  <Pressable key={t} onPress={() => setPref({ theme: t })} style={styles.lookItem}>
                    <View style={[styles.lookSwatch, t === 'auto' ? styles.lookAuto : { backgroundColor: t === 'night' ? '#202022' : t === 'sepia' ? '#f4ecd8' : '#ffffff' }, prefs.theme === t && styles.lookOn]}>
                      {icon(t, 24, t === 'night' ? '#e8eaed' : t === 'sepia' ? '#433422' : t === 'auto' ? c.fg : '#202124')}
                    </View>
                    <Text style={[styles.lookName, prefs.theme === t && styles.barLabelOn]}>{LOOK_NAMES[t]}</Text>
                  </Pressable>
                ))}
              </View>
              {prefs.theme === 'auto' && <Text style={styles.dim}>Follows the phone’s dark theme (or night from 7 pm to 6 am).</Text>}

              <Text style={styles.label}>Layout</Text>
              <View style={styles.segmentWide}>
                {(
                  [
                    ['scroll', 'Continuous', 'vertical', false],
                    ['vpages', 'Vertical pages', 'vertical', true],
                    ['hpages', 'Horizontal pages', 'horizontal', true],
                  ] as const
                ).map(([key, name, m, snap]) => {
                  const on = !reflow && mode === m && (m === 'horizontal' || prefs.snap === snap);
                  return (
                    <Pressable key={key} onPress={() => {
                        leaveReflow();
                        setMode(m, m === 'vertical' ? snap : prefs.snap);
                      }} style={[styles.segmentItem, styles.segmentWideItem, styles.layoutItem, on && styles.segmentOn]}>
                      {icon(key === 'scroll' ? 'layoutScroll' : key === 'vpages' ? 'layoutVertical' : 'layoutHorizontal', 22, on ? c.onAccent : c.fg)}
                      <Text style={[styles.segmentText, styles.layoutText, on && styles.segmentTextOn]}>{name}</Text>
                    </Pressable>
                  );
                })}
              </View>

              <SettingRow styles={styles} c={c} label="Text view" detail="The text laid out again for the screen, at your size" value={reflow} onChange={(v) => (v ? setReflow(true) : leaveReflow())} />
              {reflow && (
                <View style={styles.sizeRow}>
                  <Pressable onPress={() => setPref({ fontSize: Math.max(12, prefs.fontSize - 1) })} style={styles.sizeButton} hitSlop={6}>
                    <Text style={[styles.fg, { fontSize: 14 }]}>A</Text>
                  </Pressable>
                  <Text style={styles.sizeValue}>{prefs.fontSize} pt</Text>
                  <Pressable onPress={() => setPref({ fontSize: Math.min(32, prefs.fontSize + 1) })} style={styles.sizeButton} hitSlop={6}>
                    <Text style={[styles.fg, { fontSize: 22 }]}>A</Text>
                  </Pressable>
                  <Pressable onPress={() => setPref({ serif: !prefs.serif })} style={[styles.sizeButton, { width: 90 }]}>
                    <Text style={[styles.fg, { fontFamily: prefs.serif ? SERIF : undefined }]}>{prefs.serif ? 'Serif' : 'Sans'}</Text>
                  </Pressable>
                </View>
              )}
              <SettingRow styles={styles} c={c} label="Keep the screen on" value={prefs.keepAwake} onChange={(v) => setPref({ keepAwake: v })} />
              <SettingRow styles={styles} c={c} label="Mini map" detail="The whole book on a rail at the side: chapters, notes, what you read; drag it to go anywhere" value={prefs.minimap} onChange={(v) => setPref({ minimap: v })} />
              <Text style={styles.label}>Page direction (this document)</Text>
              <View style={styles.segmentWide}>
                {(
                  [
                    ['ltr', 'Left to right'],
                    ['rtl', 'Right to left'],
                  ] as const
                ).map(([d, name]) => (
                  <Pressable key={d} onPress={() => setDirection(d)} style={[styles.segmentItem, styles.segmentWideItem, direction === d && styles.segmentOn]}>
                    <Text style={[styles.segmentText, direction === d && styles.segmentTextOn]}>{name}</Text>
                  </Pressable>
                ))}
              </View>
              <Text style={styles.label}>Notes on the page</Text>
              <View style={styles.segmentWide}>
                {(
                  [
                    ['icon', 'Icons'],
                    ['text', 'Text'],
                  ] as const
                ).map(([d, name]) => (
                  <Pressable key={d} onPress={() => setPref({ noteDisplay: d })} style={[styles.segmentItem, styles.segmentWideItem, prefs.noteDisplay === d && styles.segmentOn]}>
                    <Text style={[styles.segmentText, prefs.noteDisplay === d && styles.segmentTextOn]}>{name}</Text>
                  </Pressable>
                ))}
              </View>
              <Text style={styles.label}>Rotation</Text>
              <View style={styles.segmentWide}>
                {(
                  [
                    ['auto', 'Auto'],
                    ['portrait', 'Portrait'],
                    ['landscape', 'Landscape'],
                  ] as const
                ).map(([r, name]) => (
                  <Pressable key={r} onPress={() => setPref({ rotation: r })} style={[styles.segmentItem, styles.segmentWideItem, prefs.rotation === r && styles.segmentOn]}>
                    <Text style={[styles.segmentText, prefs.rotation === r && styles.segmentTextOn]}>{name}</Text>
                  </Pressable>
                ))}
              </View>
              <SettingRow styles={styles} c={c} label="Full screen when sideways" detail="Turning the phone hides the bars; a tap brings them back" value={prefs.landscapeFull} onChange={(v) => setPref({ landscapeFull: v })} />
              <SettingRow styles={styles} c={c} label="Links, numbers and codes" detail="Underline them and read QR codes on the pages" value={prefs.detect} onChange={(v) => setPref({ detect: v })} />
              <MenuItem
                styles={styles}
                icon="fullscreen"
                label="Full screen"
                detail="Hide the bars and read on the whole screen"
                onPress={() => {
                  setSheet(null);
                  setChrome(false);
                }}
              />
              <Text style={styles.label}>Gestures</Text>
              <View style={styles.gestures}>
                <View style={styles.gesture}>
                  <Text style={styles.gestureKey}>Double tap</Text>
                  <Text style={styles.gestureText}>Zoom in; double tap again to zoom back out</Text>
                </View>
                <View style={[styles.gesture, styles.gestureLast]}>
                  <Text style={styles.gestureKey}>Tap</Text>
                  <Text style={styles.gestureText}>Full screen; tap again to bring the bars back</Text>
                </View>
              </View>
            </>
          )}
          {sheet?.kind === 'contents' && (
            <>
              <Text style={styles.sheetTitle}>Contents</Text>
              <View style={styles.goRow}>
                <TextInput
                  style={styles.goInput}
                  value={goTo}
                  onChangeText={setGoTo}
                  keyboardType="number-pad"
                  placeholder={`Go to page (1–${count ?? 1})`}
                  placeholderTextColor={c.dim}
                  returnKeyType="go"
                  onSubmitEditing={goToPage}
                />
                {/* The number pad on iPhone has no return key. */}
                <Pressable onPress={goToPage} disabled={!goTo.trim()} style={[styles.goButton, !goTo.trim() && styles.off]} accessibilityRole="button" accessibilityLabel="Go to the page">
                  <Text style={styles.goButtonText}>Go</Text>
                </Pressable>
              </View>
              <View style={styles.segmentWide}>
                {(['outline', 'bookmarks', 'notes'] as const).map((t) => (
                  <Pressable key={t} onPress={() => setSheet({ kind: 'contents', tab: t })} style={[styles.segmentItem, styles.segmentWideItem, sheet.tab === t && styles.segmentOn]}>
                    <Text style={[styles.segmentText, sheet.tab === t && styles.segmentTextOn]}>
                      {t === 'outline' ? 'Contents' : t === 'bookmarks' ? `Bookmarks (${list.filter((a) => a.kind === 'bookmark').length})` : `Notes (${list.filter((a) => a.kind !== 'bookmark').length})`}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <SheetScroll style={styles.fill}>
                {sheet.tab === 'outline' &&
                  (outline.length === 0 ? (
                    <Text style={[styles.dim, { paddingVertical: 16 }]}>This document has no table of contents. Bookmarks and notes are in the other tabs.</Text>
                  ) : (
                    outline.map((o, i) => (
                      <Pressable
                        key={i}
                        disabled={o.page == null}
                        style={[styles.outlineItem, { paddingStart: 4 + Math.min(o.level, 5) * 16 }, i === section_ && styles.outlineOn]}
                        onPress={() => {
                          setSheet(null);
                          if (o.page != null) jumpTo(o.page);
                        }}
                      >
                        <Text style={[o.level === 0 ? styles.itemTitle : styles.fg, styles.itemText, o.page == null && styles.off]} numberOfLines={2}>
                          {o.title || '(untitled)'}
                        </Text>
                        {o.page != null && <Text style={styles.dim}>{o.page + 1}</Text>}
                      </Pressable>
                    ))
                  ))}
                {sheet.tab === 'bookmarks' && (
                  <View style={styles.bookmarkHead}>
                    <Pressable onPress={toggleBookmark} style={[styles.chip, marked && styles.chipOn]}>
                      <View style={styles.chipRow}>
                        {icon('bookmark', 18, marked ? c.onAccent : c.fg, marked)}
                        <Text style={[styles.chipText, marked && { color: c.onAccent }]}>{marked ? `Page ${page + 1} is bookmarked` : `Bookmark page ${page + 1}`}</Text>
                      </View>
                    </Pressable>
                    <Text style={styles.dim}>Or triple-tap a page, or tap the ribbon in its top corner.</Text>
                  </View>
                )}
                {sheet.tab === 'bookmarks' &&
                  bookmarks.map((a) => {
                    const chapter = outline.reduce<string | null>((t, o) => (o.page != null && o.page <= a.page ? o.title : t), null);
                    return (
                      <Pressable
                        key={a.id}
                        style={[styles.item, a.page === page && styles.outlineOn]}
                        onPress={() => {
                          setSheet(null);
                          jumpTo(a.page);
                        }}
                      >
                        {icon('bookmarked', 22, '#E53935')}
                        <View style={styles.itemText}>
                          <Text style={styles.itemTitle}>Page {a.page + 1}</Text>
                          {!!(a.note || chapter) && (
                            <Text style={styles.dim} numberOfLines={1}>
                              {a.note || chapter}
                            </Text>
                          )}
                        </View>
                        {!!a.createdAt && <Text style={styles.dim}>{new Date(a.createdAt).toLocaleDateString()}</Text>}
                        <Pressable
                          hitSlop={10}
                          accessibilityLabel={`Remove the bookmark of page ${a.page + 1}`}
                          onPress={async () => {
                            await act('Remove', async () => {
                              await Annotations.remove(a.id);
                              void refreshList();
                              return { text: `Bookmark of page ${a.page + 1} removed`, undo: () => Annotations.restore(a.id) };
                            });
                          }}
                        >
                          {icon('close', 20, c.dim)}
                        </Pressable>
                      </Pressable>
                    );
                  })}
                {sheet.tab === 'bookmarks' && bookmarks.length === 0 && <Text style={[styles.dim, { paddingVertical: 12 }]}>No bookmarks yet.</Text>}
                {sheet.tab === 'notes' && deleted.length > 0 && (
                  <Pressable onPress={() => setShowDeleted(!showDeleted)} style={styles.item}>
                    <Text style={styles.link}>{showDeleted ? 'Hide deleted' : `Recently deleted (${deleted.length})`}</Text>
                  </Pressable>
                )}
                {sheet.tab === 'notes' &&
                  showDeleted &&
                  deleted.map((a) => (
                    <View key={a.id} style={styles.item}>
                      <View style={[styles.dot, { backgroundColor: a.color, opacity: 0.5 }]} />
                      <View style={styles.itemText}>
                        <Text style={styles.fg} numberOfLines={2}>
                          {a.kind === 'bookmark' ? 'Bookmark' : a.kind === 'ink' ? 'Handwriting' : a.note || a.text}
                        </Text>
                        <Text style={styles.dim}>
                          p. {a.page + 1} · deleted {new Date(a.updatedAt).toLocaleString()}
                        </Text>
                      </View>
                      <Pressable
                        hitSlop={10}
                        onPress={async () => {
                          await act('Restore', async () => {
                            if (!(await Annotations.restore(a.id))) throw new Error('it is no longer there');
                            void refreshList();
                            return { text: `Restored on page ${a.page + 1}` };
                          });
                        }}
                      >
                        <Text style={styles.link}>Restore</Text>
                      </Pressable>
                    </View>
                  ))}
                {sheet.tab === 'notes' && (() => {
                  const items = list.filter((a) => a.kind !== 'bookmark').sort((a, b) => a.page - b.page);
                  if (!items.length)
                    return <Text style={[styles.dim, { paddingVertical: 16 }]}>No notes yet: long press text to highlight it, or use Annotate.</Text>;
                  return items.map((a) => (
                    <Pressable
                      key={a.id}
                      style={styles.item}
                      onPress={() => {
                        setSheet(null);
                        jumpTo(a.page);
                      }}
                    >
                      <View style={[styles.dot, { backgroundColor: a.kind === 'bookmark' ? '#E53935' : a.color }]} />
                      <View style={styles.itemText}>
                        <Text style={styles.itemTitle} numberOfLines={2}>
                          {a.kind === 'bookmark' ? `Page ${a.page + 1}` : a.kind === 'ink' ? 'Handwriting' : a.text || a.note}
                        </Text>
                        {!!a.note && a.kind === 'highlight' && (
                          <Text style={styles.dim} numberOfLines={2}>
                            {a.note}
                          </Text>
                        )}
                      </View>
                      <Text style={styles.dim}>p. {a.page + 1}</Text>
                    </Pressable>
                  ));
                })()}
              </SheetScroll>
            </>
          )}
          {sheet?.kind === 'more' && (
            <>
              <Text style={styles.sheetTitle}>{title}</Text>
              {info.map((line) => (
                <Text key={line} style={styles.dim}>
                  {line}
                </Text>
              ))}
              <MenuItem
                styles={styles}
                icon="sync"
                label="Back up notes and bookmarks"
                detail="To your account on the server"
                onPress={async () => {
                  setSheet(null);
                  try {
                    await signIn?.();
                    const r = await Annotations.sync();
                    say(`Backed up ${r.sent}, received ${r.received}${r.refused.length ? `, ${r.refused.length} not backed up${r.refused.some((x) => x.reason === 'too_large') ? ' (too large)' : ''}` : ''}`);
                  } catch (e) {
                    fail(e);
                  }
                }}
              />
              <MenuItem
                styles={styles}
                icon="search"
                label="Search the text"
                detail="Accents optional"
                onPress={() => {
                  setSheet(null);
                  openSearch();
                }}
              />
              {(hasSignatures || canSign) && <MenuItem styles={styles} icon="verify" label="Digital signatures" detail={hasSignatures ? `${doc!.signatures} in this document` : 'None yet'} onPress={openSignatures} />}
              <MenuItem styles={styles} icon="close" label="Close the document" color={c.danger} onPress={onClose} />
            </>
          )}
          {sheet?.kind === 'annotation' && (
            <>
              <Text style={styles.sheetTitle}>
                {{ highlight: 'Highlight', note: 'Note', ink: 'Handwriting', bookmark: 'Bookmark' }[sheet.annotation.kind]} · page {sheet.annotation.page + 1}
              </Text>
              {!!sheet.annotation.text && (
                <View style={[styles.quoteBox, { borderColor: sheet.annotation.color }]}>
                  <Text style={styles.quote} numberOfLines={4}>
                    {sheet.annotation.text}
                  </Text>
                </View>
              )}
              {!!sheet.annotation.note && (
                <Pressable
                  onPress={() => {
                    const a = sheet.annotation;
                    setSheet(null);
                    setNoteEdit({ page: a.page, x: 0, y: 0, annotation: a, text: a.note ?? '', color: a.color });
                  }}
                >
                  <Text style={styles.fg} numberOfLines={3}>
                    {sheet.annotation.note}
                  </Text>
                </Pressable>
              )}
              {sheet.annotation.kind === 'highlight' && (
                <View style={styles.row}>
                  {COLORS.map((col) => (
                    <Pressable
                      key={col}
                      hitSlop={6}
                      onPress={async () => {
                        const a = { ...sheet.annotation, color: col };
                        setSheet({ kind: 'annotation', annotation: a });
                        await act('Color', async () => {
                          await Annotations.put(a);
                          return { text: 'Color changed', undo: true };
                        });
                      }}
                      style={[styles.swatch, styles.swatchBig, { backgroundColor: col }, sheet.annotation.color.toUpperCase() === col && styles.swatchOn]}
                    />
                  ))}
                </View>
              )}
              <View style={styles.actionsRow}>
                {sheet.annotation.kind === 'highlight' && (
                  <ActionButton
                    styles={styles}
                    icon="note"
                    label={sheet.annotation.note ? 'Edit note' : 'Add note'}
                    color={c.fg}
                    onPress={() => {
                      const a = sheet.annotation;
                      setSheet(null);
                      setNoteEdit({ page: a.page, x: 0, y: 0, annotation: a, text: a.note ?? '', color: a.color });
                    }}
                  />
                )}
                {!!sheet.annotation.text && (
                  <ActionButton
                    styles={styles}
                    icon="copy"
                    label="Copy"
                    color={c.fg}
                    onPress={() => {
                      void act('Copy', async () => {
                        copyText(sheet.annotation.text ?? '');
                        return { text: 'Copied' };
                      });
                    }}
                  />
                )}
                <ActionButton
                  styles={styles}
                  icon="delete"
                  label="Delete"
                  color={c.danger}
                  onPress={async () => {
                    await Annotations.remove(sheet.annotation.id);
                    setSheet(null);
                    say(`${{ highlight: 'Highlight', note: 'Note', ink: 'Handwriting', bookmark: 'Bookmark' }[sheet.annotation.kind]} deleted`, true);
                  }}
                />
              </View>
            </>
          )}
          {sheet?.kind === 'signatures' && (
            <>
              <Text style={styles.sheetTitle}>Digital signatures</Text>
              <SheetScroll style={styles.listBox}>
                {sheet.list == null && <Text style={styles.dim}>Checking…</Text>}
                {sheet.list?.length === 0 && <Text style={styles.dim}>This document is not signed.</Text>}
                {sheet.list?.map((s) => (
                  <View key={s.index} style={styles.sig}>
                    <Text style={[styles.sigState, { color: s.integrity === 'valid' ? (look === 'night' ? '#81c995' : '#2E7D32') : c.danger }]}>
                      {s.integrity === 'valid' ? '✔ Valid signature' : `✖ ${s.integrity}`}
                      {s.integrity === 'valid' && !s.trusted ? ' · issuer not among the trusted roots' : ''}
                    </Text>
                    <Text style={styles.itemTitle}>{s.signer?.name ?? '?'}</Text>
                    {!!s.signer?.organization && s.signer.organization !== s.signer.name && <Text style={styles.dim}>{s.signer.organization}</Text>}
                    {!!s.signer?.id && <Text style={styles.dim}>{s.signer.id}</Text>}
                    <Text style={styles.dim}>
                      {s.signingTime ? new Date(s.signingTime).toLocaleString() : ''} · by {s.issuer ?? '?'}
                    </Text>
                    {!!s.reason && <Text style={styles.dim}>Reason: {s.reason}</Text>}
                    <Text style={styles.dim}>
                      {s.coversWholeDocument ? 'Covers the whole document' : 'Signed an earlier revision: more was added after it'}
                      {s.certificateValidAtSigning === false ? ' · certificate not valid at signing time' : ''}
                    </Text>
                    {!!s.problem && <Text style={styles.danger}>{s.problem}</Text>}
                  </View>
                ))}
              </SheetScroll>
              {draft && <Text style={styles.dim}>{draft.sent ? 'This signed copy was sent: its signature can no longer be undone here.' : 'This signed copy is a draft until it is sent: Undo deletes it and goes back to the file before signing.'}</Text>}
            </>
          )}
          {sheet?.kind === 'link' && <LinkSheet styles={styles} sheet={sheet} onConfirm={() => setSheet({ ...sheet, confirm: true })} onDone={() => setSheet(null)} say={say} />}
      </BottomSheet>

      <BottomSheet visible={assistant} onClose={() => setAssistant(false)} color={c.sheet} handleColor={c.line} insets={insets} tall fit inline={Platform.OS === 'android'} overlay={assistant && sheet == null && toastView}>
        <Assistant
          c={c}
          turns={chat.turns}
          busy={chat.busy}
          error={chat.error}
          cost={chat.cost}
          scope={scope}
          scopes={[
            { id: 'page', label: `Page ${page + 1}` },
            { id: 'next5', label: 'Next 5 pages' },
            ...(chapterPages.length > 1 ? [{ id: 'chapter' as const, label: `Chapter (${chapterPages.length} pages)` }] : []),
          ]}
          pages={scopePages(scope)}
          selection={lastSelection.current}
          canCopy={doc?.canCopy ?? true}
          onScope={setScope}
          onAsk={(q) => void runAI({ pages: scopePages(scope), task: 'ask', question: q, label: q })}
          onSummary={() => void runAI({ pages: scopePages(scope), task: 'summary', label: 'Summarize' })}
          onExplain={() => void runAI({ pages: [page], task: 'explain', label: `Explain “${lastSelection.current.slice(0, 60)}”` })}
          onRetry={() => lastAsk.current?.()}
          onGoTo={(p) => p >= 0 && p < (count ?? 0) && jumpTo(p)}
          onSaveNote={async (t) => {
            await act('Save as note', async () => {
              const n = await addNote(t.pages[0], plainText(t.text));
              void refreshList();
              return { text: `Saved as a note on page ${t.pages[0] + 1}`, undo: () => Annotations.remove(n.id) };
            });
          }}
          onBookmark={async (p) => {
            await act('Bookmark', async () => {
              const b = await addBookmark(p);
              void refreshList();
              return b ? { text: `Page ${p + 1} bookmarked`, undo: () => Annotations.remove(b.id) } : { text: `Page ${p + 1} is already bookmarked` };
            });
          }}
          onCopy={(t) => {
            void act('Copy', async () => {
              copyText(plainText(t));
              return { text: 'Answer copied' };
            });
          }}
          onUndo={async (d) => {
            try {
              if (d.id) await Annotations.remove(d.id);
            } catch (e) {
              return say(`Undo failed: ${readable(e)}`, false, 'error');
            }
            void refreshList();
            say(d.kind === 'note' ? 'Note removed' : 'Bookmark removed', false, 'done');
            setChat((cur) => ({ ...cur, turns: cur.turns.map((t) => ({ ...t, done: t.done?.map((x) => (x.key === d.key ? { ...x, undone: true } : x)) })) }));
          }}
          onClear={() => {
            chatId.current++;
            lastAsk.current = null;
            setChat((cur) => ({ turns: [], busy: false, cost: cur.cost }));
          }}
          onClose={() => setAssistant(false)}
        />
      </BottomSheet>

      {working && (
        <View style={styles.working}>
          <View style={styles.workingCard}>
            <Text style={styles.itemTitle}>{working.text}</Text>
            <View style={styles.workingTrack}>
              <View style={[styles.workingBar, { width: `${Math.round(working.done * 100)}%` }]} />
            </View>
            <Text style={styles.dim}>{working.done < 1 ? `${Math.round(working.done * 100)}%` : 'Checking the copy…'}</Text>
          </View>
        </View>
      )}

      {noteEdit && (
        <NoteEditor
          draft={noteEdit}
          styles={styles}
          c={c}
          top={insets.top}
          onChange={setNoteEdit}
          onDone={saveNote}
          onCancel={() => {
            setNoteEdit(null);
            setTool('none');
          }}
          onDelete={noteEdit.annotation && (noteEdit.annotation.kind === 'note' || noteEdit.annotation.note) ? deleteNote : undefined}
        />
      )}
    </View>
  );
}

/**
 * Writing a note: a card at the top of the screen, so the keyboard never
 * covers it, with Done and Cancel in its header. A tap outside is Done (what
 * was written is never lost); Cancel leaves the note as it was.
 */
function NoteEditor({
  draft,
  styles,
  c,
  top,
  onChange,
  onDone,
  onCancel,
  onDelete,
}: {
  draft: NoteDraft;
  styles: Styles;
  c: Palette;
  top: number;
  onChange: (d: NoteDraft) => void;
  onDone: () => void;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  const { icon } = useReaderIcons();
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  // The keyboard opens once the window is shown (autoFocus alone may not open it on Android).
  useEffect(() => {
    const t = setTimeout(() => input.current?.focus(), 120);
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      onDone();
      return true;
    });
    return () => {
      clearTimeout(t);
      back.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const a = draft.annotation;
  const onHighlight = a?.kind === 'highlight';
  const colors = onHighlight ? COLORS : NOTE_COLORS;
  const edited = a?.updatedAt ? new Date(a.updatedAt) : null;
  return (
    <View style={styles.noteLayer}>
      <Pressable style={styles.noteBackdrop} onPress={onDone} />
      <View style={[styles.noteCard, { top: top + 10 }]}>
        <View style={styles.noteHeader}>
          <Pressable onPress={onCancel} hitSlop={10}>
            <Text style={styles.noteCancel}>Cancel</Text>
          </Pressable>
          <Text style={styles.noteTitle} numberOfLines={1}>
            {onHighlight ? 'Note on the highlight' : a ? 'Note' : 'New note'} · p. {draft.page + 1}
          </Text>
          <Pressable onPress={onDone} hitSlop={10} style={styles.noteDone}>
            <Text style={styles.primaryText}>Done</Text>
          </Pressable>
        </View>
        {!!a?.text && (
          <View style={[styles.quoteBox, { borderColor: a.color }]}>
            <Text style={styles.quote} numberOfLines={2}>
              {a.text}
            </Text>
          </View>
        )}
        <TextInput
          ref={input}
          style={[styles.noteInput, { backgroundColor: draft.color + '33', borderColor: draft.color }]}
          multiline
          autoFocus
          value={draft.text}
          onChangeText={(text) => onChange({ ...draft, text })}
          placeholder={onHighlight ? 'What about this passage?' : 'Write a note on the page…'}
          placeholderTextColor={c.dim}
          scrollEnabled
        />
        <View style={styles.noteFooter}>
          {/* The colors give way on a small phone; the delete button always shows. */}
          <View style={styles.noteColors}>
            {colors.map((col) => (
              <Pressable
                key={col}
                hitSlop={4}
                onPress={() => onChange({ ...draft, color: col })}
                style={[styles.swatch, { backgroundColor: col }, draft.color.toUpperCase() === col.toUpperCase() && styles.swatchOn]}
                accessibilityLabel={`Color ${col}`}
              />
            ))}
          </View>
          {onDelete && (
            <Pressable onPress={onDelete} hitSlop={6} style={styles.noteDelete} accessibilityRole="button" accessibilityLabel={onHighlight ? 'Remove the note' : 'Delete the note'}>
              {icon('delete', 22, c.danger)}
            </Pressable>
          )}
        </View>
        {edited && <Text style={styles.noteMeta}>Edited {edited.toLocaleDateString()}</Text>}
      </View>
    </View>
  );
}

function ActionButton({ styles, icon: name, label, color, onPress }: { styles: Styles; icon: ReaderIconName; label: string; color: string; onPress: () => void }) {
  const { icon } = useReaderIcons();
  return (
    <Pressable onPress={onPress} style={styles.actionButton} hitSlop={4}>
      {icon(name, 22, color)}
      <Text style={[styles.actionLabel, { color }]}>{label}</Text>
    </Pressable>
  );
}

/** An error as a sentence, without the names of the functions it went through. */
const readable = (e: unknown) =>
  String(e)
    .replace(/^Error: /, '')
    .replace(/^Call to function '[^']*' has been rejected.s*/, '')
    .replace(/^→ Caused by:s*/, '')
    .replace(/^(?:[a-z]w*.)+[A-Z]w*(?:Exception|Error):s*/, '');

type Styles = ReturnType<typeof makeStyles>;

function SettingRow({ styles, c, label, detail, value, onChange }: { styles: Styles; c: Palette; label: string; detail?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <Pressable style={styles.setting} onPress={() => onChange(!value)}>
      <View style={styles.itemText}>
        <Text style={styles.itemTitle}>{label}</Text>
        {!!detail && <Text style={styles.dim}>{detail}</Text>}
      </View>
      <Switch value={value} onValueChange={onChange} trackColor={{ true: c.accent, false: c.line }} thumbColor={value ? c.bar : '#f4f4f4'} />
    </Pressable>
  );
}

function MenuItem({ styles, icon: name, label, detail, color, onPress }: { styles: Styles; icon: ReaderIconName; label: string; detail?: string; color?: string; onPress: () => void }) {
  const { icon } = useReaderIcons();
  return (
    <Pressable style={styles.item} onPress={onPress} accessibilityRole="button">
      <View style={styles.menuGlyph}>{icon(name, 24, color ?? (StyleSheet.flatten(styles.link)?.color as string) ?? '#1a73e8')}</View>
      <View style={styles.itemText}>
        <Text style={[styles.itemTitle, color != null && { color }]}>{label}</Text>
        {!!detail && <Text style={styles.dim}>{detail}</Text>}
      </View>
    </Pressable>
  );
}

function Chip({ styles, label, disabled, onPress }: { styles: Styles; label: string; disabled?: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} style={[styles.chip, disabled && { opacity: 0.4 }]}>
      <Text style={styles.chipText}>{label}</Text>
    </Pressable>
  );
}

const KIND_NAMES: Record<string, string> = { highlight: 'highlight', note: 'note', ink: 'handwriting', bookmark: 'bookmark', mixed: 'changes', file: 'file' };

function describeStep(s: UndoStep): string {
  switch (s.action) {
    case 'add':
      return `${KIND_NAMES[s.kind]} added`;
    case 'delete':
      return `${KIND_NAMES[s.kind]} deleted`;
    case 'edit':
      return `${KIND_NAMES[s.kind]} changed`;
    case 'stroke':
      return 'stroke';
    case 'group':
      return `${s.count} ${KIND_NAMES[s.kind]}`;
    default:
      return s.action === 'sign' ? 'signature' : 'handwriting in the PDF';
  }
}

/** 75 → 1:15 */
const clock = (s: number) => `${Math.floor(Math.ceil(s) / 60)}:${String(Math.ceil(s) % 60).padStart(2, '0')}`;

/** The URL a target would open, if it is a web link. */
function linkUrl(t: PageTarget): string | null {
  if (t.kind === 'uri') return t.value;
  if (t.source === 'code' && t.contentType === 'url') return t.value;
  return null;
}

const KIND_LABEL: Record<string, string> = {
  uri: 'Link',
  email: 'Email',
  address: 'Address',
  phone: 'Phone number',
  date: 'Date',
  launch: 'Opens a file or program',
  remote: 'Link to another document',
  code: 'Code',
};

function LinkSheet({
  styles,
  sheet,
  onConfirm,
  onDone,
  say,
}: {
  sheet: { target: PageTarget; check: LinkCheck | null; confirm: boolean };
  onConfirm: () => void;
  onDone: () => void;
  say: (m: string, undo?: false, kind?: Toast['kind']) => void;
  styles: Styles;
}) {
  const t = sheet.target;
  const url = linkUrl(t);
  const safety = t.safety ?? (url ? analyzeLink(url) : undefined);
  const malicious = sheet.check?.verdict === 'malicious';
  const danger = malicious || safety?.level === 'danger' || t.kind === 'launch' || t.kind === 'remote';
  const caution = !danger && safety?.level === 'caution';
  const openable = ['uri', 'email', 'phone', 'address', 'date'].includes(t.kind) || (t.source === 'code' && (t.contentType === 'url' || t.contentType === 'email' || t.contentType === 'phone'));
  const kindForOpen = t.source === 'code' ? (t.contentType === 'url' ? 'uri' : t.contentType === 'email' ? 'email' : 'phone') : t.kind;
  const valueForOpen = t.source === 'code' && t.contentType === 'phone' ? t.value.replace(/^(tel:|SMSTO:)/i, '').split(':')[0] : t.source === 'code' && t.contentType === 'email' ? t.value.replace(/^(mailto:|MATMSG:TO:)/i, '').split(/[;?]/)[0] : t.value;
  const action = kindForOpen === 'phone' ? 'Call' : kindForOpen === 'email' ? 'Write an email' : kindForOpen === 'date' ? 'Add to calendar' : kindForOpen === 'address' ? 'Show on the map' : 'Open';
  const open = async (force: boolean) => {
    try {
      await openTarget({ kind: kindForOpen, value: valueForOpen }, force);
      onDone();
    } catch (e) {
      say(readable(e), false, 'error');
    }
  };
  return (
    <>
      <Text style={styles.sheetTitle}>
        {t.source === 'code' ? `${t.format === 'QR_CODE' ? 'QR code' : 'Barcode'}${t.contentType === 'payment' ? ' · payment' : ''}` : KIND_LABEL[t.kind] ?? t.kind}
      </Text>
      {safety?.host ? <Text style={styles.linkHost}>{safety.host}</Text> : null}
      <Text selectable style={styles.linkValue} numberOfLines={4}>
        {t.kind === 'date' ? new Date(t.value + 'T00:00:00').toLocaleDateString() : t.value}
      </Text>
      {t.payment && (
        <View style={styles.sig}>
          {Object.entries(t.payment).map(([k, v]) => (
            <Text key={k} style={styles.dim}>
              {k}: {v}
            </Text>
          ))}
          <Text style={styles.danger}>Check the recipient before you pay: QR codes are easy to swap.</Text>
        </View>
      )}
      {(danger || caution) && (
        <View style={[styles.warning, danger ? styles.warningDanger : styles.warningCaution]}>
          <Text style={styles.warningTitle}>{danger ? '⚠ Dangerous link' : 'Be careful'}</Text>
          {malicious && <Text style={styles.warningText}>Reported as {(sheet.check?.threats ?? []).join(', ').toLowerCase().replace(/_/g, ' ')} ({sheet.check?.source})</Text>}
          {(safety?.reasons ?? []).map((r) => (
            <Text key={r} style={styles.warningText}>
              • {r}
            </Text>
          ))}
          {(t.kind === 'launch' || t.kind === 'remote') && <Text style={styles.warningText}>• This link opens a file or runs a program</Text>}
        </View>
      )}
      {url && <Text style={styles.dim}>{sheet.check == null ? 'Checking the address…' : sheet.check.verdict === 'safe' ? 'Not on any list of dangerous sites' : sheet.check.verdict === 'unknown' ? 'Could not check it online' : ''}</Text>}
      <View style={styles.row}>
        {openable && !danger && (
          <Pressable onPress={() => open(false)}>
            <Text style={styles.action}>{action}</Text>
          </Pressable>
        )}
        {openable && danger && !malicious && !sheet.confirm && t.kind !== 'launch' && t.kind !== 'remote' && (
          <Pressable onPress={onConfirm}>
            <Text style={[styles.action, styles.danger]}>Open anyway…</Text>
          </Pressable>
        )}
        {sheet.confirm && (
          <Pressable onPress={() => open(true)}>
            <Text style={[styles.action, styles.danger]}>Yes, I trust it: open</Text>
          </Pressable>
        )}
        <Pressable
          onPress={() => {
            try {
              copyText(t.value);
              say('Copied', false, 'done');
            } catch (e) {
              say(`Copy failed: ${readable(e)}`, false, 'error');
            }
          }}
        >
          <Text style={styles.action}>Copy</Text>
        </Pressable>
      </View>
    </>
  );
}

/**
 * What to do with selected text: a color highlights it, Note highlights it and
 * opens a note on it, Copy copies it (when the book allows), Ask has the
 * assistant explain it (when the book allows).
 */
function SelectionBar({ anchor, canCopy, allowAI, onAction }: { anchor: Anchor; canCopy: boolean; allowAI: boolean; onAction: (a: string) => void }) {
  const { icon } = useReaderIcons();
  const top = anchor.y > 90 ? anchor.y - 76 : anchor.y + anchor.height + 28;
  const Action = ({ id, name, label }: { id: string; name: ReaderIconName; label: string }) => (
    <Pressable onPress={() => onAction(id)} hitSlop={6} style={fixed.selAction} accessibilityLabel={label}>
      {icon(name, 20, '#ffffff')}
      <Text style={fixed.selText}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={[fixed.selBar, { top }]}>
      <View style={fixed.selColors}>
        {COLORS.map((col) => (
          <Pressable key={col} onPress={() => onAction(col)} hitSlop={5} style={[fixed.selSwatch, { backgroundColor: col }]} accessibilityLabel="Highlight" />
        ))}
      </View>
      <View style={fixed.selDivider} />
      <Action id="note" name="note" label="Note" />
      {canCopy && <Action id="copy" name="copy" label="Copy" />}
      {allowAI && <Action id="ai" name="ai" label="Ask" />}
    </View>
  );
}

const fixed = StyleSheet.create({
  selBar: { position: 'absolute', alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#202124', borderRadius: 18, paddingHorizontal: 10, paddingVertical: 8, elevation: 8 },
  selColors: { flexDirection: 'row', gap: 10, paddingHorizontal: 4 },
  selAction: { alignItems: 'center', minWidth: 48, gap: 2 },
  selSwatch: { width: 24, height: 24, borderRadius: 12 },
  selDivider: { width: StyleSheet.hairlineWidth, height: 32, backgroundColor: '#5f6368', marginHorizontal: 4 },
  selText: { color: '#fff', fontWeight: '600', fontSize: 11 },
});

function makeStyles(c: Palette) {
  return StyleSheet.create({
    screen: { flex: 1 },
    fg: { color: c.fg },

    top: { position: 'absolute', top: 0, left: 0, right: 0, backgroundColor: c.bar, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line, elevation: 3 },
    titleRow: { height: TITLE_ROW, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 },
    iconButton: { width: 42, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 22 },
    icon: { fontSize: 32, color: c.accent, marginTop: -4 },
    iconSmall: { fontSize: 22, color: c.fg },
    iconText: { fontSize: 18, color: c.fg, fontWeight: '600' },
    titleBox: { flex: 1, paddingHorizontal: 4 },
    title: { fontWeight: '600', fontSize: 16, color: c.fg },
    subtitle: { fontSize: 12, color: c.dim, fontVariant: ['tabular-nums'] },
    tabsRow: { height: TABS_ROW, alignItems: 'center', justifyContent: 'center' },
    segment: { flexDirection: 'row', backgroundColor: c.chip, borderRadius: 10, padding: 3 },
    segmentItem: { paddingHorizontal: 16, paddingVertical: 6, borderRadius: 8, alignItems: 'center' },
    segmentOn: { backgroundColor: c.accent },
    segmentText: { color: c.fg, fontWeight: '600', fontSize: 13 },
    segmentTextOn: { color: c.onAccent },
    segmentWide: { flexDirection: 'row', backgroundColor: c.chip, borderRadius: 10, padding: 3 },
    segmentWideItem: { flex: 1 },
    layoutItem: { gap: 4, paddingVertical: 8 },
    layoutText: { fontSize: 12 },

    bottom: { position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: c.bar, borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.line, elevation: 3 },
    bottomRow: { height: BOTTOM_ROW, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 },
    barButton: { flex: 1, alignItems: 'center', gap: 2 },
    barGlyphBox: { minWidth: 44, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
    barGlyphOn: { backgroundColor: c.accent },
    barGlyph: { fontSize: 19, color: c.fg },
    barGlyphTextOn: { color: c.onAccent },
    barLabel: { fontSize: 11, color: c.dim },
    pairBox: { flexDirection: 'row', height: 30, borderRadius: 15, backgroundColor: c.chip, overflow: 'hidden' },
    pairItem: { flex: 1.35 },
    pairButton: { width: 36, alignItems: 'center', justifyContent: 'center' },
    barLabelOn: { color: c.accent, fontWeight: '700' },
    penRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line },
    divider: { width: StyleSheet.hairlineWidth, height: 22, backgroundColor: c.line },
    inkRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingTop: 8 },
    swatchInk: { width: 28, height: 28, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
    swatchHit: { width: 38, height: 38, borderRadius: 19, borderWidth: 2, borderColor: 'transparent', alignItems: 'center', justifyContent: 'center' },
    widthGroup: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 2, padding: 2, borderRadius: 10, backgroundColor: c.chip },
    widthChip: { flex: 1, maxWidth: 48, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
    widthChipOn: { backgroundColor: c.bar, borderWidth: 1.5, borderColor: c.accent },
    swatch: { width: 26, height: 26, borderRadius: 13, borderWidth: 2, borderColor: c.line },
    swatchOn: { borderColor: c.fg },
    off: { opacity: 0.35 },
    link: { color: c.accent, fontWeight: '700', fontSize: 15 },
    flip: { transform: [{ scaleX: -1 }] },
    bookmarkHead: { gap: 6, paddingVertical: 6 },
    chipOn: { backgroundColor: c.accent },
    chipRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    working: { position: 'absolute', top: 0, start: 0, end: 0, bottom: 0, zIndex: 35, elevation: 35, shadowColor: 'transparent', backgroundColor: 'rgba(0,0,0,0.35)', alignItems: 'center', justifyContent: 'center' },
    workingCard: { width: 260, gap: 10, padding: 18, borderRadius: 16, backgroundColor: c.sheet },
    workingTrack: { height: 6, borderRadius: 3, backgroundColor: c.chip, overflow: 'hidden' },
    workingBar: { height: 6, backgroundColor: c.accent },
    noteLayer: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, elevation: 30, zIndex: 30 },
    noteBackdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.35)' },
    noteCard: { position: 'absolute', left: 12, right: 12, backgroundColor: c.sheet, borderRadius: 18, padding: 14, gap: 12, elevation: 12 },
    noteHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    noteTitle: { flex: 1, textAlign: 'center', fontWeight: '700', fontSize: 16, color: c.fg },
    noteCancel: { color: c.dim, fontSize: 16, fontWeight: '600' },
    noteDone: { backgroundColor: c.accent, borderRadius: 16, paddingHorizontal: 16, paddingVertical: 7 },
    noteInput: { minHeight: 120, maxHeight: 260, borderRadius: 12, borderWidth: 1.5, padding: 12, textAlignVertical: 'top', fontSize: 16, lineHeight: 23, color: c.fg },
    noteFooter: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    noteColors: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
    noteDelete: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
    noteMeta: { color: c.dim, fontSize: 12 },
    quoteBox: { borderLeftWidth: 4, paddingLeft: 10, paddingVertical: 2 },
    swatchBig: { width: 32, height: 32, borderRadius: 16 },
    actionsRow: { flexDirection: 'row', justifyContent: 'space-around', paddingTop: 4 },
    actionButton: { alignItems: 'center', gap: 4, minWidth: 72, paddingVertical: 6 },
    actionLabel: { fontSize: 12, fontWeight: '600' },
    searchInput: { flex: 1, height: 40, backgroundColor: c.chip, borderRadius: 10, paddingHorizontal: 12, color: c.fg, fontSize: 16 },
    searchStatus: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16 },
    match: { color: c.fg, fontWeight: '700', backgroundColor: 'rgba(255,152,0,0.35)' },
    outlineItem: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 11, paddingRight: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line },
    outlineOn: { backgroundColor: c.chip },

    hint: { position: 'absolute', alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: c.sheet, borderRadius: 20, paddingHorizontal: 16, paddingVertical: 9, elevation: 5 },
    hintText: { color: c.fg },
    pill: { position: 'absolute', alignSelf: 'center', backgroundColor: 'rgba(32,33,36,0.85)', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 5 },
    pillText: { color: '#fff', fontVariant: ['tabular-nums'], fontSize: 13 },
    autoTrack: { position: 'absolute', left: 24, right: 24, bottom: 5, height: 4, borderRadius: 2, overflow: 'hidden', backgroundColor: 'rgba(255,255,255,0.18)' },
    autoBar: { position: 'absolute', alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: 'rgba(32,33,36,0.92)', borderRadius: 24, paddingHorizontal: 18, paddingVertical: 2 },
    autoText: { color: '#fff', fontVariant: ['tabular-nums'], width: 112 },
    autoHit: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
    autoButton: { color: '#8ab4f8', fontWeight: '700' },
    toast: { zIndex: 40, position: 'absolute', alignSelf: 'center', flexDirection: 'row', gap: 12, alignItems: 'center', backgroundColor: '#323336', borderRadius: 12, paddingHorizontal: 16, paddingVertical: 10, maxWidth: '90%', elevation: 40, shadowColor: 'transparent' },
    toastError: { backgroundColor: '#b3261e' },
    toastText: { color: '#fff', flexShrink: 1 },
    toastAction: { color: '#8ab4f8', fontWeight: '700' },

    sheetTitle: { fontSize: 19, fontWeight: '700', color: c.fg },
    label: { fontSize: 12, fontWeight: '700', color: c.dim, textTransform: 'uppercase', letterSpacing: 0.6, marginTop: 6 },
    gestures: { backgroundColor: c.chip, borderRadius: 12, paddingHorizontal: 14 },
    gesture: { flexDirection: 'row', alignItems: 'baseline', gap: 12, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line },
    gestureLast: { borderBottomWidth: 0 },
    gestureKey: { width: 86, fontWeight: '700', color: c.fg },
    gestureText: { flex: 1, color: c.dim },
    looks: { flexDirection: 'row', justifyContent: 'space-between' },
    lookItem: { alignItems: 'center', gap: 6, flex: 1 },
    lookSwatch: { width: 56, height: 56, borderRadius: 14, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: c.line },
    lookAuto: { backgroundColor: c.chip },
    lookOn: { borderWidth: 3, borderColor: c.accent },
    lookName: { fontSize: 12, color: c.dim },
    setting: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6 },
    sizeRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    sizeButton: { width: 54, height: 40, borderRadius: 10, backgroundColor: c.chip, alignItems: 'center', justifyContent: 'center' },
    sizeValue: { color: c.fg, minWidth: 56, textAlign: 'center', fontVariant: ['tabular-nums'] },
    goRow: { flexDirection: 'row', gap: 8 },
    goButton: { backgroundColor: c.accent, borderRadius: 10, paddingHorizontal: 16, justifyContent: 'center' },
    goButtonText: { color: c.onAccent, fontWeight: '600' },
    goInput: { flex: 1, backgroundColor: c.chip, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, color: c.fg },
    input: { minHeight: 100, backgroundColor: c.chip, borderRadius: 12, padding: 12, textAlignVertical: 'top', fontSize: 15, color: c.fg },
    askInput: { flex: 1, backgroundColor: c.chip, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9, color: c.fg },
    row: { flexDirection: 'row', alignItems: 'center', gap: 18 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chip: { backgroundColor: c.chip, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 7 },
    chipText: { color: c.fg, fontWeight: '600', fontSize: 13 },
    primary: { backgroundColor: c.accent, borderRadius: 10, paddingHorizontal: 18, paddingVertical: 9 },
    primaryText: { color: c.onAccent, fontWeight: '700' },
    action: { color: c.accent, fontSize: 16, fontWeight: '600', paddingVertical: 6 },
    danger: { color: c.danger },
    quote: { fontStyle: 'italic', color: c.dim },
    listBox: { maxHeight: 420 },
    fill: { flex: 1 },
    item: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line },
    menuGlyph: { width: 28, alignItems: 'center' },
    itemText: { flex: 1 },
    itemTitle: { fontWeight: '600', color: c.fg },
    dot: { width: 12, height: 12, borderRadius: 6 },
    dim: { color: c.dim },
    sig: { paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line, gap: 2 },
    sigState: { fontWeight: '700' },
    chatUser: { fontWeight: '700', color: c.accent, marginTop: 10 },
    chatAnswer: { color: c.fg, marginTop: 4, lineHeight: 21 },
    linkHost: { fontSize: 20, fontWeight: '700', color: c.fg },
    linkValue: { color: c.dim },
    warning: { borderRadius: 10, padding: 10, gap: 2 },
    warningDanger: { backgroundColor: '#fce8e6' },
    warningCaution: { backgroundColor: '#fef7e0' },
    warningTitle: { fontWeight: '700', color: '#202124' },
    warningText: { color: '#3c4043' },
  });
}

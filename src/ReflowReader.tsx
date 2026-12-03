import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ScrollView, StyleSheet, Text, View, type ViewStyle } from 'react-native';

import { PdfPageImage, type PdfBlock, type PdfReaderViewRef } from './PdfReaderView';

export type ReflowTheme = 'light' | 'sepia' | 'dark';

export type ReflowReaderProps = {
  /** The PdfReaderView that has the document open (it stays mounted underneath). */
  reader: RefObject<PdfReaderViewRef | null>;
  pageCount: number;
  /** The page it opens on; later changes are ignored (give it another `key` to move it). */
  initialPage?: number;
  /** Body text size in points (16 by default). */
  fontSize?: number;
  /** Line height as a multiple of the font size (1.55 by default). */
  lineSpacing?: number;
  theme?: ReflowTheme;
  /** Serif or sans-serif body text. */
  serif?: boolean;
  /**
   * The text can be selected and copied (true by default). Pass the license's
   * `canCopy` (from `onLoad`'s `rights`) for a book that may not be copied.
   */
  selectable?: boolean;
  onPageChange?: (page: number) => void;
  /** A short tap on the text (not a scroll, not a selection): to show or hide the reader's bars. */
  onTap?: () => void;
  /** Room kept free above and below the text, in dp, for bars floating over it. */
  contentInset?: { top?: number; bottom?: number };
  style?: ViewStyle;
};

const THEMES: Record<ReflowTheme, { bg: string; fg: string; dim: string }> = {
  light: { bg: '#ffffff', fg: '#1f1f1f', dim: '#8a8a8a' },
  sepia: { bg: '#f4ecd8', fg: '#433422', dim: '#9c8b70' },
  dark: { bg: '#121212', fg: '#e3e3e3', dim: '#7a7a7a' },
};

/** Pages added at once at either end, and the most kept at a time (the far end goes). */
const STEP = 12;
const MOST = 72;
/** Pages shown first, as soon as they are read. */
const FIRST = 3;
/** How near an end pages are added, in screens. */
const NEAR = 2;
const KEEP_PLACE = { minIndexForVisible: 0 };

type PageText = { scan: boolean; unreadable: boolean; blocks: PdfBlock[]; reader?: number; aspect?: number } | 'loading' | 'error';

/**
 * The reading mode: the text of the PDF laid out again for the screen, at the
 * size the reader chooses, page after page. For PDFs made from Word or
 * InDesign; a scanned page, or one whose text cannot be read, is shown as an
 * image among the text.
 */
export function ReflowReader({ reader, pageCount, initialPage = 0, fontSize = 16, lineSpacing = 1.55, theme = 'light', serif = true, selectable = true, onPageChange, onTap, contentInset, style }: ReflowReaderProps) {
  const touch = useRef<{ x: number; y: number; t: number } | null>(null);
  const [texts, setTexts] = useState<Record<number, PageText>>({});
  const asked = useRef(new Map<number, Promise<void>>());
  const colors = THEMES[theme];

  // A window of pages, begun at the one it is opened on, that grows at the end
  // the reader nears. Nothing scrolls by command or by guessed heights: a scan
  // is one line, a page of text many screens, and a guess makes the text jump
  // about or never arrive. The native view keeps the place as pages come above.
  // initialPage is read once: onPageChange often comes back as initialPage.
  const [win, setWin] = useState(() => {
    const at = Math.min(Math.max(initialPage, 0), Math.max(pageCount - 1, 0));
    return { start: at, end: at };
  });
  const adding = useRef(false);
  const places = useRef(new Map<number, { y: number; h: number }>());
  const view = useRef({ y: 0, height: 0, content: 0 });
  const reported = useRef(-1);
  const moved = useRef(false);
  const settling = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(
    (page: number): Promise<void> => {
      if (page < 0 || page >= pageCount) return Promise.resolve();
      const before = asked.current.get(page);
      if (before) return before;
      const pdf = reader.current;
      const done = (pdf ? pdf.getPageBlocks(page) : Promise.reject(new Error('No reader'))).then(
        (r) => setTexts((t) => ({ ...t, [page]: { scan: r.scan, unreadable: r.unreadable, blocks: r.blocks, reader: r.reader, aspect: r.aspect } })),
        () => setTexts((t) => ({ ...t, [page]: 'error' })),
      );
      asked.current.set(page, done);
      return done;
    },
    [reader, pageCount],
  );

  // Pages come on screen with their text, at their final height: never a line
  // that grows into a page and pushes the others. The first few, then the rest.
  useEffect(() => {
    let gone = false;
    const { start } = win;
    if (win.end > start || start >= pageCount) return;
    const end = Math.min(pageCount, start + FIRST);
    void Promise.all(Array.from({ length: end - start }, (_, i) => load(start + i))).then(() => {
      if (!gone) setWin({ start, end });
    });
    return () => {
      gone = true;
    };
  }, [win, load, pageCount]);

  // The text first, the pages after: added at their final height.
  const add = async (from: number, to: number, next: { start: number; end: number }) => {
    adding.current = true;
    await Promise.all(Array.from({ length: to - from }, (_, i) => load(from + i)));
    adding.current = false;
    setWin(next);
  };

  const look = () => {
    const { y, height, content } = view.current;
    if (!height || !content || win.end === win.start || settling.current) return;
    const edge = y + (contentInset?.top ?? 0) + 24;
    let current = win.end - 1;
    for (let p = win.start; p < win.end; p++) {
      const at = places.current.get(p);
      // Not laid out yet: later, when it is.
      if (!at) return;
      if (at.y + at.h > edge) {
        current = p;
        break;
      }
    }
    // Not before the reader moves: the last pages cannot reach the top of the screen,
    // and opening there must not change the page.
    if (moved.current && current !== reported.current) {
      reported.current = current;
      onPageChange?.(current);
    }
    if (adding.current) return;
    const { start, end } = win;
    if (end < pageCount && content - y - height < NEAR * height) {
      const to = Math.min(pageCount, end + STEP);
      // Pages far above go, never those in sight.
      void add(end, to, { start: Math.max(start, Math.min(to - MOST, current - STEP)), end: to });
    } else if (start > 0 && y < NEAR * height) {
      const from = Math.max(0, start - STEP);
      // A screen of scans holds some eight pages, at most twice that on a tablet.
      void add(from, start, { start: from, end: Math.min(end, Math.max(from + MOST, current + 2 * STEP)) });
    }
  };
  const lookRef = useRef(look);
  lookRef.current = look;
  // The places of the pages and the scroll offset come in separate events: while
  // pages are being laid out they do not agree, and the page would be a wrong one.
  const settle = useCallback(() => {
    if (settling.current) clearTimeout(settling.current);
    settling.current = setTimeout(() => {
      settling.current = null;
      lookRef.current();
    }, 80);
  }, []);
  useLayoutEffect(() => {
    for (const p of places.current.keys()) if (p < win.start || p >= win.end) places.current.delete(p);
    settle();
  }, [win, texts, settle]);
  useEffect(
    () => () => {
      if (settling.current) clearTimeout(settling.current);
    },
    [],
  );

  const pages = useMemo(() => Array.from({ length: Math.max(win.end - win.start, 0) }, (_, i) => win.start + i), [win]);
  const font = serif ? 'serif' : undefined;

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }, style]}>
      <ScrollView
        maintainVisibleContentPosition={KEEP_PLACE}
        scrollEventThrottle={32}
        onScrollBeginDrag={() => {
          moved.current = true;
        }}
        onScroll={(e) => {
          view.current.y = e.nativeEvent.contentOffset.y;
          lookRef.current();
        }}
        onLayout={(e) => {
          view.current.height = e.nativeEvent.layout.height;
        }}
        onContentSizeChange={(_, h) => {
          view.current.content = h;
          lookRef.current();
        }}
        contentContainerStyle={[styles.content, { paddingTop: 16 + (contentInset?.top ?? 0), paddingBottom: 16 + (contentInset?.bottom ?? 0) }]}
        onTouchStart={(e) => {
          touch.current = { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY, t: Date.now() };
        }}
        onTouchEnd={(e) => {
          const s = touch.current;
          touch.current = null;
          if (!s || Date.now() - s.t > 250) return;
          if (Math.abs(e.nativeEvent.pageX - s.x) + Math.abs(e.nativeEvent.pageY - s.y) > 12) return;
          onTap?.();
        }}
      >
        {!pages.length && <Text style={[styles.note, { color: colors.dim }]}>…</Text>}
        {pages.map((page) => {
          const t = texts[page];
          return (
            <View
              key={page}
              style={styles.page}
              onLayout={(e) => {
                places.current.set(page, { y: e.nativeEvent.layout.y, h: e.nativeEvent.layout.height });
                settle();
              }}
            >
              {t == null || t === 'loading' ? (
                <Text style={[styles.note, { color: colors.dim }]}>…</Text>
              ) : t === 'error' ? (
                <Text style={[styles.note, { color: colors.dim }]}>Could not read the text of page {page + 1}.</Text>
              ) : (t.scan || t.unreadable) && t.reader && t.aspect ? (
                // The whole width of the screen: a scan is small enough as it is.
                <PdfPageImage reader={t.reader} page={page} aspect={t.aspect} style={styles.image} />
              ) : t.scan ? (
                <Text style={[styles.note, { color: colors.dim }]}>Page {page + 1} is a scan without a text layer: see it in the page view.</Text>
              ) : t.unreadable ? (
                <Text style={[styles.note, { color: colors.dim }]}>
                  The text of page {page + 1} cannot be read (its fonts have no Unicode mapping): see it in the page view.
                </Text>
              ) : (
                t.blocks.map((b, i) => (
                  <Text
                    key={i}
                    selectable={selectable}
                    style={{
                      color: colors.fg,
                      fontFamily: b.type === 'heading' ? undefined : font,
                      fontWeight: b.type === 'heading' ? '700' : '400',
                      fontSize: b.type === 'heading' ? Math.round(fontSize * Math.min(Math.max(b.scale, 1.2), 1.8)) : fontSize,
                      lineHeight: Math.round((b.type === 'heading' ? fontSize * 1.35 : fontSize) * lineSpacing),
                      marginBottom: fontSize * 0.8,
                      textAlign: b.type === 'heading' ? 'left' : 'justify',
                    }}
                  >
                    {b.text}
                  </Text>
                ))
              )}
              <Text style={[styles.pageNumber, { color: colors.dim }]}>— {page + 1} —</Text>
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingHorizontal: 22, paddingVertical: 16 },
  page: { paddingBottom: 8 },
  image: { marginHorizontal: -22 },
  note: { fontStyle: 'italic', paddingVertical: 24, textAlign: 'center' },
  pageNumber: { textAlign: 'center', fontSize: 12, marginVertical: 12 },
});

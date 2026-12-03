import { detectText } from 'expo-pdf-reader';
import { Reader, type ReaderFeatures, type ReaderStrings } from 'expo-pdf-reader/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { Easing, FadeIn, interpolate, runOnJS, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';

import { useLibrary, report, type Reading } from '../library';
import { READER_PALETTES } from '../theme';
import { PATTERN_CASES } from '../patternCases';
import { CoverArt } from './BookCover';

/** The example shows everything, the assistant and the backup too (the sample server has them). */
const FEATURES: ReaderFeatures = { assistant: true, backup: true };
/** What goes into a certificate signature. */
const STRINGS: Partial<ReaderStrings> = { signReason: 'Xác nhận nội dung', signLocation: 'Việt Nam' };

const OPEN_MS = 560;
const CLOSE_MS = 420;

/**
 * The open book. It grows from its place on the shelf while its cover turns
 * over the spine; behind the white page the reader opens, and the page fades
 * once the reader has something to show. Closing plays it back.
 */
export function OpenBook() {
  const { reading } = useLibrary();
  // A new key for every opening: a deep link while reading opens a fresh reader.
  return reading ? <Opened key={reading.openedAt} reading={reading} /> : null;
}

function Opened({ reading }: { reading: Reading }) {
  const { close, login, openFile, refresh } = useLibrary();
  const screen = useWindowDimensions();
  const reduced = useReducedMotion();
  const { book, from, openedAt, ...props } = reading;
  const animated = !!book && !!from && !reduced;
  const turn = useSharedValue(animated ? 0 : 1);
  const veil = useSharedValue(animated ? 1 : 0);
  const [mounted, setMounted] = useState(!animated);
  const [covered, setCovered] = useState(animated);
  const closing = useRef(false);
  const ready = useRef(false);

  const reveal = useCallback(() => {
    if (ready.current || closing.current) return;
    ready.current = true;
    veil.value = withTiming(0, { duration: 200 }, (done) => {
      if (done) runOnJS(setCovered)(false);
    });
  }, [veil]);

  useEffect(() => {
    if (!animated) return;
    // The reader is heavy to mount: after the book is open, not while it opens.
    turn.value = withTiming(1, { duration: OPEN_MS, easing: Easing.bezier(0.3, 0, 0.15, 1) }, (done) => {
      if (done) runOnJS(setMounted)(true);
    });
    // Whatever happens, the page does not stay white.
    const t = setTimeout(reveal, OPEN_MS + 1500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onClose = () => {
    if (closing.current) return;
    closing.current = true;
    if (!animated) return close();
    setCovered(true);
    veil.value = withTiming(1, { duration: 120 }, (done) => {
      if (!done) return;
      runOnJS(setMounted)(false);
      turn.value = withTiming(0, { duration: CLOSE_MS, easing: Easing.bezier(0.4, 0, 0.2, 1) }, () => runOnJS(close)());
    });
  };

  const r = from ?? { x: 0, y: 0, width: screen.width, height: screen.height };
  const page = useAnimatedStyle(() => ({
    left: interpolate(turn.value, [0, 1], [r.x, 0]),
    top: interpolate(turn.value, [0, 1], [r.y, 0]),
    width: interpolate(turn.value, [0, 1], [r.width, screen.width]),
    height: interpolate(turn.value, [0, 1], [r.height, screen.height]),
    opacity: veil.value,
  }));
  const cover = useAnimatedStyle(() => ({
    opacity: interpolate(turn.value, [0.7, 0.95], [1, 0], 'clamp'),
    transform: [{ perspective: 1400 }, { rotateY: `${interpolate(turn.value, [0, 0.12, 0.95], [0, 0, -115], 'clamp')}deg` }],
  }));
  const shade = useAnimatedStyle(() => ({ opacity: interpolate(turn.value, [0, 1], [0, 0.55]) * veil.value }));

  return (
    <View style={StyleSheet.absoluteFill}>
      {mounted && (
        <Animated.View style={StyleSheet.absoluteFill} entering={animated ? undefined : FadeIn.duration(160)}>
          <Reader
            {...props}
            palettes={READER_PALETTES}
            features={FEATURES}
            strings={STRINGS}
            report={(body) => void report({ book: reading.title, ...body })}
            signIn={() => login()}
            onReady={() => {
              reveal();
              // The patterns of links, numbers and codes: no page needed.
              if (reading.demo === 'detect') void report({ book: reading.title, demo: 'detect', results: PATTERN_CASES.map(([text, want]) => ({ text, want, got: detectText(text).map((f) => `${f.kind}:${f.value}`) })) });
            }}
            onOpenFile={(path, title) => {
              void refresh();
              // The demo goes on with the new copy: check its signatures.
              openFile(path, title, { demo: reading.demo ? 'verify' : undefined, initialPage: reading.initialPage });
            }}
            onClose={onClose}
          />
        </Animated.View>
      )}
      {covered && book && (
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          <Animated.View style={[StyleSheet.absoluteFill, styles.shade, shade]} />
          <Animated.View style={[styles.page, page]}>
            <Animated.View style={[StyleSheet.absoluteFill, styles.cover, cover]}>
              <CoverArt book={book} style={StyleSheet.absoluteFill} />
            </Animated.View>
          </Animated.View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  shade: { backgroundColor: '#000000' },
  page: { position: 'absolute', backgroundColor: '#fffdf8', borderRadius: 4, elevation: 12 },
  cover: { transformOrigin: 'left center', backfaceVisibility: 'hidden' },
});

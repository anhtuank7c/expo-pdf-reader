import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Modal, Pressable, ScrollView as RNScrollView, StyleSheet, View, type ScrollViewProps } from 'react-native';
import { GestureDetector, GestureHandlerRootView, ScrollView, usePanGesture, type PanGesture } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  Extrapolation,
  interpolate,
  runOnJS,
  scrollTo,
  useAnimatedKeyboard,
  useAnimatedRef,
  useAnimatedStyle,
  useScrollOffset,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

/** How far the sheet shows when a tall sheet opens: a part of the screen. */
const HALF = 0.56;
/** Room left above a sheet at its tallest. */
const TOP_GAP = 12;
/** A flick faster than this (points per second) goes to the next stop. */
const FLING = 900;
const SPRING = {
  damping: 30,
  stiffness: 320,
  mass: 0.9,
  overshootClamping: true,
};

type Ctx = {
  pan: PanGesture;
  ref: ReturnType<typeof useAnimatedRef<RNScrollView>>;
  lists: SharedValue<number>;
};
const SheetContext = createContext<Ctx | null>(null);

export type BottomSheetProps = {
  visible: boolean;
  onClose: () => void;
  /** Sheet and grabber colors. */
  color: string;
  handleColor: string;
  /** The system bars: the sheet stays clear of them. */
  insets: { top: number; bottom: number };
  /**
   * A long list: the sheet takes the whole height it can, opens at about half
   * the screen and drags up to all of it. Otherwise the sheet is as tall as
   * what is in it.
   */
  tall?: boolean;
  /** Put what is in the sheet in a scroll view (for content with no list of its own). */
  scroll?: boolean;
  /** Over the sheet, in its window (a toast). */
  overlay?: ReactNode;
  children: ReactNode;
};

/**
 * A bottom sheet that follows the finger: drag it up to make it taller, down
 * (or flick) to close; a list inside scrolls first and hands the drag over to
 * the sheet once it is back at its top. Clear of the safe area and the keyboard.
 */
export function BottomSheet({ visible, onClose, color, handleColor, insets, tall = false, scroll = false, overlay, children }: BottomSheetProps) {
  const [mounted, setMounted] = useState(visible);
  // What was in the sheet, kept while it slides away.
  const kept = useRef(children);
  if (visible) kept.current = children;

  // The window, known after the first layout: the sheet waits for it.
  const [hostH, setHostH] = useState(0);
  const room = Math.max(0, hostH - insets.top - TOP_GAP);
  const roomV = useSharedValue(0);
  useLayoutEffect(() => {
    roomV.value = room;
  }, [room, roomV]);
  const sheetH = useSharedValue(0);
  // 0: all of the sheet shows; sheetH and more: closed.
  const y = useSharedValue(10000);
  const opening = useSharedValue(false);
  const closing = useSharedValue(false);
  const last = useSharedValue(0);
  const lock = useSharedValue(0);
  const lists = useSharedValue(0);
  const ref = useAnimatedRef<RNScrollView>();
  const offset = useScrollOffset(ref);
  const keyboard = useAnimatedKeyboard();
  const isTall = useSharedValue(tall);
  useLayoutEffect(() => {
    isTall.value = tall;
  }, [tall, isTall]);

  useEffect(() => {
    if (visible) {
      closing.value = false;
      if (mounted && sheetH.value > 0) {
        // Opened again while it was sliding away: back up from where it is.
        cancelAnimation(y);
        y.value = withSpring(half(), SPRING);
      } else {
        opening.value = true;
        y.value = 10000;
        setMounted(true);
      }
    } else if (mounted) {
      closing.value = true;
      opening.value = false;
      cancelAnimation(y);
      y.value = withTiming(sheetH.value + 40, { duration: 200 }, (done) => {
        if (done) runOnJS(setMounted)(false);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const half = () => {
    'worklet';
    const h = sheetH.value;
    const shown = (roomV.value + insets.top + TOP_GAP) * HALF;
    return isTall.value && h > shown + 40 ? h - shown : 0;
  };

  const settle = (velocity: number) => {
    'worklet';
    const closed = sheetH.value + 40;
    const stops = half() > 0 ? [0, half(), closed] : [0, closed];
    const at = y.value;
    let target = stops[0];
    if (Math.abs(velocity) > FLING) {
      // The next stop in the direction of the flick.
      if (velocity > 0) target = stops.find((s) => s > at + 1) ?? closed;
      else target = [...stops].reverse().find((s) => s < at - 1) ?? 0;
    } else {
      const aim = at + velocity * 0.12;
      for (const s of stops) if (Math.abs(s - aim) < Math.abs(target - aim)) target = s;
    }
    if (target >= closed) {
      closing.value = true;
      y.value = withTiming(closed, { duration: 180 });
      runOnJS(onClose)();
    } else {
      y.value = withSpring(target, { ...SPRING, velocity });
    }
  };

  // The grabber: always moves the sheet.
  const grab = usePanGesture({
    activeOffsetY: [-4, 4],
    onBegin: () => {
      'worklet';
      cancelAnimation(y);
      last.value = 0;
    },
    onUpdate: (e) => {
      'worklet';
      const d = e.translationY - last.value;
      last.value = e.translationY;
      y.value = Math.max(y.value < 0 ? y.value + d * 0.3 : y.value + d, -24);
    },
    onDeactivate: (e) => {
      'worklet';
      settle(e.velocityY);
    },
  });

  // The rest of the sheet: shares the finger with a list in it.
  const pan = usePanGesture({
    activeOffsetY: [-8, 8],
    failOffsetX: [-24, 24],
    onBegin: () => {
      'worklet';
      cancelAnimation(y);
      last.value = 0;
      lock.value = lists.value > 0 ? offset.value : 0;
    },
    onUpdate: (e) => {
      'worklet';
      const d = e.translationY - last.value;
      last.value = e.translationY;
      if (lists.value > 0) {
        // At its full height, the list has the finger: going up, or down while it is not at its top.
        if (y.value <= 0 && (d < 0 || offset.value > 0.5)) {
          y.value = 0;
          lock.value = offset.value;
          return;
        }
        y.value = Math.max(0, y.value + d);
        // The sheet moves: the list stays where it is.
        scrollTo(ref, 0, lock.value, false);
        return;
      }
      y.value = Math.max(y.value < 0 ? y.value + d * 0.3 : y.value + d, -24);
    },
    onDeactivate: (e) => {
      'worklet';
      if (lists.value > 0 && y.value <= 0) {
        y.value = 0;
        return;
      }
      settle(e.velocityY);
    },
  });

  // The keyboard lifts the sheet, but never past the top of the room it has.
  const sheetStyle = useAnimatedStyle(() => {
    const at = Math.max(-24, y.value);
    const free = Math.max(0, roomV.value - sheetH.value) + Math.max(0, at);
    return {
      transform: [{ translateY: at - Math.min(keyboard.height.value, free) }],
    };
  });
  const backdropStyle = useAnimatedStyle(() => ({
    opacity: interpolate(y.value, [0, Math.max(1, sheetH.value)], [1, 0], Extrapolation.CLAMP),
  }));

  const toggle = () => {
    // A tap on the grabber: taller, or back to half.
    const h = half();
    if (h <= 0) return;
    y.value = withSpring(y.value > h / 2 ? 0 : h, SPRING);
  };

  const body = scroll ? <SheetScroll contentContainerStyle={styles.body}>{kept.current}</SheetScroll> : <View style={[styles.body, tall && styles.fill]}>{kept.current}</View>;

  return (
    <Modal visible={mounted} transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <GestureHandlerRootView style={styles.host} onLayout={(e) => setHostH(e.nativeEvent.layout.height)}>
        <Animated.View style={[StyleSheet.absoluteFill, styles.backdrop, backdropStyle]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" accessibilityRole="button" />
        </Animated.View>
        <SheetContext.Provider value={{ pan, ref, lists }}>
          {hostH > 0 && (
            <Animated.View
              style={[
                styles.sheet,
                {
                  backgroundColor: color,
                  paddingBottom: 16 + insets.bottom,
                  maxHeight: room,
                  height: tall ? room : undefined,
                },
                sheetStyle,
              ]}
              pointerEvents={visible ? 'auto' : 'none'}
              onLayout={(e) => {
                const h = e.nativeEvent.layout.height;
                const was = sheetH.value;
                sheetH.value = h;
                if (opening.value) {
                  // First size known: slide in from below.
                  opening.value = false;
                  y.value = h + 40;
                  y.value = withSpring(half(), SPRING);
                } else if (!closing.value && was > 0 && y.value > 0 && Math.abs(h - was) > 1) {
                  // Taller or shorter content (another tab): keep the stop it was at.
                  y.value = withSpring(y.value >= was - (roomV.value + insets.top + TOP_GAP) * HALF - 1 ? half() : 0, SPRING);
                }
              }}
            >
              <GestureDetector gesture={grab}>
                <Pressable onPress={toggle} style={styles.grabZone} accessibilityRole="adjustable" accessibilityLabel="Drag up for more, down to close">
                  <View style={[styles.grabber, { backgroundColor: handleColor }]} />
                </Pressable>
              </GestureDetector>
              <GestureDetector gesture={pan}>
                <View style={tall ? styles.fill : styles.shrink}>{body}</View>
              </GestureDetector>
            </Animated.View>
          )}
        </SheetContext.Provider>
        {overlay}
      </GestureHandlerRootView>
    </Modal>
  );
}

/**
 * A scroll view in a bottom sheet: it scrolls first, and the sheet takes the
 * drag once the list is back at its top. Outside a sheet, a plain scroll view.
 */
export function SheetScroll({ children, ...props }: ScrollViewProps & { children?: ReactNode }) {
  const ctx = useContext(SheetContext);
  useEffect(() => {
    if (!ctx) return;
    ctx.lists.value += 1;
    return () => {
      ctx.lists.value -= 1;
    };
  }, [ctx]);
  if (!ctx) return <RNScrollView {...props}>{children}</RNScrollView>;
  return (
    <ScrollView {...props} ref={ctx.ref} simultaneousWith={ctx.pan} bounces={false} overScrollMode="never" scrollEventThrottle={16}>
      {children}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  host: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: {
    width: '100%',
    maxWidth: 640,
    alignSelf: 'center',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    overflow: 'hidden',
  },
  grabZone: { alignItems: 'center', justifyContent: 'center', height: 22 },
  grabber: { width: 36, height: 4, borderRadius: 2 },
  body: { paddingHorizontal: 20, gap: 10 },
  fill: { flex: 1 },
  shrink: { flexShrink: 1 },
});

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { FlatList as RNFlatList, Modal, Platform, Pressable, ScrollView as RNScrollView, StyleSheet, View, type FlatListProps, type ScrollViewProps } from 'react-native';
import { FlatList, GestureDetector, GestureHandlerRootView, ScrollView, usePanGesture, type PanGesture } from 'react-native-gesture-handler';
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
  type SharedValue,
} from 'react-native-reanimated';

import { SecureArea } from '../index';
import { useStrings } from './strings';

/** How far the sheet shows when a tall sheet opens: a part of the screen. */
const HALF = 0.56;
/** Room left above a sheet at its tallest. */
const TOP_GAP = 12;
/** A flick faster than this (points per second) never goes back against its direction. */
const FLICK = 300;
/** UIKit's springs: about 0.35 s, a touch under critical, so a fast flick lands with a little give. */
const SPRING = { stiffness: 320, damping: 33, mass: 1 };
/** Coming in: the same speed, no bounce. */
const OPEN = { stiffness: 300, damping: 35, mass: 1 };
/** Going out: on with the finger's speed, and gone at the bottom (no coming back up). */
const CLOSE = { stiffness: 280, damping: 32, mass: 1, overshootClamping: true };
/**
 * The window goes this long after the sheet starts to close: by then it is
 * out of sight. A timer, not the end of the animation, so that an animation
 * cut short (a touch, a new open) never leaves an empty window over the app.
 */
const CLOSE_MS = 420;

/** Where a flick would stop by itself, as a UIScrollView slows down (rate 0.998 a millisecond). */
function project(velocity: number) {
  'worklet';
  return ((velocity / 1000) * 0.998) / (1 - 0.998);
}

/** Past an edge the sheet follows less and less, like iOS rubber banding. */
function rubber(over: number, size: number) {
  'worklet';
  return (1 - 1 / ((over * 0.55) / Math.max(1, size) + 1)) * size;
}

type Ctx = {
  pan: PanGesture;
  ref: ReturnType<typeof useAnimatedRef<RNScrollView>>;
  lists: SharedValue<number>;
  /** Down to the half stop, when there is one. */
  lower: () => void;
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
  /**
   * A tall sheet whose bottom must stay in sight (a chat's composer): what is
   * in it fits the part that shows, at half height and above the keyboard.
   */
  fit?: boolean;
  /**
   * In the screen's own window rather than a window of its own (a Modal). On
   * Android only the screen's window hears the keyboard: a sheet you type in
   * near its bottom needs it. The screen then handles the back button.
   */
  inline?: boolean;
  /**
   * The reader whose book the sheet shows (search results, answers): on iOS a
   * sheet is a window of its own, kept out of screenshots like the reader
   * when its book forbids them (SecureArea).
   */
  secureReader?: number;
  /** Over the sheet, in its window (a toast). */
  overlay?: ReactNode;
  /**
   * Called once the sheet has fully closed and, on iOS, its own window (the
   * Modal) is gone. Use it to present a system dialog that would otherwise
   * collide with the closing sheet's window.
   */
  onClosed?: () => void;
  children: ReactNode;
};

/**
 * A bottom sheet that follows the finger: drag it up to make it taller, down
 * (or flick) to close; a list inside scrolls first and hands the drag over to
 * the sheet once it is back at its top. Clear of the safe area and the keyboard.
 */
export function BottomSheet({ visible, onClose, color, handleColor, insets, tall: tallNow = false, scroll: scrollNow = false, fit = false, inline = false, secureReader, overlay, onClosed, children }: BottomSheetProps) {
  const T = useStrings();
  const [mounted, setMounted] = useState(visible);
  // What was in the sheet, and its shape, kept while it slides away: a sheet that
  // changed its height as it closes would be put back at its stop, then close again.
  const kept = useRef(children);
  const shape = useRef({ tall: tallNow, scroll: scrollNow });
  if (visible) {
    kept.current = children;
    shape.current = { tall: tallNow, scroll: scrollNow };
  }
  const { tall, scroll } = shape.current;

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
  // Where the finger would have the sheet, before rubber banding.
  const raw = useSharedValue(0);
  const active = useSharedValue(false);
  // The finger's own speed: a quick short flick can come with no velocity.
  const speed = useSharedValue(0);
  const stamp = useSharedValue(0);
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
        y.value = withSpring(half(), OPEN);
      } else {
        opening.value = true;
        y.value = 10000;
        setMounted(true);
      }
      return;
    }
    if (!mounted) return;
    opening.value = false;
    // A flick that closed the sheet is already on its way down: let it go on.
    if (!closing.value) {
      closing.value = true;
      cancelAnimation(y);
      y.value = withSpring(sheetH.value + 40, CLOSE);
    }
    const gone = setTimeout(() => {
      setMounted(false);
      // On iOS a windowed sheet is a Modal; a system dialog (e.g. printing) can
      // only open once that window is fully gone, so we wait for the Modal's
      // onDismiss there. Inline, or off iOS, there is no window to clear.
      if (inline || Platform.OS !== 'ios') onClosed?.();
    }, CLOSE_MS);
    return () => clearTimeout(gone);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  // `size` and `space`: the sheet's height and room just measured, which the shared values
  // may not give back yet on the JS thread.
  const half = (size?: number, space?: number) => {
    'worklet';
    const h = size ?? sheetH.value;
    const shown = ((space ?? roomV.value) + insets.top + TOP_GAP) * HALF;
    return isTall.value && h > shown + 40 ? h - shown : 0;
  };

  // The finger let go: the stop the sheet would coast to, reached with the finger's speed.
  const settle = (velocity: number) => {
    'worklet';
    const closed = sheetH.value + 40;
    const h = half();
    const stops = h > 0 ? [0, h, closed] : [0, closed];
    const at = y.value;
    const aim = at + project(velocity);
    let target = stops[0];
    for (const s of stops) if (Math.abs(s - aim) < Math.abs(target - aim)) target = s;
    // A flick never ends up going the other way.
    if (velocity > FLICK && target < at) target = stops.find((s) => s >= at) ?? closed;
    if (velocity < -FLICK && target > at) target = [...stops].reverse().find((s) => s <= at) ?? 0;
    if (target >= closed) {
      closing.value = true;
      y.value = withSpring(closed, { ...CLOSE, velocity: Math.max(velocity, 0) });
      runOnJS(onClose)();
    } else {
      y.value = withSpring(target, { ...SPRING, velocity });
    }
  };

  // The finger moved the sheet by d: past the top it stretches like rubber.
  const track = (d: number) => {
    'worklet';
    const now = Date.now();
    const dt = now - stamp.value;
    stamp.value = now;
    if (dt > 0) speed.value = 0.7 * ((d / dt) * 1000) + 0.3 * speed.value;
  };
  const velocityOf = (v: number) => {
    'worklet';
    // Still at the end: the finger stopped before it let go.
    if (Date.now() - stamp.value > 80) return v;
    return Math.abs(v) > 1 ? v : speed.value;
  };
  const follow = (d: number) => {
    'worklet';
    if (closing.value) return;
    raw.value += d;
    y.value = raw.value < 0 ? -rubber(-raw.value, roomV.value) : raw.value;
  };
  const start = (translation: number) => {
    'worklet';
    if (closing.value) return;
    active.value = true;
    last.value = translation;
    speed.value = 0;
    stamp.value = Date.now();
    raw.value = y.value;
  };
  // A touch that stopped the sheet but did not drag it: it goes on to its stop.
  const release = () => {
    'worklet';
    if (!active.value && !closing.value) settle(0);
    active.value = false;
  };

  // The grabber: always moves the sheet.
  const grab = usePanGesture({
    activeOffsetY: [-4, 4],
    onBegin: () => {
      'worklet';
      // Caught in flight, as on iOS.
      if (!closing.value) cancelAnimation(y);
      active.value = false;
    },
    onActivate: (e) => {
      'worklet';
      start(e.translationY);
    },
    onUpdate: (e) => {
      'worklet';
      const d = e.translationY - last.value;
      last.value = e.translationY;
      track(d);
      follow(d);
    },
    onDeactivate: (e) => {
      'worklet';
      if (active.value && !closing.value) settle(velocityOf(e.velocityY));
    },
    onFinalize: () => {
      'worklet';
      release();
    },
  });

  // The rest of the sheet: shares the finger with a list in it.
  const pan = usePanGesture({
    activeOffsetY: [-8, 8],
    failOffsetX: [-24, 24],
    onBegin: () => {
      'worklet';
      if (!closing.value) cancelAnimation(y);
      active.value = false;
      lock.value = lists.value > 0 ? offset.value : 0;
    },
    onActivate: (e) => {
      'worklet';
      start(e.translationY);
    },
    onUpdate: (e) => {
      'worklet';
      if (closing.value) return;
      const d = e.translationY - last.value;
      last.value = e.translationY;
      track(d);
      if (lists.value > 0) {
        // At its full height, the list has the finger: going up, or down while it is not at its top.
        if (y.value <= 0 && (d < 0 || offset.value > 0.5)) {
          y.value = 0;
          raw.value = 0;
          lock.value = offset.value;
          return;
        }
        raw.value = Math.max(0, raw.value + d);
        y.value = raw.value;
        // The sheet moves: the list stays where it is.
        scrollTo(ref, 0, lock.value, false);
        return;
      }
      follow(d);
    },
    onDeactivate: (e) => {
      'worklet';
      if (!active.value || closing.value) return;
      // The list had the finger: it coasts on by itself.
      if (lists.value > 0 && y.value <= 0) {
        y.value = 0;
        return;
      }
      settle(velocityOf(e.velocityY));
    },
    onFinalize: () => {
      'worklet';
      release();
    },
  });

  // The keyboard lifts the sheet, but never past the top of the room it has.
  const sheetStyle = useAnimatedStyle(() => {
    const at = y.value;
    const free = Math.max(0, roomV.value - sheetH.value) + Math.max(0, at);
    return {
      transform: [{ translateY: at - Math.min(keyboard.height.value, free) }],
    };
  });
  // Room at the bottom of a tall sheet for what hides it: the keyboard it cannot be lifted
  // above, and (to fit) the part below the screen at half height.
  const padStyle = useAnimatedStyle(() => {
    if (!isTall.value) return { height: 0 };
    const at = Math.max(0, y.value);
    const kb = keyboard.height.value;
    const lift = Math.min(kb, Math.max(0, roomV.value - sheetH.value) + at);
    // On iOS the keyboard covers the home indicator's room too.
    const under = Platform.OS === 'ios' ? Math.min(kb, insets.bottom) : 0;
    // To fit: from the sheet's bottom (below the screen by at - lift) up to the keyboard's top.
    // Otherwise: only the keyboard the sheet could not be lifted above.
    return { height: Math.max(0, (fit ? at - lift + kb : kb - lift) - under) };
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
  const lower = () => {
    const h = half();
    if (h > 0 && y.value < h && !closing.value) y.value = withSpring(h, SPRING);
  };

  const body = scroll ? <SheetScroll contentContainerStyle={styles.body}>{kept.current}</SheetScroll> : <View style={[styles.body, tall && styles.fill]}>{kept.current}</View>;

  const host = (
    <GestureHandlerRootView style={styles.host} onLayout={(e) => setHostH(e.nativeEvent.layout.height)}>
      <Animated.View style={[StyleSheet.absoluteFill, styles.backdrop, backdropStyle]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel={T.closeSheet} accessibilityRole="button" />
      </Animated.View>
      <SheetContext.Provider value={{ pan, ref, lists, lower }}>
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
                y.value = withSpring(half(h, room), SPRING);
              } else if (visible && !closing.value && was > 0 && y.value > 0 && Math.abs(h - was) > 1) {
                // Taller or shorter content (another tab): keep the stop it was at.
                y.value = withSpring(y.value >= was - (room + insets.top + TOP_GAP) * HALF - 1 ? half(h, room) : 0, SPRING);
              }
            }}
          >
            <GestureDetector gesture={grab}>
              <Pressable onPress={toggle} style={styles.grabZone} accessibilityRole="adjustable" accessibilityLabel={T.sheetHandle}>
                <View style={[styles.grabber, { backgroundColor: handleColor }]} />
              </Pressable>
            </GestureDetector>
            {/* Below the sheet: what shows when it is pulled past the top. */}
            <View pointerEvents="none" style={[styles.skirt, { backgroundColor: color }]} />
            <GestureDetector gesture={pan}>
              <View style={tall ? styles.fill : styles.shrink}>
                {body}
                <Animated.View style={padStyle} />
              </View>
            </GestureDetector>
          </Animated.View>
        )}
      </SheetContext.Provider>
      {overlay}
    </GestureHandlerRootView>
  );
  if (inline) return mounted ? <View style={styles.layer}>{host}</View> : null;
  return (
    <Modal visible={mounted} transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose} onDismiss={onClosed}>
      {secureReader ? (
        <SecureArea reader={secureReader} style={styles.secure}>
          {host}
        </SecureArea>
      ) : (
        host
      )}
    </Modal>
  );
}

/** From inside a sheet: lower it to half, scroll its list. */
export function useSheet() {
  const ctx = useContext(SheetContext);
  return {
    lower: () => ctx?.lower(),
    scrollTo: (y: number) => (ctx?.ref.current as unknown as { scrollTo: (to: { y: number; animated: boolean }) => void } | null)?.scrollTo({ y, animated: true }),
  };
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

/**
 * A long list in a bottom sheet, as SheetScroll, but only the rows near the
 * screen are drawn: a table of contents of thousands of entries opens at
 * once, and scrolls without building what is not seen.
 */
export function SheetList<T>(props: Omit<FlatListProps<T>, 'ref'>) {
  const ctx = useContext(SheetContext);
  useEffect(() => {
    if (!ctx) return;
    ctx.lists.value += 1;
    return () => {
      ctx.lists.value -= 1;
    };
  }, [ctx]);
  if (!ctx) return <RNFlatList {...props} />;
  return (
    <FlatList
      {...(props as Omit<FlatListProps<T>, 'ref' | 'renderScrollComponent'>)}
      // The sheet reads the offset of this list and scrolls it (useScrollOffset, scrollTo).
      ref={ctx.ref as never}
      simultaneousWith={ctx.pan}
      bounces={false}
      overScrollMode="never"
      scrollEventThrottle={16}
    />
  );
}

const styles = StyleSheet.create({
  host: { flex: 1, justifyContent: 'flex-end' },
  secure: { flex: 1 },
  layer: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 30, elevation: 30 },
  backdrop: { backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: {
    width: '100%',
    maxWidth: 640,
    alignSelf: 'center',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
  },
  skirt: { position: 'absolute', left: 0, right: 0, top: '100%', height: 800 },
  grabZone: { alignItems: 'center', justifyContent: 'center', height: 22 },
  grabber: { width: 36, height: 4, borderRadius: 2 },
  body: { paddingHorizontal: 20, gap: 10 },
  fill: { flex: 1 },
  shrink: { flexShrink: 1 },
});

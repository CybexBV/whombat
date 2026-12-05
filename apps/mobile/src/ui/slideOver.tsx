/**
 * A page that slides in over another inside one screen, the way a pushed screen does: Chat's room over its list of
 * rooms. It comes in from the trailing edge while the page under it moves a little the other way and dims, and goes
 * back the same way, by its back, by Android's back or by a swipe from the leading edge (as a pushed thread does).
 * Both pages stay drawn while it moves; once it is gone only the page under it is. With reduced motion it just appears.
 */
import { createContext, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { I18nManager, type LayoutChangeEvent, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useTheme } from '../theme/theme';
import { useReducedMotion } from './chat';

/** About a pushed screen's own time on both systems. */
const IN_MS = 350;
const OUT_MS = 300;
/** How far the page under it moves while it comes in, as a share of the width. */
const UNDER_SHIFT = 0.3;
/** Where a swipe back starts: this close to the screen's leading edge, so the rows' own swipes keep working. */
export const BACK_EDGE = 24;
/** A swipe past this share of the width, or a fling, goes back. */
const PAST = 0.35;
const FLING = 500;
/** How much of the modal overlay lies on the page under it when the page over it fills the screen. */
const DIM = 0.3;

const easeIn = Easing.out(Easing.cubic);

/**
 * True inside a page that a swipe from the leading edge takes back: a row's own swipe leaves that edge to it, as an
 * iPhone's rows do under a pushed screen (`ui/swipeRow.tsx`).
 */
export const EdgeGoesBack = createContext(false);

export function SlideOver({
  under,
  over,
  overKey,
  onBack,
  reach = 0,
}: {
  /** The page under it (the list), always drawn. */
  under: ReactNode;
  /** The page over it, or null for none. */
  over: ReactNode | null;
  /** Which page is over it: another one swaps in place without moving. */
  overKey: string | null;
  /** A swipe back finished: the caller takes the page away. */
  onBack: () => void;
  /** How far up it reaches under the status bar (`useScreenReach`): both pages, status bar and all, move. */
  reach?: number;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const rtl = I18nManager.isRTL;
  const width = useSharedValue(0);
  const present = over !== null && overKey !== null;
  // 0: the page over it fills the screen; 1: it is off past the trailing edge.
  const away = useSharedValue(present ? 0 : 1);
  // What stays drawn while the page goes: the last one shown. It is taken out only once it has gone, so a page going
  // back keeps its own state (where it was scrolled, what was typed) and isn't drawn again from the start.
  const last = useRef<{ key: string; node: ReactNode } | null>(null);
  if (present) last.current = { key: overKey, node: over };
  const [gone, setGone] = useState(!present);
  const shown = present || !gone ? last.current : null;
  const wasPresent = useRef(present);
  const showing = shown !== null;
  // A page comes in only once it is drawn off the edge, as a pushed screen does: started before that, the time it
  // takes to draw a room would eat the start of the slide and the room would jump in half way.
  const laidOut = useRef<string | null>(null);
  const waiting = useRef(false);
  const slideIn = useCallback(() => {
    waiting.current = false;
    away.value = withTiming(0, { duration: IN_MS, easing: easeIn });
  }, [away]);
  const takeOut = useCallback(() => {
    laidOut.current = null;
    setGone(true);
  }, []);

  useEffect(() => {
    if (present) {
      setGone(false);
      if (!wasPresent.current) {
        // A new page comes in from the edge.
        if (reduced) away.value = 0;
        else {
          away.value = 1;
          if (laidOut.current === overKey) slideIn();
          else waiting.current = true;
        }
      }
      wasPresent.current = true;
      return;
    }
    if (!wasPresent.current) return;
    wasPresent.current = false;
    waiting.current = false;
    // Gone already (a swipe took it off) or no motion: nothing to show going.
    if (reduced || away.value >= 1) {
      away.value = 1;
      takeOut();
      return;
    }
    away.value = withTiming(1, { duration: OUT_MS, easing: easeIn }, (done) => {
      if (done) scheduleOnRN(takeOut);
    });
  }, [present, reduced, away, overKey, slideIn, takeOut]);

  const onOverLayout = (key: string) => {
    laidOut.current = key;
    if (waiting.current) slideIn();
  };

  const back = useMemo(
    () =>
      Gesture.Pan()
        .enabled(showing)
        .activeOffsetX(rtl ? [-12, 1000] : [-1000, 12])
        .failOffsetY([-12, 12])
        .onTouchesDown((e, manager) => {
          const touch = e.allTouches[0];
          const fromEdge = rtl ? width.value - (touch?.x ?? 0) : (touch?.x ?? BACK_EDGE + 1);
          if (!touch || fromEdge > BACK_EDGE) manager.fail();
        })
        .onUpdate((e) => {
          if (width.value <= 0) return;
          const moved = rtl ? -e.translationX : e.translationX;
          away.value = Math.min(1, Math.max(0, moved / width.value));
        })
        .onEnd((e) => {
          const speed = rtl ? -e.velocityX : e.velocityX;
          if (away.value > PAST || speed > FLING)
            away.value = withTiming(
              1,
              { duration: OUT_MS * (1 - away.value) + 80, easing: easeIn },
              (done) => {
                if (done) scheduleOnRN(onBack);
              },
            );
          else away.value = withTiming(0, { duration: 200, easing: easeIn });
        }),
    [showing, width, away, onBack],
  );

  const sign = rtl ? -1 : 1;
  const overStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: sign * away.value * width.value }],
  }));
  const underStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -sign * (1 - away.value) * UNDER_SHIFT * width.value }],
  }));
  // The page under it darkens a little, in both themes, as under a pushed screen.
  const dimStyle = useAnimatedStyle(() => ({ opacity: (1 - away.value) * DIM }));
  const onLayout = (e: LayoutChangeEvent) => {
    width.value = e.nativeEvent.layout.width;
  };

  return (
    <View style={[styles.fill, { marginTop: -reach }]} onLayout={onLayout}>
      <Animated.View
        // The moving style stays on while nothing is over it (it rests at 0 then): taken off, Reanimated would leave
        // the last position it handed React on the page, and a screen shown again after being hidden (a page pushed
        // over the tabs) would come back with the list still a third off to the side.
        style={[styles.fill, { paddingTop: reach }, underStyle]}
        // Under a page the list isn't there for a screen reader.
        importantForAccessibility={shown ? 'no-hide-descendants' : 'auto'}
        accessibilityElementsHidden={!!shown}
      >
        {under}
        {shown ? (
          <Animated.View
            pointerEvents="none"
            style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.ov }, dimStyle]}
          />
        ) : null}
      </Animated.View>
      {shown ? (
        <GestureDetector gesture={back}>
          <Animated.View
            key={shown.key}
            onLayout={() => onOverLayout(shown.key)}
            style={[
              StyleSheet.absoluteFill,
              // The edge's soft shadow on the page under it, as a pushed screen has.
              {
                paddingTop: reach,
                backgroundColor: theme.colors.bg,
                boxShadow: theme.shadows.pane.boxShadow,
              },
              overStyle,
            ]}
          >
            <EdgeGoesBack.Provider value>{shown.node}</EdgeGoesBack.Provider>
          </Animated.View>
        </GestureDetector>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});

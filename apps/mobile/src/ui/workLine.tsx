/**
 * The work line of a thread's row in Chat, from the shared `threadWorkLine`: a live dot, who is at work a little
 * stronger, what they do now, the clock at the right, and while it moves a soft sweep in a 3pt hairline under it (T3
 * Code gives no count to draw). Amber when it waits for the person. The movement runs on the native driver and stands
 * still with Remove animations.
 */
import { type WorkLine, workClock } from '@whombat/client';
import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, View } from 'react-native';
import { useNowLabel } from '../data/BurrowProvider';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { useReducedMotion } from './chat';

const BAR = 3;
const BREATH_MS = 1100;
const SWEEP_MS = 1600;

/** The minutes for a screen reader, on the clock: “T3 Code, running the tests, 12 minutes”. */
function spokenNow(line: WorkLine, nowMs: number): string {
  const minutes = line.since !== null ? Math.max(1, Math.floor((nowMs - line.since) / 60_000)) : null;
  return [line.who, line.text, minutes ? `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}` : null]
    .filter(Boolean)
    .join(', ');
}

/** What a screen reader hears for a work line, kept current by the app's clock. */
export function useWorkLineSpoken(line: WorkLine | null): string | null {
  return useNowLabel(
    (now) => (line ? spokenNow(line, now.getTime()) : null),
    () => line?.since != null,
  );
}

export function WorkLineRow({ line }: { line: WorkLine }) {
  const theme = useTheme();
  const warn = line.tone === 'warn';
  const clock = useNowLabel(
    (now) => (line.since !== null ? workClock(line.since, now.getTime()) : null),
    () => line.since !== null,
  );
  const textColor = warn ? theme.colors.warnText : theme.colors.mut;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ alignSelf: 'stretch', gap: 5, paddingTop: 2 }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <LiveDot tone={line.tone} />
        <Text size={12.5} numberOfLines={1} color={textColor} style={{ flex: 1, minWidth: 0 }}>
          <Text size={12.5} weight={500} color={warn ? theme.colors.warnText : theme.colors.ink}>
            {line.who}
          </Text>
          {` · ${line.text}`}
        </Text>
        {clock ? (
          <Text size={11.5} mono color={theme.colors.mut}>
            {clock}
          </Text>
        ) : null}
      </View>
      {line.moving ? <SweepBar color={warn ? theme.status.waiting : theme.status.working} /> : null}
    </View>
  );
}

/** A small dot: the working colour, breathing while it works; amber when it waits for the person; still and quiet else. */
function LiveDot({ tone }: { tone: WorkLine['tone'] }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const breath = useRef(new Animated.Value(1)).current;
  const moving = tone === 'live' && !reduced;
  useEffect(() => {
    if (!moving) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(breath, {
          toValue: 0.35,
          duration: BREATH_MS,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(breath, {
          toValue: 1,
          duration: BREATH_MS,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
      breath.setValue(1);
    };
  }, [moving, breath]);
  const color =
    tone === 'warn' ? theme.status.waiting : tone === 'live' ? theme.status.working : theme.colors.mut;
  return (
    <Animated.View
      style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: color, opacity: moving ? breath : 1 }}
    />
  );
}

/** A soft stretch of colour moving along the track; with Remove animations a still, faint third of it. */
function SweepBar({ color }: { color: string }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const sweep = useRef(new Animated.Value(0)).current;
  const [width, setWidth] = useState(0);
  const moving = !reduced && width > 0;
  useEffect(() => {
    if (!moving) return;
    const loop = Animated.loop(
      Animated.timing(sweep, {
        toValue: 1,
        duration: SWEEP_MS,
        easing: Easing.inOut(Easing.quad),
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => {
      loop.stop();
      sweep.setValue(0);
    };
  }, [moving, sweep]);
  const part = width * 0.35;
  return (
    <View
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={{ height: BAR, borderRadius: BAR / 2, backgroundColor: theme.colors.line2, overflow: 'hidden' }}
    >
      <Animated.View
        style={{
          width: part,
          height: '100%',
          borderRadius: BAR / 2,
          backgroundColor: color,
          opacity: moving ? 0.8 : 0.5,
          transform: moving
            ? [{ translateX: sweep.interpolate({ inputRange: [0, 1], outputRange: [-part, width] }) }]
            : [],
        }}
      />
    </View>
  );
}

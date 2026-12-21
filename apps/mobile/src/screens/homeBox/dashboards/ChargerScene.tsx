/** The car charger's drawing on the phone: the shared shapes as SVG, moving while power runs. */
import {
  CHARGER_FADED,
  CHARGER_SCENE_BOX,
  type ChargerScene,
  chargerSceneShapes,
  type ScenePaint,
  type SceneShape,
} from '@whombat/client/home-box-app';
import type { NativeTheme } from '@whombat/tokens';
import { memo, useEffect, useMemo, useState } from 'react';
import { Animated, Easing, View } from 'react-native';
import Svg, { Circle, Ellipse, G, Path, Rect } from 'react-native-svg';
import { useTheme } from '../../../theme/theme';
import { useReducedMotion } from '../../../ui/useReducedMotion';

const AnimatedPath = Animated.createAnimatedComponent(Path);
const AnimatedRect = Animated.createAnimatedComponent(Rect);

const PULSE_MS = 1_600;
const RUN_MS = 1_800;
/** How bright a cell is as the light passes it, over one turn. */
const RUN = [
  [0, 0.25],
  [0.25, 0.95],
  [0.6, 0.25],
  [1, 0.25],
] as const;

function paintOf(theme: NativeTheme, name: ScenePaint): string {
  if (name in theme.car) return theme.car[name as keyof NativeTheme['car']];
  if (name in theme.chart) return theme.chart[name as keyof NativeTheme['chart']];
  return theme.colors[name as 'ink' | 'ink2' | 'line2' | 'ok' | 'bad'];
}

/** 0 to 1 over and over while something moves, in `ms`. */
function useLoop(ms: number | null): Animated.Value {
  const [value] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (ms === null) return;
    value.setValue(0);
    // The stripes' offset isn't one of the properties the native side can move by itself.
    const loop = Animated.loop(
      Animated.timing(value, {
        toValue: 1,
        duration: ms,
        easing: Easing.linear,
        useNativeDriver: false,
        isInteraction: false,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [ms, value]);
  return value;
}

/** The light through the cells, `turn` of the way behind: the same curve, begun later. */
function runOpacity(loop: Animated.Value, turn: number) {
  const at = (x: number) => {
    const p = (((x - turn) % 1) + 1) % 1;
    for (let i = 1; i < RUN.length; i++) {
      const [x0, y0] = RUN[i - 1] as (typeof RUN)[number];
      const [x1, y1] = RUN[i] as (typeof RUN)[number];
      if (p <= x1) return y0 + ((y1 - y0) * (p - x0)) / (x1 - x0);
    }
    return RUN[0][1];
  };
  const points = [...new Set([0, 1, ...RUN.map(([x]) => (x + turn) % 1)])].sort((a, b) => a - b);
  return loop.interpolate({ inputRange: points, outputRange: points.map(at) });
}

function look(theme: NativeTheme, shape: SceneShape) {
  const { stroke, turn } = shape;
  return {
    fill: shape.fill ? paintOf(theme, shape.fill) : 'none',
    ...(shape.opacity !== undefined && { opacity: shape.opacity }),
    ...(turn && { rotation: turn[0], origin: `${turn[1]}, ${turn[2]}` }),
    ...(stroke && {
      stroke: paintOf(theme, stroke.paint),
      strokeWidth: stroke.width,
      ...(stroke.dash && { strokeDasharray: [...stroke.dash] }),
      ...(stroke.offset !== undefined && { strokeDashoffset: -stroke.offset }),
      ...(stroke.round && { strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }),
    }),
  };
}

function Shape({ shape }: { shape: SceneShape }) {
  const props = look(useTheme(), shape);
  switch (shape.form) {
    case 'path':
      return <Path d={shape.d} {...props} />;
    case 'circle':
      return <Circle cx={shape.cx} cy={shape.cy} r={shape.r} {...props} />;
    case 'ellipse':
      return <Ellipse cx={shape.cx} cy={shape.cy} rx={shape.rx} ry={shape.ry} {...props} />;
    default:
      return (
        <Rect
          x={shape.x}
          y={shape.y}
          width={shape.width}
          height={shape.height}
          rx={shape.r}
          ry={shape.r}
          {...props}
        />
      );
  }
}

/** Without motion a moving part stands still, bright enough to be seen. */
const STILL = { flow: undefined, pulse: 0.6, run: 0.55 } as const;

function Moving({ shape, loops }: { shape: SceneShape; loops: Loops }) {
  const props = look(useTheme(), shape);
  const { move } = shape;
  if (move?.kind === 'flow' && shape.form === 'path') {
    const from = -(shape.stroke?.offset ?? 0);
    return (
      <AnimatedPath
        d={shape.d}
        {...props}
        strokeDashoffset={loops.flow.interpolate({
          inputRange: [0, 1],
          outputRange: [from, from + move.period],
        })}
      />
    );
  }
  if (shape.form !== 'rect' || !move || move.kind === 'flow') return <Shape shape={shape} />;
  const opacity =
    move.kind === 'run'
      ? runOpacity(loops.run, move.turn)
      : loops.pulse.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0.25, 0.95, 0.25] });
  return (
    <AnimatedRect
      x={shape.x}
      y={shape.y}
      width={shape.width}
      height={shape.height}
      rx={shape.r}
      ry={shape.r}
      {...props}
      opacity={opacity}
    />
  );
}

type Loops = Record<'flow' | 'pulse' | 'run', Animated.Value>;

/**
 * The car, its cable and the box on the wall. The words beside it say all of it, so a screen reader passes it by.
 * `still` while nobody sees it: under the sheet, or on a page that isn't in front.
 */
export const ChargerDrawing = memo(function ChargerDrawing({
  scene,
  still = false,
}: {
  scene: ChargerScene;
  still?: boolean;
}) {
  const reduced = useReducedMotion();
  const shapes = useMemo(() => chargerSceneShapes(scene), [scene]);
  const moves = !still && !reduced;
  const flow = shapes.find((s) => s.move?.kind === 'flow')?.move;
  const has = (kind: 'pulse' | 'run') => moves && shapes.some((s) => s.move?.kind === kind);
  const loops: Loops = {
    flow: useLoop(moves && flow?.kind === 'flow' ? Math.round(flow.seconds * 1_000) : null),
    pulse: useLoop(has('pulse') ? PULSE_MS : null),
    run: useLoop(has('run') ? RUN_MS : null),
  };
  const [, , width, height] = CHARGER_SCENE_BOX;
  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: '100%', aspectRatio: width / height }}
      testID="charger-drawing"
    >
      <Svg viewBox={CHARGER_SCENE_BOX.join(' ')} width="100%" height="100%">
        <G opacity={scene.faded ? CHARGER_FADED : 1}>
          {shapes.map((shape) =>
            shape.move && moves ? (
              <Moving key={shape.key} shape={shape} loops={loops} />
            ) : (
              <Shape
                key={shape.key}
                shape={
                  shape.move ? { ...shape, opacity: STILL[shape.move.kind] ?? shape.opacity ?? 1 } : shape
                }
              />
            ),
          )}
        </G>
      </Svg>
    </View>
  );
});

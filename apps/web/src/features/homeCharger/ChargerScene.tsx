/** The shared drawing of the car, its cable and the box on the wall, as SVG in the tokens' colours. */
import {
  CHARGER_FADED,
  CHARGER_SCENE_BOX,
  CHARGER_WIDE_AT,
  CHARGER_WIDE_BOX,
  type ChargerScene,
  type ChargerSource,
  chargerSceneShapes,
  chargerWires,
  type ScenePaint,
  type SceneShape,
} from '@whombat/client/home-box-app';
import { type CSSProperties, useMemo } from 'react';
import s from './HomeCharger.module.css';

/** `carPaintLo` → `var(--car-paint-lo)`, as the tokens write it. */
const paint = (name: ScenePaint) => `var(--${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)})`;

function Shape({ shape }: { shape: SceneShape }) {
  const { stroke, move, turn } = shape;
  const moving =
    move?.kind === 'flow'
      ? {
          '--from': `${-(stroke?.offset ?? 0)}px`,
          '--period': `${move.period}px`,
          '--turn': `${move.seconds}s`,
        }
      : move?.kind === 'run'
        ? { '--behind': `${-move.turn * 1.8}s` }
        : null;
  const look = {
    fill: shape.fill ? paint(shape.fill) : 'none',
    opacity: shape.opacity,
    transform: turn ? `rotate(${turn.join(' ')})` : undefined,
    className: move ? s[move.kind] : undefined,
    style: moving ? (moving as CSSProperties) : undefined,
    ...(stroke && {
      stroke: paint(stroke.paint),
      strokeWidth: stroke.width,
      strokeDasharray: stroke.dash?.join(' '),
      ...(stroke.round && { strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }),
    }),
  };
  switch (shape.form) {
    case 'path':
      return <path d={shape.d} {...look} />;
    case 'circle':
      return <circle cx={shape.cx} cy={shape.cy} r={shape.r} {...look} />;
    case 'ellipse':
      return <ellipse cx={shape.cx} cy={shape.cy} rx={shape.rx} ry={shape.ry} {...look} />;
    default:
      return (
        <rect x={shape.x} y={shape.y} width={shape.width} height={shape.height} rx={shape.r} {...look} />
      );
  }
}

function Drawing({ scene }: { scene: ChargerScene }) {
  const shapes = useMemo(() => chargerSceneShapes(scene), [scene]);
  return (
    <g opacity={scene.faded ? CHARGER_FADED : undefined}>
      {shapes.map((shape) => (
        <Shape key={shape.key} shape={shape} />
      ))}
    </g>
  );
}

export function SceneCard({ scene, className }: { scene: ChargerScene; className?: string | undefined }) {
  return (
    <svg className={className} viewBox={CHARGER_SCENE_BOX.join(' ')} aria-hidden="true" data-charger-scene="">
      <Drawing scene={scene} />
    </svg>
  );
}

/** The drawing with a wire to each row beside it. */
export function SceneWide({
  scene,
  sources,
  className,
}: {
  scene: ChargerScene;
  sources: readonly ChargerSource[];
  className?: string | undefined;
}) {
  const wires = useMemo(() => chargerWires(sources), [sources]);
  return (
    <svg className={className} viewBox={CHARGER_WIDE_BOX.join(' ')} aria-hidden="true">
      {wires.map((shape) => (
        <Shape key={shape.key} shape={shape} />
      ))}
      <g transform={`translate(${CHARGER_WIDE_AT.join(' ')})`}>
        <Drawing scene={scene} />
      </g>
    </svg>
  );
}

/**
 * The drawing on the car charger's card: a car, its cable and the box on the wall, as plain shapes in the colours'
 * names. The web and the phone each turn a shape into their own SVG element, so both draw the same picture. It is
 * decoration for a screen reader: the card's words say all of it.
 */

/** The design tokens' names: the drawing's own (`car…`), the charts' and the theme's. */
export type ScenePaint =
  | 'carPaint'
  | 'carPaintLo'
  | 'carPaintHi'
  | 'carGlass'
  | 'carGlassHi'
  | 'carTyre'
  | 'carRim'
  | 'carWell'
  | 'carCable'
  | 'carWall'
  | 'carLamp'
  | 'carTail'
  | 'carCell'
  | 'carCellOff'
  | 'chart1'
  | 'chart2'
  | 'chart3'
  | 'ink'
  | 'ink2'
  | 'line2'
  | 'ok'
  | 'bad';

/** How a shape moves. With reduced motion it stands still, and still shows the same thing. */
export type SceneMove =
  /** Stripes along the path towards its start, one `period` in `seconds`. */
  | { kind: 'flow'; period: number; seconds: number }
  /** The cell that is filling now. */
  | { kind: 'pulse' }
  /** One light running through the cells, `turn` of the way behind the first. */
  | { kind: 'run'; turn: number };

export type SceneForm =
  | { form: 'path'; d: string }
  | { form: 'rect'; x: number; y: number; width: number; height: number; r: number }
  | { form: 'circle'; cx: number; cy: number; r: number }
  | { form: 'ellipse'; cx: number; cy: number; rx: number; ry: number };

export interface SceneStroke {
  paint: ScenePaint;
  width: number;
  round?: boolean;
  dash?: readonly [number, number];
  /** Where the first dash starts along the path. */
  offset?: number;
}

export type SceneShape = SceneForm & {
  key: string;
  fill?: ScenePaint;
  stroke?: SceneStroke;
  opacity?: number;
  /** Degrees, around a point. */
  turn?: readonly [number, number, number];
  move?: SceneMove;
};

export type SceneLamp =
  | { show: 'bolt' | 'check' | 'sun' | 'warning' | 'off' }
  /** A clock with its hand at the hour it starts, 0 to 24. */
  | { show: 'clock'; hour: number };

/** What the battery's twelve cells say. Home reads no car's battery: they show a goal, or only that it charges. */
export type SceneCells =
  | { show: 'none' }
  | { show: 'full' }
  | { show: 'running' }
  | { show: 'goal'; share: number; filling: boolean };

export interface ScenePower {
  /** Into the car, in watts. */
  watts: number;
  /** Where it comes from. Null when the home doesn't measure it: the stripes are then plain. */
  sources: { sun: number; battery: number; grid: number } | null;
}

export interface ChargerScene {
  /** `none` draws the bay as an empty outline; `hidden` draws no bay at all, when nobody can tell. */
  car: 'here' | 'none' | 'hidden';
  cells: SceneCells;
  lamp: SceneLamp;
  /** Set while power runs through the cable. */
  power: ScenePower | null;
  /** The readings are old: everything stands back. */
  faded: boolean;
}

/** The drawing alone, on the card. */
export const CHARGER_SCENE_BOX = [0, 22, 430, 150.75] as const;
/** The drawing with the wires to where the power comes from, in the modal. */
export const CHARGER_WIDE_BOX = [0, 0, 520, 247.75] as const;
/** Where the drawing stands in the wide one. */
export const CHARGER_WIDE_AT = [4, 75] as const;
export const CHARGER_FADED = 0.5;

const CABLE = 'M284 107C322 104 316 165 346 165C378 165 366 111 397 110';
const LOOSE_CABLE = 'M397 110C408 146 400 165 381 165C358 165 351 142 359 108';
const BODY =
  'M20 152C13 151 10 146 10 139L10 119C10 107 15 101 26 97C42 91 60 87 78 84C97 68 117 55 137 49C160 43 212 42 246 45C263 46.5 279 48 292 51L283 56C293 65 303 77 309 88C313 94 315 99 315.5 106L318 135C318.5 146 314 152 306 152L298 152A31 31 0 0 0 236 152L98 152A31 31 0 0 0 36 152Z';
const WHEELS = [67, 267] as const;
const CELLS = 12;
const CELL_X = 106;
const CELL_STEP = 10.3;

const path = (key: string, d: string, rest: Omit<SceneShape, 'key' | keyof SceneForm>): SceneShape => ({
  key,
  form: 'path',
  d,
  ...rest,
});
const circle = (
  key: string,
  cx: number,
  cy: number,
  r: number,
  rest: Omit<SceneShape, 'key' | keyof SceneForm>,
): SceneShape => ({ key, form: 'circle', cx, cy, r, ...rest });
const round1 = (n: number) => Math.round(n * 10) / 10;

function cells(show: SceneCells): SceneShape[] {
  const filled = show.show === 'goal' ? Math.min(1, Math.max(0, show.share)) * CELLS : 0;
  const whole = Math.floor(filled + 1e-9);
  const out = Array.from({ length: CELLS }, (_, i): SceneShape => {
    const next = show.show === 'goal' && show.filling && i === whole;
    const lit = show.show === 'full' || show.show === 'running' || i < whole || next;
    const move: SceneMove | undefined =
      show.show === 'running'
        ? { kind: 'run', turn: (CELLS - 1 - i) / CELLS }
        : next
          ? { kind: 'pulse' }
          : undefined;
    return {
      key: `cell-${i}`,
      form: 'rect',
      x: round1(CELL_X + i * CELL_STEP),
      y: 130.5,
      width: 8,
      height: 11,
      r: 2,
      fill: lit ? 'carCell' : 'carCellOff',
      ...(move ? { move } : {}),
    };
  });
  if (show.show === 'goal')
    out.push(
      path('goal', `M${round1(CELL_X - 1.15 + CELLS * CELL_STEP)} 128.5v15`, {
        stroke: { paint: 'carLamp', width: 1.5 },
      }),
    );
  return out;
}

function wheel(cx: number): SceneShape[] {
  return [
    circle(`tyre-${cx}`, cx, 147, 25, { fill: 'carTyre' }),
    circle(`rim-${cx}`, cx, 147, 16.5, { fill: 'carRim' }),
    ...[0, 72, 144, 216, 288].map((deg) =>
      path(`spoke-${cx}-${deg}`, `M${cx} 147l-3.2-14.5h6.4z`, {
        fill: 'carPaintLo',
        turn: [deg, cx, 147],
      }),
    ),
    circle(`hub-${cx}`, cx, 147, 4, { fill: 'carTyre' }),
  ];
}

function car(show: SceneCells): SceneShape[] {
  return [
    { key: 'shadow', form: 'ellipse', cx: 164, cy: 173, rx: 158, ry: 4.5, fill: 'ink', opacity: 0.09 },
    path('arches', 'M36 150A31 31 0 0 1 98 150ZM236 150A31 31 0 0 1 298 150Z', { fill: 'carTyre' }),
    path('body', BODY, { fill: 'carPaint' }),
    path(
      'sill',
      'M10 128C22 129 32 133 39.5 141C37 145 36 148 36 152L20 152C13 151 10 146 10 139ZM317.3 128C308 129 300 134 294.5 141C297 145 298 149 298 152L306 152C314 152 318.5 146 318 135ZM97 144h140l-1 8H98z',
      { fill: 'carPaintLo' },
    ),
    path(
      'glass',
      'M93 84C108 71 124 60 141 55.5C163 50.5 214 50 243 53C257 55 272 66 281 78C284 82.5 282.5 85.5 278 85.5L97 87C91 87 90 86.5 93 84Z',
      { fill: 'carGlass' },
    ),
    path('shine', 'M124 86.7L152 53.3C159 52.3 166 51.8 173 51.5L146 86.5Z', {
      fill: 'carGlassHi',
      opacity: 0.5,
    }),
    path('pillars', 'M181 50L184 87M240 51L252 86', { stroke: { paint: 'carPaint', width: 5 } }),
    path('light', 'M30 102C90 92 210 91 311 96', {
      stroke: { paint: 'carPaintHi', width: 2, round: true },
    }),
    path('doors', 'M97 87C95 100 98 114 103 124M184 87L185.5 121M252 86C255 98 250 110 241 121', {
      stroke: { paint: 'carPaintLo', width: 1.5 },
    }),
    path('handles', 'M162 101.5h14M224 101.5h14', {
      stroke: { paint: 'carPaintLo', width: 3, round: true },
    }),
    path('headlight', 'M13.5 107C21 101.5 33 99 45 98.5L40 103.5C31 104 22 106.5 12 111Z', {
      fill: 'carLamp',
    }),
    path('tail', 'M300 84L309 88C313 94 314.8 98 315.3 104L309 103C307 96 304 90 300 84Z', {
      fill: 'carTail',
    }),
    path('mirror', 'M109 82q-9-1-8.5-7 8-2 13 3.5Z', { fill: 'carPaintLo' }),
    { key: 'tray', form: 'rect', x: 101, y: 126, width: 132, height: 20, r: 6.5, fill: 'carWell' },
    ...cells(show),
    ...WHEELS.flatMap(wheel),
    circle('socket', 282, 107, 8, { fill: 'carWell' }),
  ];
}

const LAMP_PAINT = {
  bolt: 'ok',
  check: 'ok',
  sun: 'chart2',
  warning: 'bad',
  clock: 'ink2',
  off: 'line2',
} as const satisfies Record<SceneLamp['show'], ScenePaint>;

function lamp(state: SceneLamp): SceneShape[] {
  const paint = LAMP_PAINT[state.show];
  const line = (key: string, d: string, width = 2.4) =>
    path(key, d, { stroke: { paint, width, round: true } });
  if (state.show === 'sun')
    return [
      circle('lamp', 397, 83, 5, { fill: paint }),
      ...[0, 45, 90, 135, 180, 225, 270, 315].map(
        (deg): SceneShape => ({
          ...line(`ray-${deg}`, 'M397 73.5v-3', 2.6),
          turn: [deg, 397, 83],
        }),
      ),
    ];
  const ring = circle('lamp', 397, 83, 12.5, { stroke: { paint, width: 3 } });
  switch (state.show) {
    case 'bolt':
      return [ring, path('bolt', 'M398.6 75.5l-6 8.5h4l-1.2 6.5 6-8.5h-4z', { fill: paint })];
    case 'check':
      return [ring, line('check', 'M392 83.5l3.5 3.5 6.5-7')];
    case 'warning':
      return [ring, line('warning', 'M397 77.5v6.5M397 88v.2', 2.8)];
    case 'clock': {
      const angle = ((state.hour % 12) * 30 * Math.PI) / 180;
      const x = round1(397 + 5.5 * Math.sin(angle));
      const y = round1(83 - 5.5 * Math.cos(angle));
      return [ring, line('hands', `M397 83V75.5M397 83L${x} ${y}`, 2.2)];
    }
    default:
      return [ring];
  }
}

const PERIOD = 34;
const GAP = 4;
/** Less than this from one source is left out of the drawing: a stripe of it couldn't be seen. */
export const CHARGER_TRICKLE_WATTS = 50;

const SOURCE_PAINT = [
  ['sun', 'chart2'],
  ['battery', 'chart3'],
  ['grid', 'chart1'],
] as const;

/** The stripes in the cable: as long as each source's share, and faster with more power. */
function stripes({ watts, sources }: ScenePower): SceneShape[] {
  const parts: (readonly [string, ScenePaint, number])[] = sources
    ? SOURCE_PAINT.map(([key, paint]) => [key, paint, sources[key]] as const).filter(
        ([, , w]) => w > CHARGER_TRICKLE_WATTS,
      )
    : [];
  if (parts.length === 0) parts.push(['all', 'carCell', watts]);
  const sum = parts.reduce((total, [, , w]) => total + w, 0) || 1;
  const lit = PERIOD - parts.length * GAP;
  const seconds = round1(Math.max(0.7, Math.min(2.6, 11_000 / Math.max(watts, 1))) * 10) / 10;
  let start = 0;
  return parts.map(([key, paint, w]) => {
    const length = round1((w / sum) * lit * (parts.length === 1 ? 0.55 : 1));
    const shape = path(`flow-${key}`, CABLE, {
      stroke: {
        paint,
        width: 3.2,
        dash: [length, round1(PERIOD - length)],
        offset: round1(start),
      },
      move: { kind: 'flow', period: PERIOD, seconds },
    });
    start += length + GAP;
    return shape;
  });
}

const CABLE_STROKE: SceneStroke = { paint: 'carCable', width: 7.5, round: true };

/** Every shape of the drawing, back to front. */
export function chargerSceneShapes(scene: ChargerScene): SceneShape[] {
  const out: SceneShape[] = [];
  if (scene.car === 'here') out.push(...car(scene.cells));
  if (scene.car === 'none') {
    const outline: SceneStroke = { paint: 'line2', width: 2, dash: [5, 6], round: true };
    out.push(
      path('bay', BODY, { stroke: outline }),
      ...WHEELS.map((cx) => circle(`bay-${cx}`, cx, 147, 23, { stroke: outline })),
    );
  }
  out.push(
    path('post', 'M394 124h6v48h-6z', { fill: 'line2' }),
    {
      key: 'box',
      form: 'rect',
      x: 374,
      y: 56,
      width: 46,
      height: 70,
      r: 13,
      fill: 'carWall',
      stroke: { paint: 'line2', width: 1.5 },
    },
    ...lamp(scene.lamp),
    circle('outlet', 397, 110, 6, { fill: 'carWell' }),
  );
  if (scene.car === 'here')
    out.push(path('cable', CABLE, { stroke: CABLE_STROKE }), ...(scene.power ? stripes(scene.power) : []), {
      key: 'plug',
      form: 'rect',
      x: 275,
      y: 99.5,
      width: 26,
      height: 15,
      r: 6.5,
      fill: 'carCable',
    });
  if (scene.car === 'none')
    out.push(
      path('cable', LOOSE_CABLE, { stroke: CABLE_STROKE }),
      { key: 'plug', form: 'rect', x: 352.5, y: 84, width: 14, height: 27, r: 6.5, fill: 'carCable' },
      path('hook', 'M366 92h8', { stroke: { paint: 'line2', width: 4 } }),
    );
  return out;
}

export interface SceneWire {
  paint: ScenePaint;
  watts: number;
}

/** The wires from the box to each row beside the drawing, from top to bottom; the ones in use move towards the box. */
export function chargerWires(rows: readonly SceneWire[]): SceneShape[] {
  return rows.flatMap(({ paint, watts }, i) => {
    const y = round1(((i + 0.5) / rows.length) * CHARGER_WIDE_BOX[3]);
    const d = `M424 166C468 166 470 ${y} 520 ${y}`;
    const rest = path(`wire-${i}`, d, { stroke: { paint: 'line2', width: 2 } });
    if (watts <= CHARGER_TRICKLE_WATTS) return [rest];
    const width = round1(1.8 + Math.min(watts / 1000, 11) * 0.55);
    const seconds = round1(Math.max(0.7, Math.min(4, 6000 / watts)) * 10) / 10;
    return [
      rest,
      path(`wire-${i}-under`, d, { stroke: { paint, width }, opacity: 0.28 }),
      path(`wire-${i}-flow`, d, {
        stroke: { paint, width, dash: [12, 12] },
        move: { kind: 'flow', period: 24, seconds },
      }),
    ];
  });
}

/**
 * A paired Home box's widget on a screen (Whombat home.md HOM-17; the design's kitchen wall screen): its view as the
 * runtime worded it, drawn in the form its cells have room for. One row high it is its big value and a line; higher
 * it adds the rows (a room's lights, the blinds, a room each) and Energy now's figures with where the power comes
 * from. A light that is on is lit in the chart's orange, never a status colour. Where the view carries a device's
 * controls and the screen's host sends them, a light gets its switch, a dimmer and a blind a slider where the
 * row has room (opened big, always), a room's or the climate's set point minus and plus, and a door or gate its Open
 * once the screen is unlocked; while control is paused they show greyed.
 */
import { type CSSProperties, useState, useSyncExternalStore } from 'react';
import { fitFont, rowsThatFit } from './forms';
import {
  ControlLine,
  HomeDoorButton,
  HomeSlider,
  HomeStepper,
  HomeSwitch,
  percentTarget,
  useControl,
  useHomeControls,
} from './HomeboxControls';
import hb from './homebox.module.css';
import type { HomeControlShown, HomeControlTarget, HomeControlValue } from './homeControl';
import { scenesThatFit } from './homeScenes';
import { cx, Glyph, Header, IconTile, keyed, useEnv, useScreenWords } from './parts';
import type {
  DeskHomeboxFigure,
  DeskHomeboxRow,
  DeskHomeboxScene,
  DeskHomeboxShare,
  DeskHomeboxSign,
  DeskHomeboxView,
} from './types';
import s from './widgets.module.css';
import { fillWords } from './words';

/**
 * The header: Home's sign (a door's own for a door, the scenes' for a room's scenes), the widget's title (“Scenes” for a
 * room's scenes, whose room stands beside it), and what it says beside it.
 */
export function HomeboxHeader({ v }: { v: DeskHomeboxView }) {
  const words = useScreenWords().home;
  const env = useEnv();
  const scenes = v.part === 'scenes';
  const drawn = scenes ? !!env.scenes || env.editing : !!env.home || env.editing;
  // Paused: said where the widget's own words stand, so everyone at the screen sees why nothing reacts.
  const paused = v.paused && drawn && hasControls(v) && !v.asOf;
  return (
    <Header
      mark={<IconTile name={scenes ? 'sparkles' : v.show === 'door' ? 'door' : 'home'} />}
      name={scenes ? words.scenes : v.title}
      right={paused ? <span className={hb.pausedTag}>{words.pausedTag}</span> : (v.asOf ?? v.side)}
    />
  );
}

/** The view carries a control: a row's, the set point's, a door's or a scene's button. */
const hasControls = (v: DeskHomeboxView) =>
  !!v.setpoint ||
  !!v.door ||
  (v.rows ?? []).some((r) => r.device && r.controls) ||
  (v.part === 'scenes' && (v.scenes?.length ?? 0) > 0);

const noSubscribe = () => () => {};

/**
 * A scene's button: its name, and for a few seconds after a press how it went (a spinner until the answer, then a tick,
 * or a warning when something didn't report back). Greyed while control is paused or the Home box doesn't answer; in
 * the editor drawn as it will look, but nothing there reacts.
 */
function SceneButton({ scene, live }: { scene: DeskHomeboxScene; live: boolean }) {
  const env = useEnv();
  const words = useScreenWords().home;
  const store = env.scenes;
  const m = useSyncExternalStore(
    store?.subscribe ?? noSubscribe,
    () => store?.moment(scene.scene),
    () => undefined,
  );
  const said =
    m?.phase === 'done'
      ? fillWords(words.sceneSet, { scene: scene.name })
      : m?.phase === 'partly'
        ? fillWords(words.scenePartly, { scene: scene.name })
        : '';
  return (
    <button
      type="button"
      className={cx(hb.press, hb.scene)}
      data-scene={scene.scene}
      data-phase={m?.phase}
      aria-disabled={live || env.editing ? undefined : true}
      aria-busy={m?.phase === 'sent' || undefined}
      tabIndex={env.editing ? -1 : undefined}
      onClick={() => {
        if (live) store?.press(scene.scene);
      }}
    >
      {m?.phase === 'sent' ? (
        <i className={hb.spin} aria-hidden="true" />
      ) : m?.phase === 'done' ? (
        <Glyph name="check" size={18} />
      ) : m?.phase === 'partly' ? (
        <Glyph name="alert" size={18} />
      ) : null}
      <span className={hb.sceneName}>{scene.name}</span>
      <span className={hb.said} aria-live="polite">
        {said}
      </span>
    </button>
  );
}

/**
 * A room's scenes as buttons (its Room widget drawn as them): as many as fit the widget's size, two to a row, four in a
 * wide one; opened big, every one of the room's scenes. A button applies its scene; anywhere else opens it big.
 */
function ScenesBody({ v, w, h, big }: { v: DeskHomeboxView; w: number; h: number; big: boolean }) {
  const env = useEnv();
  const all = v.scenes ?? [];
  const fit = scenesThatFit(w, h);
  const shown = big ? all : all.slice(0, fit.count);
  const columns = big ? (all.length > 8 ? 4 : all.length > 4 && w >= 5 ? 4 : 2) : fit.columns;
  const live = !!env.scenes && !env.editing && !v.paused && !v.asOf;
  return (
    <>
      <HomeboxHeader v={v} />
      {shown.length > 0 ? (
        <div className={s.fill}>
          <div
            className={hb.scenes}
            style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } as CSSProperties}
          >
            {shown.map((scene) => (
              <SceneButton key={scene.scene} scene={scene} live={live} />
            ))}
          </div>
        </div>
      ) : (
        <div className={s.empty}>{v.empty ?? ''}</div>
      )}
    </>
  );
}

/** The big value: “21.8 °C” with “49 %” after it; a word (“Connected”) a little smaller than a figure. */
function Big({ v, width, small }: { v: DeskHomeboxView; width: number; small: boolean }) {
  const big = v.big;
  if (!big) return null;
  const value = big.unit ? `${big.value} ${big.unit}` : big.value;
  const max = big.unit ? (small ? 30 : 34) : small ? 24 : 28;
  const room = Math.max(60, big.rest ? width - 70 : width);
  return (
    <div className={hb.bigRow}>
      <span className={hb.big} style={{ fontSize: fitFont(value, room, max) }}>
        {value}
      </span>
      {big.rest ? <span className={hb.rest}>{big.rest}</span> : null}
    </div>
  );
}

function Row({ r, paused, wide }: { r: DeskHomeboxRow; paused: boolean | undefined; wide: number }) {
  const { drawn } = useHomeControls(paused);
  if (drawn && r.device && r.controls)
    return <ControlRow r={r} device={r.device} paused={paused} wide={wide} />;
  return (
    <div className={s.rw}>
      {r.lit !== undefined ? <span className={hb.light} data-on={r.lit || undefined} /> : null}
      <span className={cx(s.rwL, hb.rowTitle)}>{r.title}</span>
      <span className={hb.value} data-on={r.lit === true || undefined}>
        {r.value}
      </span>
    </div>
  );
}

/** Wider than this, a light's row has room for its dimmer beside its switch; a blind's for its slider. */
const DIMMER_ROW_MIN = 560;
const BLIND_ROW_MIN = 400;

/**
 * A light or a blind with its controls: its value as the device reports it, the word under it while a control waits,
 * a slider where the row has room, and a light's switch.
 */
function ControlRow({
  r,
  device,
  paused,
  wide,
}: {
  r: DeskHomeboxRow;
  device: string;
  paused: boolean | undefined;
  wide: number;
}) {
  const words = useScreenWords().home;
  const { live } = useHomeControls(paused);
  const [drag, setDrag] = useState<number | null>(null);
  const sw: HomeControlTarget | null = r.controls?.on
    ? { device, control: r.controls.on, kind: 'switch', min: 0, max: 1, step: 1 }
    : null;
  const dim = r.controls?.level ? percentTarget(device, r.controls.level, 'dimmer') : null;
  const blind = r.controls?.closed ? percentTarget(device, r.controls.closed, 'blind') : null;
  const swShown = useControl(sw, r.lit ?? null);
  const dimShown = useControl(dim, r.level ?? null);
  const blindShown = useControl(blind, r.closed ?? null);
  const pct = (v: number) => `${Math.round(v)} %`;
  const blindText = (v: number) =>
    v <= 0 ? words.open : v >= 100 ? words.closed : fillWords(words.closedPct, { pct: pct(v) });
  const on = typeof swShown?.value === 'boolean' ? swShown.value : r.lit === true;
  const level = typeof dimShown?.value === 'number' ? dimShown.value : (r.level ?? null);
  const lightText = () =>
    !on ? words.off : level !== null ? fillWords(words.onLevel, { pct: pct(level) }) : words.on;
  // The finger's value while dragging; what the device reported in an answer, before the next read has it; else the
  // runtime's own words.
  const value =
    drag !== null
      ? blind
        ? blindText(drag)
        : pct(drag)
      : blind && typeof blindShown?.value === 'number'
        ? blindText(blindShown.value)
        : !blind && (swShown?.value != null || dimShown?.value != null)
          ? lightText()
          : r.value;
  const lines: [HomeControlShown | null, (v: HomeControlValue) => string][] = [
    [blindShown, (v) => (typeof v === 'number' ? blindText(v) : String(v))],
    [dimShown, (v) => (typeof v === 'number' ? pct(v) : String(v))],
    [swShown, (v) => (v === true ? words.on : words.off)],
  ];
  const [shown, valueText] = lines.find(([x]) => x?.line) ?? [null, String];
  const slider = blind ? wide >= BLIND_ROW_MIN : dim ? wide >= DIMMER_ROW_MIN : false;
  return (
    <div className={cx(s.rw, hb.ctlRow)} data-home-row={device}>
      {r.lit !== undefined ? <span className={hb.light} data-on={on || undefined} /> : null}
      <span className={cx(s.rwL, hb.rowTitle)}>{r.title}</span>
      <span className={hb.valueCol}>
        <span className={hb.value} data-on={(r.lit !== undefined && on) || undefined}>
          {value}
        </span>
        <ControlLine shown={shown} valueText={valueText} />
      </span>
      {slider && dim ? (
        <HomeSlider
          target={dim}
          reported={r.level ?? null}
          shown={dimShown}
          label={fillWords(words.brightness, { name: r.title })}
          valueText={pct}
          live={live}
          lit
          onDrag={setDrag}
        />
      ) : null}
      {slider && blind ? (
        <HomeSlider
          target={blind}
          reported={r.closed ?? null}
          shown={blindShown}
          label={fillWords(words.howFarClosed, { name: r.title })}
          valueText={blindText}
          live={live}
          lit={false}
          onDrag={setDrag}
        />
      ) : null}
      {sw ? (
        <HomeSwitch
          target={sw}
          on={r.lit === true}
          shown={swShown}
          name={r.title}
          live={live}
          paused={paused}
        />
      ) : null}
    </div>
  );
}

/** Minus and plus take about this much beside the big value; a door's Open about this. */
const STEPPER_W = 180;
const DOOR_W = 170;

/** The big value with its control beside it: a room's or the climate's set point, a door's or gate's Open. */
function BigWithControl({
  v,
  width,
  small,
  room,
}: {
  v: DeskHomeboxView;
  width: number;
  small: boolean;
  /** Whether a set point's minus and plus have room beside the big value. */
  room: boolean;
}) {
  const { drawn, live } = useHomeControls(v.paused);
  const sp = v.setpoint;
  const setpoint: HomeControlTarget | null =
    drawn && room && sp
      ? { device: sp.device, control: sp.control, kind: 'setpoint', min: sp.min, max: sp.max, step: sp.step }
      : null;
  const door: HomeControlTarget | null =
    drawn && v.door
      ? { device: v.door.device, control: v.door.open, kind: 'door', min: 0, max: 1, step: 1 }
      : null;
  const spShown = useControl(setpoint, sp?.value ?? null);
  const doorShown = useControl(door, v.door?.isOpen ?? null);
  if (!setpoint && !door) return <Big v={v} width={width} small={small} />;
  const decimals = sp && sp.step < 1 ? 1 : 0;
  const temp = (n: number) => `${n.toFixed(decimals)} ${sp?.unit ?? ''}`.trim();
  return (
    <div className={hb.bigCtl}>
      <Big v={v} width={width - (setpoint ? STEPPER_W : DOOR_W)} small={small} />
      {setpoint ? (
        <span className={hb.valueCol}>
          <HomeStepper
            target={setpoint}
            reported={sp?.value ?? null}
            shown={spShown}
            valueText={temp}
            live={live}
          />
          {spShown?.line && spShown.line.word !== 'waiting' ? (
            <ControlLine shown={spShown} valueText={(x) => (typeof x === 'number' ? temp(x) : String(x))} />
          ) : null}
        </span>
      ) : door && v.door ? (
        <span className={hb.valueCol}>
          <HomeDoorButton
            target={door}
            open={v.door.isOpen ?? null}
            shown={doorShown}
            name={v.title}
            live={live}
          />
          {doorShown?.line && doorShown.line.word !== 'waiting' ? (
            <ControlLine shown={doorShown} valueText={String} />
          ) : null}
        </span>
      ) : null}
    </div>
  );
}

const SIGN_PATHS: Record<DeskHomeboxSign, string> = {
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4',
  battery:
    'M5 7.5h12a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2zM21.5 11v2M6.5 10.5v3M9.5 10.5v3',
  grid: 'M8.5 21 12 3l3.5 18M6 8h12M5 13.5h14M9.4 13.5l5.2 5M14.6 13.5l-5.2 5',
  using: 'M4 11.5 12 5l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5h-5v5H5a1 1 0 0 1-1-1z',
};

function Sign({ sign }: { sign: DeskHomeboxSign }) {
  return (
    <svg
      className={hb.sign}
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={SIGN_PATHS[sign]} />
    </svg>
  );
}

function Figures({ figures, inline }: { figures: DeskHomeboxFigure[]; inline: boolean }) {
  return (
    <div className={cx(hb.figures, inline && hb.figuresInline)}>
      {figures.map((f) => (
        <div key={f.sign} className={hb.figure}>
          <span className={hb.figureLabel}>
            <Sign sign={f.sign} />
            {f.label}
          </span>
          <span className={hb.figureValue}>{f.value}</span>
        </div>
      ))}
    </div>
  );
}

/** Where the power comes from: one bar in parts, the first part's words on the left and the last's on the right. */
function Share({ share }: { share: DeskHomeboxShare }) {
  const parts = share.parts.filter((p) => p.pct > 0);
  const first = share.parts[0];
  const last = share.parts.length > 1 ? share.parts[share.parts.length - 1] : undefined;
  return (
    <div className={hb.share}>
      <span className={hb.shareLabel}>{share.label}</span>
      <div className={hb.bar}>
        {parts.map((p) => (
          <span
            key={p.sign}
            className={hb.part}
            data-sign={p.sign}
            style={{ flexGrow: p.pct } as CSSProperties}
          />
        ))}
      </div>
      <div className={hb.legend}>
        {first ? <span>{first.label}</span> : null}
        {last ? <span>{last.label}</span> : null}
      </div>
    </div>
  );
}

export function HomeboxBody({
  v,
  w,
  h,
  pw,
  ph,
  big = false,
}: {
  v: DeskHomeboxView;
  w: number;
  h: number;
  pw: number;
  ph: number;
  /** Opened big: a room's scenes show every one. */
  big?: boolean | undefined;
}) {
  if (v.part === 'scenes') return <ScenesBody v={v} w={w} h={h} big={big} />;
  return <HomeboxParts v={v} w={w} h={h} pw={pw} ph={ph} />;
}

function HomeboxParts({
  v,
  w,
  h,
  pw,
  ph,
}: {
  v: DeskHomeboxView;
  w: number;
  h: number;
  pw: number;
  ph: number;
}) {
  const rows = v.rows ?? [];
  const width = pw - 36;
  const controls = useHomeControls(v.paused);
  // One row high: the big value and its line, Energy now's first figures, or how many are on and which.
  if (h <= 1) {
    if (v.figures?.length)
      return (
        <>
          <HomeboxHeader v={v} />
          <Figures figures={v.figures.slice(0, w >= 4 ? 4 : 2)} inline />
        </>
      );
    const lit = rows.filter((r) => r.lit).map((r) => r.title);
    const line = v.big
      ? v.line
      : (lit.length > 0 ? lit : rows.map((r) => `${r.title} ${r.value}`)).join(', ');
    // A door's Open takes its line's place when the card has no room for both.
    const doorRow = controls.drawn && !!v.door && ph < 150;
    return (
      <>
        <HomeboxHeader v={v} />
        {v.big ? (
          <BigWithControl v={v} width={width} small room={width >= 400} />
        ) : (
          <div className={hb.big} style={{ fontSize: 24, marginTop: 8 }}>
            {v.side ?? v.empty ?? ''}
          </div>
        )}
        {line && !doorRow ? <div className={s.d}>{line}</div> : null}
      </>
    );
  }
  if (v.figures?.length)
    return (
      <>
        <HomeboxHeader v={v} />
        <Figures figures={v.figures} inline={false} />
        {v.share && ph >= 260 ? <Share share={v.share} /> : null}
      </>
    );
  // The header, the big value and its line take this much; the rows have the rest (a finger high with a control).
  const controlRows = controls.drawn && rows.some((r) => r.device && r.controls);
  const bigCtl = controls.drawn && !!v.big && (!!v.setpoint || !!v.door);
  const used = 54 + (v.big ? (bigCtl ? 58 : 50) : 0) + (v.line ? 26 : 0);
  const max = rowsThatFit(ph, used, controlRows ? 48 : 38);
  return (
    <>
      <HomeboxHeader v={v} />
      <BigWithControl v={v} width={width} small={false} room />
      {v.line ? <div className={cx(s.d, hb.line)}>{v.line}</div> : null}
      {rows.length > 0 ? (
        <div className={cx(s.rows, v.big && hb.rowsLow)}>
          {keyed(rows.slice(0, max), (r) => r.device ?? r.title).map(([key, r]) => (
            <Row key={key} r={r} paused={v.paused} wide={width} />
          ))}
        </div>
      ) : !v.big ? (
        <div className={s.empty}>{v.empty ?? ''}</div>
      ) : null}
    </>
  );
}

/**
 * A Home widget's controls on a screen (docs/decisions/home.md), after the Home section's (docs/design-handoff/
 * home-controls/NOTES.md decisions 3, 4, 14): a tap to switch, a slider for dimming and blinds, minus and plus for the
 * heating, and a door's or gate's Open once the screen is unlocked. The value beside a control says what the device
 * reports; what was asked shows hollow until it does. Each control is its own button over the widget's “open it big”,
 * and a touch on it never turns the page.
 */
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import hb from './homebox.module.css';
import {
  controlKey,
  controlShown,
  type HomeControlShown,
  type HomeControlTarget,
  type HomeControlValue,
  PERCENT,
  snapControl,
  stepControl,
} from './homeControl';
import { cx, useEnv, useScreenWords } from './parts';
import { fillWords } from './words';

const noSubscribe = () => () => {};

/** Whether this screen draws controls (its host sends them, or the editor shows how it will look) and may use them. */
export function useHomeControls(paused: boolean | undefined): { drawn: boolean; live: boolean } {
  const env = useEnv();
  const drawn = !!env.home || env.editing;
  return { drawn, live: !!env.home && !env.editing && !paused };
}

/** One control's moment, and its end once the screen's view reports what was asked. */
export function useControl(
  target: HomeControlTarget | null,
  reported: HomeControlValue | null | undefined,
): HomeControlShown | null {
  const store = useEnv().home;
  const key = target ? controlKey(target) : '';
  const m = useSyncExternalStore(
    store?.subscribe ?? noSubscribe,
    () => (store && key ? store.moment(key) : undefined),
    () => undefined,
  );
  const shown = target ? controlShown(target.kind, m, reported) : null;
  const done = !!m && shown === null;
  useEffect(() => {
    if (done && store && m?.request) store.settle(key, m.request);
  }, [done, store, key, m]);
  return shown;
}

/** “Waiting…”, “On its way to 60 % closed”, “Not confirmed” under a value; a polite live region. */
export function ControlLine({
  shown,
  valueText,
}: {
  shown: HomeControlShown | null;
  valueText: (v: HomeControlValue) => string;
}) {
  const words = useScreenWords().home;
  const line = shown?.line;
  const text = !line
    ? ''
    : line.word === 'onItsWay'
      ? fillWords(words.line.onItsWay, {
          value: shown?.want !== null && shown?.want !== undefined ? valueText(shown.want) : '',
        })
      : words.line[line.word];
  return (
    <span className={cx(hb.ctlLine, line?.warn && hb.ctlWarn)} aria-live="polite">
      {line?.busy ? <i className={hb.spin} aria-hidden="true" /> : null}
      {text}
    </span>
  );
}

/** A switch: orange for a light (the chart orange, as lit lights are). Waiting, outlined with its knob where asked. */
export function HomeSwitch({
  target,
  on,
  shown,
  name,
  live,
  paused,
  lit = true,
}: {
  target: HomeControlTarget;
  on: boolean;
  shown: HomeControlShown | null;
  name: string;
  live: boolean;
  paused: boolean | undefined;
  lit?: boolean;
}) {
  const env = useEnv();
  const words = useScreenWords().home;
  const want = typeof shown?.want === 'boolean' ? shown.want : null;
  const checked = typeof shown?.value === 'boolean' ? shown.value : on;
  return (
    <button
      type="button"
      role="switch"
      className={cx(hb.press, hb.toggle, lit && hb.lit, want !== null && hb.pend)}
      aria-checked={want ?? checked}
      aria-label={name}
      aria-disabled={live ? undefined : true}
      title={paused ? words.paused : undefined}
      tabIndex={env.editing ? -1 : undefined}
      data-control={target.device}
      onClick={() => {
        if (!live) return;
        env.home?.tap(target, !(want ?? checked));
      }}
    />
  );
}

const pctOf = (t: HomeControlTarget, v: number) => ((v - t.min) / (t.max - t.min)) * 100;

/**
 * A slider: its fill is what the device reports, its knob what was asked (hollow and dashed until it is reported). A
 * dimmer sends while dragged, a blind once let go; arrow keys move one step, Page Up and Down ten.
 */
export function HomeSlider({
  target,
  reported,
  shown,
  label,
  valueText,
  live,
  lit,
  onDrag,
}: {
  target: HomeControlTarget;
  reported: number | null;
  shown: HomeControlShown | null;
  label: string;
  valueText: (v: number) => string;
  live: boolean;
  lit: boolean;
  /** The finger's value while dragging (the row words it beside the slider), null when let go. */
  onDrag?: ((v: number | null) => void) | undefined;
}) {
  const env = useEnv();
  const words = useScreenWords().home;
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const dragRef = useRef<number | null>(null);
  const fill = typeof shown?.value === 'number' ? shown.value : (reported ?? target.min);
  const want = typeof shown?.want === 'number' ? shown.want : null;
  const knob = drag ?? want ?? fill;
  const hollow = drag === null && want !== null;
  const setBoth = (v: number | null) => {
    dragRef.current = v;
    setDrag(v);
    onDrag?.(v);
  };
  const valueAt = (clientX: number) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return knob;
    const share = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return snapControl(target, target.min + share * (target.max - target.min));
  };
  const move = (v: number) => {
    setBoth(v);
    if (target.kind === 'dimmer') env.home?.drag(target, v);
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!live) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    move(valueAt(e.clientX));
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (dragRef.current === null) return;
    move(valueAt(e.clientX));
  };
  const letGo = () => {
    const v = dragRef.current;
    if (v === null) return;
    setBoth(null);
    env.home?.release(target, v);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!live) return;
    const by =
      e.key === 'ArrowRight' || e.key === 'ArrowUp'
        ? 1
        : e.key === 'ArrowLeft' || e.key === 'ArrowDown'
          ? -1
          : e.key === 'PageUp'
            ? 10
            : e.key === 'PageDown'
              ? -10
              : e.key === 'Home'
                ? -Infinity
                : e.key === 'End'
                  ? Infinity
                  : 0;
    if (!by) return;
    e.preventDefault();
    const v = Number.isFinite(by)
      ? snapControl(target, knob + by * target.step)
      : by < 0
        ? target.min
        : target.max;
    env.home?.release(target, v);
  };
  return (
    <div
      ref={ref}
      role="slider"
      tabIndex={env.editing ? -1 : 0}
      className={cx(hb.press, hb.slider, lit && hb.lit)}
      aria-label={label}
      aria-valuemin={target.min}
      aria-valuemax={target.max}
      aria-valuenow={knob}
      aria-valuetext={valueText(knob)}
      aria-disabled={live ? undefined : true}
      title={live ? undefined : words.paused}
      data-control={target.device}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={letGo}
      onPointerCancel={letGo}
      onLostPointerCapture={letGo}
      onKeyDown={onKeyDown}
    >
      <span className={hb.track}>
        <i style={{ width: `${pctOf(target, fill)}%` }} />
      </span>
      <span
        className={cx(hb.knob, hollow && hb.knobPend, drag !== null && hb.knobDrag)}
        style={{ left: `${pctOf(target, knob)}%` } as CSSProperties}
        aria-hidden="true"
      />
    </div>
  );
}

/** Minus, the set point, plus: the figure the thermostat reports, grey with a spinner while what was asked waits. */
export function HomeStepper({
  target,
  reported,
  shown,
  valueText,
  live,
}: {
  target: HomeControlTarget;
  reported: number | null;
  shown: HomeControlShown | null;
  valueText: (v: number) => string;
  live: boolean;
}) {
  const env = useEnv();
  const words = useScreenWords().home;
  const want = typeof shown?.want === 'number' ? shown.want : null;
  const value = typeof shown?.value === 'number' ? shown.value : reported;
  const base = want ?? value;
  const press = (by: -1 | 1) => {
    if (!live || base === null) return;
    env.home?.step(target, stepControl(target, base, by));
  };
  const lowest = base !== null && base <= target.min;
  const highest = base !== null && base >= target.max;
  return (
    <span
      className={cx(hb.press, hb.stepper)}
      aria-disabled={live ? undefined : true}
      title={live ? undefined : words.paused}
      data-control={target.device}
    >
      <button
        type="button"
        aria-label={words.lower}
        disabled={!live || lowest || base === null}
        tabIndex={env.editing ? -1 : undefined}
        onClick={() => press(-1)}
      >
        −
      </button>
      <span className={cx(hb.stepFigure, want !== null && hb.stepFigurePend)}>
        {base === null ? '–' : valueText(base)}
        {want !== null ? <i className={hb.spin} aria-hidden="true" /> : null}
      </span>
      <button
        type="button"
        aria-label={words.raise}
        disabled={!live || highest || base === null}
        tabIndex={env.editing ? -1 : undefined}
        onClick={() => press(1)}
      >
        +
      </button>
    </span>
  );
}

/** A door's or gate's Open (or Close): only once the screen is unlocked; locked, it opens the PIN pad. */
export function HomeDoorButton({
  target,
  open,
  shown,
  name,
  live,
}: {
  target: HomeControlTarget;
  open: boolean | null;
  shown: HomeControlShown | null;
  name: string;
  live: boolean;
}) {
  const env = useEnv();
  const words = useScreenWords().home;
  const isOpen = typeof shown?.value === 'boolean' ? shown.value : open;
  const want = typeof shown?.want === 'boolean' ? shown.want : null;
  const locked = !!env.locked;
  const action = locked ? words.unlockToOpen : (want ?? !isOpen) ? words.openDoor : words.closeDoor;
  return (
    <button
      type="button"
      className={cx(hb.press, hb.door, locked && hb.doorLocked, want !== null && hb.doorPend)}
      aria-label={locked ? `${words.unlockToOpen} · ${name}` : fillWords(words.doorName, { action, name })}
      aria-disabled={live && (!locked || env.onUnlock) ? undefined : true}
      tabIndex={env.editing ? -1 : undefined}
      data-control={target.device}
      onClick={() => {
        // Waiting for the door already: a second touch would only ask the same again.
        if (!live || want !== null) return;
        if (locked) env.onUnlock?.();
        else env.home?.tap(target, !isOpen);
      }}
    >
      {locked ? <LockMark /> : want !== null ? <i className={hb.spin} aria-hidden="true" /> : null}
      {action}
    </button>
  );
}

function LockMark() {
  return (
    <svg
      className={hb.doorIcon}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  );
}

/** A row's percent target (a dimmer's brightness or a blind's “how far closed”). */
export function percentTarget(device: string, control: string, kind: 'dimmer' | 'blind'): HomeControlTarget {
  return { device, control, kind, ...PERCENT };
}

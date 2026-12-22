/**
 * Home's controls (docs/design-handoff/home-controls/): a switch, a slider, minus and plus, a blind's Stop and a row
 * of choices, the line under a value and the note under a row, and the card every Home page starts with while control
 * is paused. A control never shows ahead of the device: what was asked stays hollow until the device reports it.
 *
 * From Home API 2.46 a control that would replace someone's choice is held by Home and opens Home's review here, on
 * whichever page it was tapped: only Confirm sends it.
 */

import { Link } from '@tanstack/react-router';
import {
  colourAtPoint,
  colourHex,
  type HomeChoicesView,
  type HomeColourView,
  type HomeControlContext,
  type HomeControlLine,
  type HomeControlNote,
  type HomeControlView,
  type HomePauseCardView,
  type HomeSliderView,
  type HomeStepperView,
  type HomeStopView,
  type HomeSwitchView,
  type HomeValueControlRowView,
  type HomeViewOptions,
  kelvinHex,
  type PairedBox,
  type PauseState,
  pointOfColour,
  roundColour,
  snapToRange,
} from '@whombat/client/home-box';
import { useHomeControl, useHomeControlRefusals } from '@whombat/client/home-box/react';
import { type HeldReviewView, homeRoomWords } from '@whombat/client/home-box-app';
import { useHeldReview } from '@whombat/client/home-box-app/react';
import {
  ArrowLeftRight,
  Blinds,
  type LucideIcon,
  Pause,
  SlidersHorizontal,
  Square,
  TriangleAlert,
} from 'lucide-react';
import {
  type CSSProperties,
  createContext,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { useWebI18n } from '../../i18n/provider';
import { useHomeApi, useHomeBase, useHomeBoxHere } from '../homeBoxApp/context';
import c from './HomeControls.module.css';
import { ReviewSheet } from './HomeRoomPilotSheets';
import styles from './HomeSection.module.css';

type Actions = ReturnType<typeof useHomeControl>;

interface HomeControls {
  ctx: HomeControlContext;
  act: Actions;
}

const NOTHING: Actions = { tap() {}, drag() {}, release() {}, step() {} };
const WATCHING: HomeControls = { ctx: { switching: false, paused: false, reachable: true }, act: NOTHING };

const ControlsContext = createContext<HomeControls>(WATCHING);
/** Whether a provider above already shows Home's review: a page's own provider inside the section's shows none. */
const ReviewAbove = createContext(false);

/**
 * What every Home page's controls share: whether the Home box switches (1.2, `switching`), whether control is paused,
 * whether the Home box answers, who is looking, and one sender, so the pace per device holds across the page.
 */
export function HomeControlsProvider({
  box,
  pause,
  me,
  o,
  children,
}: {
  box: PairedBox;
  pause: PauseState | null | undefined;
  me: string | null;
  /** The home's language and time zone, for Home's review of a held control; the page's language without. */
  o?: HomeViewOptions;
  children: ReactNode;
}) {
  const homeBox = useHomeApi();
  const refusals = useHomeControlRefusals();
  const act = useHomeControl(homeBox, me);
  const switching = box.mode === 'switching';
  const paused = pause?.paused === true;
  const reachable = box.link.state === 'connected';
  const value = useMemo<HomeControls>(
    () => ({ ctx: { switching, paused, reachable, me, refusals }, act }),
    [switching, paused, reachable, me, refusals, act],
  );
  return (
    <ControlsContext.Provider value={value}>
      <HomeHeldReviewHost o={o}>{children}</HomeHeldReviewHost>
    </ControlsContext.Provider>
  );
}

/**
 * Where Home's review of a held control shows for the page inside it, unless a host above already shows it: a page
 * whose own controls aren't Home's (a dashboard away from Home's start) still opens Home's review where it was tapped.
 */
export function HomeHeldReviewHost({
  o,
  children,
}: {
  /** The home's language and time zone, for the review; the page's language without. */
  o?: HomeViewOptions | undefined;
  children: ReactNode;
}) {
  const reviewAbove = useContext(ReviewAbove);
  return (
    <ReviewAbove.Provider value={true}>
      {children}
      {reviewAbove ? null : <HeldReview o={o} />}
    </ReviewAbove.Provider>
  );
}

const NO_FOCUS = { current: null };

/** A blind and its Stop have their own marks. Settings use sliders, switches use power. */
const HELD_MARKS: Partial<Record<HeldReviewView['action'], LucideIcon>> = {
  position: Blinds,
  stop: Square,
  connector: SlidersHorizontal,
};

/**
 * What a screen reader hears on an Ask me setting's Confirm: its title (the button's own word and the device), then the
 * setting and the exact choice the review shows, so the very value is what is confirmed. A held target's Confirm keeps
 * its own word.
 */
const connectorConfirmLabel = (view: HeldReviewView): string | undefined =>
  view.rows ? [view.title, ...view.rows.map(([, value]) => value)].join(' · ') : undefined;

/**
 * Home's review of a control it held (2.46): the current and proposed ends in Home's words, and Confirm; for an Ask me
 * connector setting, the setting and its exact choice instead, which Confirm's name also says. Cancel and Escape leave
 * the other choice as it is and give focus back to the control that was tapped.
 */
function HeldReview({ o: given }: { o: HomeViewOptions | undefined }) {
  const here = useHomeBoxHere();
  const { tag } = useWebI18n();
  const o = useMemo(() => given ?? { locale: tag }, [given, tag]);
  const held = useHeldReview(here?.app ?? null, o);
  if (!held.view) return null;
  return (
    <ReviewSheet
      open
      kind="set"
      icon={HELD_MARKS[held.view.action]}
      view={held.view}
      rows={held.view.rows}
      confirmLabel={connectorConfirmLabel(held.view)}
      busy={held.busy}
      words={homeRoomWords(o.locale)}
      after={NO_FOCUS}
      onClose={held.cancel}
      onConfirm={() => void held.confirm()}
    />
  );
}

export function useHomeControls(): HomeControls {
  return useContext(ControlsContext);
}

/* The pause ------------------------------------------------------------------------------------------------------ */

/**
 * The calm amber card under every Home page's header while control is paused; those who may turn it back on get
 * Settings: the shared Home box's own, or Settings → This Whombat → Whombat Home for a Whombat's own Home.
 */
export function PauseCard({ view }: { view: HomePauseCardView }) {
  const base = useHomeBase();
  return (
    <section className={cx(styles.card, c.pause)} data-home-paused="">
      <span className={cx(styles.ic, c.pauseIcon)} aria-hidden="true">
        <Icon icon={Pause} size={18} />
      </span>
      <div className={c.pauseText}>
        <b className={c.pauseTitle}>{view.title}</b>
        <small className={c.pauseLine}>{view.line}</small>
      </div>
      {view.settings ? (
        <Link
          to={`${base}/settings` as never}
          search={{ section: 'control' } as never}
          className={cx(styles.btn, c.pauseBtn)}
        >
          {view.settings}
        </Link>
      ) : null}
    </section>
  );
}

/* Under a value, under a row ------------------------------------------------------------------------------------- */

/** The line under a value: waiting, on its way, not confirmed, refused. A polite live region, there even when empty. */
export function ControlLineText({ line, fallback }: { line: HomeControlLine | null; fallback?: ReactNode }) {
  return (
    <small className={cx(c.line, line?.warn && c.warn)} aria-live="polite" data-home-control-line="">
      {line ? (
        <>
          {line.busy ? <span className={c.spin} aria-hidden="true" /> : null}
          {line.text}
        </>
      ) : (
        fallback
      )}
    </small>
  );
}

/** The note under a row: something else changed what Whombat set, or the device didn't report back. */
export function ControlNoteText({ note }: { note: HomeControlNote }) {
  return (
    <p className={cx(c.note, note.kind === 'not_confirmed' && c.noteWarn)} data-home-control-note={note.kind}>
      <Icon icon={note.kind === 'not_confirmed' ? TriangleAlert : ArrowLeftRight} size={15} />
      <span>{note.text}</span>
    </p>
  );
}

/** Why a greyed control can't be used, read with its name. */
function Why({ id, text }: { id: string; text: string | null }) {
  return text ? (
    <span id={id} className={c.srOnly}>
      {text}
    </span>
  ) : null;
}

/* The controls --------------------------------------------------------------------------------------------------- */

export function ControlView({ control }: { control: HomeControlView }) {
  switch (control.kind) {
    case 'switch':
      return <ControlSwitch view={control} />;
    case 'slider':
      return <ControlSlider view={control} />;
    case 'stepper':
      return <ControlStepper view={control} />;
    case 'choices':
      return <ControlChoices view={control} />;
    case 'colour':
      return <ControlColour view={control} />;
  }
}

/** On or off: lit orange for a light, green for anything else; outlined with a hollow knob while it waits. */
export function ControlSwitch({ view }: { view: HomeSwitchView }) {
  const { act } = useHomeControls();
  const whyId = useId();
  const shown = view.want ?? view.on;
  return (
    <>
      <button
        type="button"
        role="switch"
        className={cx(c.toggle, view.lit && c.lit, view.want !== null && c.pend)}
        aria-checked={shown}
        aria-label={view.label}
        aria-busy={view.want !== null || undefined}
        aria-disabled={view.disabled || undefined}
        aria-describedby={view.disabled ? whyId : undefined}
        data-home-control="switch"
        data-home-control-value={view.target.value}
        onClick={() => {
          if (!view.disabled) act.tap(view.target, !shown);
        }}
      />
      <Why id={whyId} text={view.disabledWhy} />
    </>
  );
}

const PAGE_STEPS = 10;

/**
 * A slider: the fill says what the device reports, the knob what was asked (hollow and dashed until the device says
 * so). While a finger holds it, fill and knob follow the finger and a bubble says the figure. A light sends while it is
 * dragged (paced), anything else once, when let go. Arrow keys move it one step, Page Up and Down ten, sent as a let-go.
 */
export function ControlSlider({ view }: { view: HomeSliderView }) {
  const { act } = useHomeControls();
  const whyId = useId();
  const track = useRef<HTMLSpanElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const { min, max, step } = view.range;
  const pos = (v: number) => (max > min ? ((v - min) / (max - min)) * 100 : 0);
  const knob = drag ?? view.want ?? view.now;
  const at = (e: PointerEvent) => {
    const box = track.current?.getBoundingClientRect();
    if (!box || box.width === 0) return view.now;
    const share = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    return snapToRange(view.range, min + share * (max - min));
  };
  const move = (v: number) => {
    setDrag(v);
    if (view.live) act.drag(view.target, v);
  };
  const onKey = (e: KeyboardEvent) => {
    if (view.disabled) return;
    const from = view.want ?? view.now;
    const by: Record<string, number> = {
      ArrowRight: step,
      ArrowUp: step,
      ArrowLeft: -step,
      ArrowDown: -step,
      PageUp: step * PAGE_STEPS,
      PageDown: -step * PAGE_STEPS,
    };
    let next: number | null = null;
    if (e.key in by) next = snapToRange(view.range, from + (by[e.key] as number));
    else if (e.key === 'Home') next = min;
    else if (e.key === 'End') next = max;
    if (next === null) return;
    e.preventDefault();
    if (next !== from) act.release(view.target, next);
  };
  return (
    <>
      <span
        className={cx(c.slider, view.lit && c.lit, view.track && c.warmth)}
        role="slider"
        tabIndex={0}
        aria-label={view.label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={view.now}
        aria-valuetext={view.textOf(view.now)}
        aria-disabled={view.disabled || undefined}
        aria-describedby={view.disabled ? whyId : undefined}
        data-home-control="slider"
        data-home-control-value={view.target.value}
        onKeyDown={onKey}
        onPointerDown={(e) => {
          if (view.disabled || e.button !== 0) return;
          e.preventDefault();
          (e.currentTarget as HTMLElement).focus();
          e.currentTarget.setPointerCapture?.(e.pointerId);
          move(at(e));
        }}
        onPointerMove={(e) => {
          if (drag === null) return;
          const v = at(e);
          if (v !== drag) move(v);
        }}
        onPointerUp={(e) => {
          if (drag === null) return;
          const v = at(e);
          setDrag(null);
          act.release(view.target, v);
        }}
        onPointerCancel={() => {
          if (drag === null) return;
          const v = drag;
          setDrag(null);
          act.release(view.target, v);
        }}
      >
        <span
          ref={track}
          className={c.track}
          style={
            view.track ? { background: `linear-gradient(to right, ${view.track.join(', ')})` } : undefined
          }
        >
          {view.track ? null : <i style={{ width: `${pos(drag ?? view.now)}%` }} />}
        </span>
        {drag !== null ? (
          <span className={c.bubble} style={{ left: `${pos(drag)}%` }} aria-hidden="true">
            {view.textOf(drag)}
          </span>
        ) : null}
        <span
          className={cx(c.knob, drag !== null ? c.dragging : view.want !== null && c.pendKnob)}
          style={{ left: `${pos(knob)}%` }}
          aria-hidden="true"
        />
      </span>
      <Why id={whyId} text={view.disabledWhy} />
    </>
  );
}

/** Minus and plus around a set point: each tap one step, within the range; the figure waits grey until reported. */
export function ControlStepper({ view }: { view: HomeStepperView }) {
  const { act } = useHomeControls();
  return <Stepper view={view} onStep={(by) => act.step(view.target, view.want ?? view.now, by)} />;
}

export function Stepper({ view, onStep }: { view: HomeStepperView; onStep: (by: -1 | 1) => void }) {
  const whyId = useId();
  const shown = view.want ?? view.now;
  const { min, max } = view.range;
  return (
    // biome-ignore lint/a11y/useSemanticElements: minus, the figure and plus as one named control, not a form's fieldset
    <span
      className={c.stepper}
      role="group"
      aria-label={view.label}
      aria-disabled={view.disabled || undefined}
      aria-describedby={view.disabled ? whyId : undefined}
      data-home-control="stepper"
      data-home-control-value={view.target.value}
    >
      <button
        type="button"
        aria-label={view.lowerLabel}
        disabled={view.disabled || shown <= min}
        onClick={() => onStep(-1)}
      >
        −
      </button>
      <span className={cx(c.figure, view.want !== null && c.pendFigure)} aria-live="polite">
        {view.textOf(shown)}
        {view.want !== null ? <span className={c.spin} aria-hidden="true" /> : null}
      </span>
      <button
        type="button"
        aria-label={view.raiseLabel}
        disabled={view.disabled || shown >= max}
        onClick={() => onStep(1)}
      >
        +
      </button>
      <Why id={whyId} text={view.disabledWhy} />
    </span>
  );
}

/** A blind's Stop: it stops where it is. */
export function ControlStop({ view }: { view: HomeStopView }) {
  const { act } = useHomeControls();
  const whyId = useId();
  return (
    <>
      <button
        type="button"
        className={cx(c.stop, view.moving && c.moving)}
        aria-label={view.label}
        aria-disabled={view.disabled || undefined}
        aria-describedby={view.disabled ? whyId : undefined}
        data-home-control="stop"
        onClick={() => {
          if (!view.disabled) act.tap(view.target, view.word);
        }}
      >
        <Icon icon={Square} size={11} />
      </button>
      <Why id={whyId} text={view.disabledWhy} />
    </>
  );
}

/** A few states, the current one dark. A choice that cuts power (the inverter's Off) asks once first. */
export function ControlChoices({ view }: { view: HomeChoicesView }) {
  const { act } = useHomeControls();
  const whyId = useId();
  const [asking, setAsking] = useState<HomeChoicesView['options'][number] | null>(null);
  const shown = view.want ?? view.now;
  const choose = (state: string) => {
    if (!view.disabled && state !== shown) act.tap(view.target, state);
  };
  return (
    <>
      <span
        className={c.choices}
        role="radiogroup"
        aria-label={view.label}
        aria-disabled={view.disabled || undefined}
        aria-describedby={view.disabled ? whyId : undefined}
        data-home-control="choices"
        data-home-control-value={view.target.value}
      >
        {view.options.map((option) => (
          // biome-ignore lint/a11y/useSemanticElements: a segmented row of choices, as the app's segmented controls
          <button
            key={option.state}
            type="button"
            role="radio"
            aria-checked={option.state === shown}
            className={cx(option.state === view.want && c.pendChoice)}
            onClick={() => {
              if (view.disabled || option.state === shown) return;
              if (option.asks) setAsking(option);
              else choose(option.state);
            }}
          >
            {option.label}
          </button>
        ))}
      </span>
      <Why id={whyId} text={view.disabledWhy} />
      <Modal open={asking !== null} onOpenChange={(open) => !open && setAsking(null)}>
        {asking?.asks ? (
          <>
            <ModalTitle className={c.askTitle}>{asking.asks.title}</ModalTitle>
            <p className={c.askText}>{asking.asks.text}</p>
            <div className={c.askActs}>
              <button type="button" className={styles.btn} onClick={() => setAsking(null)}>
                {asking.asks.cancel}
              </button>
              <button
                type="button"
                className={cx(styles.btn, c.askConfirm)}
                onClick={() => {
                  choose(asking.state);
                  setAsking(null);
                }}
              >
                {asking.asks.confirm}
              </button>
            </div>
          </>
        ) : null}
      </Modal>
    </>
  );
}

/* A light's colour --------------------------------------------------------------------------------------------- */

/** The colour disc's hues, red at the right going anticlockwise, as `colourAtPoint` reads it. */
const WHEEL = `conic-gradient(from 90deg, ${[0, 300, 240, 180, 120, 60, 0].map((h) => `hsl(${h} 100% 50%)`).join(', ')})`;
const HUES = `linear-gradient(to right, ${[0, 60, 120, 180, 240, 300, 360].map((h) => `hsl(${h} 100% 50%)`).join(', ')})`;
const STEP_HUE = 5;

/**
 * A light's colour on a row or a device's page: a swatch of what it reports (hollow while what was asked waits) that
 * opens the colour disc, and with `warmth` the colour temperature slider under it (a room's row). A white light with a
 * colour temperature only (`view` null) opens the slider alone, its swatch the white it gives.
 */
export function ControlColour({
  view,
  warmth,
}: {
  view: HomeColourView | null;
  warmth?: HomeSliderView | null;
}) {
  const whyId = useId();
  const panelId = useId();
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  // Open, it closes on a click outside it or on Escape, back on its swatch.
  useEffect(() => {
    if (!open) return;
    // A light low on the page opens its panel below the fold: bring it into view.
    panel.current?.scrollIntoView?.({ block: 'nearest' });
    const outside = (e: globalThis.PointerEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const lead = view ?? warmth;
  if (!lead) return null;
  const hex = view ? view.hex : warmth ? kelvinHex(warmth.want ?? warmth.now) : null;
  const pending = view ? view.want !== null : warmth?.want !== null;
  return (
    <span ref={wrap} className={c.colourWrap}>
      <button
        ref={button}
        type="button"
        className={cx(c.swatch, pending && c.pendSwatch)}
        style={hex ? { background: hex } : undefined}
        aria-label={view ? `${view.pickLabel}: ${view.label}` : lead.label}
        aria-expanded={open}
        aria-controls={panelId}
        aria-disabled={lead.disabled || undefined}
        aria-describedby={lead.disabled ? whyId : undefined}
        data-home-control="colour"
        data-home-control-value={lead.target.value}
        onClick={() => {
          if (!lead.disabled) setOpen((v) => !v);
        }}
      />
      <Why id={whyId} text={lead.disabledWhy} />
      {open && !lead.disabled ? (
        <div ref={panel} id={panelId} className={c.colourPanel} data-home-colour-panel="">
          {view ? <ColourPicker view={view} /> : null}
          {warmth ? (
            <div className={c.colourRange}>
              <span>{warmth.textOf(warmth.want ?? warmth.now)}</span>
              <ControlSlider view={warmth} />
            </div>
          ) : null}
        </div>
      ) : null}
    </span>
  );
}

/**
 * The colour disc, with a slider each for colour and strength for the keyboard. Dragging sends as a dimmer does,
 * paced, and once more when let go.
 */
function ColourPicker({ view }: { view: HomeColourView }) {
  const { act } = useHomeControls();
  const disc = useRef<HTMLSpanElement>(null);
  const [drag, setDrag] = useState<{ hue: number; saturation: number } | null>(null);
  const shown = drag ?? view.want ?? view.now ?? { hue: 0, saturation: 0 };
  const at = (e: PointerEvent) => {
    const box = disc.current?.getBoundingClientRect();
    if (!box || box.width === 0) return shown;
    return colourAtPoint((e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height);
  };
  const move = (next: { hue: number; saturation: number }) => {
    setDrag(next);
    act.drag(view.target, next);
  };
  const letGo = (next: { hue: number; saturation: number }) => {
    setDrag(null);
    act.release(view.target, roundColour(next));
  };
  const knob = pointOfColour(shown);
  return (
    <>
      <span
        ref={disc}
        className={c.disc}
        style={{ background: `radial-gradient(closest-side, hsl(0 0% 100%), hsl(0 0% 100% / 0)), ${WHEEL}` }}
        aria-hidden="true"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture?.(e.pointerId);
          move(at(e));
        }}
        onPointerMove={(e) => {
          if (drag !== null) move(at(e));
        }}
        onPointerUp={(e) => {
          if (drag !== null) letGo(at(e));
        }}
        onPointerCancel={() => {
          if (drag !== null) letGo(drag);
        }}
      >
        <span
          className={c.discKnob}
          style={{ left: `${knob.x * 100}%`, top: `${knob.y * 100}%`, background: colourHex(shown) }}
        />
      </span>
      <div className={c.colourSliders}>
        <label className={c.colourRange}>
          <span>{view.hueLabel}</span>
          <input
            type="range"
            min={0}
            max={359}
            step={STEP_HUE}
            value={Math.round(shown.hue) % 360}
            style={{ '--strip': HUES } as CSSProperties}
            onChange={(e) => move({ ...shown, hue: Number(e.target.value) })}
            onPointerUp={() => {
              if (drag !== null) letGo(drag);
            }}
            onKeyUp={() => {
              if (drag !== null) letGo(drag);
            }}
          />
        </label>
        <label className={c.colourRange}>
          <span>{view.saturationLabel}</span>
          <input
            type="range"
            min={0}
            max={100}
            step={STEP_HUE}
            value={Math.round(shown.saturation)}
            style={
              {
                '--strip': `linear-gradient(to right, hsl(0 0% 100%), ${colourHex({ hue: shown.hue, saturation: 100 })})`,
              } as CSSProperties
            }
            onChange={(e) => move({ ...shown, saturation: Number(e.target.value) })}
            onPointerUp={() => {
              if (drag !== null) letGo(drag);
            }}
            onKeyUp={() => {
              if (drag !== null) letGo(drag);
            }}
          />
        </label>
      </div>
    </>
  );
}

/* A value's row: a device's Set it here, Energy ------------------------------------------------------------------ */

/**
 * One writable value as a row: its name (and the range in words), what it reads now with its line, who set it last,
 * its control, and a note under it. `name`, `sub`, `value` and `valueSub` take the place of the view's own words where a
 * card says it its way (the charger's Charging row).
 */
export function ValueControlRow({
  row,
  first,
  name,
  sub,
  value,
  valueSub,
}: {
  row: HomeValueControlRowView;
  first: boolean;
  name?: string;
  sub?: string | null;
  value?: string | null;
  valueSub?: string | null;
}) {
  const control = row.control;
  const shownValue = value !== undefined ? value : row.value;
  const under = sub !== undefined ? sub : row.range;
  const wide = control.kind === 'slider' || control.kind === 'choices';
  return (
    <div className={cx(styles.lr, c.dev, first && styles.first)} data-home-control-row={row.id}>
      <div className={cx(styles.tx, c.valueName)}>
        <b>{name ?? row.name}</b>
        {under ? <small>{under}</small> : null}
      </div>
      {row.sub ? <span className={c.lastSet}>{row.sub}</span> : null}
      <div className={cx(styles.val, c.val)} data-home-value={row.id}>
        {shownValue}
        <ControlLineText line={row.line} fallback={valueSub ?? null} />
      </div>
      <div className={cx(c.slot, !wide && c.inline)}>
        <ControlView control={control} />
      </div>
      {row.note ? <ControlNoteText note={row.note} /> : null}
    </div>
  );
}

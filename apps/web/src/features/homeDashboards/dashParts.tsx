/**
 * The small pieces every dashboard section draws with, as Home's Rooms and room page draw them (HOM-287): a heading
 * with its count, a card's head with the kind's icon, a room's facts, the switch, the slider, today's line and the Stop
 * of a blind. A light that is on shows only in the chart orange; there is no per-page colour.
 */
import type { HomeFactView } from '@whombat/client/home-box';
import type { DashSpark } from '@whombat/client/home-box-app';
import type { LucideIcon } from 'lucide-react';
import { type KeyboardEvent, type PointerEvent, type ReactNode, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { FACT_ICONS } from '../homeBox/HomeRooms';
import s from './HomeDashboards.module.css';

/** A heading as Rooms' floors have it: the title in sentence case, a muted count, an action at its end. */
export function Heading({
  children,
  count,
  end,
}: {
  children?: ReactNode;
  count?: ReactNode;
  end?: ReactNode;
}) {
  return (
    <div className={s.hd}>
      {children ? <h2>{children}</h2> : null}
      {count ? <span>{count}</span> : null}
      {end ? <span className={s.end}>{end}</span> : null}
    </div>
  );
}

/** A card's head, as a room page's cards have it: the kind's icon (lit while a light is on), the title, a line, an end. */
export function CardHead({
  icon,
  title,
  sub,
  end,
  lit = false,
}: {
  icon: LucideIcon;
  title: string;
  sub?: string | null;
  end?: ReactNode;
  lit?: boolean;
}) {
  return (
    <div className={s.ch}>
      <span className={cx(s.ic, lit && s.lit)} aria-hidden="true">
        <Icon icon={icon} size={18} />
      </span>
      <div className={s.chText}>
        <h3>{title}</h3>
        {sub ? <small>{sub}</small> : null}
      </div>
      {end ? <div className={s.chEnd}>{end}</div> : null}
    </div>
  );
}

/** A room's facts as Rooms draws them, each with its small icon; a light that is on has its bulb in the chart orange. */
export function Facts({ facts }: { facts: readonly HomeFactView[] }) {
  if (facts.length === 0) return null;
  return (
    <span className={s.facts}>
      {facts.map((f) => (
        <span
          key={f.key}
          className={cx(
            s.fact,
            f.tone === 'on' && s.factOn,
            f.tone === 'em' && s.factEm,
            f.tone === 'warn' && s.factWarn,
          )}
        >
          <Icon icon={FACT_ICONS[f.icon]} size={15} />
          {f.text}
        </span>
      ))}
    </span>
  );
}

/** A switch: the app's green, or the chart orange for a light. */
export function DashSwitch({
  on,
  label,
  lit = false,
  disabled = false,
  onChange,
}: {
  on: boolean;
  label: string;
  lit?: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={cx(s.toggle, lit && s.toggleLit)}
      disabled={disabled}
      onClick={() => onChange(!on)}
    />
  );
}

/**
 * A slider as a room page has it: a light's brightness 0–100 in the chart orange, or a plain one (the charger's
 * current). Dragged or moved with the keys, sent once when let go.
 */
export function DashSlider({
  value,
  min = 0,
  max = 100,
  step = 1,
  label,
  valueText,
  lit = true,
  disabled = false,
  onSet,
}: {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  label: string;
  /** Spoken: `80 %`, `16 A`. */
  valueText: (v: number) => string;
  lit?: boolean;
  disabled?: boolean;
  onSet: (value: number) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const span = Math.max(step, max - min);
  const snap = (v: number) => Math.min(max, Math.max(min, Math.round((v - min) / step) * step + min));
  const shown = drag ?? snap(value);
  const pct = ((shown - min) / span) * 100;
  // An arrow moves about a twentieth of the way (5 % of a light), Page Up and Down twice that.
  const keyStep = Math.max(step, Math.round(span / 20 / step) * step);
  const at = (e: PointerEvent) => {
    const box = track.current?.getBoundingClientRect();
    if (!box || box.width === 0) return shown;
    return snap(min + Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * span);
  };
  const onKey = (e: KeyboardEvent) => {
    if (disabled) return;
    const by: Record<string, number> = {
      ArrowRight: keyStep,
      ArrowUp: keyStep,
      ArrowLeft: -keyStep,
      ArrowDown: -keyStep,
      PageUp: keyStep * 2,
      PageDown: -keyStep * 2,
    };
    let next: number | null = null;
    if (e.key in by) next = snap(shown + (by[e.key] as number));
    else if (e.key === 'Home') next = min;
    else if (e.key === 'End') next = max;
    if (next === null) return;
    e.preventDefault();
    if (next !== shown) onSet(next);
  };
  return (
    <div className={s.slot}>
      <div
        className={cx(s.slider, !lit && s.sliderPlain)}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={shown}
        aria-valuetext={valueText(shown)}
        aria-disabled={disabled || undefined}
        data-dash-dimmer=""
        onKeyDown={onKey}
        onPointerDown={(e) => {
          if (disabled || e.button !== 0) return;
          e.preventDefault();
          e.currentTarget.focus();
          e.currentTarget.setPointerCapture?.(e.pointerId);
          setDrag(at(e));
        }}
        onPointerMove={(e) => {
          if (drag !== null) setDrag(at(e));
        }}
        onPointerUp={(e) => {
          if (drag === null) return;
          const v = at(e);
          setDrag(null);
          if (v !== snap(value)) onSet(v);
        }}
        onPointerCancel={() => setDrag(null)}
      >
        <div ref={track} className={s.track}>
          <i style={{ width: `${pct}%` }} />
        </div>
        <b className={s.knob} style={{ left: `${pct}%` }} />
      </div>
    </div>
  );
}

const SPARK_W = 240;
const SPARK_H = 32;

/** Today's line, drawn up to now with a soft fill under it and the rest of the day dotted. */
export function Spark({ spark, color }: { spark: DashSpark; color: string }) {
  const pts = spark.points.map(([x, y]) => [x * SPARK_W, SPARK_H - 3 - y * (SPARK_H - 8)] as const);
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (!first || !last) return null;
  const d = `M${pts.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' L')}`;
  return (
    <svg
      className={s.spark}
      viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <path
        d={`${d} L${last[0].toFixed(1)} ${SPARK_H} L${first[0].toFixed(1)} ${SPARK_H} Z`}
        fill={color}
        opacity={0.1}
      />
      <path
        d={d}
        fill="none"
        stroke={color}
        strokeWidth={1.75}
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <line
        x1={last[0]}
        y1={SPARK_H}
        x2={SPARK_W}
        y2={SPARK_H}
        stroke="var(--line2)"
        strokeDasharray="2 3"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/** The ■ of a blind's Stop. */
export function StopMark() {
  return <i className={s.stop} aria-hidden="true" />;
}

/** A link to a page reads that page ahead as the pointer, the keyboard or a finger gets to it. */
export function readsAhead(prefetch: ((key: string) => void) | undefined, key: string) {
  if (!prefetch) return {};
  const go = () => prefetch(key);
  return { onMouseEnter: go, onFocus: go, onPointerDown: go };
}

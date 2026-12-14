/**
 * The small pieces every dashboard section draws with: a page's icon by meaning, the icon tile in an accent, the
 * switch and the dimmer in the mock's sizes, today's line and the section label.
 */
import type { DashAccentToken, DashboardIcon, DashSpark } from '@whombat/client/home-box-app';
import {
  Armchair,
  Baby,
  Bath,
  BatteryMedium,
  Bed,
  Blinds,
  Briefcase,
  Camera,
  Car,
  CarFront,
  ChefHat,
  Clapperboard,
  Cpu,
  DoorOpen,
  Droplet,
  Droplets,
  Dumbbell,
  EvCharger,
  Fan,
  Fence,
  Flame,
  Flower2,
  Footprints,
  Gamepad2,
  House,
  Lamp,
  LampDesk,
  Lightbulb,
  Lock,
  type LucideIcon,
  Monitor,
  Moon,
  Package,
  Plug,
  Shield,
  ShowerHead,
  Snowflake,
  Sofa,
  SolarPanel,
  Sparkles,
  Spotlight,
  Sprout,
  Sun,
  Tent,
  Thermometer,
  Toilet,
  TreePine,
  Trees,
  Users,
  Utensils,
  Warehouse,
  WashingMachine,
  Waves,
  Wrench,
  Zap,
} from 'lucide-react';
import { type KeyboardEvent, type PointerEvent, type ReactNode, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import s from './HomeDashboards.module.css';

/** Each page icon the contract names, from the app's own icon set. */
export const DASH_ICONS: Record<DashboardIcon, LucideIcon> = {
  home: House,
  sofa: Sofa,
  kitchen: ChefHat,
  dining: Utensils,
  bed: Bed,
  kids: Baby,
  bath: Bath,
  shower: ShowerHead,
  toilet: Toilet,
  office: Briefcase,
  desk: Monitor,
  stairs: Footprints,
  hall: DoorOpen,
  door: DoorOpen,
  gate: Fence,
  garage: Warehouse,
  carport: CarFront,
  car: Car,
  charger: EvCharger,
  pool: Waves,
  gym: Dumbbell,
  cinema: Clapperboard,
  game: Gamepad2,
  laundry: WashingMachine,
  storage: Package,
  tools: Wrench,
  technical: Cpu,
  garden: Flower2,
  tree: TreePine,
  greenhouse: Sprout,
  shed: Tent,
  horse: Fence,
  outdoor: Trees,
  terrace: Armchair,
  sun: Sun,
  moon: Moon,
  bolt: Zap,
  battery: BatteryMedium,
  plug: Plug,
  solar: SolarPanel,
  thermometer: Thermometer,
  flame: Flame,
  snowflake: Snowflake,
  fan: Fan,
  water: Droplets,
  drop: Droplet,
  light: Lightbulb,
  lamp: Lamp,
  spot: Spotlight,
  strip: LampDesk,
  blinds: Blinds,
  curtain: Blinds,
  lock: Lock,
  shield: Shield,
  camera: Camera,
  people: Users,
};

export const SCENE_ICON = Sparkles;

const ACCENT_CLASS: Record<DashAccentToken, string | undefined> = {
  chart1: s.chart1,
  chart2: s.chart2,
  chart3: s.chart3,
  chart4: s.chart4,
  cyan: s.cyan,
  bad: s.bad,
  ink2: s.ink2,
};

/** The class that sets a page's accent on its icon tile, the current pill and the current bar item. */
export function accentClass(accent: DashAccentToken): string | undefined {
  return ACCENT_CLASS[accent];
}

/** An icon tile: 40px, 34px (`sm`) or 52px (`lg`, with a lit dot when `dot`); `off` draws it quiet. */
export function Aic({
  icon,
  accent,
  size = 'md',
  off = false,
  dot = false,
  tone,
}: {
  icon: LucideIcon;
  accent?: DashAccentToken;
  size?: 'sm' | 'md' | 'lg';
  off?: boolean;
  dot?: boolean;
  tone?: 'ok' | 'warn';
}) {
  return (
    <span
      className={cx(
        s.aic,
        size === 'sm' && s.aicSm,
        size === 'lg' && s.aicLg,
        off && s.aicOff,
        accent && accentClass(accent),
        tone === 'ok' && s.accOk,
        tone === 'warn' && s.accWarn,
      )}
      aria-hidden="true"
    >
      <Icon icon={icon} size={size === 'lg' ? 24 : size === 'sm' ? 17 : 19} />
      {dot ? <i className={s.dot} /> : null}
    </span>
  );
}

/** A small upper-case label above a section, with something on its right when there is. */
export function SectionLabel({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <h2 className={s.sl}>
      {children}
      {right ? <span className={s.r}>{right}</span> : null}
    </h2>
  );
}

/** The mock's switch: green, or the lit orange for a light. */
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

const PAGE_STEP = 10;

/** A dimmer, 0–100: dragged or moved with the keys, sent once when let go. */
export function DashDimmer({
  level,
  on,
  label,
  disabled = false,
  onSet,
}: {
  level: number;
  on: boolean;
  label: string;
  disabled?: boolean;
  onSet: (level: number) => void;
}) {
  const track = useRef<HTMLSpanElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const shown = drag ?? (on ? level : 0);
  const at = (e: PointerEvent) => {
    const box = track.current?.getBoundingClientRect();
    if (!box || box.width === 0) return shown;
    return Math.round(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * 100);
  };
  const onKey = (e: KeyboardEvent) => {
    if (disabled) return;
    const by: Record<string, number> = {
      ArrowRight: 1,
      ArrowUp: 1,
      ArrowLeft: -1,
      ArrowDown: -1,
      PageUp: PAGE_STEP,
      PageDown: -PAGE_STEP,
    };
    let next: number | null = null;
    if (e.key in by) next = Math.min(100, Math.max(0, shown + (by[e.key] as number) * 5));
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = 100;
    if (next === null) return;
    e.preventDefault();
    if (next !== shown) onSet(next);
  };
  return (
    <span
      ref={track}
      className={cx(s.dim, !on && drag === null && s.dimOff)}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={shown}
      aria-valuetext={`${shown} %`}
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
        onSet(v);
      }}
      onPointerCancel={() => setDrag(null)}
    >
      <i style={{ width: `${shown}%` }} />
      <b style={{ left: `${shown}%` }} />
    </span>
  );
}

const SPARK_W = 240;
const SPARK_H = 40;

/** Today's line, drawn up to now with a soft fill under it and the rest of the day dotted. */
export function Spark({ spark, color }: { spark: DashSpark; color: string }) {
  const pts = spark.points.map(([x, y]) => [x * SPARK_W, SPARK_H - 4 - y * (SPARK_H - 12)] as const);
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
        opacity={0.13}
      />
      <path
        d={d}
        fill="none"
        stroke={color}
        strokeWidth={2}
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

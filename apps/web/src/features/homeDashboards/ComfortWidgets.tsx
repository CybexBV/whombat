/**
 * The comfort widgets on the web (Home API 2.38, docs/design-handoff/home-dashboard-widgets): Air and ventilation,
 * with temperature and humidity as two gauges and the fan's speeds, and a colour light with its switch, brightness,
 * warmth and colours. Each control is one the device has; one it only reads shows its reading. While the person
 * can't switch, every control stays visible and disabled.
 */
import type { DashboardSection } from '@whombat/client/home-box-app';
import {
  type DashAirGaugeView,
  type DashAirView,
  type DashComfortValue,
  type DashComfortWords,
  type DashFanView,
  type DashLampParts,
  type DashSwatchKey,
  type DashTarget,
  dashAirView,
  dashAirWidget,
  dashColourLightWidget,
  dashComfortKey,
  dashComfortWords,
  dashKelvinText,
  dashLampOn,
  dashPercentText,
  dashSwatches,
  dashWarmthStops,
} from '@whombat/client/home-box-app';
import { useDashColourLight, useDashWanted } from '@whombat/client/home-box-app/react';
import { Fan, LampFloor, type LucideIcon, Wind } from 'lucide-react';
import { type KeyboardEvent, type PointerEvent, type ReactNode, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import c from './ComfortWidgets.module.css';
import type { DashCtx } from './dashboardSections';
import { DashSwitch } from './dashParts';

export function ComfortWidgets({ widget, ctx }: { widget: DashboardSection; ctx: DashCtx }) {
  const air = dashAirWidget(widget);
  if (air) return <AirCard view={dashAirView(air, ctx.view, ctx.o)} fan={air.fan} ctx={ctx} />;
  const light = dashColourLightWidget(widget);
  if (light) return <ColourLightCard title={light.title} named={light.light} ctx={ctx} />;
  return null;
}

/** The card and its head, as every new widget has it: the kind's icon in the brand colour, the title, an end. */
function Card({
  icon,
  title,
  side,
  children,
  data,
}: {
  icon: LucideIcon;
  title: string;
  side?: ReactNode;
  children: ReactNode;
  data: Record<string, string>;
}) {
  return (
    <section className={c.card} {...data}>
      <div className={c.head}>
        <Icon icon={icon} size={21} />
        <h2>{title}</h2>
        {side ? <div className={c.side}>{side}</div> : null}
      </div>
      {children}
    </section>
  );
}

/** What came of the last press of one of this card's controls, when it didn't go. */
function PressNote({ ctx, keys }: { ctx: DashCtx; keys: readonly string[] }) {
  const p = ctx.press && keys.includes(ctx.press.key) ? ctx.press : null;
  if (!p || (p.state !== 'failed' && p.state !== 'paused' && p.state !== 'read_only')) return null;
  const text = p.state === 'paused' ? ctx.w.page.paused : p.state === 'failed' ? ctx.w.page.failedAct : null;
  return text ? (
    <p className={cx(c.note, c.status, p.state === 'failed' && c.bad)} role="status">
      {text}
    </p>
  ) : null;
}

/* Air and ventilation -------------------------------------------------------------------------------------------- */

function AirCard({ view, fan, ctx }: { view: DashAirView; fan: string | null; ctx: DashCtx }) {
  const w = dashComfortWords(ctx.o.locale);
  const key = dashComfortKey('air', fan, 'fan');
  return (
    <Card icon={Wind} title={view.title} data={{ 'data-dash-widget': 'air' }}>
      <div className={c.gauges}>
        <Gauge g={view.temperature} tone="var(--chart2)" />
        <Gauge g={view.humidity} tone="var(--chart1)" />
      </div>
      {view.fan ? <FanControl fan={view.fan} w={w} ctx={ctx} pressKey={key} /> : null}
      <PressNote ctx={ctx} keys={[key]} />
    </Card>
  );
}

const ARC = 'M18 96A60 60 0 1 1 126 96';

function Gauge({ g, tone }: { g: DashAirGaugeView; tone: string }) {
  return (
    <div className={cx(c.gauge, g.state === 'stale' && c.stale)} role="img" aria-label={g.spoken}>
      <svg viewBox="0 0 144 106" aria-hidden="true">
        <path
          d={ARC}
          stroke="var(--sf2)"
          strokeWidth={9}
          strokeLinecap="round"
          fill="none"
          pathLength={100}
        />
        {g.progress !== null ? (
          <path
            d={ARC}
            pathLength={100}
            stroke={tone}
            strokeWidth={9}
            strokeDasharray={`${g.progress} 100`}
            strokeLinecap="round"
            fill="none"
          />
        ) : null}
      </svg>
      <div className={c.figure} aria-hidden="true">
        {g.figure}
      </div>
      <small className={c.label} aria-hidden="true">
        {g.label}
      </small>
      <small className={cx(c.scale, c.num)} aria-hidden="true">
        {g.note ?? g.scale}
      </small>
    </div>
  );
}

function FanControl({
  fan,
  w,
  ctx,
  pressKey,
}: {
  fan: DashFanView;
  w: DashComfortWords;
  ctx: DashCtx;
  pressKey: string;
}) {
  const wanted = useDashWanted();
  const still = ctx.canSwitch === false || !fan.target;
  const sending = ctx.press?.key === pressKey && ctx.press.state === 'sending';
  const set = (value: DashComfortValue, now: unknown) => {
    if (!fan.target || still) return;
    wanted.want(pressKey, value, now);
    ctx.act(pressKey, { kind: 'control', target: fan.target, value });
  };
  const control = fan.control;
  return (
    <div data-dash-fan="">
      <div className={cx(c.pair, c.fanHead)}>
        <b>{w.air.fan}</b>
        {fan.now ? (
          <span className={c.meta}>
            <Icon icon={Fan} size={17} />
            {fan.now}
          </span>
        ) : null}
      </div>
      {control.kind === 'choices' ? (
        <fieldset className={c.segments} aria-label={w.air.fan} aria-busy={sending || undefined}>
          {control.choices.map((choice) => {
            const now = control.choices.find((x) => x.pressed)?.value ?? null;
            const pressed = wanted.shown(pressKey, now) === choice.value;
            return (
              <button
                key={choice.key}
                type="button"
                aria-pressed={pressed}
                disabled={still}
                onClick={() => !pressed && set(choice.value, now)}
              >
                {choice.label}
              </button>
            );
          })}
        </fieldset>
      ) : control.kind === 'slider' ? (
        <ComfortRange
          label={w.air.fan}
          value={wanted.shown(pressKey, control.value) ?? control.min}
          min={control.min}
          max={control.max}
          step={control.step}
          disabled={still}
          valueText={(v) => (control.unit === '%' ? dashPercentText(v, ctx.o.locale) : String(v))}
          onSet={(v) => set(v, control.value)}
        />
      ) : control.kind === 'switch' ? (
        <div className={c.pair}>
          <span className={c.meta}>{fan.name}</span>
          <DashSwitch
            on={wanted.shown(pressKey, control.on) ?? false}
            label={fan.name}
            disabled={still}
            onChange={(next) => set(next, control.on)}
          />
        </div>
      ) : null}
      {fan.note ? <p className={cx(c.note, fan.state === 'missing' && c.bad)}>{fan.note}</p> : null}
    </div>
  );
}

/* A colour light ------------------------------------------------------------------------------------------------- */

function ColourLightCard({
  title,
  named,
  ctx,
}: {
  title: string | null;
  named: string | null;
  ctx: DashCtx;
}) {
  const w = dashComfortWords(ctx.o.locale);
  const { parts, status } = useDashColourLight(ctx.api, ctx.view, named);
  const wanted = useDashWanted();
  const [chosen, setChosen] = useState<DashSwatchKey | null>(null);
  const key = (part: string) => dashComfortKey('colour_light', named, part);
  const keys = ['power', 'brightness', 'warmth', 'colour'].map(key);
  const name = title ?? parts?.name ?? w.state.missing;
  const lampOn = parts ? dashLampOn(parts) : null;
  const on = parts?.power ? wanted.shown(key('power'), parts.power.on) : lampOn;
  const still = ctx.canSwitch === false;
  const send = (part: string, target: DashTarget, value: DashComfortValue, now: unknown) => {
    if (still) return;
    wanted.want(key(part), value, now);
    ctx.act(key(part), { kind: 'control', target, value });
  };
  const power = parts?.power ?? null;
  const side = power ? (
    <DashSwitch
      on={on ?? false}
      lit
      label={w.light.switch.replace('{name}', parts?.name ?? name)}
      disabled={still || !power.writable}
      onChange={(next) => send('power', power.target, next, power.on)}
    />
  ) : null;
  if (!parts)
    return (
      <Card icon={LampFloor} title={name} data={{ 'data-dash-widget': 'colour_light' }}>
        <p className={cx(c.note, status === 'missing' && c.bad)}>
          {status === 'loading' ? w.light.loading : w.state.missing}
        </p>
      </Card>
    );
  return (
    <Card icon={LampFloor} title={name} side={side} data={{ 'data-dash-widget': 'colour_light' }}>
      <LampControls
        parts={parts}
        on={on}
        w={w}
        ctx={ctx}
        still={still}
        wanted={wanted}
        keyOf={key}
        chosen={chosen}
        choose={setChosen}
        send={send}
      />
      {status !== 'ready' ? (
        <p className={cx(c.note, c.status)}>{status === 'loading' ? w.light.loading : w.light.unreadable}</p>
      ) : !parts.brightness && !parts.warmth && !parts.colour ? (
        <p className={c.note}>{w.light.onlySwitch}</p>
      ) : null}
      <PressNote ctx={ctx} keys={keys} />
    </Card>
  );
}

function LampControls({
  parts,
  on,
  w,
  ctx,
  still,
  wanted,
  keyOf,
  chosen,
  choose,
  send,
}: {
  parts: DashLampParts;
  on: boolean | null;
  w: DashComfortWords;
  ctx: DashCtx;
  still: boolean;
  wanted: ReturnType<typeof useDashWanted>;
  keyOf: (part: string) => string;
  chosen: DashSwatchKey | null;
  choose: (key: DashSwatchKey) => void;
  send: (part: string, target: DashTarget, value: DashComfortValue, now: unknown) => void;
}) {
  const { brightness, warmth, colour } = parts;
  const level = brightness ? wanted.shown(keyOf('brightness'), brightness.value) : null;
  const kelvin = warmth ? wanted.shown(keyOf('warmth'), warmth.kelvin) : null;
  const colourNow = colourOf(parts);
  const tint = colour ? wanted.shown(keyOf('colour'), colourNow) : null;
  const shownParts: DashLampParts = {
    ...parts,
    warmth: warmth && { ...warmth, kelvin },
    colour: colour && tint ? { ...colour, ...tint } : colour,
  };
  const swatches = dashSwatches(shownParts, w, chosen);
  if (!brightness && !warmth && !swatches.length) return null;
  return (
    <div className={cx(c.body, on === false && c.dim)}>
      {brightness ? (
        <>
          <div className={c.pair}>
            <b>{w.light.brightness}</b>
            <span className={c.num}>{level === null ? '–' : dashPercentText(level, ctx.o.locale)}</span>
          </div>
          <ComfortRange
            label={w.light.brightness}
            value={level ?? brightness.min}
            min={brightness.min}
            max={brightness.max}
            step={brightness.step}
            fill
            disabled={still || !brightness.writable}
            valueText={(v) => dashPercentText(v, ctx.o.locale)}
            onSet={(v) => send('brightness', brightness.target, v, brightness.value)}
          />
        </>
      ) : null}
      {warmth ? (
        <>
          <div className={cx(c.pair, brightness && c.gap)}>
            <b>{w.light.warmth}</b>
            <span className={c.num}>{kelvin === null ? '–' : dashKelvinText(kelvin, ctx.o.locale)}</span>
          </div>
          <ComfortRange
            label={w.light.warmth}
            value={kelvin ?? warmth.min}
            min={warmth.min}
            max={warmth.max}
            step={warmth.step}
            stops={dashWarmthStops(warmth.min, warmth.max)}
            disabled={still || !warmth.writable}
            valueText={(v) => dashKelvinText(v, ctx.o.locale)}
            onSet={(v) => send('warmth', warmth.target, v, warmth.kelvin)}
          />
        </>
      ) : null}
      {swatches.length ? (
        <fieldset className={c.swatches} aria-label={w.light.colours}>
          {swatches.map((s) => {
            const isWarmth = typeof s.send.value === 'number';
            const writable = isWarmth ? !!warmth?.writable : !!colour?.writable;
            return (
              <button
                key={s.key}
                type="button"
                aria-label={s.label}
                title={s.label}
                aria-pressed={s.pressed}
                disabled={still || !writable}
                style={{ background: s.paint }}
                onClick={() => {
                  choose(s.key);
                  if (isWarmth && warmth) send('warmth', s.send.target, s.send.value, warmth.kelvin);
                  else if (colour) send('colour', s.send.target, s.send.value, colourNow);
                }}
              />
            );
          })}
        </fieldset>
      ) : null}
    </div>
  );
}

/** The light's colour now, as a swatch sends it; null before it has said. */
function colourOf(parts: DashLampParts): { hue: number; saturation: number } | null {
  const c = parts.colour;
  return c && c.hue !== null && c.saturation !== null ? { hue: c.hue, saturation: c.saturation } : null;
}

/**
 * The design's slider: a thin track, filled in the chart orange or painted with the light's warmth, and a round knob.
 * Dragged or moved with the keys, sent once when let go.
 */
function ComfortRange({
  label,
  value,
  min,
  max,
  step,
  fill = false,
  stops,
  disabled,
  valueText,
  onSet,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  fill?: boolean;
  stops?: readonly string[];
  disabled: boolean;
  valueText: (v: number) => string;
  onSet: (v: number) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const span = Math.max(step, max - min);
  const snap = (v: number) => {
    const n = Math.min(max, Math.max(min, Math.round((v - min) / step) * step + min));
    return Number(n.toFixed(6));
  };
  const shown = drag ?? snap(value);
  const pct = ((shown - min) / span) * 100;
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
    <div
      className={c.range}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={shown}
      aria-valuetext={valueText(shown)}
      aria-disabled={disabled || undefined}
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
      <div
        ref={track}
        className={c.rangeTrack}
        style={stops ? { background: `linear-gradient(90deg, ${stops.join(', ')})` } : undefined}
      >
        {fill ? <i style={{ width: `${pct}%` }} /> : null}
      </div>
      <b className={c.thumb} style={{ left: `${pct}%` }} />
    </div>
  );
}

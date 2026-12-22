/**
 * The comfort widgets in the phone app (Home API 2.38, docs/design-handoff/home-dashboard-widgets): Air and
 * ventilation, with temperature and humidity as two gauges and the fan's speeds, and a colour light with its switch,
 * brightness, warmth and colours. Each control is one the device has; one it only reads shows its reading. While
 * control is paused or the Home can't be reached, every control stays visible and greyed.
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
import Fan from 'lucide-react-native/icons/fan';
import LampFloor from 'lucide-react-native/icons/lamp-floor';
import Wind from 'lucide-react-native/icons/wind';
import { type ReactNode, useId, useMemo, useRef, useState } from 'react';
import { PanResponder, View } from 'react-native';
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import type { LucideIcon } from '../../../ui/icons';
import { Touchable } from '../../../ui/Touchable';
import { hitSlopFor } from '../../../ui/touchTarget';
import { DashSwitch } from './parts';
import type { DashCtx } from './sections';

export function ComfortWidgets({ widget, ctx }: { widget: DashboardSection; ctx: DashCtx }) {
  const air = dashAirWidget(widget);
  if (air) return <AirCard view={dashAirView(air, ctx.view, ctx.o)} fan={air.fan} ctx={ctx} />;
  const light = dashColourLightWidget(widget);
  if (light) return <ColourLightCard title={light.title} named={light.light} ctx={ctx} />;
  return null;
}

/** The card and its head, as every new widget has it: the kind's icon in the brand colour, the title, an end. */
function Card({
  icon: Icon,
  title,
  side,
  children,
  testID,
}: {
  icon: LucideIcon;
  title: string;
  side?: ReactNode;
  children: ReactNode;
  testID: string;
}) {
  const theme = useTheme();
  return (
    <View
      testID={testID}
      style={{
        backgroundColor: theme.colors.sf,
        borderWidth: 1,
        borderColor: theme.colors.line,
        borderRadius: 16,
        padding: 16,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 28, marginBottom: 12 }}>
        <Icon size={21} color={theme.colors.brand} strokeWidth={1.8} />
        <Text
          size={18}
          weight={600}
          lh={1.22}
          tracking={-0.025}
          accessibilityRole="header"
          style={{ flex: 1 }}
        >
          {title}
        </Text>
        {side ?? null}
      </View>
      {children}
    </View>
  );
}

function Note({ text, bad = false, top = 0 }: { text: string; bad?: boolean; top?: number }) {
  const theme = useTheme();
  return (
    <Text size={13} lh={1.38} color={bad ? theme.colors.bad : theme.colors.mut} style={{ marginTop: top }}>
      {text}
    </Text>
  );
}

/** What came of the last press of one of this card's controls, when it didn't go. */
function PressNote({ ctx, keys }: { ctx: DashCtx; keys: readonly string[] }) {
  const p = ctx.press && keys.includes(ctx.press.key) ? ctx.press : null;
  if (!p || (p.state !== 'failed' && p.state !== 'paused')) return null;
  return (
    <View accessibilityLiveRegion="polite">
      <Note
        text={p.state === 'paused' ? ctx.w.page.paused : ctx.w.page.failedAct}
        bad={p.state === 'failed'}
        top={12}
      />
    </View>
  );
}

/* Air and ventilation -------------------------------------------------------------------------------------------- */

function AirCard({ view, fan, ctx }: { view: DashAirView; fan: string | null; ctx: DashCtx }) {
  const theme = useTheme();
  const w = dashComfortWords(ctx.o.locale);
  const key = dashComfortKey('air', fan, 'fan');
  return (
    <Card icon={Wind} title={view.title} testID="dash-widget-air">
      <View style={{ flexDirection: 'row', justifyContent: 'space-evenly', gap: 12, marginBottom: 15 }}>
        <Gauge g={view.temperature} tone={theme.chart.chart2} />
        <Gauge g={view.humidity} tone={theme.chart.chart1} />
      </View>
      {view.fan ? <FanControl fan={view.fan} w={w} ctx={ctx} pressKey={key} /> : null}
      <PressNote ctx={ctx} keys={[key]} />
    </Card>
  );
}

const ARC = 'M18 96A60 60 0 1 1 126 96';
/** The arc's length: 60 round, over all but the 108 wide gap at its foot. */
const ARC_LENGTH = 60 * (2 * Math.PI - 2 * Math.asin(54 / 60));

function Gauge({ g, tone }: { g: DashAirGaugeView; tone: string }) {
  const theme = useTheme();
  const [width, setWidth] = useState(0);
  const filled = g.progress === null ? null : (g.progress / 100) * ARC_LENGTH;
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={g.spoken}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={{ flex: 1, maxWidth: 164, alignItems: 'center' }}
    >
      <Svg width="100%" height={width ? (width * 106) / 144 : 106} viewBox="0 0 144 106">
        <Path d={ARC} stroke={theme.colors.sf2} strokeWidth={9} strokeLinecap="round" fill="none" />
        {filled !== null ? (
          <Path
            d={ARC}
            stroke={tone}
            strokeWidth={9}
            strokeDasharray={`${filled} ${ARC_LENGTH}`}
            strokeLinecap="round"
            fill="none"
          />
        ) : null}
      </Svg>
      <View
        pointerEvents="none"
        style={{ position: 'absolute', top: width ? (width * 106 * 0.31) / 144 : 30, left: 0, right: 0 }}
      >
        <Text
          size={Math.max(20, Math.min(29, width * 0.2 || 26))}
          weight={600}
          lh={1.24}
          tracking={-0.055}
          color={g.state === 'stale' ? theme.colors.mut : theme.colors.ink}
          style={{ textAlign: 'center' }}
        >
          {g.figure}
        </Text>
      </View>
      <Text size={13} lh={1.38} color={theme.colors.mut} style={{ marginTop: -7, textAlign: 'center' }}>
        {g.label}
      </Text>
      <Text size={12} mono lh={1.38} color={theme.colors.mut} style={{ marginTop: 3, textAlign: 'center' }}>
        {g.note ?? g.scale}
      </Text>
    </View>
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
  const theme = useTheme();
  const wanted = useDashWanted();
  const still = ctx.still || !fan.target;
  const busy = ctx.press?.key === pressKey && ctx.press.state === 'sending';
  const set = (value: DashComfortValue, now: unknown) => {
    if (!fan.target || still) return;
    wanted.want(pressKey, value, now);
    ctx.act(pressKey, { kind: 'control', target: fan.target, value });
  };
  const control = fan.control;
  return (
    <View testID="dash-fan">
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginTop: 5,
          marginBottom: 9,
        }}
      >
        <Text weight={600}>{w.air.fan}</Text>
        {fan.now ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Fan size={17} color={theme.colors.brand} strokeWidth={1.8} />
            <Text size={13} color={theme.colors.mut}>
              {fan.now}
            </Text>
          </View>
        ) : null}
      </View>
      {control.kind === 'choices' ? (
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={w.air.fan}
          accessibilityState={{ busy }}
          style={{
            flexDirection: 'row',
            gap: 2,
            padding: 3,
            borderRadius: 10,
            backgroundColor: theme.colors.sf2,
            opacity: still ? 0.6 : 1,
          }}
        >
          {control.choices.map((choice) => {
            const now = control.choices.find((x) => x.pressed)?.value ?? null;
            const pressed = wanted.shown(pressKey, now) === choice.value;
            return (
              <Touchable
                key={choice.key}
                accessibilityRole="radio"
                accessibilityLabel={choice.label}
                accessibilityState={{ selected: pressed, disabled: still }}
                disabled={still}
                feedback="fade"
                ringRadius={8}
                hitSlop={{ top: 3, bottom: 3 }}
                onPress={() => !pressed && set(choice.value, now)}
                style={{
                  flex: 1,
                  minHeight: 38,
                  borderRadius: 8,
                  alignItems: 'center',
                  justifyContent: 'center',
                  paddingHorizontal: 5,
                  backgroundColor: pressed ? theme.colors.sf : 'transparent',
                }}
              >
                <Text
                  size={13}
                  weight={pressed ? 600 : 400}
                  color={pressed ? theme.colors.ink : theme.colors.mut}
                  numberOfLines={1}
                >
                  {choice.label}
                </Text>
              </Touchable>
            );
          })}
        </View>
      ) : control.kind === 'slider' ? (
        <ComfortRange
          label={w.air.fan}
          value={wanted.shown(pressKey, control.value) ?? control.min}
          min={control.min}
          max={control.max}
          step={control.step}
          fill
          disabled={still}
          valueText={(v) => (control.unit === '%' ? dashPercentText(v, ctx.o.locale) : String(v))}
          onSet={(v) => set(v, control.value)}
        />
      ) : control.kind === 'switch' ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Text size={13} color={theme.colors.mut}>
            {fan.name}
          </Text>
          <DashSwitch
            on={wanted.shown(pressKey, control.on) ?? false}
            label={fan.name}
            disabled={still}
            onChange={(next) => set(next, control.on)}
          />
        </View>
      ) : null}
      {fan.note ? (
        <Note text={fan.note} bad={fan.state === 'missing'} top={control.kind === 'none' ? 0 : 8} />
      ) : null}
    </View>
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
  const on = parts?.power ? wanted.shown(key('power'), parts.power.on) : parts ? dashLampOn(parts) : null;
  const still = ctx.still;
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
      <Card icon={LampFloor} title={name} testID="dash-widget-colour-light">
        <Note text={status === 'loading' ? w.light.loading : w.state.missing} bad={status === 'missing'} />
      </Card>
    );
  return (
    <Card icon={LampFloor} title={name} side={side} testID="dash-widget-colour-light">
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
        <Note text={status === 'loading' ? w.light.loading : w.light.unreadable} top={12} />
      ) : !parts.brightness && !parts.warmth && !parts.colour ? (
        <Note text={w.light.onlySwitch} />
      ) : null}
      <PressNote ctx={ctx} keys={keys} />
    </Card>
  );
}

/** The light's colour now, as a swatch sends it; null before it has said. */
function colourOf(parts: DashLampParts): { hue: number; saturation: number } | null {
  const c = parts.colour;
  return c && c.hue !== null && c.saturation !== null ? { hue: c.hue, saturation: c.saturation } : null;
}

const SWATCH = 32;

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
  const theme = useTheme();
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
  const pair = (label: string, value: string, top: number) => (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginTop: top,
      }}
    >
      <Text weight={600}>{label}</Text>
      <Text mono tracking={-0.045}>
        {value}
      </Text>
    </View>
  );
  return (
    <View style={{ opacity: on === false ? 0.55 : 1 }}>
      {brightness ? (
        <>
          {pair(w.light.brightness, level === null ? '–' : dashPercentText(level, ctx.o.locale), 0)}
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
          {pair(
            w.light.warmth,
            kelvin === null ? '–' : dashKelvinText(kelvin, ctx.o.locale),
            brightness ? 6 : 0,
          )}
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
        <View
          accessibilityLabel={w.light.colours}
          style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 5, marginTop: 10 }}
        >
          {swatches.map((s) => {
            const isWarmth = typeof s.send.value === 'number';
            const writable = isWarmth ? !!warmth?.writable : !!colour?.writable;
            const disabled = still || !writable;
            return (
              <Touchable
                key={s.key}
                accessibilityRole="button"
                accessibilityLabel={s.label}
                accessibilityState={{ selected: s.pressed, disabled }}
                disabled={disabled}
                feedback="fade"
                ringRadius={(SWATCH + 8) / 2}
                hitSlop={hitSlopFor(SWATCH + 8)}
                onPress={() => {
                  choose(s.key);
                  if (isWarmth && warmth) send('warmth', s.send.target, s.send.value, warmth.kelvin);
                  else if (colour) send('colour', s.send.target, s.send.value, colourNow);
                }}
                style={{
                  width: SWATCH + 8,
                  height: SWATCH + 8,
                  borderRadius: (SWATCH + 8) / 2,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderWidth: 1.5,
                  borderColor: s.pressed ? theme.colors.ink : 'transparent',
                }}
              >
                <View
                  style={{
                    width: SWATCH,
                    height: SWATCH,
                    borderRadius: SWATCH / 2,
                    borderWidth: 1,
                    borderColor: theme.colors.line,
                    backgroundColor: s.paint,
                  }}
                />
              </Touchable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

const RANGE_H = 44;
const THUMB = 22;

/**
 * The design's slider: a thin track, filled in the chart orange or painted with the light's warmth, and a round knob.
 * Sent once when let go; a screen reader moves it by a tenth of the way.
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
  const theme = useTheme();
  const [width, setWidth] = useState(0);
  const [drag, setDrag] = useState<number | null>(null);
  const start = useRef(0);
  const span = Math.max(step, max - min);
  const snap = (v: number) =>
    Number(Math.min(max, Math.max(min, Math.round((v - min) / step) * step + min)).toFixed(6));
  const latest = useRef({ width, onSet, disabled, snap, min, span, value });
  latest.current = { width, onSet, disabled, snap, min, span, value };
  const at = (x: number) => {
    const l = latest.current;
    const w = l.width || 1;
    return l.snap(l.min + (Math.min(w, Math.max(0, x)) / w) * l.span);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: made once; what it reads it reads through refs
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !latest.current.disabled,
        onMoveShouldSetPanResponder: () => !latest.current.disabled,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          start.current = e.nativeEvent.locationX;
          setDrag(at(start.current));
        },
        onPanResponderMove: (_e, g) => setDrag(at(start.current + g.dx)),
        onPanResponderRelease: (_e, g) => {
          setDrag(null);
          const v = at(start.current + g.dx);
          if (v !== latest.current.snap(latest.current.value)) latest.current.onSet(v);
        },
        onPanResponderTerminate: () => setDrag(null),
      }),
    [],
  );
  const shown = drag ?? snap(value);
  const pct = ((shown - min) / span) * 100;
  const tenth = Math.max(step, Math.round(span / 10 / step) * step);
  const gradient = `comfort${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  return (
    <View
      {...responder.panHandlers}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min, max, now: shown, text: valueText(shown) }}
      accessibilityState={{ disabled }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => {
        if (disabled) return;
        onSet(snap(shown + (e.nativeEvent.actionName === 'increment' ? tenth : -tenth)));
      }}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={{ height: RANGE_H, justifyContent: 'center', opacity: disabled ? 0.6 : 1 }}
      testID="dash-comfort-range"
    >
      <View
        pointerEvents="none"
        style={{ height: 7, borderRadius: 999, backgroundColor: theme.colors.sf2, overflow: 'hidden' }}
      >
        {stops ? (
          <Svg width="100%" height={7}>
            <Defs>
              <LinearGradient id={gradient} x1="0" y1="0" x2="1" y2="0">
                {stops.map((colour, i) => (
                  <Stop
                    key={`${colour}-${String(i)}`}
                    offset={i / Math.max(1, stops.length - 1)}
                    stopColor={colour}
                  />
                ))}
              </LinearGradient>
            </Defs>
            <Rect x={0} y={0} width="100%" height={7} fill={`url(#${gradient})`} />
          </Svg>
        ) : fill ? (
          <View
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              bottom: 0,
              width: `${pct}%`,
              borderRadius: 999,
              backgroundColor: theme.chart.chart2,
            }}
          />
        ) : null}
      </View>
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          top: (RANGE_H - THUMB) / 2,
          left: (pct / 100) * width - THUMB / 2,
          width: THUMB,
          height: THUMB,
          borderRadius: THUMB / 2,
          borderWidth: 1,
          borderColor: theme.colors.line2,
          backgroundColor: theme.colors.knob,
        }}
      />
    </View>
  );
}

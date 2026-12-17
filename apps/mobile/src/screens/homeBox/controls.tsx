/**
 * Controlling the home by hand from the phone's Home section (Home API 1.2; docs/design-handoff/home-controls/NOTES.md):
 * what the person may do now (`useHomeControls`), the pause card every Home page starts with while an owner paused
 * control, and the controls a row draws: a switch, a slider on its own line, minus and plus, a blind's Stop, a row of
 * choices, the line under a value and the note under a row. Which control a value gets, its words and how sends are
 * paced are the shared client's (`@whombat/client/home-box`); here only how they look and take a finger.
 *
 * A control never runs ahead of its device: the value beside it is what the device reports, and what was asked shows
 * only hollow (the switch outlined, the slider's knob dashed, the stepper's figure grey) until the device says so.
 */
import {
  colourHex,
  type HomeChoicesView,
  type HomeColourView,
  type HomeControlContext,
  type HomeControlLine,
  type HomeControlNote,
  type HomeDeviceRowView,
  type HomePauseCardView,
  type HomeSliderView,
  type HomeStepperView,
  type HomeStopView,
  type HomeSwitchView,
  type HomeValueControlRowView,
  homePauseCardView,
  homeRulesSpoken,
  kelvinHex,
  type PairedBox,
} from '@whombat/client/home-box';
import { useHomeControl, useHomeControlRefusals, useHomeOverview } from '@whombat/client/home-box/react';
import { useMemo, useRef, useState } from 'react';
import { Alert, PanResponder, View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { useIsOwner } from '../../data/role';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { type HomeHere, homeBoxMe, useHomeMe } from '../../managed/useHomeBox';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { tint } from '../../ui/glanceColors';
import { ArrowRightLeft, CircleAlert, Minus, Pause, Plus, Square } from '../../ui/icons';
import { Sheet, SheetScrollView } from '../../ui/sheet';
import { Touchable } from '../../ui/Touchable';
import { hitSlopFor } from '../../ui/touchTarget';
import { HomeSmallButton } from './parts';

export type HomeControls = ReturnType<typeof useHomeControl>;

/**
 * What the person may do on a Home page now: whether the Home box switches (1.2, `switching`), whether an owner paused
 * control, whether it is reached, who is looking and what this app was refused; the controls that send; and the pause
 * card, while paused.
 */
export function useHomeControls(
  here: HomeHere,
  o: { locale?: string | null; now?: Date; timeZone?: string },
) {
  const box: PairedBox | null = here.box;
  const overview = useHomeOverview(here.api, box !== null);
  const scope = useHomeBoxScope();
  const whombatMe = useHomeMe();
  const whombatOwner = useIsOwner();
  // On a shared Home box the name and the right to pause are the person's there, never on a Whombat.
  const me = scope ? homeBoxMe(scope) : whombatMe;
  const owner = scope ? scope.powers.decide : whombatOwner;
  const refusals = useHomeControlRefusals();
  const controls = useHomeControl(here.api, me);
  const pause = overview.data?.pause ?? null;
  const switching = box !== null && box.mode === 'switching';
  const paused = pause?.paused === true;
  const reachable = box?.link.state === 'connected';
  const ctx = useMemo<HomeControlContext>(
    () => ({ switching, paused, reachable, me, refusals }),
    [switching, paused, reachable, me, refusals],
  );
  // A Home box that runs automations (2.1) says they don't act while paused either.
  const rules = scope?.state.phase === 'open' && homeRulesSpoken(scope.state.api);
  const card = switching ? homePauseCardView(pause, { me, owner, rules }, o) : null;
  return { ctx, controls, card, overview };
}

/** Amber washes of the warning colour: the pause card's ground and edge, a not-confirmed note. */
export function warnWash(theme: ReturnType<typeof useTheme>) {
  return { bg: tint(theme.colors.warn, 0.09), line: tint(theme.colors.warn, 0.38) };
}

/**
 * The card every Home page starts with while control is paused: the pause mark, who paused it when, and for owners a
 * Settings button across the card to Settings → This Whombat → Whombat Home. Members get no button.
 */
export function HomePauseCard({
  card,
  onSettings,
}: {
  card: HomePauseCardView | null;
  onSettings?: () => void;
}) {
  const theme = useTheme();
  if (!card) return null;
  const wash = warnWash(theme);
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={{
        borderWidth: 1,
        borderColor: wash.line,
        backgroundColor: wash.bg,
        borderRadius: 16,
        paddingVertical: 13,
        paddingHorizontal: 14,
        gap: 12,
      }}
    >
      <View
        accessible
        accessibilityLabel={`${card.title}. ${card.line}`}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}
      >
        <View
          style={{
            width: 36,
            height: 36,
            borderRadius: 10,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: wash.bg,
          }}
        >
          <Pause size={18} color={theme.colors.warnText} strokeWidth={1.75} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text size={15} weight={700}>
            {card.title}
          </Text>
          <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ marginTop: 2 }}>
            {card.line}
          </Text>
        </View>
      </View>
      {card.settings && onSettings ? <HomeSmallButton label={card.settings} onPress={onSettings} /> : null}
    </View>
  );
}

/* The controls ------------------------------------------------------------------------------------------------- */

const SWITCH_W = 48;
const SWITCH_H = 30;
const KNOB = 24;

/**
 * A switch named after its device, 48 × 30: lit orange for a light, the app's green for anything else. While the device
 * hasn't reported what was asked, the track is only outlined and the knob hollow on the asked side.
 */
export function HomeSwitch({
  view,
  controls,
  accent: given,
}: {
  view: HomeSwitchView;
  controls: HomeControls;
  /** A room page's own colour for a light that is on (its amber). */
  accent?: string;
}) {
  const theme = useTheme();
  const accent = view.lit ? (given ?? theme.chart.chart2) : theme.colors.ok;
  const waiting = view.want !== null && view.want !== view.on;
  const side = waiting ? (view.want as boolean) : view.on;
  const track = waiting
    ? view.lit
      ? tint(accent, 0.13)
      : theme.colors.sel
    : view.on
      ? accent
      : theme.colors.line2;
  return (
    <Touchable
      accessibilityRole="switch"
      accessibilityLabel={view.label}
      accessibilityHint={view.disabledWhy ?? undefined}
      accessibilityState={{ checked: view.on, busy: waiting }}
      disabled={view.disabled}
      feedback="none"
      ringRadius={SWITCH_H / 2}
      hitSlop={hitSlopFor(SWITCH_H)}
      onPress={() => controls.tap(view.target, !side)}
      style={{
        width: SWITCH_W,
        height: SWITCH_H,
        borderRadius: SWITCH_H / 2,
        backgroundColor: track,
        borderWidth: waiting ? 1.5 : 0,
        borderColor: accent,
        opacity: view.disabled ? 0.4 : 1,
        flex: 0,
      }}
    >
      <View
        style={{
          position: 'absolute',
          top: (SWITCH_H - KNOB) / 2 - (waiting ? 1.5 : 0),
          left: (side ? SWITCH_W - KNOB - 3 : 3) - (waiting ? 1.5 : 0),
          width: KNOB,
          height: KNOB,
          borderRadius: KNOB / 2,
          backgroundColor: waiting ? theme.colors.bg : theme.colors.knob,
          borderWidth: waiting ? 2 : 0,
          borderColor: accent,
        }}
      />
    </Touchable>
  );
}

/** A figure on a range's grid: whole steps from its lowest, never past its ends. */
function snap(range: HomeSliderView['range'], value: number): number {
  const steps = Math.round((value - range.min) / range.step);
  const snapped = range.min + steps * range.step;
  const clamped = Math.min(range.max, Math.max(range.min, snapped));
  return Number(clamped.toFixed(6));
}

const SLIDER_H = 44;
const SLIDER_KNOB = 26;

/**
 * A slider on its own line across the row, 44 tall: the fill is what the device reports, the knob what was asked
 * (hollow and dashed until the device reports it). A light's sends while dragged (paced by the client), the others when
 * let go. A screen reader moves it a step at a time, which sends as a let-go would.
 */
export function HomeSlider({
  view,
  controls,
  accent: given,
}: {
  view: HomeSliderView;
  controls: HomeControls;
  /** A room page's own colour for the fill and the knob (its amber). */
  accent?: string;
}) {
  const theme = useTheme();
  const [width, setWidth] = useState(0);
  const [drag, setDrag] = useState<number | null>(null);
  const start = useRef(0);
  const latest = useRef({ view, controls, width });
  latest.current = { view, controls, width };
  const { range } = view;
  const span = range.max - range.min || 1;
  const valueAt = (x: number) => {
    const w = latest.current.width || 1;
    const r = latest.current.view.range;
    return snap(r, r.min + (Math.min(w, Math.max(0, x)) / w) * (r.max - r.min));
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: made once; what it reads it reads through refs.
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !latest.current.view.disabled,
        onMoveShouldSetPanResponder: () => !latest.current.view.disabled,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          start.current = e.nativeEvent.locationX;
          const n = valueAt(start.current);
          setDrag(n);
          const { view: v, controls: c } = latest.current;
          if (v.live) c.drag(v.target, n);
        },
        onPanResponderMove: (_e, g) => {
          const n = valueAt(start.current + g.dx);
          setDrag(n);
          const { view: v, controls: c } = latest.current;
          if (v.live) c.drag(v.target, n);
        },
        onPanResponderRelease: (_e, g) => {
          const n = valueAt(start.current + g.dx);
          setDrag(null);
          const { view: v, controls: c } = latest.current;
          c.release(v.target, n);
        },
        onPanResponderTerminate: () => setDrag(null),
      }),
    [],
  );
  const waiting = drag === null && view.want !== null && view.want !== view.now;
  const knobAt = drag ?? (waiting ? (view.want as number) : view.now);
  const fill = Math.max(0, Math.min(1, (view.now - range.min) / span));
  const knob = Math.max(0, Math.min(1, (knobAt - range.min) / span));
  const accent = given ?? (view.lit ? theme.chart.chart2 : theme.colors.ink2);
  const shown = view.want ?? view.now;
  const nudge = (by: 1 | -1) => controls.release(view.target, snap(range, shown + by * range.step));
  return (
    <View
      {...responder.panHandlers}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={view.label}
      accessibilityHint={view.disabledWhy ?? undefined}
      accessibilityValue={{ text: view.textOf(knobAt) }}
      accessibilityState={{ disabled: view.disabled, busy: waiting }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => {
        if (view.disabled) return;
        if (e.nativeEvent.actionName === 'increment') nudge(1);
        else if (e.nativeEvent.actionName === 'decrement') nudge(-1);
      }}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={{ height: SLIDER_H, justifyContent: 'center', opacity: view.disabled ? 0.4 : 1 }}
    >
      <View
        pointerEvents="none"
        style={{ height: 8, borderRadius: 999, backgroundColor: theme.colors.line2, overflow: 'hidden' }}
      >
        {view.track ? (
          // A light's colour temperature: warm to cool along the track, no fill.
          <Svg width="100%" height={8}>
            <Defs>
              <LinearGradient id="warmth" x1="0" y1="0" x2="1" y2="0">
                {view.track.map((colour, i) => (
                  <Stop
                    key={colour + String(i)}
                    offset={i / Math.max(1, (view.track?.length ?? 2) - 1)}
                    stopColor={colour}
                  />
                ))}
              </LinearGradient>
            </Defs>
            <Rect x={0} y={0} width="100%" height={8} fill="url(#warmth)" />
          </Svg>
        ) : (
          <View
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              bottom: 0,
              width: `${fill * 100}%`,
              borderRadius: 999,
              backgroundColor: accent,
            }}
          />
        )}
      </View>
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          top: (SLIDER_H - SLIDER_KNOB) / 2,
          left: knob * width - SLIDER_KNOB / 2,
          width: SLIDER_KNOB,
          height: SLIDER_KNOB,
          borderRadius: SLIDER_KNOB / 2,
          borderWidth: 2,
          borderStyle: waiting ? 'dashed' : 'solid',
          borderColor: accent,
          backgroundColor: waiting ? theme.colors.bg : theme.colors.sf,
        }}
      />
      {drag !== null ? (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            bottom: SLIDER_H / 2 + 18,
            left: knob * width - 40,
            width: 80,
            alignItems: 'center',
          }}
        >
          <Text
            size={12}
            weight={500}
            mono
            color={theme.colors.btnfg}
            style={{
              backgroundColor: theme.colors.ink,
              paddingHorizontal: 7,
              paddingVertical: 2,
              borderRadius: 6,
              overflow: 'hidden',
            }}
          >
            {view.textOf(drag)}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/** The small waiting mark before “Waiting…” and on a stepper's figure. Decorative. */
export function WaitMark({ size = 11 }: { size?: number }) {
  const theme = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        borderWidth: 1.75,
        borderColor: theme.colors.line2,
        borderTopColor: theme.colors.ink2,
        transform: [{ rotate: '40deg' }],
      }}
    />
  );
}

const STEP_BUTTON = 44;

/**
 * Minus and plus around the figure, for a temperature or a power: each a step of the range, never past its ends; taps
 * close together go as one (the client waits 0.6 s). The figure is what was asked, grey with a small spinner until the
 * device reports it.
 */
export function HomeStepper({ view, controls }: { view: HomeStepperView; controls: HomeControls }) {
  const theme = useTheme();
  const waiting = view.want !== null && view.want !== view.now;
  const shown = waiting ? (view.want as number) : view.now;
  const button = (by: -1 | 1) => {
    const end = by < 0 ? shown <= view.range.min : shown >= view.range.max;
    const off = view.disabled || end;
    const Icon = by < 0 ? Minus : Plus;
    return (
      <Touchable
        accessibilityLabel={by < 0 ? view.lowerLabel : view.raiseLabel}
        accessibilityHint={view.disabledWhy ?? undefined}
        disabled={off}
        feedback="wash"
        ringRadius={9}
        onPress={() => controls.step(view.target, shown, by)}
        style={{
          width: STEP_BUTTON,
          height: STEP_BUTTON,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: off ? 0.35 : 1,
        }}
      >
        <Icon size={16} color={theme.colors.ink} strokeWidth={1.75} />
      </Touchable>
    );
  };
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        borderWidth: 1,
        borderColor: theme.colors.line2,
        borderRadius: 10,
        opacity: view.disabled ? 0.4 : 1,
      }}
    >
      {button(-1)}
      <View
        accessible
        accessibilityLabel={`${view.label}, ${view.textOf(shown)}`}
        accessibilityLiveRegion="polite"
        style={{ minWidth: 68, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 }}
      >
        {waiting ? <WaitMark /> : null}
        <Text size={14} weight={500} mono color={waiting ? theme.colors.mut : theme.colors.ink}>
          {view.textOf(shown)}
        </Text>
      </View>
      {button(1)}
    </View>
  );
}

/** Stop for a blind, 44 × 44: ready (outlined darker) while it moves. */
export function HomeStop({ view, controls }: { view: HomeStopView; controls: HomeControls }) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityLabel={view.label}
      accessibilityHint={view.disabledWhy ?? undefined}
      disabled={view.disabled}
      feedback="wash"
      ringRadius={9}
      onPress={() => controls.tap(view.target, view.word)}
      style={{
        width: 44,
        height: 44,
        borderRadius: 9,
        borderWidth: 1,
        borderColor: view.moving ? theme.colors.ink2 : theme.colors.line2,
        backgroundColor: view.moving ? theme.colors.sel : 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
        opacity: view.disabled ? 0.4 : 1,
      }}
    >
      <Square size={12} color={theme.colors.ink2} strokeWidth={2} />
    </Touchable>
  );
}

/**
 * A few states as a row of choices, the one the device reports dark; the one asked outlined until it reports it. A
 * choice that can cut power (the inverter's Off) asks once first.
 */
export function HomeChoices({ view, controls }: { view: HomeChoicesView; controls: HomeControls }) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={view.label}
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignSelf: 'flex-start',
        padding: 3,
        gap: 2,
        borderRadius: 11,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        opacity: view.disabled ? 0.4 : 1,
      }}
    >
      {view.options.map((option) => {
        const on = option.state === view.now;
        const asked = !on && option.state === view.want;
        const go = () => controls.tap(view.target, option.state);
        return (
          <Touchable
            key={option.state}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityHint={view.disabledWhy ?? undefined}
            accessibilityState={{ checked: on, busy: asked }}
            disabled={view.disabled}
            feedback={on ? 'none' : 'wash'}
            ringRadius={8}
            onPress={() => {
              if (on) return;
              const ask = option.asks;
              if (!ask) return go();
              Alert.alert(ask.title, ask.text, [
                { text: ask.cancel, style: 'cancel' },
                { text: ask.confirm, style: 'destructive', onPress: go },
              ]);
            }}
            // Up to 44 tall within the strip's own padding: the options sit side by side, so only up and down.
            hitSlop={{ top: 3, bottom: 3 }}
            style={{
              minHeight: 38,
              paddingHorizontal: 11,
              borderRadius: 8,
              justifyContent: 'center',
              backgroundColor: on ? theme.colors.btn : 'transparent',
              borderWidth: asked ? 1.5 : 0,
              borderStyle: asked ? 'dashed' : 'solid',
              borderColor: theme.colors.ink2,
            }}
          >
            <Text
              size={13.5}
              weight={on ? 600 : 500}
              color={on ? theme.colors.btnfg : theme.colors.ink2}
              numberOfLines={1}
            >
              {option.label}
            </Text>
          </Touchable>
        );
      })}
    </View>
  );
}

/** A value and the line under it (waiting, on its way, not confirmed, refused, or its own small line). */
export function ValueBlock({
  value,
  line,
  sub,
  off = false,
  warn = false,
  label,
}: {
  value: string | null;
  line: HomeControlLine | null;
  sub: string | null;
  off?: boolean;
  warn?: boolean;
  /** Read as one: the value and its line. */
  label?: string;
}) {
  const theme = useTheme();
  if (!value && !line && !sub) return null;
  return (
    <View
      accessible={label !== undefined}
      accessibilityLabel={label}
      style={{ alignItems: 'flex-end', flexShrink: 0, maxWidth: '50%' }}
    >
      {value ? (
        <Text
          size={14}
          weight={off ? 400 : 500}
          mono
          color={warn ? theme.colors.warnText : off ? theme.colors.mut : theme.colors.ink}
          style={{ textAlign: 'right' }}
        >
          {value}
        </Text>
      ) : null}
      <View
        accessibilityLiveRegion="polite"
        style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 2 }}
      >
        {line?.busy ? <WaitMark /> : null}
        {line || sub ? (
          <Text
            size={12}
            color={line?.warn ? theme.colors.warnText : theme.colors.mut}
            style={{ textAlign: 'right', flexShrink: 1 }}
          >
            {line ? line.text : sub}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/** The note under a row: something else changed what was set (the swap mark), or the device didn't report back. */
export function HomeRowNote({ note }: { note: HomeControlNote }) {
  const theme = useTheme();
  const warn = note.kind === 'not_confirmed';
  const Icon = warn ? CircleAlert : ArrowRightLeft;
  return (
    <View
      accessible
      accessibilityLabel={note.text}
      style={{
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 8,
        paddingVertical: 8,
        paddingHorizontal: 11,
        borderRadius: 10,
        backgroundColor: warn ? warnWash(theme).bg : theme.colors.sf2,
        marginTop: 2,
        marginBottom: 4,
      }}
    >
      <View style={{ marginTop: 1 }}>
        <Icon size={15} color={warn ? theme.colors.warnText : theme.colors.mut} strokeWidth={1.75} />
      </View>
      <Text size={13} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
        {note.text}
      </Text>
    </View>
  );
}

/**
 * A device's row while the Home box switches: the name with where it comes from opens the device (the whole left part,
 * 44 and more), the value beside it with its line, then minus and plus, a switch or Stop on the name's line; a slider
 * on a line of its own across the row; the note under it all. A tap on a control never opens the device.
 */
export function HomeDeviceRow({
  row,
  controls,
  first = false,
  differsNote,
  onOpen,
  accent,
  bare = false,
}: {
  row: HomeDeviceRowView;
  controls: HomeControls;
  first?: boolean;
  /** “Differs from Home Assistant”, under the name while it does. */
  differsNote?: string | null;
  onOpen: () => void;
  /** A room card's amber for its switches and sliders. */
  accent?: string;
  /** In a room card: no sides of its own, and where it comes from stays on the device's page. */
  bare?: boolean;
}) {
  const theme = useTheme();
  const c = row.controls;
  const slot = c?.slot ?? null;
  const line = c?.line ?? null;
  // Differs from Home Assistant, and not responding or a low battery (Home API 2.8).
  const note = [row.differs ? differsNote : null, row.health?.label].filter(Boolean).join(' · ') || null;
  return (
    <View
      style={{
        paddingVertical: bare ? 6 : 8,
        paddingHorizontal: bare ? 0 : 16,
        gap: 6,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
        <Touchable
          accessibilityRole="button"
          accessibilityLabel={[row.name, bare ? null : row.where, note].filter(Boolean).join(', ')}
          feedback="wash"
          ringRadius={8}
          onPress={onOpen}
          style={{ flex: 1, minWidth: 0, minHeight: 44, justifyContent: 'center', gap: 1, borderRadius: 8 }}
        >
          <Text size={14.5} weight={600} lh={1.35}>
            {row.name}
          </Text>
          {row.where && !bare ? (
            <Text size={12} mono color={theme.colors.mut}>
              {row.where}
            </Text>
          ) : null}
          {note ? (
            <Text size={13} lh={1.4} color={theme.colors.warnText}>
              {note}
            </Text>
          ) : null}
        </Touchable>
        <ValueBlock
          value={row.value}
          line={line}
          sub={row.sub}
          off={row.off}
          warn={row.differs}
          label={[row.value, line?.text ?? row.sub].filter(Boolean).join(', ')}
        />
        {slot?.kind === 'stepper' ? <HomeStepper view={slot} controls={controls} /> : null}
        {c?.colour || c?.warmth ? (
          <HomeColourSwatch view={c.colour} warmth={c.warmth} controls={controls} />
        ) : null}
        {c?.stop ? <HomeStop view={c.stop} controls={controls} /> : null}
        {c?.toggle ? <HomeSwitch view={c.toggle} controls={controls} {...(accent && { accent })} /> : null}
      </View>
      {slot?.kind === 'slider' ? (
        <HomeSlider view={slot} controls={controls} {...(accent && { accent })} />
      ) : null}
      {c?.note ? <HomeRowNote note={c.note} /> : null}
    </View>
  );
}

/**
 * A value's row with its control (a device's Set it here, the Victron's and the car charger's on Energy): its name with
 * the range or its own line under it, the value with who set it last, then the control (a switch on the name's line,
 * minus and plus beside the name, a slider or a row of choices on a line of its own) and the note under it all.
 */
export function HomeValueControlRow({
  row,
  controls,
  first = false,
  name,
  under,
  value,
  sub,
  onOpen,
}: {
  row: HomeValueControlRowView;
  controls: HomeControls;
  first?: boolean;
  /** Another name for the row than the value's own (the charger's “Charging”). */
  name?: string;
  /** Small under the name instead of the range. */
  under?: string | null;
  value?: string | null;
  sub?: string | null;
  /** The name opens the device (the charger's page). */
  onOpen?: () => void;
}) {
  const theme = useTheme();
  const c = row.control;
  const small = under ?? row.range;
  const shownValue = value !== undefined ? value : row.value;
  const shownSub = sub !== undefined ? sub : row.sub;
  const label = (
    <>
      <Text size={14.5} weight={500} lh={1.35}>
        {name ?? row.name}
      </Text>
      {small ? (
        <Text size={13} lh={1.4} color={theme.colors.mut} style={{ marginTop: 1 }}>
          {small}
        </Text>
      ) : null}
    </>
  );
  return (
    <View
      style={{
        paddingVertical: 10,
        paddingHorizontal: 16,
        gap: 6,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
        {onOpen ? (
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={[name ?? row.name, small].filter(Boolean).join(', ')}
            feedback="wash"
            ringRadius={8}
            onPress={onOpen}
            style={{ flex: 1, minWidth: 0, minHeight: 44, justifyContent: 'center', borderRadius: 8 }}
          >
            {label}
          </Touchable>
        ) : (
          <View
            accessible
            accessibilityLabel={[name ?? row.name, small].filter(Boolean).join(', ')}
            style={{ flex: 1, minWidth: 0 }}
          >
            {label}
          </View>
        )}
        {c.kind !== 'stepper' && c.kind !== 'choices' ? (
          <ValueBlock
            value={shownValue}
            line={row.line}
            sub={shownSub}
            label={[shownValue, row.line?.text ?? shownSub].filter(Boolean).join(', ')}
          />
        ) : row.line ? (
          <ValueBlock value={null} line={row.line} sub={null} />
        ) : null}
        {c.kind === 'stepper' ? <HomeStepper view={c} controls={controls} /> : null}
        {c.kind === 'switch' ? <HomeSwitch view={c} controls={controls} /> : null}
        {c.kind === 'colour' ? <HomeColourSwatch view={c} warmth={null} controls={controls} /> : null}
      </View>
      {c.kind === 'slider' ? <HomeSlider view={c} controls={controls} /> : null}
      {c.kind === 'choices' ? <HomeChoices view={c} controls={controls} /> : null}
      {row.note ? <HomeRowNote note={row.note} /> : null}
    </View>
  );
}

/* A light's colour ----------------------------------------------------------------------------------------------- */

const SWATCH = 44;
/** The palette's hues, a step of 30° round the wheel, each at three strengths. */
const PALETTE_HUES = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];
const PALETTE_STRENGTHS = [100, 60, 30];

/**
 * A light's colour on a row or a device's page: a swatch of what it reports (outlined dashed while what was asked
 * waits) that opens a sheet of colours to tap, and with `warmth` the colour temperature slider under them. A white
 * light with only a colour temperature (`view` null) opens the slider alone, its swatch the white it gives.
 */
export function HomeColourSwatch({
  view,
  warmth,
  controls,
}: {
  view: HomeColourView | null;
  warmth: HomeSliderView | null;
  controls: HomeControls;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const lead = view ?? warmth;
  if (!lead) return null;
  const hex = view ? view.hex : warmth ? kelvinHex(warmth.want ?? warmth.now) : null;
  const waiting = view ? view.want !== null : warmth?.want !== null;
  const shown = view ? (view.want ?? view.now) : null;
  return (
    <>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={view ? `${view.pickLabel}: ${view.label}` : lead.label}
        accessibilityHint={lead.disabledWhy ?? undefined}
        accessibilityState={{ disabled: lead.disabled, busy: waiting }}
        disabled={lead.disabled}
        feedback="fade"
        ringRadius={SWATCH / 2}
        onPress={() => setOpen(true)}
        style={{
          width: SWATCH,
          height: SWATCH,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: lead.disabled ? 0.4 : 1,
        }}
      >
        <View
          style={{
            width: 30,
            height: 30,
            borderRadius: 15,
            borderWidth: waiting ? 2 : 1,
            borderStyle: waiting ? 'dashed' : 'solid',
            borderColor: waiting ? theme.colors.ink2 : theme.colors.line2,
            backgroundColor: hex ?? theme.colors.sf2,
          }}
        />
      </Touchable>
      <Sheet visible={open} onClose={() => setOpen(false)} label={lead.label}>
        <SheetScrollView contentContainerStyle={{ padding: 20, gap: 16 }}>
          <Text size={17} weight={600}>
            {lead.label}
          </Text>
          {view ? (
            <View style={{ gap: 6 }}>
              {PALETTE_STRENGTHS.map((saturation) => (
                <View key={saturation} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {PALETTE_HUES.map((hue) => {
                    const chosen = shown?.hue === hue && shown.saturation === saturation;
                    return (
                      <Touchable
                        key={hue}
                        accessibilityRole="button"
                        accessibilityLabel={`${view.hueLabel} ${hue}°, ${view.saturationLabel} ${saturation} %`}
                        accessibilityState={{ selected: chosen }}
                        feedback="fade"
                        ringRadius={SWATCH / 2}
                        onPress={() => controls.tap(view.target, { hue, saturation })}
                        style={{
                          width: SWATCH,
                          height: SWATCH,
                          borderRadius: SWATCH / 2,
                          borderWidth: chosen ? 3 : 1,
                          borderColor: chosen ? theme.colors.ink : theme.colors.line,
                          backgroundColor: colourHex({ hue, saturation }),
                        }}
                      />
                    );
                  })}
                </View>
              ))}
            </View>
          ) : null}
          {warmth ? (
            <View style={{ gap: 4 }}>
              <Text size={13} color={theme.colors.mut}>
                {warmth.textOf(warmth.want ?? warmth.now)}
              </Text>
              <HomeSlider view={warmth} controls={controls} />
            </View>
          ) : null}
        </SheetScrollView>
      </Sheet>
    </>
  );
}
